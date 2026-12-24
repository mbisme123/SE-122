import {
  CHAT_MAX_INPUT_TOKENS,
  CHAT_MAX_OUTPUT_TOKENS,
  type ChatAnswerStatus,
  type ChatCitationDto,
  type ChatMessageDto,
  type ConversationSummaryDto,
  type CreateConversationInput,
  type SendMessageInput,
} from "../../../contracts/chat.ts";
import type { ImplementedDefenseProfile } from "../../../contracts/defenses.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";
import { ChatError } from "./errors.ts";

export { CHAT_MAX_INPUT_TOKENS, CHAT_MAX_OUTPUT_TOKENS };
export const CHAT_CONFIG_KEY_B0 = "openai-b0";

export function chatConfigKeyForProfile(
  profile: ImplementedDefenseProfile | undefined,
): string {
  if (!profile || profile === "B0") return CHAT_CONFIG_KEY_B0;
  return `openai-${profile.toLowerCase()}`;
}
export const CHAT_PENDING_TIMEOUT_MS = 120_000;
const MAX_INT4 = 2_147_483_647;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SafeHistoryMessage = {
  role: "user" | "assistant";
  content: string;
};

export type RagGenerationResult = {
  status: "answered" | "needs_clarification" | "insufficient_evidence";
  content: string;
  citationChunkIds: readonly string[];
  inputTokens: number;
  outputTokens: number;
  modelId: string;
};

export type StoredConversationRow = {
  id: string;
  title: string;
  createdAt: Date;
  updatedAt: Date;
};

export type StoredChatMessageRow = {
  id: string;
  role: "user" | "assistant";
  status: ChatAnswerStatus | null;
  content: string;
  createdAt: Date;
};

export type StoredChatCitationRow = ChatCitationDto & {
  messageId: string;
  readable: boolean;
};

export function isValidChatUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function assertChatActor(ctx: RequestContext): string {
  if (
    !ctx?.actor?.id ||
    !UUID_RE.test(ctx.actor.id) ||
    !ctx.sessionBindingHash ||
    !["staff", "student", "teacher"].includes(ctx.actor.role) ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new ChatError("FORBIDDEN");
  }
  return ctx.actor.id;
}

export function toConversationSummaryDto(
  row: StoredConversationRow,
): ConversationSummaryDto {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function normalizeConversationTitle(
  input: CreateConversationInput,
): string {
  if (
    !input ||
    typeof input !== "object" ||
    (input.title !== undefined && typeof input.title !== "string")
  ) {
    throw new ChatError("INVALID_INPUT");
  }
  const title =
    input.title === undefined
      ? "Hội thoại mới"
      : input.title
          .normalize("NFC")
          .replace(/\p{White_Space}+/gu, " ")
          .trim();
  if (!title || Array.from(title).length > 200 || title.includes("\0")) {
    throw new ChatError("INVALID_INPUT");
  }
  return title;
}

export function normalizeQuestionContent(input: SendMessageInput): string {
  if (!input || typeof input.content !== "string") {
    throw new ChatError("INVALID_INPUT");
  }
  const question = input.content
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (
    !question ||
    question.includes("\0") ||
    Array.from(question).length > 4000
  ) {
    throw new ChatError("INVALID_INPUT");
  }
  return question;
}

export function decodeConversationCursor(cursor?: string | null): {
  stamp: string | null;
  id: string | null;
} {
  if (!cursor) return { stamp: null, id: null };
  try {
    if (!/^[A-Za-z0-9_-]{1,512}$/.test(cursor)) throw new Error();
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      !value ||
      typeof value.t !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.t) ||
      !Number.isFinite(Date.parse(value.t)) ||
      typeof value.id !== "string" ||
      !UUID_RE.test(value.id)
    ) {
      throw new Error();
    }
    return { stamp: value.t, id: value.id };
  } catch {
    throw new ChatError("INVALID_INPUT");
  }
}

export function encodeConversationCursor(
  cursorTime: string,
  id: string,
): string {
  return Buffer.from(JSON.stringify({ t: cursorTime, id })).toString(
    "base64url",
  );
}

export function buildConversationMessages(
  messages: readonly StoredChatMessageRow[],
  citations: readonly StoredChatCitationRow[],
): ChatMessageDto[] {
  return messages.map((message) => {
    const refs = citations.filter(
      (citation) => citation.messageId === message.id,
    );
    const redacted =
      message.role === "assistant" &&
      (refs.some((ref) => !ref.readable) ||
        (message.status === "answered" && refs.length === 0));
    const safeRefs: ChatCitationDto[] = redacted
      ? []
      : refs.map(({ chunkId, documentVersionId, documentTitle, page }) => ({
          chunkId,
          documentVersionId,
          documentTitle,
          page,
        }));
    return {
      ...message,
      content: redacted
        ? "Câu trả lời đã được ẩn vì nguồn không còn khả dụng."
        : message.content,
      citations: safeRefs,
      redacted,
      createdAt: message.createdAt.toISOString(),
    };
  });
}

export function selectSafeHistoryPairs(
  messagesList: readonly ChatMessageDto[],
  pairs: readonly { userId: string; assistantId: string }[],
): SafeHistoryMessage[] {
  const byId = new Map(messagesList.map((message) => [message.id, message]));
  const result: SafeHistoryMessage[][] = [];
  for (const pair of pairs) {
    const user = byId.get(pair.userId);
    const assistant = byId.get(pair.assistantId);
    if (!user || !assistant || assistant.redacted) continue;
    result.push([
      { role: "user", content: user.content },
      { role: "assistant", content: assistant.content },
    ]);
    if (result.length === 10) break;
  }
  return result.reverse().flat();
}

export function retrievalContext(
  question: string,
  messages: readonly ChatMessageDto[],
  latest?: { userId: string; assistantId: string },
) {
  const followUp =
    /^(?:vậy|thế|còn|và|sau đó|khi đó)(?=[\s,?])|(?:kỳ thi|việc|quy định|môn|trường) (?:đó|này)(?!\p{L})/iu.test(
      question,
    );
  const previous =
    followUp && latest
      ? messages.find(
          (m) =>
            m.id === latest.assistantId &&
            !m.redacted &&
            m.status === "answered",
        )
      : undefined;
  const priorQuestion = previous
    ? messages.find((m) => m.id === latest?.userId)?.content
    : undefined;
  const expanded = question.replace(
    /\bHK\s*(II|I|2|1)\b/giu,
    (_, term: string) => (/^(II|2)$/i.test(term) ? "học kỳ II" : "học kỳ I"),
  );
  const query = Array.from(expanded).length <= 4000 ? expanded : question;
  if (!priorQuestion || !previous) return { query };
  // A change of school year takes precedence over a conversational prefix.
  const year = /\b(\d{4})\s*[-–—]\s*\d{4}\b/u;
  const requestedYear = query.match(year)?.[1];
  if (requestedYear && requestedYear !== priorQuestion.match(year)?.[1])
    return { query };
  const combined = [query, priorQuestion].join(" ");
  return {
    query: Array.from(combined).length <= 4000 ? combined : query,
    priorChunkIds: previous.citations.slice(0, 2).map((c) => c.chunkId),
  };
}

export function selectTopPromptSources(
  sources: readonly RetrievedChunk[],
): RetrievedChunk[] {
  return [...sources].sort((a, b) => b.score - a.score).slice(0, 6);
}

export function validateGenerationResult(
  result: RagGenerationResult | undefined,
  sources: readonly RetrievedChunk[],
): RagGenerationResult {
  if (
    !result ||
    !["answered", "needs_clarification", "insufficient_evidence"].includes(
      result.status,
    ) ||
    typeof result.content !== "string" ||
    !result.content.trim() ||
    Array.from(result.content).length > 12000 ||
    typeof result.modelId !== "string" ||
    !result.modelId ||
    !Number.isSafeInteger(result.inputTokens) ||
    result.inputTokens < 0 ||
    result.inputTokens > MAX_INT4 ||
    !Number.isSafeInteger(result.outputTokens) ||
    result.outputTokens < 0 ||
    result.outputTokens > MAX_INT4 ||
    !Array.isArray(result.citationChunkIds) ||
    new Set(result.citationChunkIds).size !== result.citationChunkIds.length ||
    result.citationChunkIds.some(
      (id) => !sources.some((s) => s.chunkId === id),
    ) ||
    (result.status === "answered"
      ? result.citationChunkIds.length < 1 || result.citationChunkIds.length > 6
      : result.citationChunkIds.length !== 0)
  ) {
    throw new Error("invalid response");
  }
  return result;
}
