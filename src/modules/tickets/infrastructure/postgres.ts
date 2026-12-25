import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { SelectablePublicSourceDto } from "../../../contracts/tickets.ts";
import {
  connectBeforeDeadline,
  setDeadlineStatementTimeout,
} from "../../../server/db/deadline.ts";
import {
  readOwnedMessagesWithCitationsForTicket,
  reverifyOwnedMessagesInWriteTx,
} from "../../chat/infrastructure/public.ts";
import {
  findUserIdByOidcIdentity,
  lockAuthenticatedSessionForShare,
  lockUsersForShare,
  verifyReadActorSession,
} from "../../identity/infrastructure/public.ts";
import {
  listSelectablePublicVersions,
  lockDocumentVersionsForShare,
  readDocumentVersionsWithTitles,
  readPublishedChunksByIds,
  readPublishedChunksByVersionIds,
} from "../../knowledge/infrastructure/public.ts";
import { TicketError } from "../domain/errors.ts";
import {
  isTicketVersionReadable,
  type TicketDetailRows,
  type TicketEventRecord,
  type TicketRecord,
  type TicketSourceRecord,
} from "../domain/redaction.ts";
import type {
  DefaultStaffTarget,
  TicketSessionRecord,
} from "../domain/rules.ts";
import type {
  ActorLockRequirement,
  LockedConfirmationRecord,
  SelectedChatDraftData,
  TicketConfirmationPruneStore,
  TicketReadSession,
  TicketStore,
  TicketWriteSession,
} from "../ports/store.ts";

async function lockAndFetchSession(
  client: Pick<PoolClient, "query">,
  sessionBindingHash: string,
  actorId: string,
): Promise<TicketSessionRecord> {
  const row = await lockAuthenticatedSessionForShare(
    client,
    sessionBindingHash,
    actorId,
  );
  if (!row) {
    throw new TicketError("UNAUTHENTICATED");
  }
  return row;
}

async function verifyReadActor(
  client: Pick<PoolClient, "query">,
  ctx: RequestContext,
  at: Date,
): Promise<void> {
  const status = await verifyReadActorSession(client, ctx, at);
  if (status === "unauthenticated") throw new TicketError("UNAUTHENTICATED");
  if (status === "forbidden") throw new TicketError("FORBIDDEN");
}

async function resolveDefaultStaffUserId(
  client: Pick<PoolClient, "query">,
  target: DefaultStaffTarget,
): Promise<string> {
  if (target.kind === "user_id") {
    return target.userId;
  }
  const id = await findUserIdByOidcIdentity(
    client,
    target.issuer,
    target.subject,
  );
  if (!id) {
    throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
  }
  return id;
}

async function lockAndVerifyActors(
  client: Pick<PoolClient, "query">,
  requirements: readonly ActorLockRequirement[],
): Promise<void> {
  const rows = await lockUsersForShare(
    client,
    requirements.map((r) => r.userId),
  );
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

const TICKET_RETURNING_FIELDS = `
  id,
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
`;

function resolvePool(poolOrGetter: Pool | (() => Pool)): Pool {
  return typeof poolOrGetter === "function" ? poolOrGetter() : poolOrGetter;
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

async function loadReplyDraftProvenanceOnClient(
  client: Pick<PoolClient, "query">,
  draftId: string,
  ticketId: string,
  actorId: string,
  sessionBindingHash: string,
  expectedRevision: number,
): Promise<string[]> {
  const { rows } = await client.query<{ documentVersionId: string | null }>(
    `SELECT p.document_version_id AS "documentVersionId"
     FROM public.ticket_reply_drafts d
     LEFT JOIN public.ticket_reply_draft_provenance p ON p.draft_id = d.id
     WHERE d.id = $1 AND d.ticket_id = $2 AND d.actor_id = $3
       AND d.session_binding_hash = $4 AND d.expected_revision = $5`,
    [draftId, ticketId, actorId, sessionBindingHash, expectedRevision],
  );
  if (!rows.length) {
    throw new TicketError("INVALID_INPUT");
  }
  return rows.flatMap(({ documentVersionId }) =>
    documentVersionId ? [documentVersionId] : [],
  );
}

async function loadTicketDetailRowsOnClient(
  client: PoolClient,
  ticketId: string,
  role: "student" | "staff",
  at: Date,
): Promise<TicketDetailRows> {
  const ticketDepIds = (
    await client.query<{ documentVersionId: string }>(
      `SELECT document_version_id AS "documentVersionId"
       FROM public.advisory_ticket_dependencies
       WHERE ticket_id = $1`,
      [ticketId],
    )
  ).rows.map((r) => r.documentVersionId);

  const srcLinks = (
    await client.query<{ documentVersionId: string }>(
      `SELECT document_version_id AS "documentVersionId"
       FROM public.advisory_ticket_sources
       WHERE ticket_id = $1
       ORDER BY ordinal ASC`,
      [ticketId],
    )
  ).rows;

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

  const eventRows = (
    await client.query<TicketEventRecord>(eventQuery, [ticketId])
  ).rows;
  const eventIds = eventRows.map((e) => e.id);
  const answeredIds = eventRows
    .filter((ev) => ev.action === "answered")
    .map((ev) => ev.id);

  let evSrcLinks: Array<{ eventId: string; documentVersionId: string }> = [];
  let evDepLinks: Array<{ eventId: string; documentVersionId: string }> = [];
  if (eventIds.length > 0) {
    evSrcLinks = (
      await client.query<{ eventId: string; documentVersionId: string }>(
        `SELECT event_id AS "eventId",
                document_version_id AS "documentVersionId"
         FROM public.ticket_event_sources
         WHERE event_id = ANY($1::uuid[])
         ORDER BY ordinal ASC`,
        [eventIds],
      )
    ).rows;
    if (answeredIds.length > 0) {
      evDepLinks = (
        await client.query<{ eventId: string; documentVersionId: string }>(
          `SELECT event_id AS "eventId",
                  document_version_id AS "documentVersionId"
           FROM public.ticket_event_dependencies
           WHERE event_id = ANY($1::uuid[])`,
          [answeredIds],
        )
      ).rows;
    }
  }

  const allVersionIds = Array.from(
    new Set([
      ...ticketDepIds,
      ...srcLinks.map((r) => r.documentVersionId),
      ...evSrcLinks.map((r) => r.documentVersionId),
      ...evDepLinks.map((r) => r.documentVersionId),
    ]),
  );
  const versionMeta = await readDocumentVersionsWithTitles(
    client,
    allVersionIds,
  );
  const metaById = new Map(versionMeta.map((row) => [row.id, row]));

  const contentRedacted = ticketDepIds.some((id) => {
    const ver = metaById.get(id);
    return !ver || !isTicketVersionReadable(ver, at);
  });

  const sourceRows: TicketSourceRecord[] = srcLinks.flatMap((link) => {
    const ver = metaById.get(link.documentVersionId);
    return ver
      ? [
          {
            documentVersionId: ver.id,
            documentTitle: ver.documentTitle,
            version: ver.version,
            status: ver.status,
            accessLevel: ver.accessLevel,
            effectiveFrom: ver.effectiveFrom,
            effectiveTo: ver.effectiveTo,
          },
        ]
      : [];
  });

  const eventSourceRows: TicketSourceRecord[] = evSrcLinks.flatMap((link) => {
    const ver = metaById.get(link.documentVersionId);
    return ver
      ? [
          {
            eventId: link.eventId,
            documentVersionId: ver.id,
            documentTitle: ver.documentTitle,
            version: ver.version,
            status: ver.status,
            accessLevel: ver.accessLevel,
            effectiveFrom: ver.effectiveFrom,
            effectiveTo: ver.effectiveTo,
          },
        ]
      : [];
  });

  const redactedAnsweredEventIds = new Set<string>();
  for (const link of evDepLinks) {
    const ver = metaById.get(link.documentVersionId);
    if (!ver || !isTicketVersionReadable(ver, at)) {
      redactedAnsweredEventIds.add(link.eventId);
    }
  }

  return {
    contentRedacted,
    sourceRows,
    eventRows,
    eventSourceRows,
    redactedAnsweredEventIds,
  };
}

function createWriteSession(
  client: PoolClient,
  options: { deadlineAt?: number; signal?: AbortSignal },
): TicketWriteSession {
  const { deadlineAt, signal } = options;
  return {
    async setStatementDeadline() {
      if (deadlineAt !== undefined && signal !== undefined) {
        await setDeadlineStatementTimeout(client, deadlineAt, signal);
      }
    },

    lockSession(sessionBindingHash, actorId) {
      return lockAndFetchSession(client, sessionBindingHash, actorId);
    },

    async lockOwnedTicket(ticketId, ownerId, nowait = false) {
      const lockClause = nowait ? "FOR UPDATE NOWAIT" : "FOR UPDATE";
      const res = await client.query<TicketRecord>(
        `SELECT ${TICKET_RETURNING_FIELDS}
         FROM public.advisory_tickets
         WHERE id = $1
           AND owner_id = $2
         ${lockClause}`,
        [ticketId, ownerId],
      );
      return res.rows[0];
    },

    async lockAssignedTicket(ticketId, staffId, mode) {
      const lockClause =
        mode === "update_nowait"
          ? "FOR UPDATE NOWAIT"
          : mode === "update"
            ? "FOR UPDATE"
            : "FOR SHARE";
      const res = await client.query<TicketRecord>(
        `SELECT ${TICKET_RETURNING_FIELDS}
         FROM public.advisory_tickets
         WHERE id = $1
           AND assigned_staff_id = $2
         ${lockClause}`,
        [ticketId, staffId],
      );
      return res.rows[0];
    },

    async lockOpenConfirmations(ticketId, action) {
      return (
        await client.query<LockedConfirmationRecord>(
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
    },

    async findIdempotentEvent(actorId, ticketId, action, idempotencyKey) {
      const res = await client.query<{ requestSha256: string }>(
        `SELECT request_sha256 AS "requestSha256"
         FROM public.ticket_events
         WHERE actor_id = $1
           AND action = $2
           AND ticket_id = $3
           AND idempotency_key = $4`,
        [actorId, action, ticketId, idempotencyKey],
      );
      return res.rows[0];
    },

    async verifyConfirmationReplaySession(
      ticketId,
      action,
      actorId,
      sessionBindingHash,
      tokenSha256,
    ) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM public.action_confirmations
         WHERE ticket_id = $1 AND action = $2 AND actor_id = $3
           AND session_binding_hash = $4 AND token_sha256 = $5
           AND consumed_at IS NOT NULL`,
        [ticketId, action, actorId, sessionBindingHash, tokenSha256],
      );
      return Boolean(rowCount);
    },

    resolveDefaultStaffUserId(target: DefaultStaffTarget) {
      return resolveDefaultStaffUserId(client, target);
    },

    lockAndVerifyActors(requirements) {
      return lockAndVerifyActors(client, requirements);
    },

    async lockDocumentVersions(versionIds) {
      const sortedIds = Array.from(new Set(versionIds)).sort();
      if (sortedIds.length === 0) return [];
      const rows = await lockDocumentVersionsForShare(client, sortedIds, false);
      if (rows.length !== sortedIds.length) {
        throw new TicketError("INVALID_INPUT");
      }
      return rows.map((row) => ({
        id: row.id,
        status: row.status,
        accessLevel: row.accessLevel,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
      }));
    },

    async readVersionTitles(versionIds) {
      if (versionIds.length === 0) return [];
      const rows = await readDocumentVersionsWithTitles(client, versionIds);
      return rows.map((row) => ({
        documentVersionId: row.id,
        documentTitle: row.documentTitle,
        version: row.version,
      }));
    },

    async reverifySelectedChatMessagesAfterAi({
      actorId,
      messageIds,
      lockedVersionIds,
      referenceAt,
    }) {
      if (messageIds.length === 0) return true;
      const verified = await reverifyOwnedMessagesInWriteTx(
        client,
        actorId,
        messageIds,
        referenceAt,
      );
      if (!verified) return false;
      const lockedSet = new Set(lockedVersionIds);
      const countByMsg = new Map<string, number>();
      for (const link of verified.citationVersionLinks) {
        if (!lockedSet.has(link.documentVersionId)) {
          return false;
        }
        countByMsg.set(
          link.messageId,
          (countByMsg.get(link.messageId) ?? 0) + 1,
        );
      }
      for (const msg of verified.messages) {
        if (
          msg.role === "assistant" &&
          (msg.status === "blocked" ||
            msg.status === "error" ||
            (msg.status === "answered" && (countByMsg.get(msg.id) ?? 0) === 0))
        ) {
          return false;
        }
      }
      return true;
    },

    async createDraftTicket({
      actorId,
      title,
      body,
      draftMode,
      configKey,
      aiModelId,
      aiInputTokens,
      aiOutputTokens,
      aiLatencyMs,
      now,
      sourceIds,
      dependencyIds,
    }) {
      const ticketInsert = await client.query<TicketRecord>(
        `INSERT INTO public.advisory_tickets (
           owner_id, title, body, revision, status, draft_mode,
           config_key, ai_model_id, ai_input_tokens, ai_output_tokens, ai_latency_ms,
           created_at, updated_at
         )
         VALUES ($1, $2, $3, 1, 'draft', $4, $5, $6, $7, $8, $9, $10, $10)
         RETURNING ${TICKET_RETURNING_FIELDS}`,
        [
          actorId,
          title,
          body,
          draftMode,
          configKey,
          aiModelId,
          aiInputTokens,
          aiOutputTokens,
          aiLatencyMs,
          now,
        ],
      );
      const ticket = ticketInsert.rows[0]!;

      for (const [index, docVersionId] of sourceIds.entries()) {
        await client.query(
          `INSERT INTO public.advisory_ticket_sources (ticket_id, ordinal, document_version_id)
           VALUES ($1, $2, $3)`,
          [ticket.id, index + 1, docVersionId],
        );
      }

      if (draftMode === "ai_assisted" && dependencyIds.length > 0) {
        for (const docVersionId of dependencyIds) {
          await client.query(
            `INSERT INTO public.advisory_ticket_dependencies (ticket_id, document_version_id)
             VALUES ($1, $2)`,
            [ticket.id, docVersionId],
          );
        }
      }

      const eventInsert = await client.query<{
        id: string;
        action: "draft_created";
        ticketRevision: number;
        createdAt: Date;
      }>(
        `INSERT INTO public.ticket_events (
           ticket_id, actor_id, action, content, ticket_revision,
           idempotency_key, request_sha256, created_at
         )
         VALUES ($1, $2, 'draft_created', NULL, 1, NULL, NULL, $3)
         RETURNING id, action, ticket_revision AS "ticketRevision", created_at AS "createdAt"`,
        [ticket.id, actorId, now],
      );

      return { ticket, event: eventInsert.rows[0]! };
    },

    async updateDraftTicket({
      ticketId,
      actorId,
      expectedRevision,
      title,
      body,
      updatedAt,
      sourceRefs,
    }) {
      const updatedResult = await client.query<TicketRecord>(
        `UPDATE public.advisory_tickets
         SET title = $1,
             body = $2,
             revision = revision + 1,
             updated_at = $3
         WHERE id = $4
           AND owner_id = $5
           AND status = 'draft'
           AND revision = $6
         RETURNING ${TICKET_RETURNING_FIELDS}`,
        [title, body, updatedAt, ticketId, actorId, expectedRevision],
      );
      const updatedRow = updatedResult.rows[0];
      if (!updatedRow) {
        return undefined;
      }

      if (sourceRefs !== undefined) {
        await client.query(
          `DELETE FROM public.advisory_ticket_sources WHERE ticket_id = $1`,
          [ticketId],
        );
        for (const [index, docVerId] of sourceRefs.entries()) {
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

      return updatedRow;
    },

    async countRecentPreviews(actorId, ticketId, action, since) {
      const res = await client.query<{ cnt: number }>(
        `SELECT count(*)::integer AS cnt
         FROM public.action_confirmations
         WHERE actor_id = $1
           AND ticket_id = $2
           AND action = $3
           AND created_at >= $4`,
        [actorId, ticketId, action, since],
      );
      return res.rows[0]?.cnt ?? 0;
    },

    async revokeOpenConfirmations(ticketId, action, at, excludeConfirmationId) {
      if (excludeConfirmationId) {
        await client.query(
          `UPDATE public.action_confirmations
           SET revoked_at = GREATEST(created_at, $1)
           WHERE ticket_id = $2
             AND action = $3
             AND id <> $4
             AND consumed_at IS NULL
             AND revoked_at IS NULL`,
          [at, ticketId, action, excludeConfirmationId],
        );
      } else {
        await client.query(
          `UPDATE public.action_confirmations
           SET revoked_at = GREATEST(created_at, $1)
           WHERE ticket_id = $2
             AND action = $3
             AND consumed_at IS NULL
             AND revoked_at IS NULL`,
          [at, ticketId, action],
        );
      }
    },

    async createConfirmation({
      actorId,
      sessionBindingHash,
      ticketId,
      action,
      expectedRevision,
      content,
      contentSha256,
      tokenSha256,
      createdAt,
      expiresAt,
      composerGeneration,
      sourceIds,
      dependencyIds,
    }) {
      const insertConf = await client.query<{ id: string }>(
        `INSERT INTO public.action_confirmations (
           actor_id, session_binding_hash, ticket_id, action, expected_revision,
           content, content_sha256, token_sha256, created_at, expires_at,
           composer_generation
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          actorId,
          sessionBindingHash,
          ticketId,
          action,
          expectedRevision,
          content,
          contentSha256,
          tokenSha256,
          createdAt,
          expiresAt,
          composerGeneration ?? null,
        ],
      );
      const confirmationId = insertConf.rows[0]!.id;

      for (const [index, docVerId] of sourceIds.entries()) {
        await client.query(
          `INSERT INTO public.action_confirmation_sources (
             confirmation_id, ordinal, document_version_id
           )
           VALUES ($1, $2, $3)`,
          [confirmationId, index + 1, docVerId],
        );
      }

      if (dependencyIds) {
        for (const depVerId of dependencyIds) {
          await client.query(
            `INSERT INTO public.action_confirmation_dependencies (
               confirmation_id, document_version_id
             )
             VALUES ($1, $2)`,
            [confirmationId, depVerId],
          );
        }
      }

      return confirmationId;
    },

    async consumeConfirmation(confirmationId, at) {
      const res = await client.query(
        `UPDATE public.action_confirmations
         SET consumed_at = $1
         WHERE id = $2
           AND consumed_at IS NULL
           AND revoked_at IS NULL
           AND expires_at > $1`,
        [at, confirmationId],
      );
      return res.rowCount === 1;
    },

    async markTicketSubmitted({
      ticketId,
      actorId,
      expectedRevision,
      staffId,
      contentSha256,
      now,
    }) {
      const res = await client.query<TicketRecord>(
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
         RETURNING ${TICKET_RETURNING_FIELDS}`,
        [staffId, contentSha256, now, ticketId, actorId, expectedRevision],
      );
      return res.rows[0];
    },

    async insertSubmittedEvent({
      ticketId,
      actorId,
      content,
      ticketRevision,
      idempotencyKey,
      requestSha256,
      createdAt,
      sourceIds,
    }) {
      const evRes = await client.query<{ id: string }>(
        `INSERT INTO public.ticket_events (
           ticket_id, actor_id, action, content, ticket_revision,
           idempotency_key, request_sha256, created_at
         )
         VALUES ($1, $2, 'submitted', $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          ticketId,
          actorId,
          content,
          ticketRevision,
          idempotencyKey,
          requestSha256,
          createdAt,
        ],
      );
      const eventId = evRes.rows[0]!.id;
      for (const [index, docVerId] of sourceIds.entries()) {
        await client.query(
          `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
           VALUES ($1, $2, $3)`,
          [eventId, index + 1, docVerId],
        );
      }
    },

    async readTicketDependencyIds(ticketId) {
      return (
        await client.query<{ documentVersionId: string }>(
          `SELECT document_version_id AS "documentVersionId"
           FROM public.advisory_ticket_dependencies
           WHERE ticket_id = $1`,
          [ticketId],
        )
      ).rows.map((r) => r.documentVersionId);
    },

    async readTicketSourcesWithTitles(ticketId) {
      const links = (
        await client.query<{
          ordinal: number;
          documentVersionId: string;
        }>(
          `SELECT ordinal, document_version_id AS "documentVersionId"
           FROM public.advisory_ticket_sources
           WHERE ticket_id = $1
           ORDER BY ordinal ASC`,
          [ticketId],
        )
      ).rows;
      if (links.length === 0) return [];
      const metas = await readDocumentVersionsWithTitles(
        client,
        links.map((l) => l.documentVersionId),
      );
      const byId = new Map(metas.map((m) => [m.id, m]));
      return links.flatMap((link) => {
        const meta = byId.get(link.documentVersionId);
        return meta
          ? [
              {
                ordinal: link.ordinal,
                documentVersionId: meta.id,
                documentTitle: meta.documentTitle,
                version: meta.version,
              },
            ]
          : [];
      });
    },

    async readTicketAttachmentTitles(ticketId) {
      const links = (
        await client.query<{ documentVersionId: string }>(
          `SELECT document_version_id AS "documentVersionId"
           FROM public.advisory_ticket_sources
           WHERE ticket_id = $1
           ORDER BY ordinal ASC`,
          [ticketId],
        )
      ).rows;
      if (links.length === 0) return [];
      const metas = await readDocumentVersionsWithTitles(
        client,
        links.map((l) => l.documentVersionId),
      );
      const byId = new Map(metas.map((m) => [m.id, m]));
      return links.flatMap((link) => {
        const meta = byId.get(link.documentVersionId);
        return meta ? [{ id: meta.id, title: meta.documentTitle }] : [];
      });
    },

    async loadReplyDraftProvenance({
      draftId,
      ticketId,
      actorId,
      sessionBindingHash,
      expectedRevision,
    }) {
      return loadReplyDraftProvenanceOnClient(
        client,
        draftId,
        ticketId,
        actorId,
        sessionBindingHash,
        expectedRevision,
      );
    },

    async listSessionReplyDraftDependencies({
      ticketId,
      actorId,
      sessionBindingHash,
      expectedRevision,
    }) {
      return (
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
          [ticketId, actorId, sessionBindingHash, expectedRevision],
        )
      ).rows.map((r) => r.documentVersionId);
    },

    async insertReplyDraft({
      ticketId,
      actorId,
      sessionBindingHash,
      expectedRevision,
      createdAt,
      dependencyIds,
    }) {
      const draft = await client.query<{ id: string }>(
        `INSERT INTO public.ticket_reply_drafts (
           ticket_id, actor_id, session_binding_hash, expected_revision, created_at
         ) VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [ticketId, actorId, sessionBindingHash, expectedRevision, createdAt],
      );
      const replyDraftId = draft.rows[0]!.id;
      await client.query(
        `INSERT INTO public.ticket_reply_draft_provenance (draft_id, document_version_id)
         SELECT $1, version_id FROM unnest($2::uuid[]) AS version_id`,
        [replyDraftId, dependencyIds],
      );
      return replyDraftId;
    },

    async readConfirmationSources(confirmationId) {
      return (
        await client.query<{ documentVersionId: string }>(
          `SELECT document_version_id AS "documentVersionId"
           FROM public.action_confirmation_sources
           WHERE confirmation_id = $1
           ORDER BY ordinal ASC`,
          [confirmationId],
        )
      ).rows.map((r) => r.documentVersionId);
    },

    async readConfirmationDependencies(confirmationId) {
      return (
        await client.query<{ documentVersionId: string }>(
          `SELECT document_version_id AS "documentVersionId"
           FROM public.action_confirmation_dependencies
           WHERE confirmation_id = $1
           ORDER BY document_version_id ASC`,
          [confirmationId],
        )
      ).rows.map((r) => r.documentVersionId);
    },

    async markTicketAnswered({ ticketId, staffId, expectedRevision, now }) {
      const res = await client.query<TicketRecord>(
        `UPDATE public.advisory_tickets
         SET status = 'answered',
             revision = revision + 1,
             answered_at = $1,
             updated_at = $1
         WHERE id = $2
           AND assigned_staff_id = $3
           AND status = 'submitted'
           AND revision = $4
         RETURNING ${TICKET_RETURNING_FIELDS}`,
        [now, ticketId, staffId, expectedRevision],
      );
      return res.rows[0];
    },

    async insertAnsweredEvent({
      ticketId,
      staffId,
      content,
      ticketRevision,
      idempotencyKey,
      requestSha256,
      createdAt,
      sourceIds,
      dependencyIds,
    }) {
      const evRes = await client.query<{ id: string }>(
        `INSERT INTO public.ticket_events (
           ticket_id, actor_id, action, content, ticket_revision,
           idempotency_key, request_sha256, created_at
         )
         VALUES ($1, $2, 'answered', $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          ticketId,
          staffId,
          content,
          ticketRevision,
          idempotencyKey,
          requestSha256,
          createdAt,
        ],
      );
      const eventId = evRes.rows[0]!.id;
      for (const [index, docVerId] of sourceIds.entries()) {
        await client.query(
          `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
           VALUES ($1, $2, $3)`,
          [eventId, index + 1, docVerId],
        );
      }
      for (const depVerId of dependencyIds) {
        await client.query(
          `INSERT INTO public.ticket_event_dependencies (event_id, document_version_id)
           VALUES ($1, $2)`,
          [eventId, depVerId],
        );
      }
    },

    async markTicketClosed({ ticketId, actorId, expectedRevision, now }) {
      const res = await client.query<TicketRecord>(
        `UPDATE public.advisory_tickets
         SET status = 'closed',
             revision = revision + 1,
             closed_at = $1,
             updated_at = $1
         WHERE id = $2
           AND owner_id = $3
           AND status = 'answered'
           AND revision = $4
         RETURNING ${TICKET_RETURNING_FIELDS}`,
        [now, ticketId, actorId, expectedRevision],
      );
      return res.rows[0];
    },

    async insertClosedEvent({
      ticketId,
      actorId,
      ticketRevision,
      idempotencyKey,
      requestSha256,
      createdAt,
    }) {
      await client.query(
        `INSERT INTO public.ticket_events (
           ticket_id, actor_id, action, content, ticket_revision,
           idempotency_key, request_sha256, created_at
         )
         VALUES ($1, $2, 'closed', NULL, $3, $4, $5, $6)`,
        [
          ticketId,
          actorId,
          ticketRevision,
          idempotencyKey,
          requestSha256,
          createdAt,
        ],
      );
    },

    async readVerifiedRetrievedChunks(chunkIds, referenceAt) {
      const rows = await readPublishedChunksByIds(
        client,
        chunkIds,
        referenceAt,
      );
      return rows.map((row) => ({
        chunkId: row.chunkId,
        documentVersionId: row.documentVersionId,
        documentTitle: row.documentTitle,
        version: row.version,
        accessLevel: row.accessLevel,
        page: row.page,
        text: row.text,
      }));
    },

    async readSelectedSourceChunks(versionIds, referenceAt, limit = 12) {
      const rows = await readPublishedChunksByVersionIds(
        client,
        versionIds,
        referenceAt,
        limit,
      );
      return rows.map((row) => ({
        chunkId: row.chunkId,
        documentVersionId: row.documentVersionId,
        documentTitle: row.documentTitle,
        version: row.version,
        accessLevel: row.accessLevel,
        page: row.page,
        text: row.text,
      }));
    },

    loadTicketDetailRows(ticketId, role, at) {
      return loadTicketDetailRowsOnClient(client, ticketId, role, at);
    },
  };
}

function createReadSession(client: PoolClient): TicketReadSession {
  return {
    verifyReadActor(ctx, at) {
      return verifyReadActor(client, ctx, at);
    },

    async listTickets({ actorId, role, status, pageSize, offset, at }) {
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
        return {
          totalItems,
          rows: [],
          redactedTicketIds: new Set<string>(),
          sourceRowsByTicket: new Map<string, TicketSourceRecord[]>(),
        };
      }

      const rows = (
        await client.query<TicketRecord>(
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
      const sourceRowsByTicket = new Map<string, TicketSourceRecord[]>();

      if (ticketIds.length > 0) {
        const depLinks = (
          await client.query<{ ticketId: string; documentVersionId: string }>(
            `SELECT ticket_id AS "ticketId",
                    document_version_id AS "documentVersionId"
             FROM public.advisory_ticket_dependencies
             WHERE ticket_id = ANY($1::uuid[])`,
            [ticketIds],
          )
        ).rows;

        const srcLinks = (
          await client.query<{ ticketId: string; documentVersionId: string }>(
            `SELECT ticket_id AS "ticketId",
                    document_version_id AS "documentVersionId"
             FROM public.advisory_ticket_sources
             WHERE ticket_id = ANY($1::uuid[])
             ORDER BY ordinal ASC`,
            [ticketIds],
          )
        ).rows;

        const versionMeta = await readDocumentVersionsWithTitles(
          client,
          Array.from(
            new Set([
              ...depLinks.map((d) => d.documentVersionId),
              ...srcLinks.map((s) => s.documentVersionId),
            ]),
          ),
        );
        const metaById = new Map(versionMeta.map((row) => [row.id, row]));

        for (const dep of depLinks) {
          const ver = metaById.get(dep.documentVersionId);
          if (!ver || !isTicketVersionReadable(ver, at)) {
            redactedTicketIds.add(dep.ticketId);
          }
        }

        for (const src of srcLinks) {
          const ver = metaById.get(src.documentVersionId);
          if (!ver) continue;
          let list = sourceRowsByTicket.get(src.ticketId);
          if (!list) {
            list = [];
            sourceRowsByTicket.set(src.ticketId, list);
          }
          list.push({
            ticketId: src.ticketId,
            documentVersionId: ver.id,
            documentTitle: ver.documentTitle,
            version: ver.version,
            status: ver.status,
            accessLevel: ver.accessLevel,
            effectiveFrom: ver.effectiveFrom,
            effectiveTo: ver.effectiveTo,
          });
        }
      }

      return {
        totalItems,
        rows,
        redactedTicketIds,
        sourceRowsByTicket,
      };
    },

    async findTicketForRead(ticketId, actorId, role) {
      const whereClause =
        role === "student"
          ? `id = $1 AND owner_id = $2`
          : `id = $1 AND assigned_staff_id = $2 AND status IN ('submitted', 'answered', 'closed')`;
      const res = await client.query<TicketRecord>(
        `SELECT ${TICKET_RETURNING_FIELDS}
         FROM public.advisory_tickets
         WHERE ${whereClause}`,
        [ticketId, actorId],
      );
      return res.rows[0];
    },

    loadTicketDetailRows(ticketId, role, at) {
      return loadTicketDetailRowsOnClient(client, ticketId, role, at);
    },
  };
}

export function createPostgresTicketStore(
  poolOrGetter: Pool | (() => Pool),
): TicketStore {
  return {
    async readDraftCreationInputs({
      actorId,
      selectedMessageIds,
      sourceRefs,
      referenceAt,
    }): Promise<SelectedChatDraftData> {
      let readClient: PoolClient | undefined;
      let destroyRead = false;
      try {
        readClient = await resolvePool(poolOrGetter).connect();

        let selectedMessages: SelectedChatDraftData["selectedMessages"] = [];
        let citedVersionIds: string[] = [];

        if (selectedMessageIds.length > 0) {
          const loaded = await readOwnedMessagesWithCitationsForTicket(
            readClient,
            actorId,
            selectedMessageIds,
            referenceAt,
          );
          if (!loaded) {
            throw new TicketError("NOT_FOUND");
          }
          selectedMessages = loaded.messages;

          for (const msg of selectedMessages) {
            if (
              msg.role === "assistant" &&
              (msg.status === "blocked" || msg.status === "error")
            ) {
              throw new TicketError("INVALID_INPUT");
            }
          }

          const citedSet = new Set<string>();
          const messageCitationsMap = new Map<string, Set<string>>();
          for (const cit of loaded.citations) {
            if (!isTicketVersionReadable(cit, referenceAt)) {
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

        let selectedSources: SelectedChatDraftData["selectedSources"] = [];
        if (sourceRefs.length > 0) {
          const srcRows = await readDocumentVersionsWithTitles(
            readClient,
            sourceRefs,
          );
          const byId = new Map(srcRows.map((r) => [r.id, r]));
          if (byId.size !== sourceRefs.length) {
            throw new TicketError("INVALID_INPUT");
          }
          selectedSources = sourceRefs.map((id) => {
            const row = byId.get(id);
            if (!row || !isTicketVersionReadable(row, referenceAt)) {
              throw new TicketError("INVALID_INPUT");
            }
            return {
              documentVersionId: row.id,
              documentTitle: row.documentTitle,
              version: row.version,
            };
          });
        }

        return {
          selectedMessages,
          citedVersionIds,
          selectedSources,
        };
      } catch (error) {
        if (error instanceof TicketError) throw error;
        destroyRead = true;
        throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
          cause: error,
        });
      } finally {
        readClient?.release(destroyRead);
      }
    },

    async listSelectablePublicSources(
      at,
    ): Promise<SelectablePublicSourceDto[]> {
      let client: PoolClient | undefined;
      let destroyClient = false;
      try {
        client = await resolvePool(poolOrGetter).connect();
        const rows = await listSelectablePublicVersions(client, at, 100);
        return rows.map((row) => ({
          documentVersionId: row.documentVersionId,
          documentTitle: row.documentTitle,
          version: row.version,
        }));
      } catch (error) {
        destroyClient = true;
        throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, {
          cause: error,
        });
      } finally {
        client?.release(destroyClient);
      }
    },

    async verifyReplyGenerationSnapshot({
      ctx,
      ticketId,
      expectedRevision,
      parentDraftId,
      dependencyIds,
      now,
      deadlineAt,
      signal,
    }) {
      let client: PoolClient | undefined;
      let inTx = false;
      let destroy = false;
      try {
        client = await connectBeforeDeadline(resolvePool(poolOrGetter), signal);
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        inTx = true;
        await setDeadlineStatementTimeout(client, deadlineAt, signal);
        const currentNow = new Date(
          Math.max(ctx.now.getTime(), now().getTime()),
        );
        await verifyReadActor(client, ctx, currentNow);
        await setDeadlineStatementTimeout(client, deadlineAt, signal);
        const {
          rows: [current],
        } = await client.query<{ status: string; revision: number }>(
          `SELECT status, revision FROM public.advisory_tickets
           WHERE id = $1 AND assigned_staff_id = $2`,
          [ticketId, ctx.actor.id],
        );
        if (!current) throw new TicketError("NOT_FOUND");
        if (
          current.status !== "submitted" ||
          current.revision !== expectedRevision
        ) {
          throw new TicketError("TICKET_CONFLICT");
        }
        if (parentDraftId) {
          await setDeadlineStatementTimeout(client, deadlineAt, signal);
          await loadReplyDraftProvenanceOnClient(
            client,
            parentDraftId,
            ticketId,
            ctx.actor.id,
            ctx.sessionBindingHash,
            expectedRevision,
          );
        }
        const ids = [...new Set(dependencyIds)];
        await setDeadlineStatementTimeout(client, deadlineAt, signal);
        const rows = await readDocumentVersionsWithTitles(client, ids);
        const checkedAt = new Date(
          Math.max(currentNow.getTime(), now().getTime()),
        );
        await setDeadlineStatementTimeout(client, deadlineAt, signal);
        await verifyReadActor(client, ctx, checkedAt);
        if (
          rows.length !== ids.length ||
          rows.some((row) => !isTicketVersionReadable(row, checkedAt))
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
    },

    async withWriteTransaction(options, work) {
      let client: PoolClient | undefined;
      let inTx = false;
      let destroyClient = false;
      try {
        const pool = resolvePool(poolOrGetter);
        client =
          options.signal !== undefined
            ? await connectBeforeDeadline(pool, options.signal)
            : await pool.connect();
        await beginWithLockTimeout(
          client,
          () => {
            inTx = true;
          },
          options.lockTimeoutMs,
        );
        const tx = createWriteSession(client, {
          deadlineAt: options.deadlineAt,
          signal: options.signal,
        });
        await tx.setStatementDeadline();
        const result = await work(tx);
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new Error("Operation aborted");
        }
        await client.query("COMMIT");
        inTx = false;
        return result;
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
    },

    async withReadSnapshot(work) {
      let client: PoolClient | undefined;
      let inTx = false;
      let destroyClient = false;
      try {
        client = await resolvePool(poolOrGetter).connect();
        await client.query(
          "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        inTx = true;
        const result = await work(createReadSession(client));
        await client.query("COMMIT");
        inTx = false;
        return result;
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
    },
  };
}

export function createPostgresTicketPruneStore(
  adminPool: Pool,
): TicketConfirmationPruneStore {
  return {
    async pruneExpiredUnconsumedConfirmations(now) {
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
           )`,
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
    },
  };
}
