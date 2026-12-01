import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { ChromaClient } from "chromadb";
import { migrate } from "./migrate.ts";
import { provisionLab, validateLabUrls } from "./provision-lab.ts";
import { validateOpenAiBaseUrl } from "../src/server/embedding-adapter.ts";
import { GenerationError } from "../src/server/gemini-generation-adapter.ts";

export function summarizeTokenObservation(
  countedInputTokens: number,
  billedInputTokens: number,
) {
  if (
    ![countedInputTokens, billedInputTokens].every(
      (count) => Number.isSafeInteger(count) && count >= 0,
    )
  )
    throw new RangeError("Invalid token count");
  return {
    countedInputTokens,
    billedInputTokens,
    observedInputTokenDelta: billedInputTokens - countedInputTokens,
  };
}

export function validateSmokeOwnership(
  runId: string,
  collection: string,
  accessLevel: string,
): void {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      runId,
    ) ||
    collection !== `doan2-chat-smoke-${runId}` ||
    accessLevel !== "public"
  )
    throw new Error("Unsafe smoke ownership or access");
}

export function validateChatSmoke(
  args: string[],
  env: Record<string, string | undefined>,
) {
  if (args.length !== 1 || args[0] !== "--confirm-live-openai")
    throw new Error("Requires --confirm-live-openai");
  if (!env.OPENAI_API_KEY?.trim())
    throw new Error("OPENAI_API_KEY is required");
  const baseUrl = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  if ((env.OPENAI_GENERATION_MODEL?.trim() || "gpt-6-luna") !== "gpt-6-luna")
    throw new Error("Unexpected generation model");
  if (
    (env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small") !==
    "text-embedding-3-small"
  )
    throw new Error("Unexpected embedding model");
  if (!env.TEST_MIGRATION_DATABASE_URL || !env.TEST_DATABASE_URL)
    throw new Error("Dedicated test database is required");
  validateLabUrls(
    env.TEST_MIGRATION_DATABASE_URL,
    env.TEST_DATABASE_URL,
    "doan2_identity_test",
  );
  const url = new URL(env.CHROMA_URL ?? "");
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Unsafe Chroma URL");
  return {
    adminUrl: env.TEST_MIGRATION_DATABASE_URL,
    runtimeUrl: env.TEST_DATABASE_URL,
    url,
    baseUrl,
  };
}

async function main() {
  const { adminUrl, runtimeUrl, url, baseUrl } = validateChatSmoke(
    process.argv.slice(2),
    process.env,
  );
  const [
    { createFileDocumentStorage },
    { getEmbeddingProvider },
    { extractDocument },
    { IndexingPermitPool },
    { getVectorIndex },
    knowledge,
    { getGenerationProvider },
    { GenerationPermitPool },
    chat,
  ] = await Promise.all([
    import("../src/server/private-document-storage.ts"),
    import("../src/server/embedding-provider.ts"),
    import("../src/server/document-extraction.ts"),
    import("../src/server/indexing-permits.ts"),
    import("../src/server/vector-index.ts"),
    import("../src/server/knowledge-base.ts"),
    import("../src/server/generation-provider.ts"),
    import("../src/server/generation-permits.ts"),
    import("../src/server/rag-chat.ts"),
  ]);
  const runId = randomUUID(),
    issuer = `https://chat-smoke.invalid/${runId}`,
    collection = `doan2-chat-smoke-${runId}`;
  validateSmokeOwnership(runId, collection, "public");
  const admin = new Pool({
      connectionString: adminUrl,
      connectionTimeoutMillis: 5000,
    }),
    pool = new Pool({
      connectionString: runtimeUrl,
      connectionTimeoutMillis: 5000,
    });
  const chroma = new ChromaClient({
    host: url.hostname,
    port: Number(url.port || 80),
    fetchOptions: { signal: AbortSignal.timeout(15000) },
  });
  let root: string | undefined,
    ownsCollection = false,
    ownsUser = false;
  let summary: Record<string, unknown> | undefined;
  let failedSummary: Record<string, unknown> | undefined;
  let stage = "setup";
  let generationErrorCode: string | null = null;
  let answerStatus: string | null = null;
  let embeddingRequests = 0,
    generationRequests = 0,
    tokenRequests = 0;
  let countedInputTokens: number | undefined;
  const started = Date.now();
  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
    root = await mkdtemp(join(await realpath(tmpdir()), "doan2-chat-smoke-"));
    await writeFile(join(root, ".owner"), runId, { flag: "wx" });
    await chroma.createCollection({
      name: collection,
      configuration: { hnsw: { space: "cosine" } },
      embeddingFunction: null,
    });
    ownsCollection = true;
    const vectors = getVectorIndex({
      CHROMA_URL: url.href,
      CHROMA_COLLECTION: collection,
    });
    await vectors.health();
    const baseEmbedding = getEmbeddingProvider();
    const embeddings = {
      ...baseEmbedding,
      embed(texts: readonly string[], signal?: AbortSignal) {
        if (texts.length) embeddingRequests++;
        return baseEmbedding.embed(texts, signal);
      },
    };
    const baseGenerator = getGenerationProvider();
    const generator = {
      async countTokens(...args: Parameters<typeof baseGenerator.countTokens>) {
        tokenRequests++;
        const count = await baseGenerator.countTokens(...args);
        countedInputTokens = count;
        return count;
      },
      async generate(...args: Parameters<typeof baseGenerator.generate>) {
        generationRequests++;
        try {
          return await baseGenerator.generate(...args);
        } catch (error) {
          generationErrorCode =
            error instanceof GenerationError ? error.code : "INTERNAL_ERROR";
          throw error;
        }
      },
    };
    const now = new Date();
    const user = (
      await admin.query<{ id: string }>(
        "INSERT INTO public.users (issuer,subject,display_name,role,created_at) VALUES ($1,$2,'Smoke','staff',$3) RETURNING id",
        [issuer, runId, now],
      )
    ).rows[0].id;
    ownsUser = true;
    const ctx = {
      actor: { id: user, role: "staff" as const },
      sessionBindingHash: "a".repeat(64),
      requestId: randomUUID(),
      now,
    };
    const services = {
      pool,
      storage: createFileDocumentStorage(root),
      embeddings,
      vectors,
      extract: extractDocument,
      permits: new IndexingPermitPool(),
      now: () => new Date(),
    };
    const draft = await knowledge.createDocument(
      ctx,
      {
        title: `Chat smoke ${runId}`,
        sourceUrl: "https://example.edu.vn/smoke",
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        file: {
          name: "smoke.txt",
          mediaType: "text/plain",
          bytes: new TextEncoder().encode(
            "Lịch học giả lập bắt đầu lúc tám giờ sáng.",
          ),
        },
      },
      services,
    );
    stage = "indexing";
    const indexed = await knowledge.indexDocumentVersion(
      ctx,
      draft.versionId,
      services,
    );
    const published = await knowledge.publishDocumentVersion(
      ctx,
      draft.versionId,
      indexed.revision,
      services,
    );
    const conversation = await chat.createConversation(ctx, {}, { pool });
    stage = "generation";
    const answer = await chat.answerQuestion(
      ctx,
      conversation.id,
      { content: "Theo lịch học giả lập, giờ học bắt đầu lúc nào?" },
      {
        pool,
        generator,
        retrieve: (context, query, at, _provided, policy) =>
          knowledge.retrieveSources(context, query, at, services, policy),
        permits: new GenerationPermitPool(),
        now: () => new Date(),
      },
    );
    answerStatus = answer.status;
    if (
      answer.status !== "answered" ||
      !answer.citations.some((c) => c.documentVersionId === published.versionId)
    )
      throw new Error("Live answer lacks expected citation");
    stage = "source_and_revocation";
    await knowledge.readSource(ctx, published.versionId, undefined, services);
    await knowledge.revokeDocumentVersion(
      ctx,
      published.versionId,
      published.revision,
      services,
    );
    const after = await chat.getConversation(
      { ...ctx, now: new Date() },
      conversation.id,
      { pool },
    );
    if (!after.messages.find((m) => m.id === answer.id)?.redacted)
      throw new Error("Redaction failed");
    const usage = (
      await admin.query<{
        input_tokens: number;
        output_tokens: number;
        latency_ms: number;
      }>(
        "SELECT input_tokens,output_tokens,latency_ms FROM public.chat_messages WHERE id=$1",
        [answer.id],
      )
    ).rows[0];
    if (countedInputTokens === undefined)
      throw new Error("Missing token count");
    const tokenObservation = summarizeTokenObservation(
      countedInputTokens,
      usage.input_tokens,
    );
    summary = {
      date: new Date().toISOString(),
      runId,
      collection,
      provider: "openai",
      baseUrl,
      model: "gpt-6-luna",
      embeddingModel: "text-embedding-3-small",
      api: "v1/chat/completions",
      store: false,
      embeddingRequests,
      tokenRequests,
      generationRequests,
      usage,
      tokenObservation,
      elapsedMs: Date.now() - started,
      checks: { answer: true, citation: true, source: true, redaction: true },
      costAndQuota: "not observed; inspect provider dashboard",
    };
  } catch (error) {
    failedSummary = {
      date: new Date().toISOString(),
      runId,
      collection,
      outcome: "failed",
      stage,
      answerStatus,
      generationErrorCode,
      embeddingRequests,
      tokenRequests,
      generationRequests,
      elapsedMs: Date.now() - started,
      costAndQuota: "not observed; inspect provider dashboard",
    };
    throw error;
  } finally {
    const errors: unknown[] = [];
    const cleanup = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        errors.push(e);
      }
    };
    if (ownsUser)
      await cleanup(async () => {
        for (const sql of [
          "DELETE FROM public.chat_citations WHERE message_id IN (SELECT m.id FROM public.chat_messages m JOIN public.chat_conversations c ON c.id=m.conversation_id JOIN public.users u ON u.id=c.owner_id WHERE u.issuer=$1)",
          "DELETE FROM public.chat_messages WHERE conversation_id IN (SELECT c.id FROM public.chat_conversations c JOIN public.users u ON u.id=c.owner_id WHERE u.issuer=$1)",
          "DELETE FROM public.chat_turns WHERE conversation_id IN (SELECT c.id FROM public.chat_conversations c JOIN public.users u ON u.id=c.owner_id WHERE u.issuer=$1)",
          "DELETE FROM public.chat_conversations WHERE owner_id IN (SELECT id FROM public.users WHERE issuer=$1)",
          "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
          "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
          "DELETE FROM public.users WHERE issuer=$1",
        ])
          await admin.query(sql, [issuer]);
      });
    if (ownsCollection)
      await cleanup(() => chroma.deleteCollection({ name: collection }));
    if (root)
      await cleanup(async () => {
        const path = await realpath(root!);
        if (
          dirname(path).toLowerCase() !==
            (await realpath(tmpdir())).toLowerCase() ||
          !/^doan2-chat-smoke-[a-z0-9]+$/i.test(basename(path)) ||
          (await readFile(join(path, ".owner"), "utf8")) !== runId
        )
          throw new Error("Unsafe cleanup target");
        await rm(path, { recursive: true, force: true });
      });
    await cleanup(() => pool.end());
    await cleanup(() => admin.end());
    if (errors.length) throw new Error("Smoke cleanup incomplete");
    if (failedSummary)
      console.log(JSON.stringify({ ...failedSummary, cleanup: true }));
  }
  console.log(JSON.stringify({ ...summary, cleanup: true }));
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().catch((error: unknown) => {
    const message =
      error instanceof Error &&
      ["Requires --confirm-live-openai", "OPENAI_API_KEY is required"].includes(
        error.message,
      )
        ? error.message
        : "Chat smoke failed; check lab dependencies and cleanup.";
    console.error(message);
    process.exitCode = 1;
  });
