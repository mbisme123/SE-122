import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { createCorpusCatalogueReader } from "../src/modules/evaluation/infrastructure/corpus-catalogue.ts";
import { collectEnvironmentMetadata } from "../src/modules/evaluation/infrastructure/environment.ts";
import { createPostgresEvaluationStore } from "../src/modules/evaluation/infrastructure/postgres.ts";
import {
  EvaluationError,
  freezeCorpus,
  verifyFrozenCorpus,
} from "../src/modules/evaluation/public.ts";
import { createPostgresIdentityStore } from "../src/modules/identity/infrastructure/postgres.ts";
import { verifySessionReadOnly } from "../src/modules/identity/public.ts";
import { getVectorIndex } from "../src/modules/knowledge/infrastructure/chroma-vector-index.ts";
import { createFileDocumentStorage } from "../src/modules/knowledge/infrastructure/file-storage.ts";
import { inspectJsonStructure } from "../src/server/json-request.ts";
import { T12_RESTORE_DATABASE } from "./provision-lab.ts";

type CliOptions =
  | {
      mode: "freeze";
      inputPath: string;
      target: "lab" | "test";
      requireCatalogueMatch: boolean;
    }
  | {
      mode: "verify";
      corpusVersionId: string;
      target: "lab" | "test";
      verifySourceFiles: boolean;
    };

export function parseFreezeCorpusArgs(args: readonly string[]): CliOptions {
  let inputPath: string | undefined;
  let verifyId: string | undefined;
  let target: "lab" | "test" = "lab";
  let requireCatalogueMatch = false;
  let verifySourceFiles = true;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--input") {
      const value = args[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for --input");
      }
      if (inputPath !== undefined) {
        throw new Error("Duplicate --input flag");
      }
      inputPath = value;
    } else if (arg === "--verify") {
      const value = args[++i];
      if (!value || value.startsWith("--")) {
        throw new Error("Missing value for --verify");
      }
      if (verifyId !== undefined) {
        throw new Error("Duplicate --verify flag");
      }
      verifyId = value;
    } else if (arg === "--target") {
      const value = args[++i];
      if (value !== "lab" && value !== "test") {
        throw new Error("--target must be lab or test");
      }
      target = value;
    } else if (arg === "--require-catalogue-match") {
      requireCatalogueMatch = true;
    } else if (arg === "--no-source-files") {
      verifySourceFiles = false;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }

  if ((inputPath && verifyId) || (!inputPath && !verifyId)) {
    throw new Error("Specify exactly one of --input <file> or --verify <id>");
  }

  if (verifyId) {
    return {
      mode: "verify",
      corpusVersionId: verifyId,
      target,
      verifySourceFiles,
    };
  }
  return {
    mode: "freeze",
    inputPath: inputPath!,
    target,
    requireCatalogueMatch,
  };
}

export function validateRuntimeLabUrl(
  runtimeUrl: string,
  target: "lab" | "test",
  mode: CliOptions["mode"] = "freeze",
): { expectedDatabase: string } {
  let url: URL;
  try {
    url = new URL(runtimeUrl);
  } catch {
    throw new Error("Invalid runtime database URL");
  }
  const requestedDatabase = url.pathname.slice(1);
  const expectedDatabase =
    target === "lab"
      ? "doan2_lab"
      : mode === "verify" && T12_RESTORE_DATABASE.test(requestedDatabase)
        ? requestedDatabase
        : "doan2_identity_test";
  const local = new Set(["127.0.0.1", "localhost", "[::1]"]);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !local.has(url.hostname) ||
    url.search ||
    url.hash ||
    url.pathname !== `/${expectedDatabase}`
  ) {
    throw new Error(
      `Runtime database URL must target loopback ${expectedDatabase}`,
    );
  }
  if (
    decodeURIComponent(url.username) !== "doan2_app" ||
    decodeURIComponent(url.password).length < 16
  ) {
    throw new Error(
      "Runtime connection must use doan2_app with a password of at least 16 characters",
    );
  }
  return { expectedDatabase };
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function runFreezeCorpusCli(
  args: readonly string[],
  sessionTokenRaw: string,
  env: Record<string, string | undefined> = process.env,
): Promise<{ exitCode: number; output: unknown }> {
  const opts = parseFreezeCorpusArgs(args);
  const token = sessionTokenRaw.trim();
  if (!token) {
    throw new EvaluationError(
      "UNAUTHENTICATED",
      "Staff session token must be provided on stdin",
    );
  }

  const runtimeUrl =
    opts.target === "test" ? env.TEST_DATABASE_URL : env.DATABASE_URL;
  if (!runtimeUrl) {
    throw new Error(
      opts.target === "test"
        ? "TEST_DATABASE_URL is required"
        : "DATABASE_URL is required",
    );
  }
  const { expectedDatabase } = validateRuntimeLabUrl(
    runtimeUrl,
    opts.target,
    opts.mode,
  );

  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  try {
    const dbCheck = await pool.query<{ db: string; sessionUser: string }>(
      `SELECT current_database() AS db, session_user AS "sessionUser"`,
    );
    const actualDb = dbCheck.rows[0]?.db;
    const sessionUser = dbCheck.rows[0]?.sessionUser;
    if (actualDb !== expectedDatabase || sessionUser !== "doan2_app") {
      throw new Error(
        `Database target mismatch (expected ${expectedDatabase} as doan2_app)`,
      );
    }

    const identityStore = createPostgresIdentityStore(pool);
    const now = new Date();
    const ctx = await verifySessionReadOnly(token, now, identityStore);
    if (!ctx) {
      throw new EvaluationError(
        "UNAUTHENTICATED",
        "Invalid or expired staff session",
      );
    }
    if (ctx.actor.role !== "staff") {
      throw new EvaluationError(
        "FORBIDDEN",
        "An active staff session is required",
      );
    }

    const storageRoot = env.DOCUMENT_STORAGE_ROOT?.trim();
    const services = {
      store: createPostgresEvaluationStore(pool),
      collectEnvironment: collectEnvironmentMetadata,
      vectors: getVectorIndex(env),
      storage: storageRoot ? createFileDocumentStorage(storageRoot) : undefined,
      catalogue: createCorpusCatalogueReader(),
      now: () => new Date(),
    };

    if (opts.mode === "verify") {
      const verification = await verifyFrozenCorpus(
        ctx,
        opts.corpusVersionId,
        services,
        { verifySourceFiles: opts.verifySourceFiles },
      );
      return {
        exitCode: verification.ok ? 0 : 1,
        output: verification,
      };
    }

    const rawInputText = await readFile(opts.inputPath, "utf8");
    const structure = inspectJsonStructure(rawInputText, 16);
    if (
      !structure.valid ||
      structure.hasDuplicateKeys ||
      structure.depthExceeded
    ) {
      throw new EvaluationError("INVALID_INPUT", "Invalid corpus input JSON");
    }
    const parsedInput = JSON.parse(rawInputText) as unknown;
    const frozen = await freezeCorpus(ctx, parsedInput, services, {
      requireCatalogueMatch: opts.requireCatalogueMatch,
    });

    return {
      exitCode: 0,
      output: {
        id: frozen.id,
        name: frozen.name,
        version: frozen.version,
        manifestSha256: frozen.manifestSha256,
        indexVersion: frozen.indexVersion,
        documentCount: frozen.documentCount,
        chunkCount: frozen.chunkCount,
        frozenAt: frozen.frozenAt,
      },
    };
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  try {
    const token = await readStdinText();
    const result = await runFreezeCorpusCli(process.argv.slice(2), token);
    console.log(JSON.stringify(result.output, null, 2));
    process.exitCode = result.exitCode;
  } catch (error) {
    if (error instanceof EvaluationError) {
      console.error(`${error.code}: ${error.message}`);
    } else if (error instanceof Error) {
      console.error(error.message);
    } else {
      console.error("Corpus freeze failed");
    }
    process.exitCode = 1;
  }
}
