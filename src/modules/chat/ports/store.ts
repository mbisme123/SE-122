import type { ChatAnswerStatus } from "../../../contracts/chat.ts";
import type {
  RagGenerationResult,
  SafeHistoryMessage,
  StoredChatCitationRow,
  StoredChatMessageRow,
  StoredConversationRow,
} from "../domain/rules.ts";

export type { RagGenerationResult, SafeHistoryMessage };

export type ChatConversationSnapshot = {
  conversation: StoredConversationRow;
  messages: StoredChatMessageRow[];
  citations: StoredChatCitationRow[];
};

export type ChatCompletedPair = {
  userId: string;
  assistantId: string;
};

export type FinalizeTurnInput = {
  turnId: string;
  conversationId: string;
  status: ChatAnswerStatus;
  content: string;
  modelId: string | null;
  configKey: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  errorCode: string | null;
  finishedAt: Date;
  latencyMs: number;
  citationChunkIds: readonly string[];
};

export type ChatTurnSession = {
  beginTurn(params: {
    ownerId: string;
    conversationId: string;
    question: string;
    now: Date;
  }): Promise<string>;
  getConversationSnapshot(
    ownerId: string,
    conversationId: string,
    referenceAt: Date,
  ): Promise<ChatConversationSnapshot | null>;
  listCompletedTurnPairs(
    ownerId: string,
    conversationId: string,
  ): Promise<ChatCompletedPair[]>;
  finalizeTurn(input: FinalizeTurnInput): Promise<string>;
};

export type ChatStore = {
  createConversation(params: {
    ownerId: string;
    title: string;
    now: Date;
  }): Promise<StoredConversationRow>;
  listConversations(params: {
    ownerId: string;
    stamp: string | null;
    id: string | null;
  }): Promise<Array<StoredConversationRow & { cursorTime: string }>>;
  getConversationSnapshot(
    ownerId: string,
    conversationId: string,
    referenceAt: Date,
  ): Promise<ChatConversationSnapshot | null>;
  listCompletedTurnPairs(
    ownerId: string,
    conversationId: string,
  ): Promise<ChatCompletedPair[]>;
  withTurnLock<T>(
    conversationId: string,
    work: (session: ChatTurnSession) => Promise<T>,
  ): Promise<T>;
};
