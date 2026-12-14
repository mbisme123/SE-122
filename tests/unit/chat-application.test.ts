import assert from "node:assert/strict";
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
  type ChatModuleServices,
  type ChatStore,
  type StoredChatCitationRow,
  type StoredChatMessageRow,
  type StoredConversationRow,
} from "../../src/modules/chat/public.ts";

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

function createFakeChatStore() {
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
            citations.get(input.conversationId)!.push({
              messageId: msgId,
              chunkId,
              documentVersionId: DOC_VER_1,
              documentTitle: "Thông tư 22",
              page: 3,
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
