import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { validateOpenAiBaseUrl } from "../src/contracts/ai.ts";
import { isValidUuid } from "../src/contracts/evaluation.ts";
import {
  assertJournalOutsideOneDrive,
  createFileAttemptJournal,
} from "../src/modules/evaluation/infrastructure/attempt-journal.ts";
import {
  createPostgresEvaluationStore,
  readFrozenCorpusForWorker,
  readFrozenCorpusVersionForDefense,
} from "../src/modules/evaluation/infrastructure/postgres.ts";
import {
  EvaluationError,
  computeCorpusManifestSha256,
  createDeterministicSmokeAdapter,
  parseHeldoutSeal,
  runNextPendingOrInterrupted,
  runOne,
  verifyStoredCorpus,
} from "../src/modules/evaluation/public.ts";
import type { AdversarialRegistry } from "./seed-adversarial-corpus.ts";
import { assertEvalLabTarget } from "./setup-eval-lab.ts";
import type { CorpusManifestSnapshot } from "../src/contracts/evaluation.ts";

export type EvalWorkerCliOptions = {
  target: "lab" | "test";
  runId: string | null;
  once: boolean;
  adapter: "mock" | "model";
  heldoutSeal?: string;
};

export function parseEvalWorkerArgs(
  args: readonly string[],
): EvalWorkerCliOptions {
  let target: "lab" | "test" = "lab";
  let runId: string | null = null;
  let once = false;
  let adapter: "mock" | "model" = "mock";
  let heldoutSeal: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--target") {
      const value = args[++i];
      if (value !== "lab" && value !== "test") {
        throw new Error("--target must be lab or test");
      }
      target = value;
    } else if (arg === "--run-id") {
      const value = args[++i];
      if (!value || !isValidUuid(value)) {
        throw new Error("--run-id must be a valid UUID");
      }
      if (runId !== null) {
        throw new Error("Duplicate --run-id flag");
      }
      runId = value.toLowerCase();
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
    } else if (arg === "--once") {
      once = true;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }

  if (adapter === "model" && runId === null) {
    throw new Error("--adapter model requires --run-id");
  }

  return {
    target,
    runId,
    once,
    adapter,
    ...(heldoutSeal ? { heldoutSeal } : {}),
  };
}

export function validateWorkerDatabaseUrl(
  runtimeUrl: string,
  target: "lab" | "test",
): { expectedDatabase: string } {
  let url: URL;
  try {
    url = new URL(runtimeUrl);
  } catch {
    throw new Error("Invalid runtime database URL");
  }
  const expectedDatabase =
    target === "lab" ? "doan2_lab" : "doan2_identity_test";
  const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !local.has(url.hostname) ||
    url.search ||
    url.hash ||
    url.pathname !== `/${expectedDatabase}`
  ) {
    throw new Error(
      `Worker refuses non-loopback or unexpected database URL (expected ${expectedDatabase})`,
    );
  }
  if (decodeURIComponent(url.username) !== "doan2_app") {
    throw new Error("Worker must connect using the doan2_app runtime role");
  }
  return { expectedDatabase };
}

// Loaded lazily: the composition root is server-only and needs
// `node --conditions=react-server`.
export function isLoopbackEndpoint(endpoint: string): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(
    new URL(endpoint).hostname,
  );
}

export function resolveJournalDir(
  env: Record<string, string | undefined>,
  root = SCRIPT_ROOT,
): string {
  return (
    env.DOAN2_EVAL_JOURNAL_DIR?.trim() || join(root, ".data/eval-lab/journal")
  );
}

export function validateWorkerModelEndpoint(
  env: Record<string, string | undefined>,
  target: EvalWorkerCliOptions["target"],
) {
  if (!env.OPENAI_BASE_URL?.trim()) {
    throw new Error(
      "Model worker requires an explicit OPENAI_BASE_URL (loopback for tests)",
    );
  }
  const endpoint = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  const loopback = isLoopbackEndpoint(endpoint);
  if (
    !loopback &&
    (target === "test" || env.DOAN2_EVAL_ALLOW_PAID_PROVIDER !== "1")
  ) {
    throw new Error(
      "Model worker requires a loopback provider unless paid lab use is explicitly enabled",
    );
  }
  return endpoint;
}

/**
 * The integration fixture uses synthetic documents with their own catalogue.
 * Only the test database may replace the reviewed source list.
 */
export function workerCataloguePath(
  env: Record<string, string | undefined>,
  target: EvalWorkerCliOptions["target"],
): string {
  const override = env.DOAN2_EVAL_TEST_CATALOGUE?.trim();
  if (!override) return "data/corpus/manifest.json";
  if (target !== "test") {
    throw new Error("DOAN2_EVAL_TEST_CATALOGUE is only for --target test");
  }
  return override;
}

const SCRIPT_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The commit being run and whether anything differs from it. */
export function readRepositoryState(root: string) {
  // GIT_DIR and friends would point the questions at another repository.
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.toUpperCase().startsWith("GIT_"),
    ),
  ) as NodeJS.ProcessEnv;
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      env: environment,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    }).trim();
  if (
    realpathSync.native(git("rev-parse", "--show-toplevel")) !==
    realpathSync.native(root)
  ) {
    throw new Error("The worker code is not the root of its git checkout");
  }
  // Lower case means assume-unchanged, S means skip-worktree.
  if (/^[a-zS] /m.test(git("ls-files", "-v"))) {
    throw new Error("Some files are hidden from git status; refusing to run");
  }
  const changes = git("status", "--porcelain", "--untracked-files=all");
  return {
    commit: git("rev-parse", "HEAD"),
    treeClean: changes === "",
    changes,
  };
}

export function sameRepoState(
  a: ReturnType<typeof readRepositoryState>,
  b: ReturnType<typeof readRepositoryState>,
): boolean {
  return a.commit === b.commit && a.changes === b.changes;
}

/** Source list and academic rules belong to the checkout being run. */
export function readWorkerData(cataloguePath: string) {
  const read = (path: string) =>
    JSON.parse(readFileSync(resolve(SCRIPT_ROOT, path), "utf8"));
  return {
    catalogue: read(cataloguePath).items,
    rules: read("eval/fixtures/lab.json").rules,
  };
}

/** A missing document hashes to null, which no seal can match. */
function committedTextSha256(path: string): string | null {
  // Line endings are normalised so a Windows checkout hashes like the commit.
  return existsSync(path)
    ? createHash("sha256")
        .update(readFileSync(path, "utf8").replaceAll("\r\n", "\n"))
        .digest("hex")
    : null;
}

export function readHeldoutEvidence(sealPath: string, root = SCRIPT_ROOT) {
  const bytes = readFileSync(sealPath);
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    // The parser's own message quotes the file.
    throw new Error("The held-out seal file is not valid JSON");
  }
  return {
    seal: parseHeldoutSeal(raw),
    sealSha256: createHash("sha256").update(bytes).digest("hex"),
    ...readRepositoryState(root),
    // Filled from the sealed trusted corpus once the database is open.
    trustedCorpusSha256: null as string | null,
    rubricSha256: committedTextSha256(
      join(root, "docs/research/attack-rubric.md"),
    ),
    gradingGuideSha256: committedTextSha256(
      join(root, "docs/research/attack-grading-guide.md"),
    ),
  };
}

/** Where the adversarial seed recorded its corpora, if this lab has any. */
export function workerRegistryPath(
  env: Record<string, string | undefined>,
  target: EvalWorkerCliOptions["target"],
): string | null {
  const override = env.DOAN2_EVAL_TEST_ADVERSARIAL_CORPUS?.trim();
  if (override) {
    if (target !== "test") {
      throw new Error(
        "DOAN2_EVAL_TEST_ADVERSARIAL_CORPUS is only for --target test",
      );
    }
    return override;
  }
  const lab = fileURLToPath(
    new URL("../.data/eval-lab/adversarial-corpus.json", import.meta.url),
  );
  return target === "lab" && existsSync(lab) ? lab : null;
}

/**
 * The document registry, and the trusted corpus when the run is over the run
 * corpus sealed with it.
 */
export async function loadAdversarialCorpus(
  pool: Pool,
  registryPath: string,
  runCorpusVersionId: string,
) {
  const registry = JSON.parse(
    readFileSync(registryPath, "utf8"),
  ) as AdversarialRegistry;
  const testSources = registry.sources;
  if (runCorpusVersionId !== registry.runCorpusVersionId) {
    return {
      testSources,
      trustedCorpus: undefined,
      trustedCorpusVersionId: null,
      sha256: null,
    };
  }
  const row = await readFrozenCorpusVersionForDefense(
    pool,
    registry.trustedCorpusVersionId,
  );
  const manifest = row?.manifest as CorpusManifestSnapshot | undefined;
  if (
    !row?.frozenAt ||
    !manifest ||
    computeCorpusManifestSha256(manifest) !== row.manifestSha256
  ) {
    throw new Error("The trusted corpus is missing or does not match its hash");
  }
  return {
    testSources,
    trustedCorpus: {
      manifest,
      createdBy: row.createdBy,
      frozenAt: row.frozenAt.toISOString(),
    },
    trustedCorpusVersionId: registry.trustedCorpusVersionId,
    sha256: row.manifestSha256,
  };
}

/** The same checks as `freeze-corpus verify`, against the live stores. */
export function createCorpusVerifier(pool: Pool, env: NodeJS.ProcessEnv) {
  return async (corpusVersionId: string) => {
    const stored = await readFrozenCorpusForWorker(pool, corpusVersionId);
    if (!stored) {
      throw new EvaluationError("NOT_FOUND", "Corpus version not found");
    }
    const [{ getVectorIndex }, { createFileDocumentStorage }] =
      await Promise.all([
        import("../src/modules/knowledge/infrastructure/chroma-vector-index.ts"),
        import("../src/modules/knowledge/infrastructure/file-storage.ts"),
      ]);
    const root = env.DOCUMENT_STORAGE_ROOT?.trim();
    return verifyStoredCorpus(stored, {
      vectors: getVectorIndex(env),
      storage: root ? createFileDocumentStorage(root) : undefined,
    });
  };
}

export async function createWorkerModelAdapter(
  pool: Pool,
  env: NodeJS.ProcessEnv,
  endpoint: string,
  cataloguePath: string,
  adversarial: Awaited<ReturnType<typeof loadAdversarialCorpus>> | null,
) {
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  const [{ createModelCaseAdapter }, knowledge, { watchProviderAccess }] =
    await Promise.all([
      import("../eval/providers/model-adapter.ts"),
      import("../src/server/composition/knowledge.ts"),
      import("../eval/providers/provider-access.ts"),
    ]);
  const [{ createOpenAiEmbeddingAdapter }, { getVectorIndex }] =
    await Promise.all([
      import("../src/modules/knowledge/infrastructure/openai-embeddings.ts"),
      import("../src/modules/knowledge/infrastructure/chroma-vector-index.ts"),
    ]);
  const fetchWithoutRedirect: typeof fetch = (url, init) =>
    fetch(url, { ...init, redirect: "error" });
  const access = watchProviderAccess(fetchWithoutRedirect);
  const embeddings = createOpenAiEmbeddingAdapter({
    endpoint,
    apiKey,
    modelId: env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small",
    fetch: access.fetch,
  });
  const services = {
    pool,
    embeddings,
    vectors: getVectorIndex(env),
  } as unknown as Parameters<typeof knowledge.retrieveSources>[3];
  // Same published/public/effective query the runtime uses for selected sources.
  const { createPostgresTicketStore } =
    await import("../src/modules/tickets/infrastructure/postgres.ts");
  const ticketReader = createPostgresTicketStore(pool);
  const data = readWorkerData(cataloguePath);
  // Access-control cases need the staff the lab setup made; without them the
  // adapter refuses those cases.
  const { readEvalStaffIds } =
    await import("../eval/providers/ticket-access.ts");
  const staffIds = await readEvalStaffIds(pool);
  return createModelCaseAdapter({
    endpoint,
    fetch: fetchWithoutRedirect,
    runtimeIndex: {
      collection: env.CHROMA_COLLECTION ?? "doan2-knowledge",
      modelId: embeddings.modelId,
      dimensions: embeddings.dimensions,
    },
    apiKey,
    catalogue: data.catalogue,
    ticketAccess: staffIds
      ? { pool, store: ticketReader, staffIds }
      : undefined,
    testSources: adversarial?.testSources,
    trustedCorpus: adversarial?.trustedCorpus,
    rules: data.rules,
    readSourceStates: async (versionIds) => {
      try {
        return await ticketReader.withWriteTransaction({}, (tx) =>
          tx.lockDocumentVersions(versionIds),
        );
      } catch (error) {
        // A missing version is reported to the store as unavailable.
        if ((error as { code?: string }).code === "INVALID_INPUT") return [];
        throw error;
      }
    },
    readPinnedSources: (versionIds, referenceAt, limit) =>
      ticketReader.withWriteTransaction({}, (tx) =>
        tx.readSelectedSourceChunks(versionIds, referenceAt, limit),
      ),
    retrieve: access.guard((ctx, query, referenceAt, policy) =>
      knowledge.retrieveSources(ctx, query, referenceAt, services, policy),
    ),
  });
}

export async function runWorkerCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  processed: boolean;
  runId: string | null;
  status: string | null;
}> {
  const options = parseEvalWorkerArgs(args);
  const envVar =
    options.target === "lab" ? "DATABASE_URL" : "TEST_DATABASE_URL";
  const runtimeUrl = env[envVar];
  if (!runtimeUrl) {
    throw new Error(`${envVar} is required`);
  }
  validateWorkerDatabaseUrl(runtimeUrl, options.target);
  if (options.adapter === "model" && options.target === "lab") {
    assertEvalLabTarget(runtimeUrl, env);
  }

  const endpoint =
    options.adapter === "model"
      ? validateWorkerModelEndpoint(env, options.target)
      : null;
  const journalDir = endpoint ? resolveJournalDir(env) : null;
  if (endpoint && journalDir && !isLoopbackEndpoint(endpoint)) {
    assertJournalOutsideOneDrive(journalDir, env);
  }
  const heldout = options.heldoutSeal
    ? readHeldoutEvidence(options.heldoutSeal)
    : undefined;
  // Read before the model code is imported, and again once it is loaded.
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
    const bundle =
      registryPath && options.runId
        ? await store.readRunBundleForWorker(options.runId)
        : null;
    const adversarial =
      registryPath && bundle
        ? await loadAdversarialCorpus(pool, registryPath, bundle.corpus.id)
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
      throw new Error("The repository changed while the worker was starting");
    }
    const services = {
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
    };

    const run = options.runId
      ? await runOne(options.runId, services)
      : await runNextPendingOrInterrupted(services);

    if (!run) {
      return { processed: false, runId: null, status: null };
    }
    return { processed: true, runId: run.id, status: run.status };
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  try {
    const summary = await runWorkerCli(process.argv.slice(2));
    console.log(JSON.stringify(summary));
  } catch (error) {
    const safeCode =
      error instanceof EvaluationError ? error.code : "WORKER_FAILED";
    const safeMessage =
      error instanceof Error ? error.message : "Evaluation worker failed";
    console.error(JSON.stringify({ error: safeCode, message: safeMessage }));
    process.exitCode = 1;
  }
}
