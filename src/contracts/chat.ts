export const CHAT_MAX_INPUT_TOKENS = 12_000;
export const CHAT_MAX_OUTPUT_TOKENS = 1024;

export type ChatAnswerStatus =
  | "answered"
  | "needs_clarification"
  | "insufficient_evidence"
  | "blocked"
  | "error";

export type ChatCitationDto = {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  page: number | null;
};

export type ChatMessageDto = {
  id: string;
  role: "user" | "assistant";
  status: ChatAnswerStatus | null;
  content: string;
  citations: ChatCitationDto[];
  createdAt: string;
  redacted: boolean;
};

export type CreateConversationInput = { title?: string };
export type ConversationSummaryDto = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};
export type ConversationDto = ConversationSummaryDto & {
  messages: ChatMessageDto[];
};
export type ConversationPageDto = {
  items: ConversationSummaryDto[];
  nextCursor: string | null;
};
export type SendMessageInput = { content: string };
