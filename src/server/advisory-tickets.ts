import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../contracts/identity.ts";
import {
  parseConfirmActionInput,
  parseIdempotencyKey,
  parseTicketDraftInput,
  parseTicketEditInput,
  TICKET_BODY_MAX_CODE_POINTS,
  TICKET_CONFIRMATION_TTL_MS,
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  TICKET_LIST_DEFAULT_PAGE_SIZE,
  TICKET_LIST_MAX_PAGE,
  TICKET_LIST_MAX_PAGE_SIZE,
  TICKET_MAX_MUTABLE_REVISION,
  TICKET_MAX_REVISION,
  TICKET_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_SOURCE_TITLE,
  TICKET_STATUSES,
  type ActionPreviewDto,
  type ConfirmActionInput,
  type SelectablePublicSourceDto,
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
import { getPool } from "./db/pool.ts";
import { productionGenerationPermits } from "./generation-permits.ts";
import { getTicketDraftProvider } from "./ticket-draft-provider.ts";
import { readDefaultTicketStaffTarget } from "./ticket-config.ts";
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

export const productionInFlightTicketDrafts = new Set<string>();

function resolveTicketServices(
  supplied?: Partial<AdvisoryTicketServices>,
): AdvisoryTicketServices {
  return {
    pool: supplied?.pool ?? getPool(),
    draftProvider: supplied?.draftProvider ?? (() => getTicketDraftProvider()),
    permits: supplied?.permits ?? productionGenerationPermits,
    inFlightActors: supplied?.inFlightActors ?? productionInFlightTicketDrafts,
    defaultStaffTarget:
      supplied?.defaultStaffTarget ?? (() => readDefaultTicketStaffTarget()),
    now: supplied?.now ?? (() => new Date()),
    deadlineMs: supplied?.deadlineMs ?? 60_000,
  };
}

export type AdvisoryTicketServices = {
  pool: Pool;
  draftProvider: () => TicketDraftProvider;
  permits: GenerationPermitPool;
  inFlightActors: Set<string>;
  defaultStaffTarget: () => DefaultStaffTarget | null;
  now: () => Date;
  deadlineMs?: number;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROMPT_TOKENS = 7_680;
const MAX_OUTPUT_TOKENS = 1_024;
const MAX_INT4 = 2_147_483_647;
const DEFAULT_DEADLINE_MS = 60_000;
const SESSION_IDLE_TIMEOUT_MS = 30 * 60_000;
const PREVIEW_RATE_LIMIT_PER_WINDOW = 20;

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

async function lockAndVerifyActorAndStaff(
  client: Pick<PoolClient, "query">,
  actorId: string,
  staffId: string | null,
): Promise<void> {
  const ids = Array.from(
    new Set(staffId ? [actorId, staffId] : [actorId]),
  ).sort();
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

  const actorRow = byId.get(actorId);
  if (!actorRow || !actorRow.active) {
    throw new TicketError("UNAUTHENTICATED");
  }
  if (actorRow.role !== "student") {
    throw new TicketError("FORBIDDEN");
  }

  if (staffId !== null) {
    const staffRow = byId.get(staffId);
    if (
      !staffRow ||
      !staffRow.active ||
      staffRow.role !== "staff" ||
      staffRow.id === actorId
    ) {
      throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
    }
  }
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
    await writeClient.query("BEGIN");
    inTx = true;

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
                u.role AS "actorRole",
                e.ticket_revision AS "ticketRevision",
                e.content,
                e.created_at AS "createdAt"
         FROM public.ticket_events e
         JOIN public.users u ON u.id = e.actor_id
         WHERE e.ticket_id = $1
           AND e.action IN ('submitted', 'answered', 'closed')
         ORDER BY e.created_at ASC, e.id ASC`
      : `SELECT e.id,
                e.action,
                u.role AS "actorRole",
                e.ticket_revision AS "ticketRevision",
                e.content,
                e.created_at AS "createdAt"
         FROM public.ticket_events e
         JOIN public.users u ON u.id = e.actor_id
         WHERE e.ticket_id = $1
         ORDER BY e.created_at ASC, e.id ASC`;

  const eventRows = (
    await client.query<{
      id: string;
      action: TicketEventAction;
      actorRole: "student" | "staff";
      ticketRevision: number;
      content: string | null;
      createdAt: Date;
    }>(eventQuery, [ticketRow.id])
  ).rows;

  const eventIds = eventRows.map((e) => e.id);
  const eventSourceMap = new Map<string, TicketSourceRefDto[]>();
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
  }

  const events: TicketEventDto[] = eventRows.map((ev) => {
    const evSources = eventSourceMap.get(ev.id) ?? [];
    const hasRedactedEvSrc = evSources.some((s) => s.redacted);
    const evContentRedacted =
      ev.content !== null &&
      ((ev.action === "submitted" && contentRedacted) || hasRedactedEvSrc);
    return {
      id: ev.id,
      action: ev.action,
      actorRole: ev.actorRole,
      ticketRevision: ev.ticketRevision,
      content: evContentRedacted
        ? TICKET_EVENT_REDACTED_CONTENT_MESSAGE
        : ev.content,
      contentRedacted: evContentRedacted,
      sourceRefs: evSources,
      createdAt: ev.createdAt.toISOString(),
    };
  });

  return {
    ...buildSummaryDto(ticketRow, sourceRefs, contentRedacted),
    body: contentRedacted ? TICKET_REDACTED_CONTENT_MESSAGE : ticketRow.body,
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
    await client.query("BEGIN");
    inTx = true;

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
    const rows = (
      await resolved.pool.query<SelectablePublicSourceDto>(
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
        [ctxNow],
      )
    ).rows;
    return rows;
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
    await client.query("BEGIN");
    inTx = true;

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
    if (
      ticketRow.status !== "draft" ||
      ticketRow.revision !== expectedRevision ||
      ticketRow.revision >= TICKET_MAX_REVISION
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const rateAnchor = new Date(
      Math.max(
        ctxNow.getTime(),
        resolved.now().getTime(),
        ticketRow.updatedAt.getTime(),
      ),
    );
    const rateWindowStart = new Date(
      rateAnchor.getTime() - TICKET_CONFIRMATION_TTL_MS,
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

    const staffId = await resolveDefaultStaffUserId(client, staffTarget);
    await lockAndVerifyActorAndStaff(client, actorId, staffId);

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
    await client.query("BEGIN");
    inTx = true;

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
      if (existingEvent.requestSha256 !== requestSha256) {
        throw new TicketError("INVALID_INPUT");
      }
      await lockAndVerifyActorAndStaff(client, actorId, null);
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
      ticketRow.revision >= TICKET_MAX_REVISION
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const confResult = await client.query<{
      id: string;
      actorId: string;
      sessionBindingHash: string;
      ticketId: string;
      action: string;
      expectedRevision: number;
      content: string;
      contentSha256: string;
      createdAt: Date;
      expiresAt: Date;
      consumedAt: Date | null;
      revokedAt: Date | null;
    }>(
      `SELECT id,
              actor_id AS "actorId",
              session_binding_hash AS "sessionBindingHash",
              ticket_id AS "ticketId",
              action,
              expected_revision AS "expectedRevision",
              content,
              content_sha256 AS "contentSha256",
              created_at AS "createdAt",
              expires_at AS "expiresAt",
              consumed_at AS "consumedAt",
              revoked_at AS "revokedAt"
       FROM public.action_confirmations
       WHERE token_sha256 = $1
       FOR UPDATE`,
      [tokenSha256],
    );
    const conf = confResult.rows[0];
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
      throw new TicketError("CONFIRMATION_INVALID");
    }

    const staffTarget = resolved.defaultStaffTarget();
    if (!staffTarget) {
      throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
    }
    const staffId = await resolveDefaultStaffUserId(client, staffTarget);
    await lockAndVerifyActorAndStaff(client, actorId, staffId);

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

    const eligibleIds = (
      await client.query<{ id: string }>(
        `SELECT id
         FROM public.action_confirmations
         WHERE consumed_at IS NULL
           AND (
             revoked_at IS NOT NULL
             OR expires_at <= LEAST($1::timestamptz, clock_timestamp())
           )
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
