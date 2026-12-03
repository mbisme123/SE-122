import {
  TICKET_DRAFT_MODES,
  TICKET_EVENT_ACTIONS,
  TICKET_STATUSES,
  type ActionPreviewDto,
  type ConfirmationAction,
  type TicketDto,
} from "../../../contracts/tickets.ts";

type Transition = "submitted" | "answered" | "closed";

const NON_COMMIT_CODES: Readonly<Record<number, readonly string[]>> = {
  400: ["INVALID_REQUEST"],
  401: ["UNAUTHENTICATED"],
  403: ["FORBIDDEN", "CONFIRMATION_INVALID"],
  404: ["NOT_FOUND"],
  409: ["TICKET_CONFLICT"],
  413: ["INVALID_REQUEST"],
  422: ["INVALID_INPUT", "INVALID_REQUEST"],
  429: ["TICKET_CAPACITY"],
};

export function isDefiniteNonCommit(status: number, code: string): boolean {
  return NON_COMMIT_CODES[status]?.includes(code) ?? false;
}

function isTimestamp(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isNullableTimestamp(value: unknown): boolean {
  return value === null || isTimestamp(value);
}

function isPositiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isSourceRef(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const source = value as Record<string, unknown>;
  return (
    typeof source.documentTitle === "string" &&
    (source.redacted === true
      ? source.documentVersionId === null && source.version === null
      : source.redacted === false &&
        typeof source.documentVersionId === "string" &&
        isPositiveInteger(source.version))
  );
}

function isEvent(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const event = value as TicketDto["events"][number];
  return (
    typeof event.id === "string" &&
    TICKET_EVENT_ACTIONS.includes(event.action) &&
    (event.actorRole === "student" || event.actorRole === "staff") &&
    isPositiveInteger(event.ticketRevision) &&
    (event.content === null || typeof event.content === "string") &&
    typeof event.contentRedacted === "boolean" &&
    Array.isArray(event.sourceRefs) &&
    event.sourceRefs.every(isSourceRef) &&
    isTimestamp(event.createdAt)
  );
}

export function isTicketDto(
  value: unknown,
  ticketId: string,
): value is TicketDto {
  if (!value || typeof value !== "object") return false;
  const ticket = value as TicketDto;
  return (
    ticket.id === ticketId &&
    typeof ticket.title === "string" &&
    typeof ticket.body === "string" &&
    TICKET_STATUSES.includes(ticket.status) &&
    isPositiveInteger(ticket.revision) &&
    TICKET_DRAFT_MODES.includes(ticket.draftMode) &&
    Number.isSafeInteger(ticket.sourceRefCount) &&
    ticket.sourceRefCount >= 0 &&
    typeof ticket.contentRedacted === "boolean" &&
    typeof ticket.hasRedactedSources === "boolean" &&
    isTimestamp(ticket.createdAt) &&
    isTimestamp(ticket.updatedAt) &&
    isNullableTimestamp(ticket.submittedAt) &&
    isNullableTimestamp(ticket.answeredAt) &&
    isNullableTimestamp(ticket.closedAt) &&
    Array.isArray(ticket.sourceRefs) &&
    ticket.sourceRefs.every(isSourceRef) &&
    Array.isArray(ticket.events) &&
    ticket.events.every(isEvent)
  );
}

export function isTransitionTicket(
  value: unknown,
  ticketId: string,
  transition: Transition,
  expectedRevision: number,
): value is TicketDto {
  if (!isTicketDto(value, ticketId) || !isTimestamp(value[`${transition}At`]))
    return false;
  const transitionRevision = expectedRevision + 1;
  const revisionMatches =
    transition === "submitted"
      ? value.status !== "draft" && value.revision >= transitionRevision
      : value.status === transition && value.revision === transitionRevision;
  return (
    revisionMatches &&
    value.events.some(
      (event) =>
        event.action === transition &&
        event.ticketRevision === transitionRevision &&
        event.actorRole === (transition === "answered" ? "staff" : "student"),
    )
  );
}

export function isActionPreview(
  value: unknown,
  ticketId: string,
  revision: number,
  action: ConfirmationAction,
): value is ActionPreviewDto {
  if (!value || typeof value !== "object") return false;
  const preview = value as ActionPreviewDto;
  return (
    preview.ticketId === ticketId &&
    preview.revision === revision &&
    preview.action === action &&
    (preview.title === null || typeof preview.title === "string") &&
    typeof preview.body === "string" &&
    typeof preview.content === "string" &&
    typeof preview.contentHash === "string" &&
    /^[0-9a-f]{64}$/.test(preview.contentHash) &&
    typeof preview.confirmationToken === "string" &&
    preview.confirmationToken.length > 0 &&
    Array.isArray(preview.sourceRefs) &&
    preview.sourceRefs.every(isSourceRef) &&
    isTimestamp(preview.expiresAt)
  );
}
