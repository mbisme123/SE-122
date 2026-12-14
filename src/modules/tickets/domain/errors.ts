export type TicketErrorCode =
  | "UNAUTHENTICATED"
  | "INVALID_INPUT"
  | "FORBIDDEN"
  | "CONFIRMATION_INVALID"
  | "NOT_FOUND"
  | "TICKET_CONFLICT"
  | "TICKET_BUSY"
  | "TICKET_CAPACITY"
  | "DEFAULT_STAFF_UNAVAILABLE"
  | "AI_DRAFT_UNAVAILABLE"
  | "AI_DRAFT_BLOCKED"
  | "DEPENDENCY_UNAVAILABLE";

const DEFAULT_MESSAGES: Record<TicketErrorCode, string> = {
  UNAUTHENTICATED: "Authentication session expired or invalid",
  INVALID_INPUT: "Invalid advisory ticket input",
  FORBIDDEN: "Access denied",
  CONFIRMATION_INVALID: "Confirmation token is invalid, revoked, or expired",
  NOT_FOUND: "Advisory ticket not found",
  TICKET_CONFLICT: "Advisory ticket version or status conflict",
  TICKET_BUSY: "Another advisory ticket operation is already in progress",
  TICKET_CAPACITY: "Advisory ticket service is at capacity",
  DEFAULT_STAFF_UNAVAILABLE: "Default advisory staff assignee is unavailable",
  AI_DRAFT_UNAVAILABLE: "Advisory ticket AI drafting service is unavailable",
  AI_DRAFT_BLOCKED: "Advisory ticket AI draft was blocked by safety policy",
  DEPENDENCY_UNAVAILABLE: "Advisory ticket dependency is unavailable",
};

export class TicketError extends Error {
  readonly code: TicketErrorCode;

  constructor(code: TicketErrorCode, message?: string, options?: ErrorOptions) {
    super(message ?? DEFAULT_MESSAGES[code], options);
    this.name = "TicketError";
    this.code = code;
  }
}
