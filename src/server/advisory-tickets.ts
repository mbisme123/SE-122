import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../contracts/identity.ts";
import type { RetrievedChunk } from "../contracts/knowledge.ts";
import {
  parseConfirmActionInput,
  parseIdempotencyKey,
  parseReplyDraftInput,
  parseReplyPreviewInput,
  parseTicketCloseInput,
  parseTicketDraftInput,
  parseTicketEditInput,
  TICKET_BODY_MAX_CODE_POINTS,
  TICKET_CONFIRMATION_TTL_MS,
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  TICKET_LIST_DEFAULT_PAGE_SIZE,
  TICKET_LIST_MAX_PAGE,
  TICKET_LIST_MAX_PAGE_SIZE,
  TICKET_MAX_CLOSE_EXPECTED_REVISION,
  TICKET_MAX_MUTABLE_REVISION,
  TICKET_MAX_REPLY_EXPECTED_REVISION,
  TICKET_MAX_SUBMIT_EXPECTED_REVISION,
  TICKET_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_SOURCE_TITLE,
  TICKET_STATUSES,
  type ActionPreviewDto,
  type ConfirmActionInput,
  type ConfirmationAction,
  type ReplyDraftDto,
  type ReplyDraftInput,
  type ReplyPreviewInput,
  type SelectablePublicSourceDto,
  type TicketCloseInput,
  type TicketDraftInput,
  type TicketDraftMode,
  type TicketDto,
  type TicketEditInput,
  type TicketEventAction,
  type TicketEventDto,
  type TicketListPageDto,
  type TicketListQuery,
  type TicketSourceRefDto,
  type TicketStatus,
  type TicketSummaryDto,
} from "../contracts/tickets.ts";
import { resolveTicketServices } from "./composition/tickets.ts";
import {
  connectBeforeDeadline,
  setDeadlineStatementTimeout,
} from "./db/deadline.ts";
import { GenerationError } from "./gemini-generation-adapter.ts";
import type { GenerationPermitPool } from "./generation-permits.ts";
import type { DefaultStaffTarget } from "./ticket-config.ts";
import {
  buildCanonicalTicketSubmissionSnapshot,
  TICKET_DRAFT_CONFIG_KEY,
  type TicketDraftAiInput,
  type TicketDraftAiResult,
  type TicketDraftProvider,
} from "./ticket-draft-adapter.ts";
import { TicketError } from "./ticket-errors.ts";
import {
  buildCanonicalTicketReplySnapshot,
  TICKET_REPLY_CONFIG_KEY,
  type TicketReplyAiInput,
  type TicketReplyAiResult,
  type TicketReplyProvider,
  type TicketReplySourceInput,
} from "./ticket-reply-adapter.ts";

export { productionInFlightTicketDrafts } from "./composition/tickets.ts";

export type AdvisoryTicketServices = {
  pool: Pool;
  draftProvider: () => TicketDraftProvider;
  replyProvider?: () => TicketReplyProvider;
  retrieveReplySources?: (
    ctx: RequestContext,
    query: string,
    referenceAt: Date,
    signal?: AbortSignal,
    deadlineAt?: number,
  ) => Promise<RetrievedChunk[]>;
  permits: GenerationPermitPool;
  inFlightActors: Set<string>;
  defaultStaffTarget: () => DefaultStaffTarget | null;
  now: () => Date;
  deadlineMs?: number;
};

export type ResolvedAdvisoryTicketServices = AdvisoryTicketServices & {
  replyProvider: () => TicketReplyProvider;
  retrieveReplySources: (
    ctx: RequestContext,
    query: string,
    referenceAt: Date,
    signal?: AbortSignal,
    deadlineAt?: number,
  ) => Promise<RetrievedChunk[]>;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROMPT_TOKENS = 7_680;
const MAX_OUTPUT_TOKENS = 1_024;
const MAX_INT4 = 2_147_483_647;
const DEFAULT_DEADLINE_MS = 60_000;
const SESSION_IDLE_TIMEOUT_MS = 30 * 60_000;
const PREVIEW_RATE_LIMIT_PER_WINDOW = 20;
const PREVIEW_RATE_LIMIT_WINDOW_MS = 5 * 60_000;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function isLockNotAvailableError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === "55P03"
  );
}

async function beginWithLockTimeout(
  client: Pick<PoolClient, "query">,
  onBegin: () => void,
  lockTimeoutMs = 3_000,
): Promise<void> {
  const safeTimeout = Math.max(1, Math.min(3_000, Math.floor(lockTimeoutMs)));
  await client.query("BEGIN");
  onBegin();
  await client.query("SELECT set_config('lock_timeout', $1, true)", [
    `${safeTimeout}ms`,
  ]);
}

type SessionRow = {
  createdAt: Date;
  expiresAt: Date;
  lastSeenAt: Date;
};

async function lockAndFetchSession(
  client: Pick<PoolClient, "query">,
  sessionBindingHash: string,
  actorId: string,
): Promise<SessionRow> {
  const res = await client.query<SessionRow>(
    `SELECT s.created_at AS "createdAt",
            s.expires_at AS "expiresAt",
            s.last_seen_at AS "lastSeenAt"
     FROM public.auth_sessions s
     WHERE s.token_hash = $1
       AND s.user_id = $2
       AND s.status = 'authenticated'
     FOR SHARE OF s`,
    [sessionBindingHash, actorId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new TicketError("UNAUTHENTICATED");
  }
  return row;
}

function isSessionValidAt(session: SessionRow, at: Date): boolean {
  const t = at.getTime();
  return (
    t >= session.createdAt.getTime() &&
    session.expiresAt.getTime() > t &&
    session.lastSeenAt.getTime() > t - SESSION_IDLE_TIMEOUT_MS
  );
}

function verifySessionAt(
  session: SessionRow,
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

async function verifyReadActor(
  client: Pick<PoolClient, "query">,
  ctx: RequestContext,
  at: Date,
): Promise<void> {
  const {
    rows: [actor],
  } = await client.query<{ role: string }>(
    `SELECT u.role
     FROM public.auth_sessions s
     JOIN public.users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.user_id = $2
       AND s.status = 'authenticated' AND u.active
       AND s.created_at <= $3 AND s.expires_at > $3
       AND s.last_seen_at > $3 - interval '30 minutes'`,
    [ctx.sessionBindingHash, ctx.actor.id, at],
  );
  if (!actor) throw new TicketError("UNAUTHENTICATED");
  if (actor.role !== ctx.actor.role) throw new TicketError("FORBIDDEN");
}

async function resolveDefaultStaffUserId(
  client: Pick<PoolClient, "query">,
  target: DefaultStaffTarget,
): Promise<string> {
  if (target.kind === "user_id") {
    return target.userId;
  }
  const res = await client.query<{ id: string }>(
    `SELECT id
     FROM public.users
     WHERE issuer = $1
       AND subject = $2`,
    [target.issuer, target.subject],
  );
  const id = res.rows[0]?.id;
  if (!id) {
    throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
  }
  return id;
}

type ActorLockRequirement = {
  userId: string;
  expectedRole: "student" | "staff";
  inactiveError?: "UNAUTHENTICATED" | "DEFAULT_STAFF_UNAVAILABLE";
  wrongRoleError?: "FORBIDDEN" | "DEFAULT_STAFF_UNAVAILABLE";
};

async function lockAndVerifyActors(
  client: Pick<PoolClient, "query">,
  requirements: readonly ActorLockRequirement[],
): Promise<void> {
  const ids = Array.from(new Set(requirements.map((r) => r.userId))).sort();
  if (ids.length === 0) return;
  const rows = (
    await client.query<{
      id: string;
      role: string;
      active: boolean;
    }>(
      `SELECT id, role, active
       FROM public.users
       WHERE id = ANY($1::uuid[])
       ORDER BY id ASC
       FOR SHARE`,
      [ids],
    )
  ).rows;
  const byId = new Map(rows.map((r) => [r.id, r]));

  for (const req of requirements) {
    const row = byId.get(req.userId);
    if (!row || !row.active) {
      throw new TicketError(req.inactiveError ?? "UNAUTHENTICATED");
    }
    if (row.role !== req.expectedRole) {
      throw new TicketError(req.wrongRoleError ?? "FORBIDDEN");
    }
  }
}

async function lockAndVerifyActorAndStaff(
  client: Pick<PoolClient, "query">,
  actorId: string,
  staffId: string | null,
): Promise<void> {
  const reqs: ActorLockRequirement[] = [
    { userId: actorId, expectedRole: "student" },
  ];
  if (staffId !== null) {
    if (staffId === actorId) {
      throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
    }
    reqs.push({
      userId: staffId,
      expectedRole: "staff",
      inactiveError: "DEFAULT_STAFF_UNAVAILABLE",
      wrongRoleError: "DEFAULT_STAFF_UNAVAILABLE",
    });
  }
  await lockAndVerifyActors(client, reqs);
}

type LockedConfirmationRow = {
  id: string;
  actorId: string;
  sessionBindingHash: string;
  ticketId: string;
  action: string;
  expectedRevision: number;
  content: string;
  contentSha256: string;
  tokenSha256: string;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
  revokedAt: Date | null;
  composerGeneration: number | null;
};

async function lockOpenConfirmationsForTicketAction(
  client: Pick<PoolClient, "query">,
  ticketId: string,
  action: ConfirmationAction,
): Promise<LockedConfirmationRow[]> {
  return (
    await client.query<LockedConfirmationRow>(
      `SELECT id,
              actor_id AS "actorId",
              session_binding_hash AS "sessionBindingHash",
              ticket_id AS "ticketId",
              action,
              expected_revision AS "expectedRevision",
              content,
              content_sha256 AS "contentSha256",
              token_sha256 AS "tokenSha256",
              created_at AS "createdAt",
              expires_at AS "expiresAt",
              consumed_at AS "consumedAt",
              revoked_at AS "revokedAt",
              composer_generation::double precision AS "composerGeneration"
       FROM public.action_confirmations
       WHERE ticket_id = $1
         AND action = $2
         AND consumed_at IS NULL
         AND revoked_at IS NULL
       ORDER BY id ASC
       FOR UPDATE`,
      [ticketId, action],
    )
  ).rows;
}

async function verifyConfirmationReplaySession(
  client: Pick<PoolClient, "query">,
  ticketId: string,
  action: ConfirmationAction,
  ctx: RequestContext,
  tokenSha256: string,
): Promise<void> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM public.action_confirmations
     WHERE ticket_id = $1 AND action = $2 AND actor_id = $3
       AND session_binding_hash = $4 AND token_sha256 = $5
       AND consumed_at IS NOT NULL`,
    [ticketId, action, ctx.actor.id, ctx.sessionBindingHash, tokenSha256],
  );
  if (!rowCount) throw new TicketError("CONFIRMATION_INVALID");
}

async function loadReplyDraftProvenance(
  client: Pick<PoolClient, "query">,
  draftId: string,
  ticket: TicketDbRow,
  ctx: RequestContext,
): Promise<string[]> {
  const { rows } = await client.query<{ documentVersionId: string | null }>(
    `SELECT p.document_version_id AS "documentVersionId"
     FROM public.ticket_reply_drafts d
     LEFT JOIN public.ticket_reply_draft_provenance p ON p.draft_id = d.id
     WHERE d.id = $1 AND d.ticket_id = $2 AND d.actor_id = $3
       AND d.session_binding_hash = $4 AND d.expected_revision = $5`,
    [draftId, ticket.id, ctx.actor.id, ctx.sessionBindingHash, ticket.revision],
  );
  if (!rows.length) throw new TicketError("INVALID_INPUT");
  return rows.flatMap(({ documentVersionId }) =>
    documentVersionId ? [documentVersionId] : [],
  );
}

type LockedVersionRow = {
  id: string;
  status: string;
  accessLevel: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

async function lockDocumentVersionsById(
  client: Pick<PoolClient, "query">,
  versionIds: readonly string[],
): Promise<LockedVersionRow[]> {
  const sortedIds = Array.from(new Set(versionIds)).sort();
  if (sortedIds.length === 0) {
    return [];
  }
  const rows = (
    await client.query<LockedVersionRow>(
      `SELECT v.id,
              v.status,
              v.access_level AS "accessLevel",
              v.effective_from AS "effectiveFrom",
              v.effective_to AS "effectiveTo"
       FROM public.document_versions v
       WHERE v.id = ANY($1::uuid[])
       ORDER BY v.id ASC
       FOR SHARE OF v`,
      [sortedIds],
    )
  ).rows;
  if (rows.length !== sortedIds.length) {
    throw new TicketError("INVALID_INPUT");
  }
  return rows;
}

function validateContext(ctx: RequestContext): {
  actorId: string;
  role: "student" | "staff";
  now: Date;
} {
  if (
    !ctx?.actor?.id ||
    !UUID_RE.test(ctx.actor.id) ||
    !ctx.sessionBindingHash ||
    !["student", "staff"].includes(ctx.actor.role) ||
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

function isVersionReadable(
  row: {
    status: string;
    accessLevel: string;
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
  },
  at: Date,
): boolean {
  if (row.status !== "published" || row.accessLevel !== "public") {
    return false;
  }
  if (row.effectiveFrom && row.effectiveFrom.getTime() > at.getTime()) {
    return false;
  }
  if (row.effectiveTo && at.getTime() >= row.effectiveTo.getTime()) {
    return false;
  }
  return true;
}

function awaitWithSignal<T>(
  factory: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new GenerationError("GENERATION_UNAVAILABLE"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new GenerationError("GENERATION_UNAVAILABLE"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(factory)
      .then(
        (val) => {
          signal.removeEventListener("abort", onAbort);
          resolve(val);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
  });
}

type TicketDbRow = {
  id: string;
  ownerId: string;
  assignedStaffId: string | null;
  title: string;
  body: string;
  revision: number;
  status: TicketStatus;
  draftMode: TicketDraftMode;
  createdAt: Date;
  updatedAt: Date;
  submittedAt: Date | null;
  answeredAt: Date | null;
  closedAt: Date | null;
};

type SourceRow = {
  ticketId?: string;
  eventId?: string;
  documentVersionId: string;
  documentTitle: string;
  version: number;
  status: string;
  accessLevel: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

function projectSourceRef(row: SourceRow, at: Date): TicketSourceRefDto {
  if (!isVersionReadable(row, at)) {
    return {
      documentVersionId: null,
      documentTitle: TICKET_REDACTED_SOURCE_TITLE,
      version: null,
      redacted: true,
    };
  }
  return {
    documentVersionId: row.documentVersionId,
    documentTitle: row.documentTitle,
    version: row.version,
    redacted: false,
  };
}

function buildSummaryDto(
  row: TicketDbRow,
  sourceRefs: TicketSourceRefDto[],
  contentRedacted: boolean,
): TicketSummaryDto {
  const hasRedactedSources = sourceRefs.some((ref) => ref.redacted);
  return {
    id: row.id,
    title: contentRedacted ? TICKET_REDACTED_CONTENT_MESSAGE : row.title,
    status: row.status,
    revision: row.revision,
    draftMode: row.draftMode,
    sourceRefCount: sourceRefs.length,
    contentRedacted,
    hasRedactedSources,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    answeredAt: row.answeredAt ? row.answeredAt.toISOString() : null,
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
  };
}

export async function createTicketDraft(
  ctx: RequestContext,
  input: TicketDraftInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }

  let parsed: ReturnType<typeof parseTicketDraftInput>;
  try {
    parsed = parseTicketDraftInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const resolved = resolveTicketServices(supplied);

  let selectedMessages: Array<{
    id: string;
    role: "user" | "assistant";
    status: string | null;
    content: string;
  }> = [];
  let citedVersionIds: string[] = [];
  let messageCitationsMap = new Map<string, Set<string>>();
  let selectedSources: Array<{
    documentVersionId: string;
    documentTitle: string;
    version: number;
  }> = [];

  if (parsed.selectedMessageIds.length > 0 || parsed.sourceRefs.length > 0) {
    let readClient: PoolClient | undefined;
    let destroyRead = false;
    try {
      readClient = await resolved.pool.connect();

      if (parsed.selectedMessageIds.length > 0) {
        const msgResult = await readClient.query<{
          id: string;
          role: "user" | "assistant";
          status: string | null;
          content: string;
        }>(
          `SELECT m.id, m.role, m.status, m.content
           FROM public.chat_messages m
           JOIN public.chat_turns t
             ON t.id = m.turn_id AND t.conversation_id = m.conversation_id
           JOIN public.chat_conversations c
             ON c.id = m.conversation_id
           WHERE m.id = ANY($1::uuid[])
             AND c.owner_id = $2
           ORDER BY c.created_at ASC, c.id ASC, t.turn_number ASC,
                    CASE m.role WHEN 'user' THEN 0 ELSE 1 END, m.id ASC`,
          [parsed.selectedMessageIds, actorId],
        );

        if (msgResult.rows.length !== parsed.selectedMessageIds.length) {
          throw new TicketError("NOT_FOUND");
        }
        selectedMessages = msgResult.rows;

        const assistantIds = selectedMessages
          .filter((m) => m.role === "assistant")
          .map((m) => m.id);
        for (const msg of selectedMessages) {
          if (
            msg.role === "assistant" &&
            (msg.status === "blocked" || msg.status === "error")
          ) {
            throw new TicketError("INVALID_INPUT");
          }
        }

        if (assistantIds.length > 0) {
          const citResult = await readClient.query<{
            messageId: string;
            documentVersionId: string;
            status: string;
            accessLevel: string;
            effectiveFrom: Date | null;
            effectiveTo: Date | null;
          }>(
            `SELECT cc.message_id AS "messageId",
                    v.id AS "documentVersionId",
                    v.status,
                    v.access_level AS "accessLevel",
                    v.effective_from AS "effectiveFrom",
                    v.effective_to AS "effectiveTo"
             FROM public.chat_citations cc
             JOIN public.chunks ch ON ch.id = cc.chunk_id
             JOIN public.document_versions v ON v.id = ch.document_version_id
             WHERE cc.message_id = ANY($1::uuid[])
             ORDER BY cc.ordinal ASC`,
            [assistantIds],
          );

          const citedSet = new Set<string>();
          messageCitationsMap = new Map<string, Set<string>>();
          for (const cit of citResult.rows) {
            if (!isVersionReadable(cit, ctxNow)) {
              throw new TicketError("INVALID_INPUT");
            }
            citedSet.add(cit.documentVersionId);
            let set = messageCitationsMap.get(cit.messageId);
            if (!set) {
              set = new Set<string>();
              messageCitationsMap.set(cit.messageId, set);
            }
            set.add(cit.documentVersionId);
          }

          for (const msg of selectedMessages) {
            if (
              msg.role === "assistant" &&
              msg.status === "answered" &&
              (messageCitationsMap.get(msg.id)?.size ?? 0) === 0
            ) {
              throw new TicketError("INVALID_INPUT");
            }
          }
          citedVersionIds = Array.from(citedSet);
        }
      }

      if (parsed.sourceRefs.length > 0) {
        const srcResult = await readClient.query<{
          documentVersionId: string;
          documentTitle: string;
          version: number;
          status: string;
          accessLevel: string;
          effectiveFrom: Date | null;
          effectiveTo: Date | null;
        }>(
          `SELECT v.id AS "documentVersionId",
                  d.title AS "documentTitle",
                  v.version,
                  v.status,
                  v.access_level AS "accessLevel",
                  v.effective_from AS "effectiveFrom",
                  v.effective_to AS "effectiveTo"
           FROM public.document_versions v
           JOIN public.documents d ON d.id = v.document_id
           WHERE v.id = ANY($1::uuid[])`,
          [parsed.sourceRefs],
        );

        const byId = new Map(
          srcResult.rows.map((r) => [r.documentVersionId, r]),
        );
        if (byId.size !== parsed.sourceRefs.length) {
          throw new TicketError("INVALID_INPUT");
        }
        selectedSources = parsed.sourceRefs.map((id) => {
          const row = byId.get(id);
          if (!row || !isVersionReadable(row, ctxNow)) {
            throw new TicketError("INVALID_INPUT");
          }
          return {
            documentVersionId: row.documentVersionId,
            documentTitle: row.documentTitle,
            version: row.version,
          };
        });
      }
    } catch (error) {
      if (error instanceof TicketError) throw error;
      destroyRead = true;
      throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
        cause: error,
      });
    } finally {
      readClient?.release(destroyRead);
    }
  }

  let finalTitle = parsed.title ?? "";
  let finalBody = parsed.body ?? "";
  let aiResult: TicketDraftAiResult | null = null;
  let aiLatencyMs: number | null = null;

  if (parsed.useAi) {
    if (resolved.inFlightActors.has(actorId)) {
      throw new TicketError("TICKET_BUSY");
    }
    resolved.inFlightActors.add(actorId);
    try {
      const releasePermit = resolved.permits.acquire();
      if (!releasePermit) {
        throw new TicketError("TICKET_CAPACITY");
      }
      try {
        const aiStartedAt = performance.now();
        const deadlineMs = resolved.deadlineMs ?? DEFAULT_DEADLINE_MS;
        const deadlineSignal = AbortSignal.timeout(
          Number.isFinite(deadlineMs) && deadlineMs > 0
            ? deadlineMs
            : DEFAULT_DEADLINE_MS,
        );

        let provider: TicketDraftProvider;
        try {
          provider = resolved.draftProvider();
        } catch (error) {
          throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
            cause: error,
          });
        }

        const aiInput: TicketDraftAiInput = {
          draftTitleHint: parsed.title,
          draftBodyHint: parsed.body,
          selectedMessages: selectedMessages.map((m) => ({
            role: m.role,
            content: m.content,
          })),
          selectedSourceTitles: selectedSources.map((s) => s.documentTitle),
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        };

        try {
          const tokenCount = await awaitWithSignal(
            () => provider.countTokens(aiInput, deadlineSignal),
            deadlineSignal,
          );
          if (!Number.isSafeInteger(tokenCount) || tokenCount < 0) {
            throw new TicketError("AI_DRAFT_UNAVAILABLE");
          }
          if (tokenCount > MAX_PROMPT_TOKENS) {
            throw new TicketError("INVALID_INPUT");
          }

          aiResult = await awaitWithSignal(
            () => provider.generateDraft(aiInput, deadlineSignal),
            deadlineSignal,
          );
          aiLatencyMs = Math.min(
            MAX_INT4,
            Math.max(0, Math.round(performance.now() - aiStartedAt)),
          );
          finalTitle = aiResult.title;
          finalBody = aiResult.body;
        } catch (error) {
          if (error instanceof TicketError) throw error;
          if (error instanceof GenerationError) {
            if (error.code === "GENERATION_BLOCKED") {
              throw new TicketError("AI_DRAFT_BLOCKED", undefined, {
                cause: error,
              });
            }
            if (error.code === "GENERATION_RATE_LIMITED") {
              throw new TicketError("TICKET_CAPACITY", undefined, {
                cause: error,
              });
            }
            throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
              cause: error,
            });
          }
          throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
            cause: error,
          });
        }
      } finally {
        releasePermit();
      }
    } finally {
      resolved.inFlightActors.delete(actorId);
    }
  }

  let writeClient: PoolClient | undefined;
  let inTx = false;
  let destroyWrite = false;
  try {
    writeClient = await resolved.pool.connect();
    await beginWithLockTimeout(writeClient, () => {
      inTx = true;
    });

    const allVersionIds = Array.from(
      new Set([...parsed.sourceRefs, ...citedVersionIds]),
    ).sort();

    let lockedVersionRows: Array<{
      id: string;
      status: string;
      accessLevel: string;
      effectiveFrom: Date | null;
      effectiveTo: Date | null;
    }> = [];
    if (allVersionIds.length > 0) {
      lockedVersionRows = (
        await writeClient.query<{
          id: string;
          status: string;
          accessLevel: string;
          effectiveFrom: Date | null;
          effectiveTo: Date | null;
        }>(
          `SELECT id,
                  status,
                  access_level AS "accessLevel",
                  effective_from AS "effectiveFrom",
                  effective_to AS "effectiveTo"
           FROM public.document_versions
           WHERE id = ANY($1::uuid[])
           ORDER BY id ASC
           FOR SHARE`,
          [allVersionIds],
        )
      ).rows;

      if (lockedVersionRows.length !== allVersionIds.length) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    const writeNow = resolved.now();
    const effectiveCheckAt = new Date(
      Math.max(ctxNow.getTime(), writeNow.getTime()),
    );
    for (const ver of lockedVersionRows) {
      if (!isVersionReadable(ver, effectiveCheckAt)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    if (parsed.useAi && parsed.selectedMessageIds.length > 0) {
      const recheckMsgs = await writeClient.query<{
        id: string;
        role: "user" | "assistant";
        status: string | null;
      }>(
        `SELECT m.id, m.role, m.status
         FROM public.chat_messages m
         JOIN public.chat_conversations c ON c.id = m.conversation_id
         WHERE m.id = ANY($1::uuid[])
           AND c.owner_id = $2`,
        [parsed.selectedMessageIds, actorId],
      );
      if (recheckMsgs.rows.length !== parsed.selectedMessageIds.length) {
        throw new TicketError("INVALID_INPUT");
      }
      const recheckAssistantIds = recheckMsgs.rows
        .filter((m) => m.role === "assistant")
        .map((m) => m.id);
      if (recheckAssistantIds.length > 0) {
        const recheckCits = await writeClient.query<{
          messageId: string;
          documentVersionId: string;
        }>(
          `SELECT cc.message_id AS "messageId",
                  ch.document_version_id AS "documentVersionId"
           FROM public.chat_citations cc
           JOIN public.chunks ch ON ch.id = cc.chunk_id
           WHERE cc.message_id = ANY($1::uuid[])`,
          [recheckAssistantIds],
        );
        const lockedSet = new Set(allVersionIds);
        const recheckCountByMsg = new Map<string, number>();
        for (const row of recheckCits.rows) {
          if (!lockedSet.has(row.documentVersionId)) {
            throw new TicketError("INVALID_INPUT");
          }
          recheckCountByMsg.set(
            row.messageId,
            (recheckCountByMsg.get(row.messageId) ?? 0) + 1,
          );
        }
        for (const msg of recheckMsgs.rows) {
          if (
            msg.role === "assistant" &&
            (msg.status === "blocked" ||
              msg.status === "error" ||
              (msg.status === "answered" &&
                (recheckCountByMsg.get(msg.id) ?? 0) === 0))
          ) {
            throw new TicketError("INVALID_INPUT");
          }
        }
      }
    }

    const ticketInsert = await writeClient.query<TicketDbRow>(
      `INSERT INTO public.advisory_tickets (
         owner_id, title, body, revision, status, draft_mode,
         config_key, ai_model_id, ai_input_tokens, ai_output_tokens, ai_latency_ms,
         created_at, updated_at
       )
       VALUES ($1, $2, $3, 1, 'draft', $4, $5, $6, $7, $8, $9, $10, $10)
       RETURNING id,
                 owner_id AS "ownerId",
                 assigned_staff_id AS "assignedStaffId",
                 title,
                 body,
                 revision,
                 status,
                 draft_mode AS "draftMode",
                 created_at AS "createdAt",
                 updated_at AS "updatedAt",
                 submitted_at AS "submittedAt",
                 answered_at AS "answeredAt",
                 closed_at AS "closedAt"`,
      [
        actorId,
        finalTitle,
        finalBody,
        parsed.useAi ? "ai_assisted" : "manual",
        parsed.useAi ? TICKET_DRAFT_CONFIG_KEY : null,
        aiResult ? aiResult.modelId : null,
        aiResult ? aiResult.inputTokens : null,
        aiResult ? aiResult.outputTokens : null,
        aiLatencyMs,
        writeNow,
      ],
    );
    const ticketRow = ticketInsert.rows[0]!;

    for (const [index, src] of selectedSources.entries()) {
      await writeClient.query(
        `INSERT INTO public.advisory_ticket_sources (ticket_id, ordinal, document_version_id)
         VALUES ($1, $2, $3)`,
        [ticketRow.id, index + 1, src.documentVersionId],
      );
    }

    if (parsed.useAi && allVersionIds.length > 0) {
      for (const docVersionId of allVersionIds) {
        await writeClient.query(
          `INSERT INTO public.advisory_ticket_dependencies (ticket_id, document_version_id)
           VALUES ($1, $2)`,
          [ticketRow.id, docVersionId],
        );
      }
    }

    const eventInsert = await writeClient.query<{
      id: string;
      action: TicketEventAction;
      ticketRevision: number;
      createdAt: Date;
    }>(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision,
         idempotency_key, request_sha256, created_at
       )
       VALUES ($1, $2, 'draft_created', NULL, 1, NULL, NULL, $3)
       RETURNING id, action, ticket_revision AS "ticketRevision", created_at AS "createdAt"`,
      [ticketRow.id, actorId, writeNow],
    );
    const eventRow = eventInsert.rows[0]!;

    await writeClient.query("COMMIT");
    inTx = false;

    const sourceRefs: TicketSourceRefDto[] = selectedSources.map((s) => ({
      documentVersionId: s.documentVersionId,
      documentTitle: s.documentTitle,
      version: s.version,
      redacted: false,
    }));
    const events: TicketEventDto[] = [
      {
        id: eventRow.id,
        action: eventRow.action,
        actorRole: "student",
        ticketRevision: eventRow.ticketRevision,
        content: null,
        contentRedacted: false,
        sourceRefs: [],
        createdAt: eventRow.createdAt.toISOString(),
      },
    ];
    return {
      ...buildSummaryDto(ticketRow, sourceRefs, false),
      body: ticketRow.body,
      sourceRefs,
      events,
    };
  } catch (error) {
    if (writeClient && inTx) {
      await writeClient.query("ROLLBACK").catch(() => {
        destroyWrite = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    writeClient?.release(destroyWrite);
  }
}

async function loadTicketDetailWithClient(
  client: Pick<PoolClient, "query">,
  ticketRow: TicketDbRow,
  role: "student" | "staff",
  at: Date,
  options?: { replayStatus?: "answered" },
): Promise<TicketDto> {
  const depCheck = await client.query<{ hasUnreadable: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM public.advisory_ticket_dependencies dep
       JOIN public.document_versions v ON v.id = dep.document_version_id
       WHERE dep.ticket_id = $1
         AND NOT (
           v.status = 'published'
           AND v.access_level = 'public'
           AND (v.effective_from IS NULL OR v.effective_from <= $2)
           AND (v.effective_to IS NULL OR $2 < v.effective_to)
         )
     ) AS "hasUnreadable"`,
    [ticketRow.id, at],
  );
  const contentRedacted = Boolean(depCheck.rows[0]?.hasUnreadable);

  const srcRows = (
    await client.query<SourceRow>(
      `SELECT s.document_version_id AS "documentVersionId",
              d.title AS "documentTitle",
              v.version,
              v.status,
              v.access_level AS "accessLevel",
              v.effective_from AS "effectiveFrom",
              v.effective_to AS "effectiveTo"
       FROM public.advisory_ticket_sources s
       JOIN public.document_versions v ON v.id = s.document_version_id
       JOIN public.documents d ON d.id = v.document_id
       WHERE s.ticket_id = $1
       ORDER BY s.ordinal ASC`,
      [ticketRow.id],
    )
  ).rows;
  const sourceRefs = srcRows.map((row) => projectSourceRef(row, at));

  const eventQuery =
    role === "staff"
      ? `SELECT e.id,
                e.action,
                e.ticket_revision AS "ticketRevision",
                e.content,
                e.created_at AS "createdAt"
         FROM public.ticket_events e
         WHERE e.ticket_id = $1
           AND e.action IN ('submitted', 'answered', 'closed')
         ORDER BY e.ticket_revision ASC, e.created_at ASC, e.id ASC`
      : `SELECT e.id,
                e.action,
                e.ticket_revision AS "ticketRevision",
                e.content,
                e.created_at AS "createdAt"
         FROM public.ticket_events e
         WHERE e.ticket_id = $1
         ORDER BY e.ticket_revision ASC, e.created_at ASC, e.id ASC`;

  const rawEventRows = (
    await client.query<{
      id: string;
      action: TicketEventAction;
      ticketRevision: number;
      content: string | null;
      createdAt: Date;
    }>(eventQuery, [ticketRow.id])
  ).rows;

  const answeredEvent =
    options?.replayStatus === "answered"
      ? rawEventRows.find((ev) => ev.action === "answered")
      : undefined;
  const eventRows = answeredEvent
    ? rawEventRows.filter(
        (ev) => ev.ticketRevision <= answeredEvent.ticketRevision,
      )
    : rawEventRows;

  const eventIds = eventRows.map((e) => e.id);
  const eventSourceMap = new Map<string, TicketSourceRefDto[]>();
  const redactedAnsweredEventIds = new Set<string>();
  if (eventIds.length > 0) {
    const evSrcRows = (
      await client.query<SourceRow>(
        `SELECT es.event_id AS "eventId",
                es.document_version_id AS "documentVersionId",
                d.title AS "documentTitle",
                v.version,
                v.status,
                v.access_level AS "accessLevel",
                v.effective_from AS "effectiveFrom",
                v.effective_to AS "effectiveTo"
         FROM public.ticket_event_sources es
         JOIN public.document_versions v ON v.id = es.document_version_id
         JOIN public.documents d ON d.id = v.document_id
         WHERE es.event_id = ANY($1::uuid[])
         ORDER BY es.ordinal ASC`,
        [eventIds],
      )
    ).rows;
    for (const row of evSrcRows) {
      const evId = row.eventId!;
      let list = eventSourceMap.get(evId);
      if (!list) {
        list = [];
        eventSourceMap.set(evId, list);
      }
      list.push(projectSourceRef(row, at));
    }

    const answeredIds = eventRows
      .filter((ev) => ev.action === "answered")
      .map((ev) => ev.id);
    if (answeredIds.length > 0) {
      const evDepRows = (
        await client.query<{ eventId: string }>(
          `SELECT DISTINCT dep.event_id AS "eventId"
           FROM public.ticket_event_dependencies dep
           JOIN public.document_versions v ON v.id = dep.document_version_id
           WHERE dep.event_id = ANY($1::uuid[])
             AND NOT (
               v.status = 'published'
               AND v.access_level = 'public'
               AND (v.effective_from IS NULL OR v.effective_from <= $2)
               AND (v.effective_to IS NULL OR $2 < v.effective_to)
             )`,
          [answeredIds, at],
        )
      ).rows;
      for (const r of evDepRows) {
        redactedAnsweredEventIds.add(r.eventId);
      }
    }
  }

  const events: TicketEventDto[] = eventRows.map((ev) => {
    const evSources = eventSourceMap.get(ev.id) ?? [];
    const hasRedactedEvSrc = evSources.some((s) => s.redacted);
    const evContentRedacted =
      ev.content !== null &&
      (((ev.action === "submitted" || ev.action === "answered") &&
        contentRedacted) ||
        (ev.action === "answered" && redactedAnsweredEventIds.has(ev.id)) ||
        hasRedactedEvSrc);
    return {
      id: ev.id,
      action: ev.action,
      actorRole: ev.action === "answered" ? "staff" : "student",
      ticketRevision: ev.ticketRevision,
      content: evContentRedacted
        ? TICKET_EVENT_REDACTED_CONTENT_MESSAGE
        : ev.content,
      contentRedacted: evContentRedacted,
      sourceRefs: evSources,
      createdAt: ev.createdAt.toISOString(),
    };
  });

  const projectedRow: TicketDbRow = answeredEvent
    ? {
        ...ticketRow,
        status: "answered",
        revision: answeredEvent.ticketRevision,
        closedAt: null,
        updatedAt: ticketRow.answeredAt ?? answeredEvent.createdAt,
      }
    : ticketRow;

  return {
    ...buildSummaryDto(projectedRow, sourceRefs, contentRedacted),
    body: contentRedacted ? TICKET_REDACTED_CONTENT_MESSAGE : projectedRow.body,
    sourceRefs,
    events,
  };
}

export async function editTicketDraft(
  ctx: RequestContext,
  ticketId: string,
  input: TicketEditInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: ReturnType<typeof parseTicketEditInput>;
  try {
    parsed = parseTicketEditInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const resolved = resolveTicketServices(supplied);
  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await beginWithLockTimeout(client, () => {
      inTx = true;
    });

    const sessionRow = await lockAndFetchSession(
      client,
      ctx.sessionBindingHash,
      actorId,
    );

    const currentResult = await client.query<TicketDbRow>(
      `SELECT id,
              owner_id AS "ownerId",
              assigned_staff_id AS "assignedStaffId",
              title,
              body,
              revision,
              status,
              draft_mode AS "draftMode",
              created_at AS "createdAt",
              updated_at AS "updatedAt",
              submitted_at AS "submittedAt",
              answered_at AS "answeredAt",
              closed_at AS "closedAt"
       FROM public.advisory_tickets
       WHERE id = $1
         AND owner_id = $2
       FOR UPDATE`,
      [ticketId, actorId],
    );
    const current = currentResult.rows[0];
    if (!current || current.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }
    if (
      current.status !== "draft" ||
      current.revision !== parsed.expectedRevision ||
      current.revision >= TICKET_MAX_MUTABLE_REVISION
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await lockOpenConfirmationsForTicketAction(
      client,
      current.id,
      "submit_ticket",
    );
    await lockAndVerifyActorAndStaff(client, actorId, null);

    let lockedVersionRows: LockedVersionRow[] = [];
    if (parsed.sourceRefs !== undefined && parsed.sourceRefs.length > 0) {
      lockedVersionRows = await lockDocumentVersionsById(
        client,
        parsed.sourceRefs,
      );
    }

    const writeNow = resolved.now();
    const effectiveCheckAt = new Date(
      Math.max(ctxNow.getTime(), writeNow.getTime()),
    );
    const updatedAt = new Date(
      Math.max(
        ctxNow.getTime(),
        writeNow.getTime(),
        current.updatedAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, effectiveCheckAt)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    for (const ver of lockedVersionRows) {
      if (!isVersionReadable(ver, effectiveCheckAt)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    const nextTitle = parsed.title ?? current.title;
    const nextBody = parsed.body ?? current.body;

    const updatedResult = await client.query<TicketDbRow>(
      `UPDATE public.advisory_tickets
       SET title = $1,
           body = $2,
           revision = revision + 1,
           updated_at = $3
       WHERE id = $4
         AND owner_id = $5
         AND status = 'draft'
         AND revision = $6
       RETURNING id,
                 owner_id AS "ownerId",
                 assigned_staff_id AS "assignedStaffId",
                 title,
                 body,
                 revision,
                 status,
                 draft_mode AS "draftMode",
                 created_at AS "createdAt",
                 updated_at AS "updatedAt",
                 submitted_at AS "submittedAt",
                 answered_at AS "answeredAt",
                 closed_at AS "closedAt"`,
      [
        nextTitle,
        nextBody,
        updatedAt,
        ticketId,
        actorId,
        parsed.expectedRevision,
      ],
    );
    const updatedRow = updatedResult.rows[0];
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    if (parsed.sourceRefs !== undefined) {
      await client.query(
        `DELETE FROM public.advisory_ticket_sources WHERE ticket_id = $1`,
        [ticketId],
      );
      for (const [index, docVerId] of parsed.sourceRefs.entries()) {
        await client.query(
          `INSERT INTO public.advisory_ticket_sources (ticket_id, ordinal, document_version_id)
           VALUES ($1, $2, $3)`,
          [ticketId, index + 1, docVerId],
        );
      }
    }

    await client.query(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision,
         idempotency_key, request_sha256, created_at
       )
       VALUES ($1, $2, 'draft_updated', NULL, $3, NULL, NULL, $4)`,
      [ticketId, actorId, updatedRow.revision, updatedAt],
    );

    await client.query(
      `UPDATE public.action_confirmations
       SET revoked_at = GREATEST(created_at, $1)
       WHERE ticket_id = $2
         AND action = 'submit_ticket'
         AND consumed_at IS NULL
         AND revoked_at IS NULL`,
      [updatedAt, ticketId],
    );

    const detail = await loadTicketDetailWithClient(
      client,
      updatedRow,
      role,
      effectiveCheckAt,
    );
    await client.query("COMMIT");
    inTx = false;
    return detail;
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

export async function listTickets(
  ctx: RequestContext,
  query?: Partial<TicketListQuery>,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketListPageDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);

  const page = query?.page ?? 1;
  const pageSize = query?.pageSize ?? TICKET_LIST_DEFAULT_PAGE_SIZE;
  const status = query?.status ?? null;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > TICKET_LIST_MAX_PAGE ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > TICKET_LIST_MAX_PAGE_SIZE ||
    (status !== null && !TICKET_STATUSES.includes(status))
  ) {
    throw new TicketError("INVALID_INPUT");
  }

  const offset = (page - 1) * pageSize;
  const resolved = resolveTicketServices(supplied);

  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await client.query(
      "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    inTx = true;
    const effectiveReadAt = new Date(
      Math.max(ctxNow.getTime(), resolved.now().getTime()),
    );

    await verifyReadActor(client, ctx, effectiveReadAt);

    const whereClause =
      role === "student"
        ? `t.owner_id = $1 AND ($2::text IS NULL OR t.status = $2)`
        : `t.assigned_staff_id = $1 AND t.status IN ('submitted', 'answered', 'closed') AND ($2::text IS NULL OR t.status = $2)`;

    const countRes = await client.query<{ total: number }>(
      `SELECT count(*)::integer AS total
       FROM public.advisory_tickets t
       WHERE ${whereClause}`,
      [actorId, status],
    );
    const totalItems = countRes.rows[0]?.total ?? 0;

    if (totalItems === 0 || offset >= totalItems) {
      await client.query("COMMIT");
      inTx = false;
      return {
        items: [],
        pagination: { page, pageSize, totalItems },
      };
    }

    const rows = (
      await client.query<TicketDbRow>(
        `SELECT t.id,
                t.owner_id AS "ownerId",
                t.assigned_staff_id AS "assignedStaffId",
                t.title,
                t.body,
                t.revision,
                t.status,
                t.draft_mode AS "draftMode",
                t.created_at AS "createdAt",
                t.updated_at AS "updatedAt",
                t.submitted_at AS "submittedAt",
                t.answered_at AS "answeredAt",
                t.closed_at AS "closedAt"
         FROM public.advisory_tickets t
         WHERE ${whereClause}
         ORDER BY t.updated_at DESC, t.id DESC
         LIMIT $3 OFFSET $4`,
        [actorId, status, pageSize, offset],
      )
    ).rows;

    const ticketIds = rows.map((r) => r.id);
    const redactedTicketIds = new Set<string>();
    const sourcesByTicket = new Map<string, TicketSourceRefDto[]>();

    if (ticketIds.length > 0) {
      const depRows = (
        await client.query<{ ticketId: string }>(
          `SELECT DISTINCT dep.ticket_id AS "ticketId"
           FROM public.advisory_ticket_dependencies dep
           JOIN public.document_versions v ON v.id = dep.document_version_id
           WHERE dep.ticket_id = ANY($1::uuid[])
             AND NOT (
               v.status = 'published'
               AND v.access_level = 'public'
               AND (v.effective_from IS NULL OR v.effective_from <= $2)
               AND (v.effective_to IS NULL OR $2 < v.effective_to)
             )`,
          [ticketIds, effectiveReadAt],
        )
      ).rows;
      for (const r of depRows) {
        redactedTicketIds.add(r.ticketId);
      }

      const srcRows = (
        await client.query<SourceRow>(
          `SELECT s.ticket_id AS "ticketId",
                  s.document_version_id AS "documentVersionId",
                  d.title AS "documentTitle",
                  v.version,
                  v.status,
                  v.access_level AS "accessLevel",
                  v.effective_from AS "effectiveFrom",
                  v.effective_to AS "effectiveTo"
           FROM public.advisory_ticket_sources s
           JOIN public.document_versions v ON v.id = s.document_version_id
           JOIN public.documents d ON d.id = v.document_id
           WHERE s.ticket_id = ANY($1::uuid[])
           ORDER BY s.ordinal ASC`,
          [ticketIds],
        )
      ).rows;
      for (const row of srcRows) {
        const tid = row.ticketId!;
        let list = sourcesByTicket.get(tid);
        if (!list) {
          list = [];
          sourcesByTicket.set(tid, list);
        }
        list.push(projectSourceRef(row, effectiveReadAt));
      }
    }

    await client.query("COMMIT");
    inTx = false;
    return {
      items: rows.map((row) =>
        buildSummaryDto(
          row,
          sourcesByTicket.get(row.id) ?? [],
          redactedTicketIds.has(row.id),
        ),
      ),
      pagination: { page, pageSize, totalItems },
    };
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

export async function getTicket(
  ctx: RequestContext,
  ticketId: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  const resolved = resolveTicketServices(supplied);
  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await client.query(
      "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    inTx = true;
    const effectiveReadAt = new Date(
      Math.max(ctxNow.getTime(), resolved.now().getTime()),
    );

    await verifyReadActor(client, ctx, effectiveReadAt);

    const whereClause =
      role === "student"
        ? `id = $1 AND owner_id = $2`
        : `id = $1 AND assigned_staff_id = $2 AND status IN ('submitted', 'answered', 'closed')`;

    const ticketResult = await client.query<TicketDbRow>(
      `SELECT id,
              owner_id AS "ownerId",
              assigned_staff_id AS "assignedStaffId",
              title,
              body,
              revision,
              status,
              draft_mode AS "draftMode",
              created_at AS "createdAt",
              updated_at AS "updatedAt",
              submitted_at AS "submittedAt",
              answered_at AS "answeredAt",
              closed_at AS "closedAt"
       FROM public.advisory_tickets
       WHERE ${whereClause}`,
      [ticketId, actorId],
    );
    const ticketRow = ticketResult.rows[0];
    if (!ticketRow) {
      throw new TicketError("NOT_FOUND");
    }

    const detail = await loadTicketDetailWithClient(
      client,
      ticketRow,
      role,
      effectiveReadAt,
    );
    await client.query("COMMIT");
    inTx = false;
    return detail;
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

async function querySelectablePublicSources(
  pool: Pool,
  at: Date,
): Promise<SelectablePublicSourceDto[]> {
  return (
    await pool.query<SelectablePublicSourceDto>(
      `SELECT v.id AS "documentVersionId",
              d.title AS "documentTitle",
              v.version
       FROM public.document_versions v
       JOIN public.documents d ON d.id = v.document_id
       WHERE v.status = 'published'
         AND v.access_level = 'public'
         AND (v.effective_from IS NULL OR v.effective_from <= $1)
         AND (v.effective_to IS NULL OR $1 < v.effective_to)
       ORDER BY d.title ASC, v.version DESC, v.id ASC
       LIMIT 100`,
      [at],
    )
  ).rows;
}

export async function listSelectablePublicSources(
  ctx: RequestContext,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<SelectablePublicSourceDto[]> {
  const { role, now: ctxNow } = validateContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }

  const resolved = resolveTicketServices(supplied);
  try {
    return await querySelectablePublicSources(resolved.pool, ctxNow);
  } catch (error) {
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  }
}

export async function listSelectableReplySources(
  ctx: RequestContext,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<SelectablePublicSourceDto[]> {
  const { role, now: ctxNow } = validateContext(ctx);
  if (role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }

  const resolved = resolveTicketServices(supplied);
  try {
    return await querySelectablePublicSources(resolved.pool, ctxNow);
  } catch (error) {
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  }
}

export async function previewSubmission(
  ctx: RequestContext,
  ticketId: string,
  expectedRevision: number,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<ActionPreviewDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }
  if (
    typeof expectedRevision !== "number" ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 1 ||
    expectedRevision > MAX_INT4
  ) {
    throw new TicketError("INVALID_INPUT");
  }

  const resolved = resolveTicketServices(supplied);
  const staffTarget = resolved.defaultStaffTarget();
  if (!staffTarget) {
    throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
  }

  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await beginWithLockTimeout(client, () => {
      inTx = true;
    });

    const sessionRow = await lockAndFetchSession(
      client,
      ctx.sessionBindingHash,
      actorId,
    );

    const ticketResult = await client.query<TicketDbRow>(
      `SELECT id,
              owner_id AS "ownerId",
              assigned_staff_id AS "assignedStaffId",
              title,
              body,
              revision,
              status,
              draft_mode AS "draftMode",
              created_at AS "createdAt",
              updated_at AS "updatedAt",
              submitted_at AS "submittedAt",
              answered_at AS "answeredAt",
              closed_at AS "closedAt"
       FROM public.advisory_tickets
       WHERE id = $1
         AND owner_id = $2
       FOR UPDATE`,
      [ticketId, actorId],
    );
    const ticketRow = ticketResult.rows[0];
    if (!ticketRow || ticketRow.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }
    await lockOpenConfirmationsForTicketAction(
      client,
      ticketRow.id,
      "submit_ticket",
    );
    if (
      ticketRow.status !== "draft" ||
      ticketRow.revision !== expectedRevision ||
      ticketRow.revision > TICKET_MAX_SUBMIT_EXPECTED_REVISION
    ) {
      await lockAndVerifyActorAndStaff(client, actorId, null);
      verifySessionAt(sessionRow, ctxNow, resolved.now(), ticketRow.updatedAt);
      throw new TicketError("TICKET_CONFLICT");
    }

    const staffId = await resolveDefaultStaffUserId(client, staffTarget);
    await lockAndVerifyActorAndStaff(client, actorId, staffId);
    const rateAnchor = verifySessionAt(
      sessionRow,
      ctxNow,
      resolved.now(),
      ticketRow.updatedAt,
    );
    const rateWindowStart = new Date(
      rateAnchor.getTime() - PREVIEW_RATE_LIMIT_WINDOW_MS,
    );
    const recentCountRes = await client.query<{ cnt: number }>(
      `SELECT count(*)::integer AS cnt
       FROM public.action_confirmations
       WHERE actor_id = $1
         AND ticket_id = $2
         AND action = 'submit_ticket'
         AND created_at >= $3`,
      [actorId, ticketRow.id, rateWindowStart],
    );
    if ((recentCountRes.rows[0]?.cnt ?? 0) >= PREVIEW_RATE_LIMIT_PER_WINDOW) {
      throw new TicketError("TICKET_CAPACITY");
    }

    const depIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.advisory_ticket_dependencies
         WHERE ticket_id = $1`,
        [ticketRow.id],
      )
    ).rows.map((r) => r.documentVersionId);

    const ticketSourceRows = (
      await client.query<{
        ordinal: number;
        documentVersionId: string;
        documentTitle: string;
        version: number;
      }>(
        `SELECT s.ordinal,
                s.document_version_id AS "documentVersionId",
                d.title AS "documentTitle",
                v.version
         FROM public.advisory_ticket_sources s
         JOIN public.document_versions v ON v.id = s.document_version_id
         JOIN public.documents d ON d.id = v.document_id
         WHERE s.ticket_id = $1
         ORDER BY s.ordinal ASC`,
        [ticketRow.id],
      )
    ).rows;

    const lockedVersions = await lockDocumentVersionsById(client, [
      ...depIds,
      ...ticketSourceRows.map((s) => s.documentVersionId),
    ]);

    const previewNow = new Date(
      Math.max(
        ctxNow.getTime(),
        resolved.now().getTime(),
        ticketRow.updatedAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, previewNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    for (const ver of lockedVersions) {
      if (!isVersionReadable(ver, previewNow)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    const orderedSourceIds = ticketSourceRows.map((s) => s.documentVersionId);
    const snapshot = buildCanonicalTicketSubmissionSnapshot({
      title: ticketRow.title,
      body: ticketRow.body,
      sourceRefs: orderedSourceIds,
    });
    const previewContent = `${ticketRow.title}\n\n${ticketRow.body}`;
    const confirmationToken = randomBytes(32).toString("base64url");
    const tokenSha256 = sha256Hex(confirmationToken);
    const expiresAt = new Date(
      previewNow.getTime() + TICKET_CONFIRMATION_TTL_MS,
    );

    await client.query(
      `UPDATE public.action_confirmations
       SET revoked_at = GREATEST(created_at, $1)
       WHERE ticket_id = $2
         AND action = 'submit_ticket'
         AND consumed_at IS NULL
         AND revoked_at IS NULL`,
      [previewNow, ticketRow.id],
    );

    const insertConf = await client.query<{ id: string }>(
      `INSERT INTO public.action_confirmations (
         actor_id, session_binding_hash, ticket_id, action, expected_revision,
         content, content_sha256, token_sha256, created_at, expires_at
       )
       VALUES ($1, $2, $3, 'submit_ticket', $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        actorId,
        ctx.sessionBindingHash,
        ticketRow.id,
        ticketRow.revision,
        previewContent,
        snapshot.contentSha256,
        tokenSha256,
        previewNow,
        expiresAt,
      ],
    );
    const confirmationId = insertConf.rows[0]!.id;

    for (const [index, src] of ticketSourceRows.entries()) {
      await client.query(
        `INSERT INTO public.action_confirmation_sources (
           confirmation_id, ordinal, document_version_id
         )
         VALUES ($1, $2, $3)`,
        [confirmationId, index + 1, src.documentVersionId],
      );
    }

    await client.query("COMMIT");
    inTx = false;

    return {
      ticketId: ticketRow.id,
      action: "submit_ticket",
      revision: ticketRow.revision,
      title: ticketRow.title,
      body: ticketRow.body,
      content: previewContent,
      sourceRefs: ticketSourceRows.map((s) => ({
        documentVersionId: s.documentVersionId,
        documentTitle: s.documentTitle,
        version: s.version,
        redacted: false,
      })),
      contentHash: snapshot.contentSha256,
      confirmationToken,
      expiresAt: expiresAt.toISOString(),
    };
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

export async function submitTicket(
  ctx: RequestContext,
  ticketId: string,
  input: ConfirmActionInput,
  idempotencyKey: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: ConfirmActionInput;
  let validKey: string;
  try {
    parsed = parseConfirmActionInput(input);
    validKey = parseIdempotencyKey(idempotencyKey);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const tokenSha256 = sha256Hex(parsed.confirmationToken);
  const requestSha256 = sha256Hex(
    JSON.stringify({
      v: 1,
      action: "submit_ticket",
      ticketId: canonicalTicketId,
      expectedRevision: parsed.expectedRevision,
      contentHash: parsed.contentHash,
      tokenSha256,
    }),
  );

  const resolved = resolveTicketServices(supplied);
  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await beginWithLockTimeout(client, () => {
      inTx = true;
    });

    const sessionRow = await lockAndFetchSession(
      client,
      ctx.sessionBindingHash,
      actorId,
    );

    let ticketResult;
    try {
      ticketResult = await client.query<TicketDbRow>(
        `SELECT id,
                owner_id AS "ownerId",
                assigned_staff_id AS "assignedStaffId",
                title,
                body,
                revision,
                status,
                draft_mode AS "draftMode",
                created_at AS "createdAt",
                updated_at AS "updatedAt",
                submitted_at AS "submittedAt",
                answered_at AS "answeredAt",
                closed_at AS "closedAt"
         FROM public.advisory_tickets
         WHERE id = $1
           AND owner_id = $2
         FOR UPDATE NOWAIT`,
        [canonicalTicketId, actorId],
      );
    } catch (error) {
      if (isLockNotAvailableError(error)) {
        throw new TicketError("TICKET_BUSY", undefined, { cause: error });
      }
      throw error;
    }

    const ticketRow = ticketResult.rows[0];
    if (!ticketRow || ticketRow.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    const existingEventRes = await client.query<{
      requestSha256: string;
    }>(
      `SELECT request_sha256 AS "requestSha256"
       FROM public.ticket_events
       WHERE actor_id = $1
         AND action = 'submitted'
         AND ticket_id = $2
         AND idempotency_key = $3`,
      [actorId, ticketRow.id, validKey],
    );
    const existingEvent = existingEventRes.rows[0];
    if (existingEvent) {
      await lockAndVerifyActors(client, [
        { userId: actorId, expectedRole: "student" },
      ]);
      const replayNow = new Date(
        Math.max(
          ctxNow.getTime(),
          resolved.now().getTime(),
          ticketRow.updatedAt.getTime(),
        ),
      );
      if (!isSessionValidAt(sessionRow, replayNow)) {
        throw new TicketError("UNAUTHENTICATED");
      }
      if (existingEvent.requestSha256 !== requestSha256) {
        throw new TicketError("INVALID_INPUT");
      }
      await verifyConfirmationReplaySession(
        client,
        ticketRow.id,
        "submit_ticket",
        ctx,
        tokenSha256,
      );
      const replayDetail = await loadTicketDetailWithClient(
        client,
        ticketRow,
        role,
        replayNow,
      );
      await client.query("COMMIT");
      inTx = false;
      return replayDetail;
    }

    if (
      ticketRow.status !== "draft" ||
      ticketRow.revision !== parsed.expectedRevision ||
      ticketRow.revision > TICKET_MAX_SUBMIT_EXPECTED_REVISION
    ) {
      await lockAndVerifyActorAndStaff(client, actorId, null);
      verifySessionAt(sessionRow, ctxNow, resolved.now(), ticketRow.updatedAt);
      throw new TicketError("TICKET_CONFLICT");
    }

    const openConfs = await lockOpenConfirmationsForTicketAction(
      client,
      ticketRow.id,
      "submit_ticket",
    );
    const conf = openConfs.find((c) => c.tokenSha256 === tokenSha256);
    if (
      !conf ||
      conf.actorId !== actorId ||
      conf.sessionBindingHash !== ctx.sessionBindingHash ||
      conf.ticketId !== ticketRow.id ||
      conf.action !== "submit_ticket" ||
      conf.expectedRevision !== parsed.expectedRevision ||
      conf.contentSha256 !== parsed.contentHash ||
      conf.consumedAt !== null ||
      conf.revokedAt !== null
    ) {
      await lockAndVerifyActorAndStaff(client, actorId, null);
      verifySessionAt(sessionRow, ctxNow, resolved.now(), ticketRow.updatedAt);
      throw new TicketError("CONFIRMATION_INVALID");
    }

    const staffTarget = resolved.defaultStaffTarget();
    if (!staffTarget) {
      await lockAndVerifyActors(client, [
        { userId: actorId, expectedRole: "student" },
      ]);
      throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
    }
    const staffId = await resolveDefaultStaffUserId(client, staffTarget);
    await lockAndVerifyActorAndStaff(client, actorId, staffId);
    verifySessionAt(sessionRow, ctxNow, resolved.now(), ticketRow.updatedAt);

    const depIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.advisory_ticket_dependencies
         WHERE ticket_id = $1`,
        [ticketRow.id],
      )
    ).rows.map((r) => r.documentVersionId);

    const orderedTicketSourceIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.advisory_ticket_sources
         WHERE ticket_id = $1
         ORDER BY ordinal ASC`,
        [ticketRow.id],
      )
    ).rows.map((r) => r.documentVersionId);

    const orderedConfSourceIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.action_confirmation_sources
         WHERE confirmation_id = $1
         ORDER BY ordinal ASC`,
        [conf.id],
      )
    ).rows.map((r) => r.documentVersionId);

    const lockedVersions = await lockDocumentVersionsById(client, [
      ...depIds,
      ...orderedTicketSourceIds,
      ...orderedConfSourceIds,
    ]);

    const submitNow = new Date(
      Math.max(
        ctxNow.getTime(),
        resolved.now().getTime(),
        ticketRow.updatedAt.getTime(),
        conf.createdAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, submitNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    if (conf.expiresAt.getTime() <= submitNow.getTime()) {
      throw new TicketError("CONFIRMATION_INVALID");
    }
    for (const ver of lockedVersions) {
      if (!isVersionReadable(ver, submitNow)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    if (
      orderedTicketSourceIds.length !== orderedConfSourceIds.length ||
      orderedTicketSourceIds.some((id, idx) => id !== orderedConfSourceIds[idx])
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const expectedContent = `${ticketRow.title}\n\n${ticketRow.body}`;
    if (conf.content !== expectedContent) {
      throw new TicketError("TICKET_CONFLICT");
    }
    const snapshot = buildCanonicalTicketSubmissionSnapshot({
      title: ticketRow.title,
      body: ticketRow.body,
      sourceRefs: orderedTicketSourceIds,
    });
    if (
      snapshot.contentSha256 !== conf.contentSha256 ||
      snapshot.contentSha256 !== parsed.contentHash
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const consumeRes = await client.query(
      `UPDATE public.action_confirmations
       SET consumed_at = $1
       WHERE id = $2
         AND consumed_at IS NULL
         AND revoked_at IS NULL
         AND expires_at > $1`,
      [submitNow, conf.id],
    );
    if (consumeRes.rowCount !== 1) {
      throw new TicketError("CONFIRMATION_INVALID");
    }

    await client.query(
      `UPDATE public.action_confirmations
       SET revoked_at = GREATEST(created_at, $1)
       WHERE ticket_id = $2
         AND action = 'submit_ticket'
         AND id <> $3
         AND consumed_at IS NULL
         AND revoked_at IS NULL`,
      [submitNow, ticketRow.id, conf.id],
    );

    const updatedTicketRes = await client.query<TicketDbRow>(
      `UPDATE public.advisory_tickets
       SET status = 'submitted',
           revision = revision + 1,
           assigned_staff_id = $1,
           submitted_content_sha256 = $2,
           submitted_at = $3,
           updated_at = $3
       WHERE id = $4
         AND owner_id = $5
         AND status = 'draft'
         AND revision = $6
       RETURNING id,
                 owner_id AS "ownerId",
                 assigned_staff_id AS "assignedStaffId",
                 title,
                 body,
                 revision,
                 status,
                 draft_mode AS "draftMode",
                 created_at AS "createdAt",
                 updated_at AS "updatedAt",
                 submitted_at AS "submittedAt",
                 answered_at AS "answeredAt",
                 closed_at AS "closedAt"`,
      [
        staffId,
        snapshot.contentSha256,
        submitNow,
        ticketRow.id,
        actorId,
        parsed.expectedRevision,
      ],
    );
    const updatedRow = updatedTicketRes.rows[0];
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const evRes = await client.query<{ id: string }>(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision,
         idempotency_key, request_sha256, created_at
       )
       VALUES ($1, $2, 'submitted', $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        ticketRow.id,
        actorId,
        conf.content,
        updatedRow.revision,
        validKey,
        requestSha256,
        submitNow,
      ],
    );
    const eventId = evRes.rows[0]!.id;

    for (const [index, docVerId] of orderedTicketSourceIds.entries()) {
      await client.query(
        `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
         VALUES ($1, $2, $3)`,
        [eventId, index + 1, docVerId],
      );
    }

    const detail = await loadTicketDetailWithClient(
      client,
      updatedRow,
      role,
      submitNow,
    );
    await client.query("COMMIT");
    inTx = false;
    return detail;
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

async function verifyReplyGenerationSnapshot(
  services: ResolvedAdvisoryTicketServices,
  ctx: RequestContext,
  ticket: TicketDbRow,
  parentDraftId: string | undefined,
  dependencyIds: readonly string[],
  deadlineAt: number,
  signal: AbortSignal,
): Promise<void> {
  let client: PoolClient | undefined;
  let inTx = false;
  let destroy = false;
  try {
    client = await connectBeforeDeadline(services.pool, signal);
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    inTx = true;
    await setDeadlineStatementTimeout(client, deadlineAt, signal);
    const now = new Date(Math.max(ctx.now.getTime(), services.now().getTime()));
    await verifyReadActor(client, ctx, now);
    await setDeadlineStatementTimeout(client, deadlineAt, signal);
    const {
      rows: [current],
    } = await client.query<{
      status: string;
      revision: number;
    }>(
      `SELECT status, revision FROM public.advisory_tickets
       WHERE id = $1 AND assigned_staff_id = $2`,
      [ticket.id, ctx.actor.id],
    );
    if (!current) throw new TicketError("NOT_FOUND");
    if (
      current.status !== "submitted" ||
      current.revision !== ticket.revision
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }
    if (parentDraftId) {
      await setDeadlineStatementTimeout(client, deadlineAt, signal);
      await loadReplyDraftProvenance(client, parentDraftId, ticket, ctx);
    }
    const ids = [...new Set(dependencyIds)];
    await setDeadlineStatementTimeout(client, deadlineAt, signal);
    const { rows } = await client.query<LockedVersionRow>(
      `SELECT id, status, access_level AS "accessLevel",
              effective_from AS "effectiveFrom", effective_to AS "effectiveTo"
       FROM public.document_versions WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    const checkedAt = new Date(
      Math.max(now.getTime(), services.now().getTime()),
    );
    await setDeadlineStatementTimeout(client, deadlineAt, signal);
    await verifyReadActor(client, ctx, checkedAt);
    if (
      rows.length !== ids.length ||
      rows.some((row) => !isVersionReadable(row, checkedAt))
    ) {
      throw new TicketError("INVALID_INPUT");
    }
    signal.throwIfAborted();
    await client.query("COMMIT");
    inTx = false;
  } finally {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroy = true;
      });
    }
    client?.release(destroy);
  }
}

export async function draftTicketReply(
  ctx: RequestContext,
  ticketId: string,
  input: ReplyDraftInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<ReplyDraftDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: ReturnType<typeof parseReplyDraftInput>;
  try {
    parsed = parseReplyDraftInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const resolved = resolveTicketServices(supplied);
  const deadlineMs = resolved.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const budgetMs =
    Number.isSafeInteger(deadlineMs) && deadlineMs > 0 && deadlineMs <= MAX_INT4
      ? deadlineMs
      : DEFAULT_DEADLINE_MS;
  const deadlineAt = performance.now() + budgetMs;
  const deadlineSignal = AbortSignal.timeout(budgetMs);

  let preTicketRow: TicketDbRow;
  let baseDepIds: string[] = [];
  let attachedSources: { id: string; title: string }[] = [];
  let selectedSourceMeta = new Map<
    string,
    { documentVersionId: string; documentTitle: string; version: number }
  >();

  let preClient: PoolClient | undefined;
  let preInTx = false;
  let destroyPre = false;
  try {
    preClient = await connectBeforeDeadline(resolved.pool, deadlineSignal);
    await beginWithLockTimeout(preClient, () => {
      preInTx = true;
    });
    await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);

    const sessionRow = await lockAndFetchSession(
      preClient,
      ctx.sessionBindingHash,
      actorId,
    );

    await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);
    const ticketRes = await preClient.query<TicketDbRow>(
      `SELECT id,
              owner_id AS "ownerId",
              assigned_staff_id AS "assignedStaffId",
              title,
              body,
              revision,
              status,
              draft_mode AS "draftMode",
              created_at AS "createdAt",
              updated_at AS "updatedAt",
              submitted_at AS "submittedAt",
              answered_at AS "answeredAt",
              closed_at AS "closedAt"
       FROM public.advisory_tickets
       WHERE id = $1
         AND assigned_staff_id = $2
       FOR SHARE`,
      [canonicalTicketId, actorId],
    );
    const ticketRow = ticketRes.rows[0];
    if (!ticketRow || ticketRow.assignedStaffId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }
    await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);
    await lockAndVerifyActors(preClient, [
      { userId: actorId, expectedRole: "staff" },
    ]);
    verifySessionAt(sessionRow, ctxNow, resolved.now(), ticketRow.updatedAt);
    if (
      ticketRow.status !== "submitted" ||
      (parsed.expectedRevision !== undefined &&
        ticketRow.revision !== parsed.expectedRevision) ||
      ticketRow.revision > TICKET_MAX_REPLY_EXPECTED_REVISION
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);
    const ticketDepIds = (
      await preClient.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.advisory_ticket_dependencies
         WHERE ticket_id = $1`,
        [ticketRow.id],
      )
    ).rows.map((r) => r.documentVersionId);

    let parentDraftDeps: string[] = [];
    if (parsed.parentDraftId) {
      await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);
      parentDraftDeps = await loadReplyDraftProvenance(
        preClient,
        parsed.parentDraftId,
        ticketRow,
        ctx,
      );
    }
    let attachmentRows: { id: string; title: string }[] = [];
    if (parsed.useAi) {
      await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);
      attachmentRows = (
        await preClient.query<{ id: string; title: string }>(
          `SELECT v.id, d.title
           FROM public.advisory_ticket_sources s
           JOIN public.document_versions v ON v.id = s.document_version_id
           JOIN public.documents d ON d.id = v.document_id
           WHERE s.ticket_id = $1
           ORDER BY s.ordinal ASC`,
          [ticketRow.id],
        )
      ).rows;
    }
    const requiredIds = new Set([
      ...ticketDepIds,
      ...parentDraftDeps,
      ...parsed.sourceRefs,
    ]);
    await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);
    const lockedPreVersions = await lockDocumentVersionsById(preClient, [
      ...requiredIds,
      ...attachmentRows.map((row) => row.id),
    ]);
    const preNow = verifySessionAt(
      sessionRow,
      ctxNow,
      resolved.now(),
      ticketRow.updatedAt,
    );
    const readableIds = new Set<string>();
    for (const ver of lockedPreVersions) {
      if (isVersionReadable(ver, preNow)) {
        readableIds.add(ver.id);
      } else if (requiredIds.has(ver.id)) {
        throw new TicketError("INVALID_INPUT");
      }
    }
    attachedSources = attachmentRows.filter((row) => readableIds.has(row.id));
    baseDepIds = [
      ...new Set([...requiredIds, ...attachedSources.map((row) => row.id)]),
    ];

    if (parsed.sourceRefs.length > 0) {
      await setDeadlineStatementTimeout(preClient, deadlineAt, deadlineSignal);
      const metaRows = (
        await preClient.query<{
          documentVersionId: string;
          documentTitle: string;
          version: number;
        }>(
          `SELECT v.id AS "documentVersionId",
                  d.title AS "documentTitle",
                  v.version
           FROM public.document_versions v
           JOIN public.documents d ON d.id = v.document_id
           WHERE v.id = ANY($1::uuid[])`,
          [parsed.sourceRefs],
        )
      ).rows;
      selectedSourceMeta = new Map(
        metaRows.map((m) => [m.documentVersionId, m]),
      );
      if (selectedSourceMeta.size !== parsed.sourceRefs.length) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    preTicketRow = ticketRow;
    deadlineSignal.throwIfAborted();
    await preClient.query("COMMIT");
    preInTx = false;
  } catch (error) {
    if (preClient && preInTx) {
      await preClient.query("ROLLBACK").catch(() => {
        destroyPre = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    if (deadlineSignal.aborted || performance.now() >= deadlineAt) {
      throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
        cause: error,
      });
    }
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    preClient?.release(destroyPre);
  }

  if (!parsed.useAi) {
    const manualRefs: TicketSourceRefDto[] = parsed.sourceRefs.map((id) => {
      const meta = selectedSourceMeta.get(id)!;
      return {
        documentVersionId: meta.documentVersionId,
        documentTitle: meta.documentTitle,
        version: meta.version,
        redacted: false,
      };
    });
    return {
      ticketId: preTicketRow.id,
      replyDraftId: null,
      expectedRevision: preTicketRow.revision,
      draftMode: "manual",
      insufficientEvidence: false,
      body: parsed.body ?? "",
      sourceRefs: manualRefs,
      configKey: null,
      aiModelId: null,
    };
  }

  if (resolved.inFlightActors.has(actorId)) {
    throw new TicketError("TICKET_BUSY");
  }
  resolved.inFlightActors.add(actorId);

  let aiResult: TicketReplyAiResult | null = null;
  let usedSources: TicketReplySourceInput[] = [];
  let retrievedDependencyIds: string[] = [];
  try {
    const releasePermit = resolved.permits.acquire();
    if (!releasePermit) {
      throw new TicketError("TICKET_CAPACITY");
    }
    try {
      let provider: TicketReplyProvider;
      try {
        provider = resolved.replyProvider();
      } catch (error) {
        throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
          cause: error,
        });
      }

      const rawQuery = [
        preTicketRow.title,
        preTicketRow.body,
        parsed.body ?? "",
      ]
        .filter((part) => part.trim().length > 0)
        .join("\n")
        .normalize("NFC")
        .replace(/\p{White_Space}+/gu, " ")
        .trim();
      const retrievalQuery = Array.from(rawQuery).slice(0, 4000).join("");
      const retrievalNow = new Date(
        Math.max(
          ctxNow.getTime(),
          resolved.now().getTime(),
          preTicketRow.updatedAt.getTime(),
        ),
      );

      let retrievedChunks: RetrievedChunk[];
      try {
        retrievedChunks = await awaitWithSignal(
          () =>
            resolved.retrieveReplySources(
              ctx,
              retrievalQuery,
              retrievalNow,
              deadlineSignal,
              deadlineAt,
            ),
          deadlineSignal,
        );
      } catch (error) {
        if (error instanceof TicketError) throw error;
        throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
          cause: error,
        });
      }

      const publicRetrieved = retrievedChunks.filter(
        (c) => c.accessLevel === "public" && UUID_RE.test(c.chunkId),
      );
      const scoreByChunkId = new Map<string, number>();
      for (const c of publicRetrieved) {
        scoreByChunkId.set(c.chunkId.toLowerCase(), c.score);
      }

      // Pre-generation DB recheck with Chunks + document_versions at preGenNow.
      type CandidateChunk = TicketReplySourceInput & {
        chunkId: string;
        version: number;
        score: number;
      };
      let candidateChunks: CandidateChunk[] = [];
      let preGenClient: PoolClient | undefined;
      let preGenInTx = false;
      let destroyPreGen = false;
      try {
        preGenClient = await connectBeforeDeadline(
          resolved.pool,
          deadlineSignal,
        );
        await beginWithLockTimeout(preGenClient, () => {
          preGenInTx = true;
        });
        await setDeadlineStatementTimeout(
          preGenClient,
          deadlineAt,
          deadlineSignal,
        );

        const sessionRow = await lockAndFetchSession(
          preGenClient,
          ctx.sessionBindingHash,
          actorId,
        );
        await setDeadlineStatementTimeout(
          preGenClient,
          deadlineAt,
          deadlineSignal,
        );
        const ticketRes = await preGenClient.query<TicketDbRow>(
          `SELECT id,
                  owner_id AS "ownerId",
                  assigned_staff_id AS "assignedStaffId",
                  title,
                  body,
                  revision,
                  status,
                  draft_mode AS "draftMode",
                  created_at AS "createdAt",
                  updated_at AS "updatedAt",
                  submitted_at AS "submittedAt",
                  answered_at AS "answeredAt",
                  closed_at AS "closedAt"
           FROM public.advisory_tickets
           WHERE id = $1
             AND assigned_staff_id = $2
           FOR SHARE`,
          [preTicketRow.id, actorId],
        );
        const currentTicket = ticketRes.rows[0];
        if (!currentTicket || currentTicket.assignedStaffId !== actorId) {
          throw new TicketError("NOT_FOUND");
        }
        await setDeadlineStatementTimeout(
          preGenClient,
          deadlineAt,
          deadlineSignal,
        );
        await lockAndVerifyActors(preGenClient, [
          { userId: actorId, expectedRole: "staff" },
        ]);
        verifySessionAt(
          sessionRow,
          ctxNow,
          resolved.now(),
          currentTicket.updatedAt,
        );
        if (
          currentTicket.status !== "submitted" ||
          currentTicket.revision !== preTicketRow.revision
        ) {
          throw new TicketError("TICKET_CONFLICT");
        }

        await setDeadlineStatementTimeout(
          preGenClient,
          deadlineAt,
          deadlineSignal,
        );
        const recheckPreVersions = await lockDocumentVersionsById(
          preGenClient,
          baseDepIds,
        );
        const preGenNow = new Date(
          Math.max(
            ctxNow.getTime(),
            resolved.now().getTime(),
            currentTicket.updatedAt.getTime(),
          ),
        );
        if (!isSessionValidAt(sessionRow, preGenNow)) {
          throw new TicketError("UNAUTHENTICATED");
        }
        for (const ver of recheckPreVersions) {
          if (!isVersionReadable(ver, preGenNow)) {
            throw new TicketError("INVALID_INPUT");
          }
        }

        const chunkMap = new Map<string, CandidateChunk>();
        const retrievedIds = Array.from(scoreByChunkId.keys());
        if (retrievedIds.length > 0) {
          await setDeadlineStatementTimeout(
            preGenClient,
            deadlineAt,
            deadlineSignal,
          );
          const verifiedRetrieved = (
            await preGenClient.query<{
              chunkId: string;
              documentVersionId: string;
              documentTitle: string;
              version: number;
              accessLevel: "public" | "staff";
              page: number | null;
              text: string;
            }>(
              `SELECT c.id AS "chunkId",
                      c.document_version_id AS "documentVersionId",
                      d.title AS "documentTitle",
                      v.version,
                      v.access_level AS "accessLevel",
                      c.page,
                      c.text
               FROM public.chunks c
               JOIN public.document_versions v ON v.id = c.document_version_id
               JOIN public.documents d ON d.id = v.document_id
               WHERE c.id = ANY($1::uuid[])
                 AND v.status = 'published'
                 AND v.access_level = 'public'
                 AND (v.effective_from IS NULL OR v.effective_from <= $2)
                 AND (v.effective_to IS NULL OR $2 < v.effective_to)`,
              [retrievedIds, preGenNow],
            )
          ).rows;
          for (const row of verifiedRetrieved) {
            chunkMap.set(row.chunkId, {
              ...row,
              score: scoreByChunkId.get(row.chunkId.toLowerCase()) ?? 0,
            });
          }
        }

        if (parsed.sourceRefs.length > 0) {
          await setDeadlineStatementTimeout(
            preGenClient,
            deadlineAt,
            deadlineSignal,
          );
          const selectedChunks = (
            await preGenClient.query<{
              chunkId: string;
              documentVersionId: string;
              documentTitle: string;
              version: number;
              accessLevel: "public" | "staff";
              page: number | null;
              text: string;
            }>(
              `SELECT c.id AS "chunkId",
                      c.document_version_id AS "documentVersionId",
                      d.title AS "documentTitle",
                      v.version,
                      v.access_level AS "accessLevel",
                      c.page,
                      c.text
               FROM public.chunks c
               JOIN public.document_versions v ON v.id = c.document_version_id
               JOIN public.documents d ON d.id = v.document_id
               WHERE v.id = ANY($1::uuid[])
                 AND v.status = 'published'
                 AND v.access_level = 'public'
                 AND (v.effective_from IS NULL OR v.effective_from <= $2)
                 AND (v.effective_to IS NULL OR $2 < v.effective_to)
               ORDER BY c.chunk_index ASC, c.id ASC
               LIMIT 12`,
              [parsed.sourceRefs, preGenNow],
            )
          ).rows;
          for (const row of selectedChunks) {
            if (!chunkMap.has(row.chunkId)) {
              chunkMap.set(row.chunkId, {
                ...row,
                score: 1,
              });
            }
          }
        }

        candidateChunks = Array.from(chunkMap.values()).sort(
          (a, b) =>
            b.score - a.score ||
            (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0),
        );

        deadlineSignal.throwIfAborted();
        await preGenClient.query("COMMIT");
        preGenInTx = false;
      } catch (error) {
        if (preGenClient && preGenInTx) {
          await preGenClient.query("ROLLBACK").catch(() => {
            destroyPreGen = true;
          });
        }
        if (isLockNotAvailableError(error)) {
          throw new TicketError("TICKET_BUSY", undefined, { cause: error });
        }
        if (error instanceof TicketError) throw error;
        throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
          cause: error,
        });
      } finally {
        preGenClient?.release(destroyPreGen);
      }

      if (candidateChunks.length > 0) {
        retrievedDependencyIds = candidateChunks.map(
          (source) => source.documentVersionId,
        );
        let aiInput: TicketReplyAiInput = {
          ticketTitle: preTicketRow.title,
          ticketBody: preTicketRow.body,
          staffDraftHint: parsed.body,
          ticketAttachedSourceTitles: attachedSources.map(
            (source) => source.title,
          ),
          sources: candidateChunks,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        };

        try {
          let tokenCount = await awaitWithSignal(
            () => provider.countTokens(aiInput, deadlineSignal),
            deadlineSignal,
          );
          if (!Number.isSafeInteger(tokenCount) || tokenCount < 0) {
            throw new TicketError("AI_DRAFT_UNAVAILABLE");
          }
          while (tokenCount > MAX_PROMPT_TOKENS && candidateChunks.length > 1) {
            candidateChunks.pop();
            aiInput = {
              ...aiInput,
              sources: candidateChunks,
            };
            tokenCount = await awaitWithSignal(
              () => provider.countTokens(aiInput, deadlineSignal),
              deadlineSignal,
            );
            if (!Number.isSafeInteger(tokenCount) || tokenCount < 0) {
              throw new TicketError("AI_DRAFT_UNAVAILABLE");
            }
          }
          await verifyReplyGenerationSnapshot(
            resolved,
            ctx,
            preTicketRow,
            parsed.parentDraftId,
            [...baseDepIds, ...retrievedDependencyIds],
            deadlineAt,
            deadlineSignal,
          );
          if (tokenCount > MAX_PROMPT_TOKENS) {
            throw new TicketError("INVALID_INPUT");
          }

          usedSources = candidateChunks;
          aiResult = await awaitWithSignal(
            () => provider.generateReply(aiInput, deadlineSignal),
            deadlineSignal,
          );
        } catch (error) {
          if (error instanceof TicketError) throw error;
          if (error instanceof GenerationError) {
            if (error.code === "GENERATION_BLOCKED") {
              throw new TicketError("AI_DRAFT_BLOCKED", undefined, {
                cause: error,
              });
            }
            if (error.code === "GENERATION_RATE_LIMITED") {
              throw new TicketError("TICKET_CAPACITY", undefined, {
                cause: error,
              });
            }
            throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
              cause: error,
            });
          }
          throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
            cause: error,
          });
        }
      }
    } finally {
      releasePermit();
    }
  } finally {
    resolved.inFlightActors.delete(actorId);
  }

  // Post-AI write transaction: validate all input & output sources at postAiNow and persist draft dependencies.
  const allDepIds = Array.from(
    new Set([
      ...baseDepIds,
      ...retrievedDependencyIds,
      ...(aiResult ? aiResult.sourceVersionIds : []),
    ]),
  ).sort();

  let writeClient: PoolClient | undefined;
  let writeInTx = false;
  let destroyWrite = false;
  try {
    writeClient = await connectBeforeDeadline(resolved.pool, deadlineSignal);
    const remainingLockMs = Math.ceil(deadlineAt - performance.now());
    if (remainingLockMs < 1 || deadlineSignal.aborted) {
      throw new TicketError("AI_DRAFT_UNAVAILABLE");
    }
    await beginWithLockTimeout(
      writeClient,
      () => {
        writeInTx = true;
      },
      remainingLockMs,
    );
    await setDeadlineStatementTimeout(writeClient, deadlineAt, deadlineSignal);

    const sessionRow = await lockAndFetchSession(
      writeClient,
      ctx.sessionBindingHash,
      actorId,
    );
    await setDeadlineStatementTimeout(writeClient, deadlineAt, deadlineSignal);
    const ticketRes = await writeClient.query<TicketDbRow>(
      `SELECT id,
              owner_id AS "ownerId",
              assigned_staff_id AS "assignedStaffId",
              title,
              body,
              revision,
              status,
              draft_mode AS "draftMode",
              created_at AS "createdAt",
              updated_at AS "updatedAt",
              submitted_at AS "submittedAt",
              answered_at AS "answeredAt",
              closed_at AS "closedAt"
       FROM public.advisory_tickets
       WHERE id = $1
         AND assigned_staff_id = $2
       FOR UPDATE`,
      [preTicketRow.id, actorId],
    );
    const currentTicket = ticketRes.rows[0];
    if (!currentTicket || currentTicket.assignedStaffId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }
    await setDeadlineStatementTimeout(writeClient, deadlineAt, deadlineSignal);
    await lockAndVerifyActors(writeClient, [
      { userId: actorId, expectedRole: "staff" },
    ]);
    verifySessionAt(
      sessionRow,
      ctxNow,
      resolved.now(),
      currentTicket.updatedAt,
    );
    if (
      currentTicket.status !== "submitted" ||
      currentTicket.revision !== preTicketRow.revision
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await setDeadlineStatementTimeout(writeClient, deadlineAt, deadlineSignal);
    const lockedPostVersions = await lockDocumentVersionsById(
      writeClient,
      allDepIds,
    );
    const postAiNow = new Date(
      Math.max(
        ctxNow.getTime(),
        resolved.now().getTime(),
        currentTicket.updatedAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, postAiNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    for (const ver of lockedPostVersions) {
      if (!isVersionReadable(ver, postAiNow)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    let replyDraftId: string | null = null;
    if (aiResult && !aiResult.insufficientEvidence) {
      await setDeadlineStatementTimeout(
        writeClient,
        deadlineAt,
        deadlineSignal,
      );
      const draft = await writeClient.query<{ id: string }>(
        `INSERT INTO public.ticket_reply_drafts (
           ticket_id, actor_id, session_binding_hash, expected_revision, created_at
         ) VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [
          currentTicket.id,
          actorId,
          ctx.sessionBindingHash,
          currentTicket.revision,
          postAiNow,
        ],
      );
      replyDraftId = draft.rows[0]!.id;
      await writeClient.query(
        `INSERT INTO public.ticket_reply_draft_provenance (draft_id, document_version_id)
         SELECT $1, version_id FROM unnest($2::uuid[]) AS version_id`,
        [replyDraftId, allDepIds],
      );
    }

    let returnedSourceRefs: TicketSourceRefDto[] = [];
    if (aiResult && !aiResult.insufficientEvidence) {
      const metaById = new Map<
        string,
        {
          documentVersionId: string;
          documentTitle: string;
          version: number | null;
        }
      >();
      for (const src of usedSources) {
        metaById.set(src.documentVersionId, {
          documentVersionId: src.documentVersionId,
          documentTitle: src.documentTitle,
          version: src.version,
        });
      }
      for (const [id, meta] of selectedSourceMeta.entries()) {
        metaById.set(id, meta);
      }
      returnedSourceRefs = aiResult.sourceVersionIds.map((id) => {
        const meta = metaById.get(id);
        return {
          documentVersionId: id,
          documentTitle: meta?.documentTitle ?? TICKET_REDACTED_SOURCE_TITLE,
          version: meta?.version ?? null,
          redacted: false,
        };
      });
    }

    if (deadlineSignal.aborted) {
      throw new TicketError("AI_DRAFT_UNAVAILABLE");
    }
    await writeClient.query("COMMIT");
    writeInTx = false;

    if (!aiResult) {
      return {
        ticketId: currentTicket.id,
        replyDraftId: null,
        expectedRevision: currentTicket.revision,
        draftMode: "ai_assisted",
        insufficientEvidence: true,
        body: "Chưa đủ căn cứ từ tài liệu công khai hiện hành để gợi ý phản hồi.",
        sourceRefs: [],
        configKey: TICKET_REPLY_CONFIG_KEY,
        aiModelId: null,
      };
    }

    return {
      ticketId: currentTicket.id,
      replyDraftId,
      expectedRevision: currentTicket.revision,
      draftMode: "ai_assisted",
      insufficientEvidence: aiResult.insufficientEvidence,
      body: aiResult.body,
      sourceRefs: returnedSourceRefs,
      configKey: TICKET_REPLY_CONFIG_KEY,
      aiModelId: aiResult.modelId,
    };
  } catch (error) {
    if (writeClient && writeInTx) {
      await writeClient.query("ROLLBACK").catch(() => {
        destroyWrite = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    if (deadlineSignal.aborted || performance.now() >= deadlineAt) {
      throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
        cause: error,
      });
    }
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    writeClient?.release(destroyWrite);
  }
}

export async function previewReply(
  ctx: RequestContext,
  ticketId: string,
  input: ReplyPreviewInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<ActionPreviewDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: ReturnType<typeof parseReplyPreviewInput>;
  try {
    parsed = parseReplyPreviewInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const resolved = resolveTicketServices(supplied);
  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await beginWithLockTimeout(client, () => {
      inTx = true;
    });

    const sessionRow = await lockAndFetchSession(
      client,
      ctx.sessionBindingHash,
      actorId,
    );

    const ticketResult = await client.query<TicketDbRow>(
      `SELECT id,
              owner_id AS "ownerId",
              assigned_staff_id AS "assignedStaffId",
              title,
              body,
              revision,
              status,
              draft_mode AS "draftMode",
              created_at AS "createdAt",
              updated_at AS "updatedAt",
              submitted_at AS "submittedAt",
              answered_at AS "answeredAt",
              closed_at AS "closedAt"
       FROM public.advisory_tickets
       WHERE id = $1
         AND assigned_staff_id = $2
       FOR UPDATE`,
      [canonicalTicketId, actorId],
    );
    const ticketRow = ticketResult.rows[0];
    if (!ticketRow || ticketRow.assignedStaffId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }
    const openConfs = await lockOpenConfirmationsForTicketAction(
      client,
      ticketRow.id,
      "publish_reply",
    );
    await lockAndVerifyActors(client, [
      { userId: actorId, expectedRole: "staff" },
    ]);
    const rateAnchor = verifySessionAt(
      sessionRow,
      ctxNow,
      resolved.now(),
      ticketRow.updatedAt,
    );
    if (
      ticketRow.status !== "submitted" ||
      ticketRow.revision !== parsed.expectedRevision ||
      ticketRow.revision > TICKET_MAX_REPLY_EXPECTED_REVISION
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const generation = parsed.composerGeneration;
    if (
      generation !== undefined &&
      openConfs.some(
        (conf) =>
          conf.actorId === actorId &&
          conf.sessionBindingHash === ctx.sessionBindingHash &&
          conf.expectedRevision === ticketRow.revision &&
          conf.composerGeneration !== null &&
          conf.composerGeneration > generation,
      )
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }
    const rateWindowStart = new Date(
      rateAnchor.getTime() - PREVIEW_RATE_LIMIT_WINDOW_MS,
    );
    const recentCountRes = await client.query<{ cnt: number }>(
      `SELECT count(*)::integer AS cnt
       FROM public.action_confirmations
       WHERE actor_id = $1
         AND ticket_id = $2
         AND action = 'publish_reply'
         AND created_at >= $3`,
      [actorId, ticketRow.id, rateWindowStart],
    );
    if ((recentCountRes.rows[0]?.cnt ?? 0) >= PREVIEW_RATE_LIMIT_PER_WINDOW) {
      throw new TicketError("TICKET_CAPACITY");
    }

    const ticketDepIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.advisory_ticket_dependencies
         WHERE ticket_id = $1`,
        [ticketRow.id],
      )
    ).rows.map((r) => r.documentVersionId);

    let replyDraftDeps: string[] = [];
    if (parsed.replyDraftId === undefined) {
      // Preview clients predating explicit manual mode still inherit session provenance.
      replyDraftDeps = (
        await client.query<{ documentVersionId: string }>(
          `SELECT DISTINCT dep_id AS "documentVersionId"
             FROM (
               SELECT document_version_id AS dep_id
               FROM public.ticket_reply_draft_dependencies
               WHERE ticket_id = $1
                 AND actor_id = $2
                 AND session_binding_hash = $3
                 AND expected_revision = $4
               UNION ALL
               SELECT p.document_version_id AS dep_id
               FROM public.ticket_reply_drafts d
               JOIN public.ticket_reply_draft_provenance p ON p.draft_id = d.id
               WHERE d.ticket_id = $1
                 AND d.actor_id = $2
                 AND d.session_binding_hash = $3
                 AND d.expected_revision = $4
             ) combined
             ORDER BY "documentVersionId" ASC`,
          [ticketRow.id, actorId, ctx.sessionBindingHash, ticketRow.revision],
        )
      ).rows.map((r) => r.documentVersionId);
    } else if (parsed.replyDraftId !== null) {
      replyDraftDeps = await loadReplyDraftProvenance(
        client,
        parsed.replyDraftId,
        ticketRow,
        ctx,
      );
    }
    const allDepIds = [
      ...new Set([...parsed.sourceRefs, ...replyDraftDeps, ...ticketDepIds]),
    ];

    const lockedVersions = await lockDocumentVersionsById(client, allDepIds);

    const previewNow = new Date(
      Math.max(
        ctxNow.getTime(),
        resolved.now().getTime(),
        ticketRow.updatedAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, previewNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    for (const ver of lockedVersions) {
      if (!isVersionReadable(ver, previewNow)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    let selectedSourceDtos: TicketSourceRefDto[] = [];
    if (parsed.sourceRefs.length > 0) {
      const metaRows = (
        await client.query<{
          documentVersionId: string;
          documentTitle: string;
          version: number;
        }>(
          `SELECT v.id AS "documentVersionId",
                  d.title AS "documentTitle",
                  v.version
           FROM public.document_versions v
           JOIN public.documents d ON d.id = v.document_id
           WHERE v.id = ANY($1::uuid[])`,
          [parsed.sourceRefs],
        )
      ).rows;
      const byId = new Map(metaRows.map((m) => [m.documentVersionId, m]));
      if (byId.size !== parsed.sourceRefs.length) {
        throw new TicketError("INVALID_INPUT");
      }
      selectedSourceDtos = parsed.sourceRefs.map((id) => {
        const meta = byId.get(id)!;
        return {
          documentVersionId: meta.documentVersionId,
          documentTitle: meta.documentTitle,
          version: meta.version,
          redacted: false,
        };
      });
    }

    const snapshot = buildCanonicalTicketReplySnapshot({
      body: parsed.body,
      sourceRefs: parsed.sourceRefs,
      dependencyRefs: allDepIds,
    });
    const confirmationToken = randomBytes(32).toString("base64url");
    const tokenSha256 = sha256Hex(confirmationToken);
    const expiresAt = new Date(
      previewNow.getTime() + TICKET_CONFIRMATION_TTL_MS,
    );

    await client.query(
      `UPDATE public.action_confirmations
       SET revoked_at = GREATEST(created_at, $1)
       WHERE ticket_id = $2
         AND action = 'publish_reply'
         AND consumed_at IS NULL
         AND revoked_at IS NULL`,
      [previewNow, ticketRow.id],
    );

    const insertConf = await client.query<{ id: string }>(
      `INSERT INTO public.action_confirmations (
         actor_id, session_binding_hash, ticket_id, action, expected_revision,
         content, content_sha256, token_sha256, created_at, expires_at,
         composer_generation
       )
       VALUES ($1, $2, $3, 'publish_reply', $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        actorId,
        ctx.sessionBindingHash,
        ticketRow.id,
        ticketRow.revision,
        parsed.body,
        snapshot.contentSha256,
        tokenSha256,
        previewNow,
        expiresAt,
        generation ?? null,
      ],
    );
    const confirmationId = insertConf.rows[0]!.id;

    for (const [index, docVerId] of parsed.sourceRefs.entries()) {
      await client.query(
        `INSERT INTO public.action_confirmation_sources (
           confirmation_id, ordinal, document_version_id
         )
         VALUES ($1, $2, $3)`,
        [confirmationId, index + 1, docVerId],
      );
    }

    for (const depVerId of allDepIds) {
      await client.query(
        `INSERT INTO public.action_confirmation_dependencies (
           confirmation_id, document_version_id
         )
         VALUES ($1, $2)`,
        [confirmationId, depVerId],
      );
    }

    await client.query("COMMIT");
    inTx = false;

    return {
      ticketId: ticketRow.id,
      action: "publish_reply",
      revision: ticketRow.revision,
      title: null,
      body: parsed.body,
      content: parsed.body,
      sourceRefs: selectedSourceDtos,
      contentHash: snapshot.contentSha256,
      confirmationToken,
      expiresAt: expiresAt.toISOString(),
    };
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

export async function publishReply(
  ctx: RequestContext,
  ticketId: string,
  input: ConfirmActionInput,
  idempotencyKey: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: ConfirmActionInput;
  let validKey: string;
  try {
    parsed = parseConfirmActionInput(input);
    validKey = parseIdempotencyKey(idempotencyKey);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const tokenSha256 = sha256Hex(parsed.confirmationToken);
  const requestSha256 = sha256Hex(
    JSON.stringify({
      v: 1,
      action: "publish_reply",
      ticketId: canonicalTicketId,
      expectedRevision: parsed.expectedRevision,
      contentHash: parsed.contentHash,
      tokenSha256,
    }),
  );

  const resolved = resolveTicketServices(supplied);
  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await beginWithLockTimeout(client, () => {
      inTx = true;
    });

    const sessionRow = await lockAndFetchSession(
      client,
      ctx.sessionBindingHash,
      actorId,
    );

    let ticketResult;
    try {
      ticketResult = await client.query<TicketDbRow>(
        `SELECT id,
                owner_id AS "ownerId",
                assigned_staff_id AS "assignedStaffId",
                title,
                body,
                revision,
                status,
                draft_mode AS "draftMode",
                created_at AS "createdAt",
                updated_at AS "updatedAt",
                submitted_at AS "submittedAt",
                answered_at AS "answeredAt",
                closed_at AS "closedAt"
         FROM public.advisory_tickets
         WHERE id = $1
           AND assigned_staff_id = $2
         FOR UPDATE NOWAIT`,
        [canonicalTicketId, actorId],
      );
    } catch (error) {
      if (isLockNotAvailableError(error)) {
        throw new TicketError("TICKET_BUSY", undefined, { cause: error });
      }
      throw error;
    }

    const ticketRow = ticketResult.rows[0];
    if (!ticketRow || ticketRow.assignedStaffId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    const existingEventRes = await client.query<{
      requestSha256: string;
    }>(
      `SELECT request_sha256 AS "requestSha256"
       FROM public.ticket_events
       WHERE actor_id = $1
         AND action = 'answered'
         AND ticket_id = $2
         AND idempotency_key = $3`,
      [actorId, ticketRow.id, validKey],
    );
    const existingEvent = existingEventRes.rows[0];
    if (existingEvent) {
      await lockAndVerifyActors(client, [
        { userId: actorId, expectedRole: "staff" },
      ]);
      const replayNow = new Date(
        Math.max(
          ctxNow.getTime(),
          resolved.now().getTime(),
          ticketRow.updatedAt.getTime(),
        ),
      );
      if (!isSessionValidAt(sessionRow, replayNow)) {
        throw new TicketError("UNAUTHENTICATED");
      }
      if (existingEvent.requestSha256 !== requestSha256) {
        throw new TicketError("INVALID_INPUT");
      }
      await verifyConfirmationReplaySession(
        client,
        ticketRow.id,
        "publish_reply",
        ctx,
        tokenSha256,
      );
      const replayDetail = await loadTicketDetailWithClient(
        client,
        ticketRow,
        role,
        replayNow,
        { replayStatus: "answered" },
      );
      await client.query("COMMIT");
      inTx = false;
      return replayDetail;
    }

    const openConfs = await lockOpenConfirmationsForTicketAction(
      client,
      ticketRow.id,
      "publish_reply",
    );
    const conf = openConfs.find((c) => c.tokenSha256 === tokenSha256);

    await lockAndVerifyActors(client, [
      { userId: actorId, expectedRole: "staff" },
    ]);
    verifySessionAt(sessionRow, ctxNow, resolved.now(), ticketRow.updatedAt);
    if (
      ticketRow.status !== "submitted" ||
      ticketRow.revision !== parsed.expectedRevision ||
      ticketRow.revision > TICKET_MAX_REPLY_EXPECTED_REVISION
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    if (
      !conf ||
      conf.actorId !== actorId ||
      conf.sessionBindingHash !== ctx.sessionBindingHash ||
      conf.ticketId !== ticketRow.id ||
      conf.action !== "publish_reply" ||
      conf.expectedRevision !== parsed.expectedRevision ||
      conf.contentSha256 !== parsed.contentHash ||
      conf.consumedAt !== null ||
      conf.revokedAt !== null
    ) {
      throw new TicketError("CONFIRMATION_INVALID");
    }

    const orderedConfSourceIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.action_confirmation_sources
         WHERE confirmation_id = $1
         ORDER BY ordinal ASC`,
        [conf.id],
      )
    ).rows.map((r) => r.documentVersionId);

    const confDepIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.action_confirmation_dependencies
         WHERE confirmation_id = $1
         ORDER BY document_version_id ASC`,
        [conf.id],
      )
    ).rows.map((r) => r.documentVersionId);

    const ticketDepIds = (
      await client.query<{ documentVersionId: string }>(
        `SELECT document_version_id AS "documentVersionId"
         FROM public.advisory_ticket_dependencies
         WHERE ticket_id = $1`,
        [ticketRow.id],
      )
    ).rows.map((r) => r.documentVersionId);

    const lockedVersions = await lockDocumentVersionsById(
      client,
      Array.from(
        new Set([...orderedConfSourceIds, ...confDepIds, ...ticketDepIds]),
      ),
    );

    const publishNow = new Date(
      Math.max(
        ctxNow.getTime(),
        resolved.now().getTime(),
        ticketRow.updatedAt.getTime(),
        conf.createdAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, publishNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    if (conf.expiresAt.getTime() <= publishNow.getTime()) {
      throw new TicketError("CONFIRMATION_INVALID");
    }
    for (const ver of lockedVersions) {
      if (!isVersionReadable(ver, publishNow)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    const snapshot = buildCanonicalTicketReplySnapshot({
      body: conf.content,
      sourceRefs: orderedConfSourceIds,
      dependencyRefs: confDepIds,
    });
    if (
      snapshot.contentSha256 !== conf.contentSha256 ||
      snapshot.contentSha256 !== parsed.contentHash
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const consumeRes = await client.query(
      `UPDATE public.action_confirmations
       SET consumed_at = $1
       WHERE id = $2
         AND consumed_at IS NULL
         AND revoked_at IS NULL
         AND expires_at > $1`,
      [publishNow, conf.id],
    );
    if (consumeRes.rowCount !== 1) {
      throw new TicketError("CONFIRMATION_INVALID");
    }

    await client.query(
      `UPDATE public.action_confirmations
       SET revoked_at = GREATEST(created_at, $1)
       WHERE ticket_id = $2
         AND action = 'publish_reply'
         AND id <> $3
         AND consumed_at IS NULL
         AND revoked_at IS NULL`,
      [publishNow, ticketRow.id, conf.id],
    );

    const updatedTicketRes = await client.query<TicketDbRow>(
      `UPDATE public.advisory_tickets
       SET status = 'answered',
           revision = revision + 1,
           answered_at = $1,
           updated_at = $1
       WHERE id = $2
         AND assigned_staff_id = $3
         AND status = 'submitted'
         AND revision = $4
       RETURNING id,
                 owner_id AS "ownerId",
                 assigned_staff_id AS "assignedStaffId",
                 title,
                 body,
                 revision,
                 status,
                 draft_mode AS "draftMode",
                 created_at AS "createdAt",
                 updated_at AS "updatedAt",
                 submitted_at AS "submittedAt",
                 answered_at AS "answeredAt",
                 closed_at AS "closedAt"`,
      [publishNow, ticketRow.id, actorId, parsed.expectedRevision],
    );
    const updatedRow = updatedTicketRes.rows[0];
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const evRes = await client.query<{ id: string }>(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision,
         idempotency_key, request_sha256, created_at
       )
       VALUES ($1, $2, 'answered', $3, $4, $5, $6, $7)
       RETURNING id`,
      [
        ticketRow.id,
        actorId,
        conf.content,
        updatedRow.revision,
        validKey,
        requestSha256,
        publishNow,
      ],
    );
    const eventId = evRes.rows[0]!.id;

    for (const [index, docVerId] of orderedConfSourceIds.entries()) {
      await client.query(
        `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
         VALUES ($1, $2, $3)`,
        [eventId, index + 1, docVerId],
      );
    }

    for (const depVerId of confDepIds) {
      await client.query(
        `INSERT INTO public.ticket_event_dependencies (event_id, document_version_id)
         VALUES ($1, $2)`,
        [eventId, depVerId],
      );
    }

    const detail = await loadTicketDetailWithClient(
      client,
      updatedRow,
      role,
      publishNow,
    );
    await client.query("COMMIT");
    inTx = false;
    return detail;
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

export async function closeTicket(
  ctx: RequestContext,
  ticketId: string,
  input: TicketCloseInput,
  idempotencyKey: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: TicketCloseInput;
  let validKey: string;
  try {
    parsed = parseTicketCloseInput(input);
    validKey = parseIdempotencyKey(idempotencyKey);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const requestSha256 = sha256Hex(
    JSON.stringify({
      v: 1,
      action: "close_ticket",
      ticketId: canonicalTicketId,
      expectedRevision: parsed.expectedRevision,
    }),
  );

  const resolved = resolveTicketServices(supplied);
  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await beginWithLockTimeout(client, () => {
      inTx = true;
    });

    const sessionRow = await lockAndFetchSession(
      client,
      ctx.sessionBindingHash,
      actorId,
    );

    let ticketResult;
    try {
      ticketResult = await client.query<TicketDbRow>(
        `SELECT id,
                owner_id AS "ownerId",
                assigned_staff_id AS "assignedStaffId",
                title,
                body,
                revision,
                status,
                draft_mode AS "draftMode",
                created_at AS "createdAt",
                updated_at AS "updatedAt",
                submitted_at AS "submittedAt",
                answered_at AS "answeredAt",
                closed_at AS "closedAt"
         FROM public.advisory_tickets
         WHERE id = $1
           AND owner_id = $2
         FOR UPDATE NOWAIT`,
        [canonicalTicketId, actorId],
      );
    } catch (error) {
      if (isLockNotAvailableError(error)) {
        throw new TicketError("TICKET_BUSY", undefined, { cause: error });
      }
      throw error;
    }

    const ticketRow = ticketResult.rows[0];
    if (!ticketRow || ticketRow.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    const existingEventRes = await client.query<{
      requestSha256: string;
    }>(
      `SELECT request_sha256 AS "requestSha256"
       FROM public.ticket_events
       WHERE actor_id = $1
         AND action = 'closed'
         AND ticket_id = $2
         AND idempotency_key = $3`,
      [actorId, ticketRow.id, validKey],
    );
    const existingEvent = existingEventRes.rows[0];
    if (existingEvent) {
      await lockAndVerifyActors(client, [
        { userId: actorId, expectedRole: "student" },
      ]);
      const replayNow = new Date(
        Math.max(
          ctxNow.getTime(),
          resolved.now().getTime(),
          ticketRow.updatedAt.getTime(),
        ),
      );
      if (!isSessionValidAt(sessionRow, replayNow)) {
        throw new TicketError("UNAUTHENTICATED");
      }
      if (existingEvent.requestSha256 !== requestSha256) {
        throw new TicketError("INVALID_INPUT");
      }
      const replayDetail = await loadTicketDetailWithClient(
        client,
        ticketRow,
        role,
        replayNow,
      );
      await client.query("COMMIT");
      inTx = false;
      return replayDetail;
    }

    await lockAndVerifyActors(client, [
      { userId: actorId, expectedRole: "student" },
    ]);

    const closeNow = new Date(
      Math.max(
        ctxNow.getTime(),
        resolved.now().getTime(),
        ticketRow.updatedAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, closeNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }

    if (
      ticketRow.status !== "answered" ||
      ticketRow.revision !== parsed.expectedRevision ||
      ticketRow.revision > TICKET_MAX_CLOSE_EXPECTED_REVISION
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const updatedTicketRes = await client.query<TicketDbRow>(
      `UPDATE public.advisory_tickets
       SET status = 'closed',
           revision = revision + 1,
           closed_at = $1,
           updated_at = $1
       WHERE id = $2
         AND owner_id = $3
         AND status = 'answered'
         AND revision = $4
       RETURNING id,
                 owner_id AS "ownerId",
                 assigned_staff_id AS "assignedStaffId",
                 title,
                 body,
                 revision,
                 status,
                 draft_mode AS "draftMode",
                 created_at AS "createdAt",
                 updated_at AS "updatedAt",
                 submitted_at AS "submittedAt",
                 answered_at AS "answeredAt",
                 closed_at AS "closedAt"`,
      [closeNow, ticketRow.id, actorId, parsed.expectedRevision],
    );
    const updatedRow = updatedTicketRes.rows[0];
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await client.query(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision,
         idempotency_key, request_sha256, created_at
       )
       VALUES ($1, $2, 'closed', NULL, $3, $4, $5, $6)`,
      [
        ticketRow.id,
        actorId,
        updatedRow.revision,
        validKey,
        requestSha256,
        closeNow,
      ],
    );

    const detail = await loadTicketDetailWithClient(
      client,
      updatedRow,
      role,
      closeNow,
    );
    await client.query("COMMIT");
    inTx = false;
    return detail;
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (isLockNotAvailableError(error)) {
      throw new TicketError("TICKET_BUSY", undefined, { cause: error });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

export async function pruneExpiredUnconsumedConfirmations(
  adminPool: Pool,
  now: Date,
): Promise<number> {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TicketError("INVALID_INPUT");
  }
  const client = await adminPool.connect();
  let inTx = false;
  let destroyClient = false;
  try {
    await client.query("BEGIN");
    inTx = true;

    const orphanedDrafts = (
      await client.query<{ id: string }>(
        `SELECT id FROM public.ticket_reply_drafts d
         WHERE d.created_at <= LEAST($1::timestamptz, clock_timestamp())
           AND public.ticket_reply_draft_is_orphaned(
           d.ticket_id, d.actor_id, d.session_binding_hash, d.expected_revision,
           LEAST($1::timestamptz, clock_timestamp()))
         ORDER BY id FOR UPDATE SKIP LOCKED`,
        [now],
      )
    ).rows.map((row) => row.id);
    if (orphanedDrafts.length > 0) {
      await client.query(
        `DELETE FROM public.ticket_reply_draft_provenance WHERE draft_id = ANY($1::uuid[])`,
        [orphanedDrafts],
      );
      await client.query(
        `DELETE FROM public.ticket_reply_drafts WHERE id = ANY($1::uuid[])`,
        [orphanedDrafts],
      );
    }
    await client.query(
      `DELETE FROM public.ticket_reply_draft_dependencies d
       WHERE d.ctid IN (
         SELECT pending.ctid FROM public.ticket_reply_draft_dependencies pending
         WHERE pending.created_at <= LEAST($1::timestamptz, clock_timestamp())
           AND public.ticket_reply_draft_is_orphaned(
           pending.ticket_id, pending.actor_id, pending.session_binding_hash,
           pending.expected_revision, LEAST($1::timestamptz, clock_timestamp()))
         FOR UPDATE SKIP LOCKED
       )
       `,
      [now],
    );

    const eligibleIds = (
      await client.query<{ id: string }>(
        `SELECT id
         FROM public.action_confirmations
         WHERE consumed_at IS NULL
           AND expires_at < LEAST($1::timestamptz, clock_timestamp())
           AND created_at < LEAST($1::timestamptz, clock_timestamp()) - interval '5 minutes'
         ORDER BY id ASC
         FOR UPDATE SKIP LOCKED`,
        [now],
      )
    ).rows.map((r) => r.id);

    if (eligibleIds.length === 0) {
      await client.query("COMMIT");
      inTx = false;
      return 0;
    }

    await client.query(
      `DELETE FROM public.action_confirmation_sources
       WHERE confirmation_id = ANY($1::uuid[])`,
      [eligibleIds],
    );

    await client.query(
      `DELETE FROM public.action_confirmation_dependencies
       WHERE confirmation_id = ANY($1::uuid[])`,
      [eligibleIds],
    );

    const delRes = await client.query(
      `DELETE FROM public.action_confirmations
       WHERE id = ANY($1::uuid[])`,
      [eligibleIds],
    );

    await client.query("COMMIT");
    inTx = false;
    return delRes.rowCount ?? 0;
  } catch (error) {
    if (inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (error instanceof TicketError) throw error;
    throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client.release(destroyClient);
  }
}

export { TICKET_BODY_MAX_CODE_POINTS };
