import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { ChromaClient } from "chromadb";
import { migrate } from "./migrate.ts";
import { provisionLab, validateLabUrls } from "./provision-lab.ts";
import { validateOpenAiBaseUrl } from "../src/contracts/ai.ts";
import {
  CHAT_MAX_INPUT_TOKENS,
  CHAT_MAX_OUTPUT_TOKENS,
} from "../src/contracts/chat.ts";
import {
  GenerationError,
  type RagGenerationInput,
  type RagGenerationProvider,
} from "../src/modules/chat/public.ts";
import type { RagChatServices } from "../src/server/composition/chat.ts";

const CHAT_PILOT_P95_TARGET_MS = 30_000;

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

type PilotSample = ReturnType<typeof summarizeTokenObservation> & {
  elapsedMs: number;
  outputTokens: number;
};

export function summarizeChatPilot(
  samples: readonly Omit<PilotSample, "outputTokens">[],
) {
  const sorted = samples
    .map((sample) => sample.elapsedMs)
    .sort((a, b) => a - b);
  return {
    sampleCount: samples.length,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null,
    estimatedInputUnderCount: samples.filter(
      (sample) => sample.observedInputTokenDelta > 0,
    ).length,
    maxUnderestimate: Math.max(
      0,
      ...samples.map((sample) => sample.observedInputTokenDelta),
    ),
    budgetOverruns: samples.filter(
      (sample) => sample.billedInputTokens > CHAT_MAX_INPUT_TOKENS,
    ).length,
  };
}

async function calibrateNearBudget(
  generator: RagGenerationProvider,
  documentVersionId: string,
) {
  const source = {
    chunkId: randomUUID(),
    documentVersionId,
    documentTitle: "Lịch học mô phỏng",
    accessLevel: "public" as const,
    text: "Lịch học giả lập bắt đầu lúc tám giờ sáng.",
    page: null,
    score: 1,
  };
  const samples = [
    {
      label: "vietnamese",
      text: "Học sinh xem giờ học trong lịch tuần của lớp. ",
    },
    {
      label: "mixed",
      text: "Lịch học: lớp 10A / Room B12 / 08:00–09:30; Week 04. ",
    },
    { label: "structured", text: "A9 Z1 P7 803 19 420 7.25 48 97 16 52 " },
  ];
  return Promise.all(
    samples.map(async ({ label, text }) => {
      const input: RagGenerationInput = {
        question: "Dựa trên nguồn, mấy giờ buổi học giả lập bắt đầu?",
        sources: [source],
        history: [],
        maxOutputTokens: CHAT_MAX_OUTPUT_TOKENS,
      };
      let repetitions = Math.floor(22400 / Buffer.byteLength(text) / 8);
      let estimate: number;
      do {
        input.history = Array.from({ length: 8 }, (_, i) => ({
          role: i % 2 === 0 ? "user" : "assistant",
          content: text.repeat(repetitions),
        }));
        estimate = await generator.countTokens(input);
        repetitions--;
      } while (estimate > CHAT_MAX_INPUT_TOKENS);
      try {
        const result = await generator.generate(input);
        return {
          label,
          status: result.status,
          ...summarizeTokenObservation(estimate, result.inputTokens),
          outputTokens: result.outputTokens,
        };
      } catch (error) {
        return {
          label,
          estimatedInputTokens: estimate,
          error:
            error instanceof GenerationError ? error.code : "INTERNAL_ERROR",
        };
      }
    }),
  );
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
  const pilot = args.length === 2 && args[1] === "--pilot";
  if (args[0] !== "--confirm-live-openai" || (args.length !== 1 && !pilot))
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
    pilot,
  };
}

async function main() {
  const { adminUrl, runtimeUrl, url, baseUrl, pilot } = validateChatSmoke(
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
    import("../src/modules/knowledge/infrastructure/file-storage.ts"),
    import("../src/modules/knowledge/infrastructure/openai-embeddings.ts"),
    import("../src/modules/knowledge/infrastructure/document-extraction.ts"),
    import("../src/modules/knowledge/infrastructure/permits.ts"),
    import("../src/modules/knowledge/infrastructure/chroma-vector-index.ts"),
    import("../src/server/composition/knowledge.ts"),
    import("../src/modules/chat/infrastructure/openai-generation.ts"),
    import("../src/server/generation-permits.ts"),
    import("../src/server/composition/chat.ts"),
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
  const chromaClient = () =>
    new ChromaClient({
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
    await chromaClient().createCollection({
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
    const chatServices: RagChatServices = {
      pool,
      generator,
      retrieve: (context, query, at, _provided, policy) =>
        knowledge.retrieveSources(context, query, at, services, policy),
      permits: new GenerationPermitPool(),
      now: () => new Date(),
    };
    stage = "generation";
    const answer = await chat.answerQuestion(
      ctx,
      conversation.id,
      { content: "Theo lịch học giả lập, giờ học bắt đầu lúc nào?" },
      chatServices,
    );
    answerStatus = answer.status;
    const mainCount = countedInputTokens;
    const readUsage = async (messageId: string) =>
      (
        await admin.query<{
          input_tokens: number | null;
          output_tokens: number | null;
          latency_ms: number;
          error_code: string | null;
        }>(
          "SELECT input_tokens,output_tokens,latency_ms,error_code FROM public.chat_messages WHERE id=$1",
          [messageId],
        )
      ).rows[0];
    const usage = await readUsage(answer.id);
    const primaryAccepted =
      answer.status === "answered" &&
      answer.citations.some((c) => c.documentVersionId === published.versionId);
    if (
      !primaryAccepted &&
      !(pilot && usage.error_code === "GENERATION_BUDGET_EXCEEDED")
    )
      throw new Error("Live answer lacks expected citation");
    let pilotReport;
    let tokenCalibration;
    if (pilot) {
      stage = "pilot";
      const students = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.users (issuer,subject,display_name,role,created_at)
           SELECT $1, 'pilot-' || n, 'Pilot student', 'student', $2
           FROM generate_series(1, 3) AS n RETURNING id`,
          [issuer, now],
        )
      ).rows;
      const questions = [
        "Theo lịch học giả lập, giờ học bắt đầu lúc nào?",
        "Hãy cho biết giờ bắt đầu buổi học theo tài liệu và trích dẫn nguồn.",
        "Giờ học giả lập có phải 08:00 không? Hãy đối chiếu với nguồn.",
        "Vui lòng trả lời bằng một câu ngắn: mấy giờ bắt đầu học theo lịch giả lập?",
        "What time do classes start in the simulated timetable? Cite the source.",
        `${"Đây là câu hỏi mô phỏng dành cho học sinh trong môi trường thử nghiệm. ".repeat(12)} Theo lịch giả lập, khi nào buổi học bắt đầu?`,
        `${"Bản ghi mô phỏng: A1, B2, C3; số thứ tự 1234567890. ".repeat(45)} Chỉ dựa trên nguồn, cho biết giờ bắt đầu buổi học.`,
      ];
      const samples: PilotSample[] = [];
      let failures = 0;
      let rejectedForBudget = 0;
      for (const question of questions) {
        const round = await Promise.allSettled(
          students.map(async ({ id }) => {
            const student = {
              ...ctx,
              actor: { id, role: "student" as const },
              requestId: randomUUID(),
              now: new Date(),
            };
            const thread = await chat.createConversation(student, {}, { pool });
            let estimate: number | undefined;
            const before = performance.now();
            const response = await chat.answerQuestion(
              student,
              thread.id,
              { content: question },
              {
                ...chatServices,
                generator: {
                  ...generator,
                  async countTokens(...args) {
                    estimate = await generator.countTokens(...args);
                    return estimate;
                  },
                },
              },
            );
            const elapsedMs = Math.round(performance.now() - before);
            const usage = await readUsage(response.id);
            const answerAccepted =
              response.status === "answered" &&
              response.citations.some(
                (c) => c.documentVersionId === published.versionId,
              );
            if (
              estimate === undefined ||
              usage.input_tokens === null ||
              usage.output_tokens === null ||
              (!answerAccepted &&
                usage.error_code !== "GENERATION_BUDGET_EXCEEDED")
            )
              throw new Error("Pilot answer lacks expected citation or usage");
            return {
              ...summarizeTokenObservation(estimate, usage.input_tokens),
              outputTokens: usage.output_tokens,
              elapsedMs,
              answerAccepted,
            };
          }),
        );
        for (const result of round) {
          if (result.status === "fulfilled") {
            samples.push(result.value);
            if (!result.value.answerAccepted) rejectedForBudget++;
          } else failures++;
        }
      }
      const stats = summarizeChatPilot(samples);
      pilotReport = {
        ...stats,
        targetP95Ms: CHAT_PILOT_P95_TARGET_MS,
        attempted: questions.length * students.length,
        concurrentStudents: students.length,
        failures,
        rejectedForBudget,
        meetsLatencyTarget:
          failures === 0 &&
          rejectedForBudget === 0 &&
          stats.p95Ms !== null &&
          stats.p95Ms <= CHAT_PILOT_P95_TARGET_MS,
        samples,
      };
      tokenCalibration = await calibrateNearBudget(
        generator,
        published.versionId,
      );
    }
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
    if (
      primaryAccepted &&
      !after.messages.find((m) => m.id === answer.id)?.redacted
    )
      throw new Error("Redaction failed");
    if (mainCount === undefined || usage.input_tokens === null)
      throw new Error("Missing token count");
    const tokenObservation = summarizeTokenObservation(
      mainCount,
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
      ...(pilotReport && { pilot: pilotReport }),
      ...(tokenCalibration && { tokenCalibration }),
      elapsedMs: Date.now() - started,
      checks: {
        answer: primaryAccepted,
        citation: primaryAccepted,
        source: true,
        redaction: primaryAccepted,
      },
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
      await cleanup(() =>
        chromaClient().deleteCollection({ name: collection }),
      );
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
    if (errors.length) {
      console.log(
        JSON.stringify({ ...(failedSummary ?? summary), cleanup: false }),
      );
      throw new Error("Smoke cleanup incomplete");
    }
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
