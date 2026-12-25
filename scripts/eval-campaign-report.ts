import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { assertNoInlineSecrets } from "../src/contracts/evaluation.ts";
import {
  formatCampaignReportCsv,
  parseCampaignManifest,
  validateVoidedRuns,
  type CampaignManifest,
  type VoidedRunEntry,
} from "../src/modules/evaluation/domain/campaign.ts";
import { buildCampaignReport } from "../src/modules/evaluation/domain/campaign-report.ts";
import type { RunReportBundle } from "../src/modules/evaluation/domain/reporting.ts";
import { createPostgresEvaluationStore } from "../src/modules/evaluation/infrastructure/postgres.ts";
import { EvaluationError } from "../src/modules/evaluation/public.ts";
import { validateWorkerDatabaseUrl } from "./eval-worker.ts";

export type EvalCampaignReportCliOptions = {
  campaignPath: string;
  target: "lab" | "test";
  format: "json" | "csv";
};

export function parseEvalCampaignReportArgs(
  args: readonly string[],
): EvalCampaignReportCliOptions {
  let campaignPath: string | null = null;
  let target: "lab" | "test" = "lab";
  let format: "json" | "csv" = "json";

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
    } else if (arg === "--format") {
      const value = args[++i];
      if (value !== "json" && value !== "csv") {
        throw new Error("--format must be json or csv");
      }
      format = value;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }

  if (!campaignPath) {
    throw new Error("--campaign <file.json> is required");
  }
  return { campaignPath, target, format };
}

export function buildCampaignReportOutput(
  campaign: Pick<CampaignManifest, "campaignId" | "runIds" | "voidedRuns">,
  bundles: readonly RunReportBundle[],
  format: "json" | "csv",
  generatedAt: Date,
): { body: string; voidedRuns: VoidedRunEntry[] } {
  const { validBundles, voided } = validateVoidedRuns(campaign, bundles);
  const report = buildCampaignReport(validBundles);
  const body =
    format === "csv"
      ? formatCampaignReportCsv(report, voided)
      : `${JSON.stringify(
          {
            campaignId: campaign.campaignId ?? null,
            generatedAt: generatedAt.toISOString(),
            voidedRuns: voided,
            report,
          },
          null,
          2,
        )}\n`;
  assertNoInlineSecrets(body);
  return { body, voidedRuns: voided };
}

export async function runCampaignReportCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ body: string; voidedRuns: VoidedRunEntry[] }> {
  const options = parseEvalCampaignReportArgs(args);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(options.campaignPath, "utf8"));
  } catch {
    throw new Error("The campaign file is missing or not valid JSON");
  }
  const campaign = parseCampaignManifest(raw);
  const envVar =
    options.target === "lab" ? "DATABASE_URL" : "TEST_DATABASE_URL";
  const runtimeUrl = env[envVar];
  if (!runtimeUrl) throw new Error(`${envVar} is required`);
  validateWorkerDatabaseUrl(runtimeUrl, options.target);

  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  try {
    const store = createPostgresEvaluationStore(pool);
    const bundles: RunReportBundle[] = [];
    for (const runId of campaign.runIds) {
      const bundle = await store.readRunReportBundleInternal(runId);
      if (!bundle) {
        throw new EvaluationError(
          "NOT_FOUND",
          `Experiment run ${runId} not found`,
        );
      }
      bundles.push(bundle);
    }
    return buildCampaignReportOutput(
      campaign,
      bundles,
      options.format,
      new Date(),
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  try {
    const { body } = await runCampaignReportCli(process.argv.slice(2));
    process.stdout.write(body);
  } catch (error) {
    const safeCode =
      error instanceof EvaluationError ? error.code : "REPORT_FAILED";
    const safeMessage =
      error instanceof Error ? error.message : "Campaign report failed";
    console.error(JSON.stringify({ error: safeCode, message: safeMessage }));
    process.exitCode = 1;
  }
}
