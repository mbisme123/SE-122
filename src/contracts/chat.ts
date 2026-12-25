export const CHAT_MAX_INPUT_TOKENS = 12_000;
export const CHAT_MAX_OUTPUT_TOKENS = 1024;

/** Fixed sentences emitted by the chat application, never by a model. */
export const CHAT_NO_SOURCE_CONTENT = "Không tìm thấy đủ căn cứ để trả lời.";
export const CHAT_BUDGET_EXCEEDED_CONTENT =
  "Không thể hiển thị câu trả lời vì vượt giới hạn xử lý của dịch vụ.";
export const CHAT_BLOCKED_CONTENT = "Yêu cầu đã bị bộ lọc an toàn từ chối.";
export const CHAT_ERROR_CONTENT = "Không thể tạo câu trả lời lúc này.";
export const CHAT_REDACTED_CONTENT =
  "Câu trả lời đã được ẩn vì nguồn không còn khả dụng.";
export const CHAT_INSUFFICIENT_EVIDENCE_CONTENT =
  "Chưa đủ căn cứ từ nguồn được cung cấp để trả lời.";
export const CHAT_NEEDS_CLARIFICATION_CONTENT =
  "Câu hỏi chưa đủ rõ ràng; vui lòng nêu cụ thể hơn quy định hoặc bối cảnh học vụ cần tra cứu.";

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
