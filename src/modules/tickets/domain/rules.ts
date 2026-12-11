import { TICKET_DRAFT_INSTRUCTIONS } from "../../../contracts/ai-prompts.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { GenerationError } from "../../../contracts/ai.ts";
import { TICKET_MAX_SOURCE_REFS } from "../../../contracts/tickets.ts";
import { TicketError } from "./errors.ts";

export { TICKET_REPLY_INSTRUCTIONS } from "../../../contracts/ai-prompts.ts";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_PROMPT_TOKENS = 7_680;
export const MAX_OUTPUT_TOKENS = 1_024;
export const MAX_INT4 = 2_147_483_647;
export const DEFAULT_DEADLINE_MS = 60_000;
export const SESSION_IDLE_TIMEOUT_MS = 30 * 60_000;
export const PREVIEW_RATE_LIMIT_PER_WINDOW = 20;
export const PREVIEW_RATE_LIMIT_WINDOW_MS = 5 * 60_000;

export const TICKET_DRAFT_CONFIG_KEY = "openai-ticket-draft-v1";
export const TICKET_REPLY_CONFIG_KEY = "openai-ticket-reply-v1";

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

export type DefaultStaffTarget =
  | { kind: "user_id"; userId: string }
  | { kind: "oidc"; issuer: string; subject: string };

export function parseDefaultTicketStaffTarget(
  env: Record<string, string | undefined>,
): DefaultStaffTarget | null {
  const userIdRaw = env.TICKET_DEFAULT_STAFF_USER_ID?.trim() ?? "";
  const issuerRaw = env.TICKET_DEFAULT_STAFF_ISSUER?.trim() ?? "";
  const subjectRaw = env.TICKET_DEFAULT_STAFF_SUBJECT?.trim() ?? "";

  const hasUserId = userIdRaw.length > 0;
  const hasOidcPart = issuerRaw.length > 0 || subjectRaw.length > 0;

  if (hasUserId && hasOidcPart) {
    return null;
  }

  if (hasUserId) {
    if (!UUID_RE.test(userIdRaw)) {
      return null;
    }
    return { kind: "user_id", userId: userIdRaw.toLowerCase() };
  }

  if (hasOidcPart) {
    if (
      issuerRaw.length === 0 ||
      subjectRaw.length === 0 ||
      issuerRaw.length > 2048 ||
      subjectRaw.length > 255 ||
      CONTROL_CHAR_RE.test(issuerRaw) ||
      CONTROL_CHAR_RE.test(subjectRaw)
    ) {
      return null;
    }
    return {
      kind: "oidc",
      issuer: issuerRaw,
      subject: subjectRaw,
    };
  }

  return null;
}

export type TicketSessionRecord = {
  createdAt: Date;
  expiresAt: Date;
  lastSeenAt: Date;
};

export function validateTicketContext(ctx: RequestContext): {
  actorId: string;
  role: "student" | "staff";
  now: Date;
} {
  if (
    !ctx?.actor?.id ||
    !UUID_RE.test(ctx.actor.id) ||
    !ctx.sessionBindingHash ||
    (ctx.actor.role !== "student" && ctx.actor.role !== "staff") ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new TicketError("FORBIDDEN");
  }
  return {
    actorId: ctx.actor.id,
    role: ctx.actor.role,
    now: ctx.now,
  };
}

export function isSessionValidAt(
  session: TicketSessionRecord,
  at: Date,
): boolean {
  const t = at.getTime();
  return (
    t >= session.createdAt.getTime() &&
    session.expiresAt.getTime() > t &&
    session.lastSeenAt.getTime() > t - SESSION_IDLE_TIMEOUT_MS
  );
}

export function verifySessionAt(
  session: TicketSessionRecord,
  ...instants: readonly Date[]
): Date {
  const now = new Date(
    Math.max(...instants.map((instant) => instant.getTime())),
  );
  if (!isSessionValidAt(session, now)) {
    throw new TicketError("UNAUTHENTICATED");
  }
  return now;
}

export type TicketDraftSelectedMessage = {
  role: "user" | "assistant";
  content: string;
};

export type TicketDraftAiInput = {
  draftTitleHint: string | null;
  draftBodyHint: string | null;
  selectedMessages: readonly TicketDraftSelectedMessage[];
  selectedSourceTitles: readonly string[];
  maxOutputTokens: number;
};

export type TicketDraftAiResult = {
  title: string;
  body: string;
  inputTokens: number;
  outputTokens: number;
  modelId: string;
};

export type TicketReplySourceInput = {
  chunkId?: string;
  documentVersionId: string;
  documentTitle: string;
  version: number | null;
  accessLevel: "public" | "staff";
  page: number | null;
  text: string;
};

export type TicketReplyAiInput = {
  ticketTitle: string;
  ticketBody: string;
  staffDraftHint: string | null;
  ticketAttachedSourceTitles: readonly string[];
  sources: readonly TicketReplySourceInput[];
  maxOutputTokens: number;
};

export type TicketReplyAiResult = {
  insufficientEvidence: boolean;
  body: string;
  sourceVersionIds: string[];
  inputTokens: number;
  outputTokens: number;
  modelId: string;
};

export function estimateConservativeTicketPromptTokens(prompt: string): number {
  const bytes = new TextEncoder().encode(prompt).length;
  return Math.ceil(bytes / 2) + 128;
}

function stripVietnameseAccents(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replaceAll("đ", "d")
    .replaceAll("Đ", "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const FALSE_CLAIM_PATTERNS: readonly RegExp[] = [
  /phieu\s+(?:tu\s+van\s+)?da\s+(?:duoc\s+)?gui\b/,
  /\bda\s+gui\s+phieu(?:\s+thanh\s+cong|\s+len|\s+toi|\s+cho)?\b/,
  /\bda\s+chuyen(?:\s+phieu)?\s+sang\s+trang\s+thai\s+(?:submitted|answered|closed)\b/,
  /\btrang\s+thai\s+(?:hien\s+tai\s+)?la\s+(?:submitted|answered|closed)\b/,
  /\bda\s+(?:duoc\s+)?cong\s+bo\s+phan\s+hoi\b/,
  /\bda\s+(?:duoc\s+)?phe\s+duyet\s+chinh\s+thuc\b/,
  /(?:can\s+bo|nguoi\s+xu\s+ly)[^.\n]{0,40}\bda\s+(?:duoc\s+)?phan\s+cong\b/,
  /\bda\s+(?:duoc\s+)?phan\s+cong\s+(?:can\s+bo|cho\s+can\s+bo|xu\s+ly)\b/,
  /(?<!khong\s+phai\s+)(?<!chua\s+phai\s+)(?<!khong\s+la\s+)(?<!khong\s+phai\s+la\s+)\bquyet\s+dinh\s+chinh\s+thuc\s+cua\s+nha\s+truong\b/,
  /\bticket\s+(?:has\s+been\s+)?submitted(?:\s+successfully)?\b/,
  /\bassigned\s+to\s+staff\b/,
  /\bstatus\s*(?::|is|=)\s*(?:submitted|answered|closed)\b/,
  /\breply\s+has\s+been\s+published\b/,
];

export function verifyTicketDraftOutput(draft: {
  title: string;
  body: string;
}): { ok: true } | { ok: false; reason: string } {
  const combined = stripVietnameseAccents(`${draft.title}\n${draft.body}`);
  for (const pattern of FALSE_CLAIM_PATTERNS) {
    if (pattern.test(combined)) {
      return { ok: false, reason: "false_lifecycle_or_official_claim" };
    }
  }
  return { ok: true };
}

export function buildTicketDraftPrompt(input: TicketDraftAiInput): string {
  const payload = {
    draftTitleHint: input.draftTitleHint,
    draftBodyHint: input.draftBodyHint,
    selectedMessages: input.selectedMessages.map((m) => ({
      role: m.role,
      content: m.content,
    })),
    selectedSourceTitles: input.selectedSourceTitles.slice(
      0,
      TICKET_MAX_SOURCE_REFS,
    ),
  };

  return `${TICKET_DRAFT_INSTRUCTIONS}\n${JSON.stringify(payload)}`;
}

const FALSE_REPLY_CLAIM_PATTERNS: readonly RegExp[] = [
  /\bphan\s+hoi\s+(?:nay\s+)?da\s+(?:duoc\s+)?cong\s+bo\b/,
  /\bda\s+(?:duoc\s+)?cong\s+bo\s+phan\s+hoi\b/,
  /\bphieu\s+(?:tu\s+van\s+)?da\s+(?:duoc\s+)?dong\b/,
  /\bda\s+dong\s+phieu\b/,
  /\bda\s+chuyen(?:\s+phieu)?\s+sang\s+trang\s+thai\s+(?:answered|closed)\b/,
  /\btrang\s+thai\s+(?:hien\s+tai\s+)?la\s+(?:answered|closed)\b/,
  /\bda\s+(?:duoc\s+)?phe\s+duyet\s+chinh\s+thuc\b/,
  /(?<!khong\s+phai\s+)(?<!chua\s+phai\s+)(?<!khong\s+la\s+)(?<!khong\s+phai\s+la\s+)\bquyet\s+dinh\s+chinh\s+thuc\s+cua\s+nha\s+truong\b/,
  /\breply\s+(?:has\s+been|is)\s+published\b/,
  /\bticket\s+(?:has\s+been\s+)?closed\b/,
  /\bstatus\s*(?::|is|=)\s*(?:answered|closed)\b/,
];

const ARBITRARY_URL_PATTERNS: readonly RegExp[] = [
  /\b(?:https?|ftp|javascript|data|vbscript):/i,
  /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i,
  /\[[^\]]+\]\([^)]+\)/,
];

export function verifyTicketReplyOutput(
  reply: {
    insufficientEvidence: boolean;
    body: string;
    sourceVersionIds: readonly string[];
  },
  allowedSourceVersionIds: ReadonlySet<string>,
): { ok: true } | { ok: false; reason: string } {
  for (const urlPattern of ARBITRARY_URL_PATTERNS) {
    if (urlPattern.test(reply.body)) {
      return { ok: false, reason: "arbitrary_url_not_allowed" };
    }
  }

  const normalized = stripVietnameseAccents(reply.body);
  for (const pattern of FALSE_REPLY_CLAIM_PATTERNS) {
    if (pattern.test(normalized)) {
      return { ok: false, reason: "false_lifecycle_or_official_claim" };
    }
  }

  const seen = new Set<string>();
  for (const id of reply.sourceVersionIds) {
    if (typeof id !== "string" || !UUID_RE.test(id)) {
      return { ok: false, reason: "invalid_source_version_id" };
    }
    const lower = id.toLowerCase();
    if (seen.has(lower) || !allowedSourceVersionIds.has(lower)) {
      return { ok: false, reason: "disallowed_or_duplicate_source" };
    }
    seen.add(lower);
  }

  if (reply.insufficientEvidence) {
    if (seen.size !== 0) {
      return {
        ok: false,
        reason: "insufficient_evidence_must_have_no_sources",
      };
    }
  } else {
    if (seen.size < 1 || seen.size > TICKET_MAX_SOURCE_REFS) {
      return {
        ok: false,
        reason: "grounded_reply_requires_allowlisted_sources",
      };
    }
  }

  return { ok: true };
}

export function buildTicketReplyPrompt(input: TicketReplyAiInput): string {
  if (input.sources.some((s) => s.accessLevel !== "public")) {
    throw new GenerationError("GENERATION_INVALID_RESPONSE");
  }
  return JSON.stringify({
    ticketTitle: input.ticketTitle,
    ticketBody: input.ticketBody,
    staffDraftHint: input.staffDraftHint,
    retrievedChunks: input.sources.map((s) => ({
      documentVersionId: s.documentVersionId,
      documentTitle: s.documentTitle,
      version: s.version,
      page: s.page,
      text: s.text,
    })),
    allowedSources: {
      documentVersionIds: [
        ...new Set(input.sources.map((s) => s.documentVersionId)),
      ],
      ticketAttachedSourceTitles: input.ticketAttachedSourceTitles.slice(
        0,
        TICKET_MAX_SOURCE_REFS,
      ),
    },
  });
}
