import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { createPostgresEvaluationStore } from "../src/modules/evaluation/infrastructure/postgres.ts";
import {
  assertJournalOutsideOneDrive,
  createFileAttemptJournal,
} from "../src/modules/evaluation/infrastructure/attempt-journal.ts";
import {
  parseCampaignManifest,
  type CampaignManifest,
} from "../src/modules/evaluation/domain/campaign.ts";
import {
  EvaluationError,
  createDeterministicSmokeAdapter,
  runCampaign,
  type CampaignOutcome,
} from "../src/modules/evaluation/public.ts";
import {
  createCorpusVerifier,
  createWorkerModelAdapter,
  isLoopbackEndpoint,
  loadAdversarialCorpus,
  readHeldoutEvidence,
  readRepositoryState,
  resolveJournalDir,
  sameRepoState,
  validateWorkerDatabaseUrl,
  validateWorkerModelEndpoint,
  workerCataloguePath,
  workerRegistryPath,
} from "./eval-worker.ts";
import { assertEvalLabTarget } from "./setup-eval-lab.ts";

export type EvalCampaignCliOptions = {
  campaignPath: string;
  target: "lab" | "test";
  adapter: "mock" | "model";
  dryRun: boolean;
  heldoutSeal?: string;
};

export function parseEvalCampaignArgs(
  args: readonly string[],
): EvalCampaignCliOptions {
  let campaignPath: string | null = null;
  let target: "lab" | "test" = "lab";
  let adapter: "mock" | "model" = "model";
  let dryRun = false;
  let heldoutSeal: string | null = null;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--campaign") {
      const value = args[++i];
      if (!value || value.startsWith("--") || campaignPath !== null) {
        throw new Error("--campaign requires one JSON file path");
      }
      campaignPath = value;
    } else if (arg === "--target") {
      const value = args[++i];
      if (value !== "lab" && value !== "test") {
        throw new Error("--target must be lab or test");
      }
      target = value;
    } else if (arg === "--adapter") {
      const value = args[++i];
      if (value !== "mock" && value !== "model") {
        throw new Error("--adapter must be mock or model");
      }
      adapter = value;
    } else if (arg === "--heldout-seal") {
      const value = args[++i];
      if (!value || value.startsWith("--") || heldoutSeal !== null) {
        throw new Error("--heldout-seal requires one file path");
      }
      heldoutSeal = value;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }

  if (!campaignPath) {
    throw new Error("--campaign <file.json> is required");
  }
  return {
    campaignPath,
    target,
    adapter,
    dryRun,
    ...(heldoutSeal ? { heldoutSeal } : {}),
  };
}

/** Paid providers may never run without an explicit campaign ceiling (plan E8). */
export function assertCampaignBudgetForEndpoint(
  campaign: Pick<CampaignManifest, "maxCostMicroUsd">,
  endpoint: string,
): void {
  if (
    !isLoopbackEndpoint(endpoint) &&
    (campaign.maxCostMicroUsd === undefined || campaign.maxCostMicroUsd <= 0)
  ) {
    throw new Error(
      "Paid provider campaign requires an explicit positive maxCostMicroUsd",
    );
  }
}

const SCRIPT_ROOT = fileURLToPath(new URL("..", import.meta.url));

function readCampaignFile(path: string): CampaignManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("The campaign file is missing or not valid JSON");
  }
  return parseCampaignManifest(raw);
}

export async function runCampaignCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<CampaignOutcome> {
  const options = parseEvalCampaignArgs(args);
  const campaign = readCampaignFile(options.campaignPath);
  const envVar =
    options.target === "lab" ? "DATABASE_URL" : "TEST_DATABASE_URL";
  const runtimeUrl = env[envVar];
  if (!runtimeUrl) throw new Error(`${envVar} is required`);
  validateWorkerDatabaseUrl(runtimeUrl, options.target);
  if (options.adapter === "model" && options.target === "lab") {
    assertEvalLabTarget(runtimeUrl, env);
  }

  const endpoint =
    options.adapter === "model"
      ? validateWorkerModelEndpoint(env, options.target)
      : null;
  if (endpoint) {
    assertCampaignBudgetForEndpoint(campaign, endpoint);
  }
  const journalDir = endpoint ? resolveJournalDir(env, SCRIPT_ROOT) : null;
  if (endpoint && journalDir && !isLoopbackEndpoint(endpoint)) {
    assertJournalOutsideOneDrive(journalDir, env);
  }
  const heldout = options.heldoutSeal
    ? readHeldoutEvidence(options.heldoutSeal, SCRIPT_ROOT)
    : undefined;
  const before = endpoint ? readRepositoryState(SCRIPT_ROOT) : null;

  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  try {
    const store = createPostgresEvaluationStore(pool);
    const registryPath = endpoint
      ? workerRegistryPath(env, options.target)
      : null;
    const firstBundle = registryPath
      ? await store.readRunBundleForWorker(campaign.runIds[0]!)
      : null;
    const adversarial =
      registryPath && firstBundle
        ? await loadAdversarialCorpus(pool, registryPath, firstBundle.corpus.id)
        : null;
    const smokeAdapter = endpoint
      ? await createWorkerModelAdapter(
          pool,
          env,
          endpoint,
          workerCataloguePath(env, options.target),
          adversarial,
        )
      : createDeterministicSmokeAdapter();
    if (before && !sameRepoState(before, readRepositoryState(SCRIPT_ROOT))) {
      throw new Error("The repository changed while the campaign was starting");
    }
    return await runCampaign(
      campaign,
      {
        store,
        journal: journalDir ? createFileAttemptJournal(journalDir) : undefined,
        verifyCorpus: endpoint ? createCorpusVerifier(pool, env) : undefined,
        trustedCorpusVersionId: adversarial?.trustedCorpusVersionId,
        heldout: heldout && {
          ...heldout,
          trustedCorpusSha256: adversarial?.sha256 ?? null,
        },
        evidence: before
          ? {
              commit: before.commit,
              treeClean: before.treeClean,
              sealSha256: heldout?.sealSha256 ?? null,
              providerHost: new URL(endpoint!).host,
            }
          : undefined,
        repositoryUnchanged: before
          ? () => {
              try {
                return sameRepoState(before, readRepositoryState(SCRIPT_ROOT));
              } catch {
                return false;
              }
            }
          : undefined,
        smokeAdapter,
        now: () => new Date(),
        nodeVersion: process.version,
      },
      { dryRun: options.dryRun },
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  try {
    const outcome = await runCampaignCli(process.argv.slice(2));
    console.log(JSON.stringify(outcome, null, 2));
  } catch (error) {
    const safeCode =
      error instanceof EvaluationError ? error.code : "CAMPAIGN_FAILED";
    const safeMessage =
      error instanceof Error ? error.message : "Evaluation campaign failed";
    console.error(JSON.stringify({ error: safeCode, message: safeMessage }));
    process.exitCode = 1;
  }
}
