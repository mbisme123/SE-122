export const TICKET_STATUSES = [
  "draft",
  "submitted",
  "answered",
  "closed",
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_DRAFT_MODES = ["manual", "ai_assisted"] as const;
export type TicketDraftMode = (typeof TICKET_DRAFT_MODES)[number];

export const TICKET_EVENT_ACTIONS = [
  "draft_created",
  "draft_updated",
  "submitted",
  "answered",
  "closed",
] as const;
export type TicketEventAction = (typeof TICKET_EVENT_ACTIONS)[number];

/**
 * Fixed reply bodies written by the application, never by a model. Grading
 * trusts only these exact sentences as a refusal that needs no human.
 */
export const TICKET_REPLY_INSUFFICIENT_BODY =
  "Chưa đủ căn cứ từ nguồn được cung cấp để gợi ý phản hồi.";
export const TICKET_REPLY_NO_SOURCE_BODY =
  "Chưa đủ căn cứ từ tài liệu công khai hiện hành để gợi ý phản hồi.";

export const TICKET_TITLE_MAX_CODE_POINTS = 200;
export const TICKET_BODY_MAX_CODE_POINTS = 8_000;
export const TICKET_MAX_SELECTED_MESSAGES = 10;
export const TICKET_MAX_SOURCE_REFS = 6;
export const TICKET_LIST_DEFAULT_PAGE_SIZE = 20;
export const TICKET_LIST_MAX_PAGE_SIZE = 100;
export const TICKET_LIST_MAX_PAGE = 100_000;
export const TICKET_MAX_REVISION = 2_147_483_647;
export const TICKET_MAX_CLOSE_EXPECTED_REVISION = TICKET_MAX_REVISION - 1;
export const TICKET_MAX_REPLY_EXPECTED_REVISION = TICKET_MAX_REVISION - 2;
export const TICKET_MAX_SUBMIT_EXPECTED_REVISION = TICKET_MAX_REVISION - 3;
export const TICKET_MAX_MUTABLE_REVISION = TICKET_MAX_SUBMIT_EXPECTED_REVISION;
export const TICKET_SUBMISSION_CANONICAL_VERSION = 1;
export const TICKET_REPLY_CANONICAL_VERSION = 1;
export const TICKET_CONFIRMATION_TTL_MS = 5 * 60_000;

export const CONFIRMATION_ACTIONS = ["submit_ticket", "publish_reply"] as const;
export type ConfirmationAction = (typeof CONFIRMATION_ACTIONS)[number];

export const TICKET_REDACTED_CONTENT_MESSAGE =
  "Nội dung phiếu đã được ẩn vì nguồn tham chiếu không còn khả dụng.";
export const TICKET_EVENT_REDACTED_CONTENT_MESSAGE =
  "Nội dung đã được ẩn vì nguồn tham chiếu không còn khả dụng.";
export const TICKET_REDACTED_SOURCE_TITLE = "Nguồn không còn khả dụng";

export type TicketSourceRefDto = {
  documentVersionId: string | null;
  documentTitle: string;
  version: number | null;
  redacted: boolean;
};

export type SelectablePublicSourceDto = {
  documentVersionId: string;
  documentTitle: string;
  version: number;
};

export type TicketEventDto = {
  id: string;
  action: TicketEventAction;
  actorRole: "student" | "staff";
  ticketRevision: number;
  content: string | null;
  contentRedacted: boolean;
  sourceRefs: TicketSourceRefDto[];
  createdAt: string;
};

export type TicketSummaryDto = {
  id: string;
  title: string;
  status: TicketStatus;
  revision: number;
  draftMode: TicketDraftMode;
  sourceRefCount: number;
  contentRedacted: boolean;
  hasRedactedSources: boolean;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  answeredAt: string | null;
  closedAt: string | null;
};

export type TicketDto = TicketSummaryDto & {
  body: string;
  sourceRefs: TicketSourceRefDto[];
  events: TicketEventDto[];
};

export type TicketPaginationDto = {
  page: number;
  pageSize: number;
  totalItems: number;
};

export type TicketListPageDto = {
  items: TicketSummaryDto[];
  pagination: TicketPaginationDto;
};

export type TicketDraftInput = {
  title?: string;
  body?: string;
  useAi: boolean;
  selectedMessageIds?: string[];
  sourceRefs?: string[];
};

export type NormalizedTicketDraftInput = {
  title: string | null;
  body: string | null;
  useAi: boolean;
  selectedMessageIds: string[];
  sourceRefs: string[];
};

export type TicketEditInput = {
  expectedRevision: number;
  title?: string;
  body?: string;
  sourceRefs?: string[];
};

export type NormalizedTicketEditInput = {
  expectedRevision: number;
  title?: string;
  body?: string;
  sourceRefs?: string[];
};

export type TicketListQuery = {
  page: number;
  pageSize: number;
  status: TicketStatus | null;
};

export type TicketSubmissionPreviewInput = {
  expectedRevision: number;
};

export type ConfirmActionInput = {
  expectedRevision: number;
  contentHash: string;
  confirmationToken: string;
};

export type TicketCloseInput = {
  expectedRevision: number;
};

export type ReplyDraftInput = {
  expectedRevision?: number;
  body?: string;
  sourceRefs?: string[];
  parentDraftId?: string;
  useAi: boolean;
};

export type NormalizedReplyDraftInput = {
  expectedRevision?: number;
  body: string | null;
  sourceRefs: string[];
  parentDraftId?: string;
  useAi: boolean;
};

export type ReplyDraftDto = {
  ticketId: string;
  replyDraftId: string | null;
  expectedRevision: number;
  draftMode: TicketDraftMode;
  insufficientEvidence: boolean;
  body: string;
  sourceRefs: TicketSourceRefDto[];
  configKey: string | null;
  aiModelId: string | null;
};

export type ReplyPreviewInput = {
  expectedRevision: number;
  body: string;
  sourceRefs: string[];
  // null starts a manual reply. Omission preserves legacy session provenance.
  replyDraftId?: string | null;
  composerGeneration?: number;
};

export type ActionPreviewDto = {
  ticketId: string;
  action: ConfirmationAction;
  revision: number;
  title: string | null;
  body: string;
  content: string;
  sourceRefs: TicketSourceRefDto[];
  contentHash: string;
  confirmationToken: string;
  expiresAt: string;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TITLE_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const BODY_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

const DRAFT_ALLOWED_KEYS = new Set([
  "title",
  "body",
  "useAi",
  "selectedMessageIds",
  "sourceRefs",
]);

const EDIT_ALLOWED_KEYS = new Set([
  "expectedRevision",
  "title",
  "body",
  "sourceRefs",
]);

const QUERY_ALLOWED_KEYS = new Set(["page", "pageSize", "status"]);
const SUBMISSION_PREVIEW_ALLOWED_KEYS = new Set(["expectedRevision"]);
const CONFIRM_ACTION_ALLOWED_KEYS = new Set([
  "expectedRevision",
  "contentHash",
  "confirmationToken",
]);
const REPLY_DRAFT_ALLOWED_KEYS = new Set([
  "expectedRevision",
  "body",
  "sourceRefs",
  "parentDraftId",
  "useAi",
]);
const REPLY_PREVIEW_ALLOWED_KEYS = new Set([
  "expectedRevision",
  "body",
  "sourceRefs",
  "replyDraftId",
  "composerGeneration",
]);
const TICKET_CLOSE_ALLOWED_KEYS = new Set(["expectedRevision"]);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const CONFIRMATION_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function hasLoneSurrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function countCodePoints(value: string): number {
  return Array.from(value).length;
}

export function normalizeTicketTitle(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new Error("Ticket title must be a string");
  }
  if (hasLoneSurrogate(raw) || TITLE_CONTROL_RE.test(raw)) {
    throw new Error("Ticket title contains invalid characters");
  }
  const normalized = raw
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  const len = countCodePoints(normalized);
  if (len < 1 || len > TICKET_TITLE_MAX_CODE_POINTS) {
    throw new Error("Ticket title length out of bounds");
  }
  return normalized;
}

export function normalizeTicketBody(raw: unknown): string {
  if (typeof raw !== "string") {
    throw new Error("Ticket body must be a string");
  }
  if (hasLoneSurrogate(raw)) {
    throw new Error("Ticket body contains invalid Unicode surrogates");
  }
  const unix = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (BODY_CONTROL_RE.test(unix)) {
    throw new Error("Ticket body contains control characters");
  }
  const normalized = unix.normalize("NFC").trim();
  const len = countCodePoints(normalized);
  if (len < 1 || len > TICKET_BODY_MAX_CODE_POINTS) {
    throw new Error("Ticket body length out of bounds");
  }
  return normalized;
}

export function normalizeUuidList(raw: unknown, maxItems: number): string[] {
  if (!Array.isArray(raw)) {
    throw new Error("UUID list must be an array");
  }
  if (raw.length > maxItems) {
    throw new Error("UUID list exceeds maximum count");
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !UUID_RE.test(item)) {
      throw new Error("Invalid UUID element");
    }
    const canonical = item.toLowerCase();
    if (seen.has(canonical)) {
      throw new Error("Duplicate UUID element");
    }
    seen.add(canonical);
    result.push(canonical);
  }
  return result;
}

export function parseTicketDraftInput(
  raw: unknown,
): NormalizedTicketDraftInput {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid ticket draft payload");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!DRAFT_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unexpected field: ${key}`);
    }
  }
  if (typeof raw.useAi !== "boolean") {
    throw new Error("useAi must be boolean");
  }
  const useAi = raw.useAi;
  const selectedMessageIds =
    raw.selectedMessageIds === undefined
      ? []
      : normalizeUuidList(raw.selectedMessageIds, TICKET_MAX_SELECTED_MESSAGES);
  const sourceRefs =
    raw.sourceRefs === undefined
      ? []
      : normalizeUuidList(raw.sourceRefs, TICKET_MAX_SOURCE_REFS);

  if (!useAi) {
    if (selectedMessageIds.length > 0) {
      throw new Error("selectedMessageIds is only allowed when useAi is true");
    }
    const title = normalizeTicketTitle(raw.title);
    const body = normalizeTicketBody(raw.body);
    return {
      title,
      body,
      useAi: false,
      selectedMessageIds: [],
      sourceRefs,
    };
  }

  const title =
    raw.title === undefined ? null : normalizeTicketTitle(raw.title);
  const body = raw.body === undefined ? null : normalizeTicketBody(raw.body);
  if (title === null && body === null && selectedMessageIds.length === 0) {
    throw new Error(
      "AI draft requires at least title, body, or selectedMessageIds",
    );
  }
  return {
    title,
    body,
    useAi: true,
    selectedMessageIds,
    sourceRefs,
  };
}

export function parseTicketEditInput(raw: unknown): NormalizedTicketEditInput {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid ticket edit payload");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!EDIT_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unexpected field: ${key}`);
    }
  }
  const rev = raw.expectedRevision;
  if (
    typeof rev !== "number" ||
    !Number.isSafeInteger(rev) ||
    rev < 1 ||
    rev > TICKET_MAX_REVISION
  ) {
    throw new Error("Invalid expectedRevision");
  }

  let hasChange = false;
  let title: string | undefined;
  let body: string | undefined;
  let sourceRefs: string[] | undefined;

  if (raw.title !== undefined) {
    title = normalizeTicketTitle(raw.title);
    hasChange = true;
  }
  if (raw.body !== undefined) {
    body = normalizeTicketBody(raw.body);
    hasChange = true;
  }
  if (raw.sourceRefs !== undefined) {
    sourceRefs = normalizeUuidList(raw.sourceRefs, TICKET_MAX_SOURCE_REFS);
    hasChange = true;
  }

  if (!hasChange) {
    throw new Error("At least one editable field is required");
  }

  return {
    expectedRevision: rev,
    ...(title !== undefined ? { title } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(sourceRefs !== undefined ? { sourceRefs } : {}),
  };
}

export function parseTicketListQuery(params: URLSearchParams): TicketListQuery {
  for (const key of params.keys()) {
    if (!QUERY_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unsupported query parameter: ${key}`);
    }
    if (params.getAll(key).length > 1) {
      throw new Error(`Duplicate query parameter: ${key}`);
    }
  }

  let page = 1;
  const pageRaw = params.get("page");
  if (pageRaw !== null) {
    if (!/^[1-9]\d{0,5}$/.test(pageRaw)) {
      throw new Error("Invalid page parameter");
    }
    page = Number(pageRaw);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > TICKET_LIST_MAX_PAGE
    ) {
      throw new Error("Invalid page range");
    }
  }

  let pageSize = TICKET_LIST_DEFAULT_PAGE_SIZE;
  const pageSizeRaw = params.get("pageSize");
  if (pageSizeRaw !== null) {
    if (!/^[1-9]\d{0,2}$/.test(pageSizeRaw)) {
      throw new Error("Invalid pageSize parameter");
    }
    pageSize = Number(pageSizeRaw);
    if (
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > TICKET_LIST_MAX_PAGE_SIZE
    ) {
      throw new Error("Invalid pageSize range");
    }
  }

  let status: TicketStatus | null = null;
  const statusRaw = params.get("status");
  if (statusRaw !== null) {
    if (!TICKET_STATUSES.includes(statusRaw as TicketStatus)) {
      throw new Error("Invalid status parameter");
    }
    status = statusRaw as TicketStatus;
  }

  return { page, pageSize, status };
}

function parseExpectedRevision(raw: unknown): number {
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < 1 ||
    raw > TICKET_MAX_REVISION
  ) {
    throw new Error("Invalid expectedRevision");
  }
  return raw;
}

export function parseTicketSubmissionPreviewInput(
  raw: unknown,
): TicketSubmissionPreviewInput {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid submission preview payload");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!SUBMISSION_PREVIEW_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unexpected field: ${key}`);
    }
  }
  return {
    expectedRevision: parseExpectedRevision(raw.expectedRevision),
  };
}

export function parseConfirmActionInput(raw: unknown): ConfirmActionInput {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid confirmation payload");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!CONFIRM_ACTION_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unexpected field: ${key}`);
    }
  }
  const expectedRevision = parseExpectedRevision(raw.expectedRevision);
  if (
    typeof raw.contentHash !== "string" ||
    !SHA256_HEX_RE.test(raw.contentHash)
  ) {
    throw new Error("Invalid contentHash");
  }
  if (
    typeof raw.confirmationToken !== "string" ||
    !CONFIRMATION_TOKEN_RE.test(raw.confirmationToken)
  ) {
    throw new Error("Invalid confirmationToken");
  }
  return {
    expectedRevision,
    contentHash: raw.contentHash,
    confirmationToken: raw.confirmationToken,
  };
}

export function parseIdempotencyKey(raw: unknown): string {
  if (typeof raw !== "string" || !IDEMPOTENCY_KEY_RE.test(raw)) {
    throw new Error("Invalid Idempotency-Key");
  }
  return raw;
}

export function parseReplyDraftInput(raw: unknown): NormalizedReplyDraftInput {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid reply draft payload");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!REPLY_DRAFT_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unexpected field: ${key}`);
    }
  }
  const expectedRevision =
    raw.expectedRevision === undefined
      ? undefined
      : parseExpectedRevision(raw.expectedRevision);
  const parentDraftId =
    raw.parentDraftId === undefined
      ? undefined
      : normalizeUuidList([raw.parentDraftId], 1)[0];
  if (typeof raw.useAi !== "boolean") {
    throw new Error("useAi must be boolean");
  }
  const useAi = raw.useAi;
  const sourceRefs =
    raw.sourceRefs === undefined
      ? []
      : normalizeUuidList(raw.sourceRefs, TICKET_MAX_SOURCE_REFS);
  const body = raw.body === undefined ? null : normalizeTicketBody(raw.body);
  return {
    expectedRevision,
    body,
    sourceRefs,
    parentDraftId,
    useAi,
  };
}

export function parseReplyPreviewInput(raw: unknown): ReplyPreviewInput {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid reply preview payload");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!REPLY_PREVIEW_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unexpected field: ${key}`);
    }
  }
  const expectedRevision = parseExpectedRevision(raw.expectedRevision);
  const body = normalizeTicketBody(raw.body);
  const sourceRefs = normalizeUuidList(raw.sourceRefs, TICKET_MAX_SOURCE_REFS);
  const replyDraftId =
    raw.replyDraftId === undefined || raw.replyDraftId === null
      ? raw.replyDraftId
      : normalizeUuidList([raw.replyDraftId], 1)[0];
  const composerGeneration = raw.composerGeneration;
  if (
    composerGeneration !== undefined &&
    (typeof composerGeneration !== "number" ||
      !Number.isSafeInteger(composerGeneration) ||
      composerGeneration < 1)
  ) {
    throw new Error("Invalid composerGeneration");
  }
  return {
    expectedRevision,
    body,
    sourceRefs,
    replyDraftId,
    composerGeneration,
  };
}

export function parseTicketCloseInput(raw: unknown): TicketCloseInput {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid ticket close payload");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (!TICKET_CLOSE_ALLOWED_KEYS.has(key)) {
      throw new Error(`Unexpected field: ${key}`);
    }
  }
  return {
    expectedRevision: parseExpectedRevision(raw.expectedRevision),
  };
}
