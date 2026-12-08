import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { ChromaClient, ChromaNotFoundError } from "chromadb";
import { Pool } from "pg";
import { migrate } from "./migrate.ts";
import { provisionLab, validateLabUrls } from "./provision-lab.ts";
import { createFileDocumentStorage } from "../src/modules/knowledge/infrastructure/file-storage.ts";
import {
  getEmbeddingProvider,
  validateOpenAiBaseUrl,
} from "../src/modules/knowledge/infrastructure/openai-embeddings.ts";
import { extractDocument } from "../src/modules/knowledge/infrastructure/document-extraction.ts";
import { IndexingPermitPool } from "../src/modules/knowledge/infrastructure/permits.ts";
import { getVectorIndex } from "../src/modules/knowledge/infrastructure/chroma-vector-index.ts";
import { KnowledgeError } from "../src/modules/knowledge/public.ts";
import {
  createDocument,
  indexDocumentVersion,
  publishDocumentVersion,
  readSource,
  retrieveSources,
  revokeDocumentVersion,
  type KnowledgeServices,
} from "../src/server/composition/knowledge.ts";
import type { RequestContext } from "../src/contracts/identity.ts";

const run = promisify(execFile);

async function inspectChromaImage(): Promise<string> {
  const { stdout: container } = await run(
    "docker",
    ["compose", "ps", "-q", "chroma"],
    { timeout: 5000 },
  );
  const containerId = container.trim();
  if (!/^[a-f0-9]{12,64}$/.test(containerId))
    throw new Error("Chroma container not found");
  const { stdout } = await run(
    "docker",
    ["inspect", "--format", "{{.Config.Image}}", containerId],
    { timeout: 5000 },
  );
  return stdout.trim();
}

export async function runKnowledgeSmoke(
  args: readonly string[],
  readChromaImage = inspectChromaImage,
): Promise<void> {
  if (
    args[0] !== "--confirm-live-openai" ||
    !(
      args.length === 1 ||
      (args.length === 2 && args[1] === "--fail-after-index")
    )
  )
    throw new Error("Requires --confirm-live-openai");
  if (!process.env.OPENAI_API_KEY?.trim())
    throw new Error("OPENAI_API_KEY is required");
  const baseUrl = validateOpenAiBaseUrl(process.env.OPENAI_BASE_URL);
  const startedAt = new Date();
  let requestCount = 0;
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl || !runtimeUrl)
    throw new Error("Dedicated test database is required");
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const runId = randomUUID();
  const collection = `doan2-smoke-${runId}`;
  const issuer = `https://knowledge-smoke.invalid/${runId}`;
  const vectors = getVectorIndex({
    CHROMA_URL: process.env.CHROMA_URL,
    CHROMA_COLLECTION: collection,
  });
  const provider = getEmbeddingProvider();
  const embeddings = {
    ...provider,
    embed(texts: readonly string[], signal?: AbortSignal) {
      if (texts.length) requestCount++;
      return provider.embed(texts, signal);
    },
  };
  if (
    embeddings.modelId !== "text-embedding-3-small" ||
    embeddings.dimensions !== 1024
  )
    throw new Error("Unexpected embedding model");
  const packageJson = JSON.parse(
    await readFile(
      new URL("../node_modules/chromadb/package.json", import.meta.url),
      "utf8",
    ),
  ) as { version: string };
  if (packageJson.version !== "3.4.3")
    throw new Error("Unexpected Chroma client");
  const image = await readChromaImage();
  if (image !== "chromadb/chroma:1.5.3")
    throw new Error("Unexpected Chroma image");
  const health = await vectors.health();
  if (health.serverVersion !== "1.0.0")
    throw new Error("Incompatible Chroma API");
  const preflight = await embeddings.embed(["Kiểm tra embedding cục bộ"]);
  if (
    preflight.length !== 1 ||
    preflight[0].length !== 1024 ||
    preflight[0].some((value) => !Number.isFinite(value))
  )
    throw new Error("Invalid embedding response");
  const url = new URL(process.env.CHROMA_URL!);
  const chroma = () =>
    new ChromaClient({
      host: url.hostname,
      port: Number(url.port || 80),
      fetchOptions: { signal: AbortSignal.timeout(15_000) },
    });
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  let root: string | undefined;
  let ownsCollection = false;
  let ownsUser = false;
  let summary: Record<string, unknown> | undefined;
  let failureInjected = false;
  const started = Date.now();
  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
    root = await mkdtemp(join(await realpath(tmpdir()), "doan2-smoke-"));
    await writeFile(join(root, ".doan2-smoke-owner"), runId, { flag: "wx" });
    await chroma().createCollection({
      name: collection,
      configuration: { hnsw: { space: "cosine" } },
      embeddingFunction: null,
    });
    ownsCollection = true;
    const now = new Date();
    const user = await admin.query<{ id: string }>(
      "INSERT INTO public.users (issuer,subject,display_name,role,created_at) VALUES ($1,$2,$3,'staff',$4) RETURNING id",
      [issuer, runId, `Smoke ${runId}`, now],
    );
    ownsUser = true;
    const ctx: RequestContext = {
      actor: { id: user.rows[0].id, role: "staff" },
      sessionBindingHash: "a".repeat(64),
      requestId: randomUUID(),
      now,
    };
    const services: KnowledgeServices = {
      pool,
      storage: createFileDocumentStorage(root),
      embeddings,
      vectors,
      extract: extractDocument,
      permits: new IndexingPermitPool(),
      now: () => new Date(),
    };
    const bytes = new TextEncoder().encode(
      "Quy định học vụ kiểm thử cục bộ về thời khóa biểu.",
    );
    const draft = await createDocument(
      ctx,
      {
        title: `Smoke ${runId}`,
        sourceUrl: "https://example.edu.vn/smoke",
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        file: { name: "smoke.txt", mediaType: "text/plain", bytes },
      },
      services,
    );
    const indexed = await indexDocumentVersion(ctx, draft.versionId, services);
    if (args[1] === "--fail-after-index") {
      failureInjected = true;
      throw new Error("Controlled failure after indexing");
    }
    const published = await publishDocumentVersion(
      ctx,
      draft.versionId,
      indexed.revision,
      services,
    );
    const results = await retrieveSources(
      ctx,
      "Quy định thời khóa biểu",
      new Date(),
      services,
    );
    if (!results.some((item) => item.documentVersionId === published.versionId))
      throw new Error("Retrieval did not return the published document");
    const source = await readSource(
      ctx,
      published.versionId,
      undefined,
      services,
    );
    if (!Buffer.from(source.bytes).equals(Buffer.from(bytes)))
      throw new Error("Source mismatch");
    const count = Number(
      (
        await pool.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM public.chunks WHERE document_version_id=$1",
          [draft.versionId],
        )
      ).rows[0].count,
    );
    await revokeDocumentVersion(
      ctx,
      published.versionId,
      published.revision,
      services,
    );
    if (
      (
        await retrieveSources(
          ctx,
          "Quy định thời khóa biểu",
          new Date(),
          services,
        )
      ).some((item) => item.documentVersionId === draft.versionId)
    )
      throw new Error("Revoked document remained retrievable");
    try {
      await readSource(ctx, draft.versionId, undefined, services);
      throw new Error("Revoked source remained readable");
    } catch (error) {
      if (!(error instanceof KnowledgeError) || error.code !== "NOT_FOUND")
        throw error;
    }
    summary = {
      date: new Date().toISOString(),
      runId,
      collection,
      chromaClientVersion: packageJson.version,
      chromaImage: image,
      chromaApiVersion: health.serverVersion,
      provider: "openai",
      baseUrl,
      model: embeddings.modelId,
      dimensions: embeddings.dimensions,
      chunkCount: count,
      checks: { publish: true, retrieve: true, source: true, revoke: true },
      elapsedMs: Date.now() - started,
      startedAt: startedAt.toISOString(),
      requestCount,
      costAndQuota: "not observed; inspect provider dashboard",
    };
  } finally {
    const cleanupErrors: unknown[] = [];
    async function cleanup(work: () => Promise<unknown>) {
      try {
        await work();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (ownsUser)
      await cleanup(async () => {
        await admin.query(
          "DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1))",
          [issuer],
        );
        await admin.query(
          "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
          [issuer],
        );
        await admin.query(
          "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
          [issuer],
        );
        await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
      });
    if (ownsCollection)
      await cleanup(() => chroma().deleteCollection({ name: collection }));
    if (root)
      await cleanup(async () => {
        const path = await realpath(root!);
        if (
          dirname(path).toLowerCase() !==
            (await realpath(tmpdir())).toLowerCase() ||
          !/^doan2-smoke-[a-z0-9]+$/i.test(basename(path)) ||
          (await readFile(join(path, ".doan2-smoke-owner"), "utf8")) !== runId
        )
          throw new Error("Unsafe cleanup target");
        await rm(path, { recursive: true, force: true });
      });
    // Independently verify absence after deletion, rather than infer cleanup from DELETE success.
    if (ownsUser)
      await cleanup(async () => {
        const remaining = await admin.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM public.users WHERE issuer=$1",
          [issuer],
        );
        if (remaining.rows[0].count !== 0)
          throw new Error("Smoke user remains");
      });
    if (ownsCollection)
      await cleanup(async () => {
        try {
          await chroma().getCollection({
            name: collection,
          });
        } catch (error) {
          if (error instanceof ChromaNotFoundError) return;
          throw error;
        }
        throw new Error("Smoke collection remains");
      });
    if (root)
      await cleanup(async () => {
        try {
          await access(root!);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
        throw new Error("Smoke storage remains");
      });
    await cleanup(() => pool.end());
    await cleanup(() => admin.end());
    if (cleanupErrors.length) throw new Error("Smoke cleanup incomplete");
    if (failureInjected)
      console.log(
        JSON.stringify({
          date: new Date().toISOString(),
          runId,
          collection,
          temporaryDirectory: basename(root!),
          outcome: "controlled_failure_after_index",
          provider: "openai",
          model: embeddings.modelId,
          dimensions: embeddings.dimensions,
          requestCount,
          elapsedMs: Date.now() - started,
          cleanup: true,
        }),
      );
  }
  console.log(JSON.stringify({ ...summary, cleanup: true }));
}

if (import.meta.main) {
  runKnowledgeSmoke(process.argv.slice(2)).catch((error: unknown) => {
    console.error(
      error instanceof Error &&
        [
          "Requires --confirm-live-openai",
          "OPENAI_API_KEY is required",
        ].includes(error.message)
        ? error.message
        : "Knowledge smoke failed; check local lab dependencies and cleanup.",
    );
    process.exitCode = 1;
  });
}
