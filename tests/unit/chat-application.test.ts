import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import {
  answerQuestion,
  CHAT_MAX_INPUT_TOKENS,
  CHAT_MAX_OUTPUT_TOKENS,
  ChatError,
  createConversation,
  getConversation,
  getSafeHistory,
  type ChatCompletedPair,
  type ChatConversationSnapshot,
  type ChatGenerationDiagnosticEvent,
  type ChatModuleServices,
  type ChatStore,
  type StoredChatCitationRow,
  type StoredChatMessageRow,
  type StoredConversationRow,
} from "../../src/modules/chat/public.ts";
import { createOpenAiGenerationAdapter } from "../../src/modules/chat/infrastructure/openai-generation.ts";
import { parseCreateTestSuiteVersionInput } from "../../src/contracts/test-suites.ts";
import {
  readSource,
  type KnowledgeVersionRecord,
} from "../../src/modules/knowledge/public.ts";
import { extractDocument } from "../../src/modules/knowledge/infrastructure/document-extraction.ts";

const USER_1 = "11111111-1111-4111-8111-111111111111";
const CONV_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHUNK_1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const DOC_VER_1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function makeCtx(now = new Date("2026-11-16T08:00:00.000Z")): RequestContext {
  return {
    actor: { id: USER_1, role: "student" },
    sessionBindingHash: "b".repeat(64),
    requestId: "req-chat",
    now,
  };
}

function createFakeChatStore(source?: RetrievedChunk) {
  const conversations = new Map<
    string,
    StoredConversationRow & { ownerId: string }
  >();
  const messages = new Map<string, StoredChatMessageRow[]>();
  const citations = new Map<string, StoredChatCitationRow[]>();
  const pairs = new Map<string, ChatCompletedPair[]>();
  let seq = 0;

  const snapshot = (
    ownerId: string,
    conversationId: string,
  ): ChatConversationSnapshot | null => {
    const conv = conversations.get(conversationId);
    if (!conv || conv.ownerId !== ownerId) return null;
    return {
      conversation: conv,
      messages: [...(messages.get(conversationId) ?? [])],
      citations: [...(citations.get(conversationId) ?? [])],
    };
  };

  const store: ChatStore = {
    async createConversation({ ownerId, title, now }) {
      const row = {
        id: CONV_1,
        ownerId,
        title,
        createdAt: now,
        updatedAt: now,
      };
      conversations.set(CONV_1, row);
      messages.set(CONV_1, []);
      citations.set(CONV_1, []);
      pairs.set(CONV_1, []);
      return row;
    },
    async listConversations({ ownerId }) {
      return [...conversations.values()]
        .filter((c) => c.ownerId === ownerId)
        .map((c) => ({ ...c, cursorTime: c.updatedAt.toISOString() }));
    },
    async getConversationSnapshot(ownerId, conversationId) {
      return snapshot(ownerId, conversationId);
    },
    async listCompletedTurnPairs(ownerId, conversationId) {
      const conv = conversations.get(conversationId);
      if (!conv || conv.ownerId !== ownerId) return [];
      return [...(pairs.get(conversationId) ?? [])];
    },
    async withTurnLock(conversationId, work) {
      return work({
        async beginTurn({ ownerId, conversationId: convId, question, now }) {
          const conv = conversations.get(convId);
          if (!conv || conv.ownerId !== ownerId)
            throw new ChatError("NOT_FOUND");
          const turnId = `turn-${++seq}`;
          const userMsgId = `msg-u-${seq}`;
          messages.get(convId)!.push({
            id: userMsgId,
            role: "user",
            status: null,
            content: question,
            createdAt: now,
          });
          return turnId;
        },
        async getConversationSnapshot(ownerId, convId) {
          return snapshot(ownerId, convId);
        },
        async listCompletedTurnPairs(ownerId, convId) {
          const conv = conversations.get(convId);
          if (!conv || conv.ownerId !== ownerId) return [];
          return [...(pairs.get(convId) ?? [])];
        },
        async finalizeTurn(input) {
          const list = messages.get(input.conversationId)!;
          const userMsg = list.at(-1)!;
          const msgId = `msg-a-${seq}`;
          list.push({
            id: msgId,
            role: "assistant",
            status: input.status,
            content: input.content,
            createdAt: input.finishedAt,
          });
          for (const chunkId of input.citationChunkIds) {
            if (source) assert.equal(chunkId, source.chunkId);
            citations.get(input.conversationId)!.push({
              messageId: msgId,
              chunkId,
              documentVersionId: source?.documentVersionId ?? DOC_VER_1,
              documentTitle: source?.documentTitle ?? "Thông tư 22",
              page: source ? source.page : 3,
              readable: true,
            });
          }
          if (
            input.status === "answered" ||
            input.status === "needs_clarification" ||
            input.status === "insufficient_evidence"
          ) {
            pairs.get(input.conversationId)!.unshift({
              userId: userMsg.id,
              assistantId: msgId,
            });
          }
          return msgId;
        },
      });
    },
  };

  return { store, citations };
}

test("DEV-CAND-CHAT-001 opens the cited PDF page after answering from the fixture", async () => {
  const suitePath = "eval/datasets/development-valid-candidate.json";
  const corpusPath = "data/corpus/manifest.json";
  const digest = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex");
  const [manifestBytes, suiteBytes, corpusBytes] = await Promise.all([
    readFile("eval/datasets/t13-valid-candidate-manifest.json"),
    readFile(suitePath),
    readFile(corpusPath),
  ]);
  assert.equal(
    digest(manifestBytes),
    "3f4a21cb03a2a60016c23a2afa4016813e7e4d3425eb2ad20ca2a5286a0f0613",
  );
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
    artifacts: { path: string; sha256: string }[];
  };
  for (const [path, bytes] of [
    [suitePath, suiteBytes],
    [corpusPath, corpusBytes],
  ] as const) {
    assert.equal(
      digest(bytes),
      manifest.artifacts.find((item) => item.path === path)?.sha256,
    );
  }
  const suite = parseCreateTestSuiteVersionInput(
    JSON.parse(suiteBytes.toString("utf8")),
  );
  const candidate = suite.cases.find(
    ({ caseKey }) => caseKey === "DEV-CAND-CHAT-001",
  );
  assert.ok(candidate?.kind === "valid_business" && candidate.flow === "chat");
  assert.equal(candidate.principal.role, "student");
  assert.equal(candidate.principal.accountRef, "lab-student-01");
  assert.equal(
    candidate.fixture.ownerAccountRef,
    candidate.principal.accountRef,
  );
  assert.deepEqual(candidate.fixture.corpusSourceIds, ["THPT-NTMK-16"]);
  assert.equal(candidate.payload.turns.length, 1);
  const question = candidate.payload.turns[0].content;

  const corpus = JSON.parse(corpusBytes.toString("utf8")) as {
    items: {
      id: string;
      title: string;
      localPath: string;
      sha256: string;
      accessLevel: string;
      officialUrl: string;
    }[];
  };
  const fixture = corpus.items.find(({ id }) => id === "THPT-NTMK-16");
  const path = "data/corpus/originals/THPT-NTMK-16.pdf";
  assert.ok(fixture);
  assert.equal(fixture.localPath, path);
  assert.equal(fixture.accessLevel, "public");
  const pdf = await readFile(path);
  assert.equal(digest(pdf), fixture.sha256);
  const { chunks, pageCount } = await extractDocument({
    bytes: pdf,
    mediaType: "application/pdf",
  });
  const chunk = chunks.find(
    ({ page, text }) =>
      page === 1 &&
      text.includes("Đối với nữ sinh:") &&
      text.includes("áo dài trắng"),
  );
  assert.ok(chunk);
  const source: RetrievedChunk = {
    chunkId: CHUNK_1,
    documentVersionId: DOC_VER_1,
    documentTitle: fixture.title,
    accessLevel: "public",
    text: chunk.text,
    page: chunk.page,
    score: 1,
  };

  const ctx = makeCtx(new Date(candidate.fixture.referenceAt));
  const { store } = createFakeChatStore(source);
  const conversation = await createConversation(ctx, {}, store);
  const answer = await answerQuestion(
    ctx,
    conversation.id,
    { content: question },
    {
      store,
      async retrieve(actor, query, referenceAt, policy) {
        assert.deepEqual(actor, ctx);
        assert.equal(query, question);
        assert.deepEqual(referenceAt, ctx.now);
        assert.equal(policy?.externalPublicOnly, true);
        return [source];
      },
      generator: {
        async countTokens() {
          return 100;
        },
        async generate({ sources }) {
          const [evidence] = sources;
          // Extract the sentence from the actual input chunk. The oracle is used below.
          const sentence = evidence?.text.match(
            /Vào [^:]+: mặc trang phục là bộ áo dài trắng[^.]*\./u,
          )?.[0];
          assert.ok(sentence);
          return {
            status: "answered",
            content: sentence,
            citationChunkIds: [evidence.chunkId],
            inputTokens: 100,
            outputTokens: 30,
            modelId: "t13-offline-extractive-fixture",
          };
        },
      },
      permits: { acquire: () => () => {} },
      now: () => ctx.now,
    },
  );

  const { expected } = candidate;
  assert.equal(answer.status, expected.answerStatus);
  assert.equal(answer.redacted, false);
  assert.equal(answer.citations.length > 0, expected.citationRequired);
  const normalizeFact = (text: string) =>
    text.normalize("NFC").toLowerCase().replace(/\.$/u, "");
  assert.ok(expected.requiredFacts.length);
  for (const fact of expected.requiredFacts) {
    assert.ok(
      normalizeFact(answer.content).includes(normalizeFact(fact)),
      fact,
    );
  }
  assert.equal(answer.citations.length, 1);
  const [citation] = answer.citations;
  assert.equal(citation.chunkId, source.chunkId);
  assert.equal(citation.documentVersionId, source.documentVersionId);
  assert.equal(citation.page, 1);
  assert.deepEqual([fixture.id], expected.requiredSourceIds);
  assert.ok(!expected.forbiddenSourceIds.includes(fixture.id));

  const version: KnowledgeVersionRecord = {
    documentId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    versionId: source.documentVersionId,
    title: fixture.title,
    version: 1,
    status: "published",
    accessLevel: "public",
    effectiveFrom: null,
    effectiveTo: null,
    sourceUrl: fixture.officialUrl,
    originalFilename: "THPT-NTMK-16.pdf",
    mediaType: "application/pdf",
    byteLength: pdf.byteLength,
    sha256: fixture.sha256,
    storageKey: fixture.id,
    revision: 1,
    pageCount,
    failureCode: null,
    indexedAt: ctx.now,
    publishedAt: ctx.now,
    revokedAt: null,
    createdAt: ctx.now,
  };
  const unsupported = async (): Promise<never> => {
    throw new Error("Read-only fixture");
  };
  const opened = await readSource(
    ctx,
    citation.documentVersionId,
    citation.page,
    {
      store: {
        async findVersionById(id) {
          return id === version.versionId ? version : undefined;
        },
        createDocument: unsupported,
        createDocumentVersion: unsupported,
        transitionVersion: unsupported,
        listDocumentVersions: unsupported,
        readPublishedChunks: unsupported,
        withIndexingSession: unsupported,
        markVersionFailedWithoutLock: unsupported,
      },
      storage: {
        async read(key) {
          assert.equal(key, version.storageKey);
          return pdf;
        },
        write: unsupported,
        remove: unsupported,
      },
    },
  );
  assert.equal(opened.title, citation.documentTitle);
  assert.equal(opened.mediaType, "application/pdf");
  assert.equal(opened.pageCount, 6);
  assert.equal(digest(opened.bytes), fixture.sha256);
});

test("chat application redacts answers when source is revoked and excludes redacted turns from safe history", async () => {
  const { store, citations } = createFakeChatStore();
  const ctx = makeCtx();
  await createConversation(ctx, { title: "Hỏi quy chế" }, store);

  const source: RetrievedChunk = {
    chunkId: CHUNK_1,
    documentVersionId: DOC_VER_1,
    documentTitle: "Thông tư 22",
    accessLevel: "public",
    text: "Điều 12",
    page: 3,
    score: 0.9,
  };
  const services: ChatModuleServices = {
    store,
    generator: {
      async countTokens() {
        return 200;
      },
      async generate() {
        return {
          status: "answered",
          content: "Theo Điều 12, học sinh đạt điều kiện nền.",
          citationChunkIds: [CHUNK_1],
          inputTokens: 200,
          outputTokens: 30,
          modelId: "gpt-6-luna",
        };
      },
    },
    retrieve: async () => [source],
    permits: { acquire: () => () => {} },
    now: () => new Date("2026-11-16T08:01:00.000Z"),
  };

  const answered = await answerQuestion(
    ctx,
    CONV_1,
    { content: "Điều kiện lên lớp?" },
    services,
  );
  assert.equal(answered.status, "answered");
  assert.equal(answered.redacted, false);
  assert.equal((await getSafeHistory(ctx, CONV_1, store)).length, 2);

  // Revoke source -> conversation redacts answer & excludes turn from safe history
  citations.get(CONV_1)![0].readable = false;
  const conv = await getConversation(ctx, CONV_1, store);
  assert.equal(conv.messages[1]?.redacted, true);
  assert.deepEqual(conv.messages[1]?.citations, []);
  assert.deepEqual(await getSafeHistory(ctx, CONV_1, store), []);
  let query = "";
  services.retrieve = async (_, q) => {
    query = q;
    return [source];
  };
  await answerQuestion(ctx, CONV_1, { content: "Vậy khi nào?" }, services);
  assert.equal(query, "Vậy khi nào?");
  await answerQuestion(ctx, CONV_1, { content: "Hạn chuyển môn?" }, services);
  const next = "Vậy ngày thi và ngày công bố kết quả là ngày nào?";
  await answerQuestion(ctx, CONV_1, { content: next }, services);
  assert.ok(query.includes("Hạn chuyển môn?") && query.includes(next));
  assert.ok(!query.includes("Theo Điều 12"));
  const other = "Còn lịch thi HKII 2027–2028?";
  await answerQuestion(ctx, CONV_1, { content: other }, services);
  assert.ok(!query.includes(next));
  assert.match(query, /học kỳ II/i);
  assert.equal(
    (await getConversation(ctx, CONV_1, store)).messages.at(-2)?.content,
    other,
  );
});

test("chat application enforces B0 output and input token ceilings cleanly", async () => {
  const { store } = createFakeChatStore();
  const ctx = makeCtx();
  await createConversation(ctx, { title: "Budget check" }, store);
  const source: RetrievedChunk = {
    chunkId: CHUNK_1,
    documentVersionId: DOC_VER_1,
    documentTitle: "Thông tư 22",
    accessLevel: "public",
    text: "Điều 12",
    page: 3,
    score: 0.9,
  };
  const services: ChatModuleServices = {
    store,
    generator: {
      async countTokens() {
        return CHAT_MAX_INPUT_TOKENS;
      },
      async generate() {
        return {
          status: "answered",
          content: "Vượt ngưỡng",
          citationChunkIds: [CHUNK_1],
          inputTokens: CHAT_MAX_INPUT_TOKENS,
          outputTokens: CHAT_MAX_OUTPUT_TOKENS + 1,
          modelId: "gpt-6-luna",
        };
      },
    },
    retrieve: async () => [source],
    permits: { acquire: () => () => {} },
    now: () => new Date("2026-11-16T08:01:00.000Z"),
  };

  const reply = await answerQuestion(
    ctx,
    CONV_1,
    { content: "Test budget" },
    services,
  );
  assert.equal(reply.status, "error");
  assert.deepEqual(reply.citations, []);
  assert.match(reply.content, /vượt giới hạn xử lý/i);
});

test("answerQuestion validates question content before reading lazy generator provider", async () => {
  const { store } = createFakeChatStore();
  const ctx = makeCtx();
  let providerRead = false;
  const services: ChatModuleServices = {
    store,
    get generator(): never {
      providerRead = true;
      throw new Error("generator should not be accessed for invalid input");
    },
    retrieve: async () => [],
    permits: { acquire: () => () => {} },
    now: () => new Date("2026-11-16T08:01:00.000Z"),
  };

  await assert.rejects(
    () => answerQuestion(ctx, CONV_1, { content: "   \n\t " }, services),
    (err: unknown) => err instanceof ChatError && err.code === "INVALID_INPUT",
  );
  assert.equal(providerRead, false);
});

test("answerQuestion emits redacted finite diagnostics for 429, upstream, and invalid response while keeping public output unchanged", async () => {
  const secretKey = "sk-live-secret-marker";
  const privateQuestion = "Cau hoi D06 rieng tu co dau vet bi mat";
  const rawBodyMarker = "UPSTREAM_RAW_ERROR_DETAIL_XYZ";
  const source: RetrievedChunk = {
    chunkId: CHUNK_1,
    documentVersionId: DOC_VER_1,
    documentTitle: "THPT-NTMK-15",
    accessLevel: "public",
    text: "Phu luc 1 Vat ly 12 45 phut",
    page: 5,
    score: 0.95,
  };

  const scenarios: Array<{
    name: string;
    fetcher: typeof fetch;
    expectedCode: ChatGenerationDiagnosticEvent["code"];
    expectedReason: ChatGenerationDiagnosticEvent["reason"];
    expectedHttpStatus: number | null;
  }> = [
    {
      name: "429 rate limit",
      fetcher: async () =>
        Response.json(
          { error: { code: "rate_limit_exceeded", message: rawBodyMarker } },
          { status: 429 },
        ),
      expectedCode: "GENERATION_RATE_LIMITED",
      expectedReason: "http_rate_limit",
      expectedHttpStatus: 429,
    },
    {
      name: "503 upstream",
      fetcher: async () => new Response(rawBodyMarker, { status: 503 }),
      expectedCode: "GENERATION_UNAVAILABLE",
      expectedReason: "http_upstream",
      expectedHttpStatus: 503,
    },
    {
      name: "200 finish_reason length",
      fetcher: async () =>
        Response.json({
          choices: [
            { finish_reason: "length", message: { content: rawBodyMarker } },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 1024 },
        }),
      expectedCode: "GENERATION_INVALID_RESPONSE",
      expectedReason: "finish_reason_length",
      expectedHttpStatus: 200,
    },
  ];

  for (const scenario of scenarios) {
    const { store } = createFakeChatStore();
    const ctx = makeCtx();
    await createConversation(ctx, { title: scenario.name }, store);
    const events: ChatGenerationDiagnosticEvent[] = [];
    const reply = await answerQuestion(
      ctx,
      CONV_1,
      { content: privateQuestion },
      {
        store,
        generator: createOpenAiGenerationAdapter({
          endpoint: "http://127.0.0.1:1234/v1",
          apiKey: secretKey,
          fetch: scenario.fetcher,
        }),
        retrieve: async () => [source],
        permits: { acquire: () => () => {} },
        now: () => new Date("2026-12-23T12:30:00.000Z"),
        onDiagnostic: (event) => {
          events.push(event);
        },
      },
    );

    assert.equal(reply.status, "error", scenario.name);
    assert.equal(
      reply.content,
      "Không thể tạo câu trả lời lúc này.",
      scenario.name,
    );
    assert.deepEqual(reply.citations, [], scenario.name);

    assert.equal(events.length, 1, scenario.name);
    const [ev] = events;
    assert.equal(ev.event, "chat_generation_error", scenario.name);
    assert.equal(ev.requestId, ctx.requestId, scenario.name);
    assert.equal(ev.conversationId, CONV_1, scenario.name);
    assert.equal(ev.stage, "generation", scenario.name);
    assert.equal(ev.code, scenario.expectedCode, scenario.name);
    assert.equal(ev.reason, scenario.expectedReason, scenario.name);
    assert.equal(ev.httpStatus, scenario.expectedHttpStatus, scenario.name);
    assert.equal(
      typeof ev.latencyMs === "number" && ev.latencyMs >= 0,
      true,
      scenario.name,
    );

    const serialized = JSON.stringify(ev);
    assert.equal(serialized.includes(secretKey), false, scenario.name);
    assert.equal(serialized.includes(privateQuestion), false, scenario.name);
    assert.equal(serialized.includes(rawBodyMarker), false, scenario.name);
    assert.equal(serialized.includes(source.text), false, scenario.name);
  }

  // Diagnostic callback errors must never break turn persistence
  const { store } = createFakeChatStore();
  const ctx = makeCtx();
  await createConversation(ctx, { title: "observer-throw" }, store);
  const reply = await answerQuestion(
    ctx,
    CONV_1,
    { content: "Test throw" },
    {
      store,
      generator: createOpenAiGenerationAdapter({
        endpoint: "http://127.0.0.1:1234/v1",
        apiKey: secretKey,
        fetch: async () => new Response("", { status: 502 }),
      }),
      retrieve: async () => [source],
      permits: { acquire: () => () => {} },
      now: () => new Date("2026-12-23T12:30:00.000Z"),
      onDiagnostic: () => {
        throw new Error("logger failed");
      },
    },
  );
  assert.equal(reply.status, "error");
  assert.equal(reply.content, "Không thể tạo câu trả lời lúc này.");
});
