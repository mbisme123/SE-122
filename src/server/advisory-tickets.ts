import "server-only";
import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../contracts/identity.ts";
import {
  parseTicketDraftInput,
  parseTicketEditInput,
  TICKET_BODY_MAX_CODE_POINTS,
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  TICKET_LIST_DEFAULT_PAGE_SIZE,
  TICKET_LIST_MAX_PAGE,
  TICKET_LIST_MAX_PAGE_SIZE,
  TICKET_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_SOURCE_TITLE,
  TICKET_STATUSES,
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
import { GenerationError } from "./gemini-generation-adapter.ts";
import {
  GenerationPermitPool,
  productionGenerationPermits,
} from "./generation-permits.ts";
import {
  TICKET_DRAFT_CONFIG_KEY,
  type TicketDraftAiInput,
  type TicketDraftAiResult,
  type TicketDraftProvider,
} from "./ticket-draft-adapter.ts";
import { getTicketDraftProvider } from "./ticket-draft-provider.ts";
import { TicketError } from "./ticket-errors.ts";

export const productionInFlightTicketDrafts = new Set<string>();

export type AdvisoryTicketServices = {
  pool: Pool;
  draftProvider: () => TicketDraftProvider;
  permits: GenerationPermitPool;
  inFlightActors: Set<string>;
  now: () => Date;
  deadlineMs?: number;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PROMPT_TOKENS = 7_680;
const MAX_OUTPUT_TOKENS = 1_024;
const MAX_INT4 = 2_147_483_647;
const DEFAULT_DEADLINE_MS = 60_000;

function resolveServices(
  supplied?: Partial<AdvisoryTicketServices>,
): AdvisoryTicketServices {
  return {
    pool: supplied?.pool ?? getPool(),
    draftProvider: supplied?.draftProvider ?? (() => getTicketDraftProvider()),
    permits: supplied?.permits ?? productionGenerationPermits,
    inFlightActors: supplied?.inFlightActors ?? productionInFlightTicketDrafts,
    now: supplied?.now ?? (() => new Date()),
    deadlineMs: supplied?.deadlineMs ?? DEFAULT_DEADLINE_MS,
  };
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

  const resolved = resolveServices(supplied);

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

  const resolved = resolveServices(supplied);
  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await resolved.pool.connect();
    await client.query("BEGIN");
    inTx = true;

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
       FOR UPDATE`,
      [ticketId],
    );
    const current = currentResult.rows[0];
    if (!current || current.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }
    if (
      current.status !== "draft" ||
      current.revision !== parsed.expectedRevision
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    let lockedVersionRows: Array<{
      id: string;
      status: string;
      accessLevel: string;
      effectiveFrom: Date | null;
      effectiveTo: Date | null;
    }> = [];
    if (parsed.sourceRefs !== undefined && parsed.sourceRefs.length > 0) {
      const sortedIds = [...parsed.sourceRefs].sort();
      lockedVersionRows = (
        await client.query<{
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
          [sortedIds],
        )
      ).rows;
      if (lockedVersionRows.length !== sortedIds.length) {
        throw new TicketError("INVALID_INPUT");
      }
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
  const resolved = resolveServices(supplied);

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

  const resolved = resolveServices(supplied);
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

  const resolved = resolveServices(supplied);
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

export { TICKET_BODY_MAX_CODE_POINTS };
