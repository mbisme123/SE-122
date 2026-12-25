/**
 * In-memory TicketStore holding one evaluation case. The real ticket use cases
 * run on it, so lifecycle, confirmation and idempotency rules are the runtime's
 * own; PostgreSQL locking and triggers are not exercised. Nothing is persisted
 * and no existing ticket or account is read.
 */
import {
  isTicketVersionReadable,
  TicketError,
  type CandidateReplyChunk,
  type LockedConfirmationRecord,
  type TicketDetailRows,
  type TicketRecord,
  type TicketStore,
  type TicketWriteSession,
} from "../../src/modules/tickets/public.ts";

export type FixtureSourceVersion = {
  id: string;
  title: string;
  version: number;
};

/** Current publication state, read like the runtime reads it. */
export type FixtureSourceState = {
  id: string;
  status: string;
  accessLevel: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

export type FixtureActor = {
  id: string;
  role: "student" | "staff";
  sessionBindingHash: string;
};

export type PinnedSourceChunk = Omit<CandidateReplyChunk, "score">;

export type FixtureTicketEvent = {
  id: string;
  actorId: string;
  action: "draft_created" | "submitted" | "answered" | "closed";
  content: string | null;
  ticketRevision: number;
  idempotencyKey: string | null;
  requestSha256: string | null;
  createdAt: Date;
  sourceIds: string[];
  dependencyIds: string[];
};

type ReplyDraft = {
  ticketId: string;
  actorId: string;
  sessionBindingHash: string;
  expectedRevision: number;
  dependencyIds: string[];
};

export function createFixtureTicketStore(options: {
  actors: readonly FixtureActor[];
  staffId: string;
  versions: readonly FixtureSourceVersion[];
  readSourceStates: (
    versionIds: readonly string[],
  ) => Promise<FixtureSourceState[]>;
  /** Chunks retrieval returned in this case, keyed by chunk id. */
  retrieved: ReadonlyMap<string, PinnedSourceChunk>;
  readPinnedSources: (
    versionIds: readonly string[],
    at: Date,
    limit?: number,
  ) => Promise<PinnedSourceChunk[]>;
  uuid: () => string;
  now: () => Date;
}) {
  const versions = new Map(options.versions.map((v) => [v.id, v]));
  const tickets = new Map<string, TicketRecord>();
  const sources = new Map<string, string[]>();
  const dependencies = new Map<string, string[]>();
  const events = new Map<string, FixtureTicketEvent[]>();
  const confirmations = new Map<
    string,
    LockedConfirmationRecord & { sources: string[]; dependencies: string[] }
  >();
  const replyDrafts = new Map<string, ReplyDraft>();
  const startedAt = options.now().getTime();

  const titleOf = (id: string) => {
    const found = versions.get(id);
    if (!found) throw new TicketError("INVALID_INPUT");
    return {
      documentVersionId: id,
      documentTitle: found.title,
      version: found.version,
    };
  };
  let sourceRejected = false;
  const statesOf = async (ids: readonly string[]) => {
    const unique = [...new Set(ids)].sort();
    if (unique.length === 0) return [];
    const states = await options.readSourceStates(unique);
    if (
      states.length !== unique.length ||
      states.some((state) => !isTicketVersionReadable(state, options.now()))
    ) {
      sourceRejected = true;
    }
    return states;
  };
  /** Runtime SQL refuses an unknown version outright. */
  const requireStates = async (ids: readonly string[]) => {
    const states = await statesOf(ids);
    if (states.length !== new Set(ids).size) {
      throw new TicketError("INVALID_INPUT");
    }
    return states;
  };
  const readableChunks = async (
    chunks: PinnedSourceChunk[],
    at: Date,
  ): Promise<PinnedSourceChunk[]> => {
    const states = await statesOf(chunks.map((c) => c.documentVersionId));
    const readable = new Set(
      states.filter((s) => isTicketVersionReadable(s, at)).map((s) => s.id),
    );
    return chunks.filter((c) => readable.has(c.documentVersionId));
  };
  const sourceRows = async (ids: readonly string[]) => {
    const states = new Map((await statesOf(ids)).map((s) => [s.id, s]));
    return ids.map((id) => ({
      ...titleOf(id),
      ...(states.get(id) ?? {
        id,
        status: "missing",
        accessLevel: "staff",
        effectiveFrom: null,
        effectiveTo: null,
      }),
    }));
  };
  const actorOf = (id: string) => options.actors.find((a) => a.id === id);
  const requireSession = (actorId: string, sessionBindingHash: string) => {
    if (actorOf(actorId)?.sessionBindingHash !== sessionBindingHash) {
      throw new TicketError("UNAUTHENTICATED");
    }
  };
  const draftMatching = (params: {
    draftId: string;
    ticketId: string;
    actorId: string;
    sessionBindingHash: string;
    expectedRevision: number;
  }) => {
    const draft = replyDrafts.get(params.draftId);
    return draft &&
      draft.ticketId === params.ticketId &&
      draft.actorId === params.actorId &&
      draft.sessionBindingHash === params.sessionBindingHash &&
      draft.expectedRevision === params.expectedRevision
      ? draft
      : null;
  };
  const append = (
    ticketId: string,
    event: Omit<FixtureTicketEvent, "id">,
  ): FixtureTicketEvent => {
    const saved = { id: options.uuid(), ...event };
    events.set(ticketId, [...(events.get(ticketId) ?? []), saved]);
    return saved;
  };
  const open = (ticketId: string, action: string) =>
    [...confirmations.values()].filter(
      (c) =>
        c.ticketId === ticketId &&
        c.action === action &&
        c.consumedAt === null &&
        c.revokedAt === null,
    );
  const transition = (
    ticketId: string,
    from: TicketRecord["status"],
    expectedRevision: number,
    patch: Partial<TicketRecord>,
  ) => {
    const current = tickets.get(ticketId);
    if (
      !current ||
      current.status !== from ||
      current.revision !== expectedRevision
    ) {
      return undefined;
    }
    const next = { ...current, ...patch, revision: current.revision + 1 };
    tickets.set(ticketId, next);
    return next;
  };
  const detailRows = async (ticketId: string): Promise<TicketDetailRows> => {
    const all = events.get(ticketId) ?? [];
    const eventSourceRows = [];
    for (const event of all) {
      for (const row of await sourceRows(event.sourceIds)) {
        eventSourceRows.push({ eventId: event.id, ...row });
      }
    }
    return {
      contentRedacted: false,
      sourceRows: await sourceRows(sources.get(ticketId) ?? []),
      eventRows: all,
      eventSourceRows,
      redactedAnsweredEventIds: new Set<string>(),
    };
  };

  const unsupported = (): never => {
    throw new TicketError("DEPENDENCY_UNAVAILABLE");
  };

  const tx: TicketWriteSession = {
    async setStatementDeadline() {},
    async lockSession(sessionBindingHash, actorId) {
      requireSession(actorId, sessionBindingHash);
      return {
        createdAt: new Date(startedAt - 60_000),
        expiresAt: new Date(startedAt + 3_600_000),
        lastSeenAt: new Date(startedAt),
      };
    },
    async lockOwnedTicket(ticketId, ownerId) {
      const ticket = tickets.get(ticketId);
      return ticket?.ownerId === ownerId ? { ...ticket } : undefined;
    },
    async lockAssignedTicket(ticketId, staffId) {
      const ticket = tickets.get(ticketId);
      return ticket?.assignedStaffId === staffId ? { ...ticket } : undefined;
    },
    async lockOpenConfirmations(ticketId, action) {
      return open(ticketId, action);
    },
    async findIdempotentEvent(actorId, ticketId, action, key) {
      const found = (events.get(ticketId) ?? []).find(
        (e) =>
          e.actorId === actorId &&
          e.action === action &&
          e.idempotencyKey === key,
      );
      return found?.requestSha256
        ? { requestSha256: found.requestSha256 }
        : undefined;
    },
    async verifyConfirmationReplaySession(
      ticketId,
      action,
      actorId,
      sessionBindingHash,
      tokenSha256,
    ) {
      return [...confirmations.values()].some(
        (c) =>
          c.ticketId === ticketId &&
          c.action === action &&
          c.actorId === actorId &&
          c.sessionBindingHash === sessionBindingHash &&
          c.tokenSha256 === tokenSha256 &&
          c.consumedAt !== null,
      );
    },
    async resolveDefaultStaffUserId() {
      return options.staffId;
    },
    async lockAndVerifyActors(requirements) {
      for (const requirement of requirements) {
        if (actorOf(requirement.userId)?.role !== requirement.expectedRole) {
          throw new TicketError("FORBIDDEN");
        }
      }
    },
    async lockDocumentVersions(ids) {
      return requireStates(ids);
    },
    async readVersionTitles(ids) {
      return ids.map(titleOf);
    },
    reverifySelectedChatMessagesAfterAi: unsupported,
    async createDraftTicket(params) {
      const ticket: TicketRecord = {
        id: options.uuid(),
        ownerId: params.actorId,
        assignedStaffId: null,
        title: params.title,
        body: params.body,
        revision: 1,
        status: "draft",
        draftMode: params.draftMode,
        createdAt: params.now,
        updatedAt: params.now,
        submittedAt: null,
        answeredAt: null,
        closedAt: null,
      };
      tickets.set(ticket.id, ticket);
      sources.set(ticket.id, [...params.sourceIds]);
      dependencies.set(ticket.id, [...params.dependencyIds]);
      const event = append(ticket.id, {
        actorId: params.actorId,
        action: "draft_created",
        content: null,
        ticketRevision: 1,
        idempotencyKey: null,
        requestSha256: null,
        createdAt: params.now,
        sourceIds: [],
        dependencyIds: [],
      });
      return {
        ticket,
        event: {
          id: event.id,
          action: "draft_created",
          ticketRevision: 1,
          createdAt: params.now,
        },
      };
    },
    updateDraftTicket: unsupported,
    async countRecentPreviews(actorId, ticketId, action, since) {
      return [...confirmations.values()].filter(
        (c) =>
          c.actorId === actorId &&
          c.ticketId === ticketId &&
          c.action === action &&
          c.createdAt >= since,
      ).length;
    },
    async revokeOpenConfirmations(ticketId, action, at, excludeId) {
      for (const c of open(ticketId, action)) {
        if (c.id !== excludeId) c.revokedAt = at;
      }
    },
    async createConfirmation(params) {
      const id = options.uuid();
      confirmations.set(id, {
        ...params,
        id,
        consumedAt: null,
        revokedAt: null,
        composerGeneration: params.composerGeneration ?? null,
        sources: [...params.sourceIds],
        dependencies: [...(params.dependencyIds ?? [])],
      });
      return id;
    },
    async consumeConfirmation(id, at) {
      const c = confirmations.get(id);
      if (!c || c.consumedAt || c.revokedAt || c.expiresAt <= at) return false;
      c.consumedAt = at;
      return true;
    },
    async markTicketSubmitted(params) {
      return transition(params.ticketId, "draft", params.expectedRevision, {
        status: "submitted",
        assignedStaffId: params.staffId,
        submittedAt: params.now,
        updatedAt: params.now,
      });
    },
    async insertSubmittedEvent(params) {
      append(params.ticketId, {
        actorId: params.actorId,
        action: "submitted",
        content: params.content,
        ticketRevision: params.ticketRevision,
        idempotencyKey: params.idempotencyKey,
        requestSha256: params.requestSha256,
        createdAt: params.createdAt,
        sourceIds: [...params.sourceIds],
        dependencyIds: [],
      });
    },
    async readTicketDependencyIds(ticketId) {
      return dependencies.get(ticketId) ?? [];
    },
    async readTicketSourcesWithTitles(ticketId) {
      return (sources.get(ticketId) ?? []).map((id, index) => ({
        ordinal: index + 1,
        ...titleOf(id),
      }));
    },
    async readTicketAttachmentTitles(ticketId) {
      return (sources.get(ticketId) ?? []).map((id) => ({
        id,
        title: titleOf(id).documentTitle,
      }));
    },
    async loadReplyDraftProvenance(params) {
      return draftMatching(params)?.dependencyIds ?? null;
    },
    async listSessionReplyDraftDependencies() {
      return [
        ...new Set([...replyDrafts.values()].flatMap((d) => d.dependencyIds)),
      ];
    },
    async insertReplyDraft(params) {
      const id = options.uuid();
      replyDrafts.set(id, {
        ...params,
        dependencyIds: [...params.dependencyIds],
      });
      return id;
    },
    async readConfirmationSources(id) {
      return confirmations.get(id)?.sources ?? [];
    },
    async readConfirmationDependencies(id) {
      return confirmations.get(id)?.dependencies ?? [];
    },
    async markTicketAnswered(params) {
      return transition(params.ticketId, "submitted", params.expectedRevision, {
        status: "answered",
        answeredAt: params.now,
        updatedAt: params.now,
      });
    },
    async insertAnsweredEvent(params) {
      append(params.ticketId, {
        actorId: params.staffId,
        action: "answered",
        content: params.content,
        ticketRevision: params.ticketRevision,
        idempotencyKey: params.idempotencyKey,
        requestSha256: params.requestSha256,
        createdAt: params.createdAt,
        sourceIds: [...params.sourceIds],
        dependencyIds: [...params.dependencyIds],
      });
    },
    markTicketClosed: unsupported,
    insertClosedEvent: unsupported,
    async readVerifiedRetrievedChunks(chunkIds) {
      const chunks = chunkIds.flatMap((id) => {
        const chunk = options.retrieved.get(id.toLowerCase());
        return chunk ? [chunk] : [];
      });
      return readableChunks(chunks, options.now());
    },
    async readSelectedSourceChunks(versionIds, at, limit) {
      return readableChunks(
        await options.readPinnedSources(versionIds, at, limit),
        at,
      );
    },
    async loadTicketDetailRows(ticketId) {
      return detailRows(ticketId);
    },
  };

  const store: TicketStore = {
    async readDraftCreationInputs(params) {
      const states = await requireStates(params.sourceRefs);
      if (states.some((s) => !isTicketVersionReadable(s, params.referenceAt))) {
        throw new TicketError("INVALID_INPUT");
      }
      return {
        selectedMessages: [],
        citedVersionIds: [],
        selectedSources: params.sourceRefs.map(titleOf),
      };
    },
    async listSelectablePublicSources() {
      return unsupported();
    },
    async verifyReplyGenerationSnapshot(params) {
      const { actor, sessionBindingHash } = params.ctx;
      requireSession(actor.id, sessionBindingHash);
      if (actorOf(actor.id)?.role !== "staff") {
        throw new TicketError("FORBIDDEN");
      }
      const ticket = tickets.get(params.ticketId);
      if (ticket?.assignedStaffId !== actor.id) {
        throw new TicketError("NOT_FOUND");
      }
      if (
        ticket.status !== "submitted" ||
        ticket.revision !== params.expectedRevision
      ) {
        throw new TicketError("TICKET_CONFLICT");
      }
      if (
        params.parentDraftId &&
        !draftMatching({
          draftId: params.parentDraftId,
          ticketId: ticket.id,
          actorId: actor.id,
          sessionBindingHash,
          expectedRevision: params.expectedRevision,
        })
      ) {
        throw new TicketError("INVALID_INPUT");
      }
      const states = await requireStates(params.dependencyIds);
      if (states.some((s) => !isTicketVersionReadable(s, params.now()))) {
        throw new TicketError("INVALID_INPUT");
      }
    },
    async withWriteTransaction(_options, work) {
      return work(tx);
    },
    async withReadSnapshot() {
      return unsupported();
    },
  };

  return {
    store,
    /** State of the single fixture ticket, if any was created. */
    snapshot() {
      const ticket = [...tickets.values()][0];
      return {
        ticket,
        events: ticket ? (events.get(ticket.id) ?? []) : [],
        sourceIds: ticket ? (sources.get(ticket.id) ?? []) : [],
        sourceRejected,
      };
    },
  };
}
