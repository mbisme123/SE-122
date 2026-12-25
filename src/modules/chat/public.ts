export {
  answerQuestion,
  type ChatGenerationDiagnosticEvent,
  type ChatModuleServices,
} from "./application/answer.ts";
export {
  createConversation,
  getConversation,
  getSafeHistory,
  listConversations,
} from "./application/conversations.ts";
export { ChatError, type ChatErrorCode } from "./domain/errors.ts";
export {
  CHAT_CONFIG_KEY_B0,
  CHAT_MAX_INPUT_TOKENS,
  CHAT_MAX_OUTPUT_TOKENS,
  CHAT_PENDING_TIMEOUT_MS,
  normalizeQuestionContent,
  type StoredChatCitationRow,
  type StoredChatMessageRow,
  type StoredConversationRow,
} from "./domain/rules.ts";
export type {
  RagGenerationInput,
  RagGenerationProvider,
  RagGenerationResult,
  SafeHistoryMessage,
} from "./ports/generation.ts";
export type { ChatPermitPort, ChatSourceRetriever } from "./ports/retrieval.ts";
export type {
  ChatCompletedPair,
  ChatConversationSnapshot,
  ChatStore,
  ChatTurnSession,
  FinalizeTurnInput,
} from "./ports/store.ts";
export {
  GenerationError,
  type GenerationErrorCode,
  type GenerationErrorDetails,
  type GenerationErrorReason,
} from "../../contracts/ai.ts";
