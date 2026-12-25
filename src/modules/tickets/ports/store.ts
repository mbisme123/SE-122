import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  ConfirmationAction,
  SelectablePublicSourceDto,
  TicketDraftMode,
  TicketStatus,
} from "../../../contracts/tickets.ts";
import type {
  TicketDetailRows,
  TicketRecord,
  TicketSourceRecord,
} from "../domain/redaction.ts";
import type {
  DefaultStaffTarget,
  TicketReplySourceInput,
  TicketSessionRecord,
} from "../domain/rules.ts";

export type ActorLockRequirement = {
  userId: string;
  expectedRole: "student" | "staff";
  inactiveError?: "UNAUTHENTICATED" | "DEFAULT_STAFF_UNAVAILABLE";
  wrongRoleError?: "FORBIDDEN" | "DEFAULT_STAFF_UNAVAILABLE";
};

export type LockedVersionState = {
  id: string;
  status: string;
  accessLevel: string;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

export type LockedConfirmationRecord = {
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

export type SelectedChatDraftData = {
  selectedMessages: Array<{
    id: string;
    role: "user" | "assistant";
    status: string | null;
    content: string;
  }>;
  citedVersionIds: string[];
  selectedSources: Array<{
    documentVersionId: string;
    documentTitle: string;
    version: number;
  }>;
};

export type CandidateReplyChunk = TicketReplySourceInput & {
  chunkId: string;
  version: number;
  score: number;
};

export type TicketWriteSession = {
  setStatementDeadline(): Promise<void>;
  lockSession(
    sessionBindingHash: string,
    actorId: string,
  ): Promise<TicketSessionRecord>;
  lockOwnedTicket(
    ticketId: string,
    ownerId: string,
    nowait?: boolean,
  ): Promise<TicketRecord | undefined>;
  lockAssignedTicket(
    ticketId: string,
    staffId: string,
    mode: "update" | "update_nowait" | "share",
  ): Promise<TicketRecord | undefined>;
  lockOpenConfirmations(
    ticketId: string,
    action: ConfirmationAction,
  ): Promise<LockedConfirmationRecord[]>;
  findIdempotentEvent(
    actorId: string,
    ticketId: string,
    action: "submitted" | "answered" | "closed",
    idempotencyKey: string,
  ): Promise<{ requestSha256: string } | undefined>;
  verifyConfirmationReplaySession(
    ticketId: string,
    action: ConfirmationAction,
    actorId: string,
    sessionBindingHash: string,
    tokenSha256: string,
  ): Promise<boolean>;
  resolveDefaultStaffUserId(target: DefaultStaffTarget): Promise<string>;
  lockAndVerifyActors(
    requirements: readonly ActorLockRequirement[],
  ): Promise<void>;
  lockDocumentVersions(
    versionIds: readonly string[],
  ): Promise<LockedVersionState[]>;
  readVersionTitles(versionIds: readonly string[]): Promise<
    Array<{
      documentVersionId: string;
      documentTitle: string;
      version: number;
    }>
  >;
  reverifySelectedChatMessagesAfterAi(params: {
    actorId: string;
    messageIds: readonly string[];
    lockedVersionIds: readonly string[];
    referenceAt: Date;
  }): Promise<boolean>;
  createDraftTicket(params: {
    actorId: string;
    title: string;
    body: string;
    draftMode: TicketDraftMode;
    configKey: string | null;
    aiModelId: string | null;
    aiInputTokens: number | null;
    aiOutputTokens: number | null;
    aiLatencyMs: number | null;
    now: Date;
    sourceIds: readonly string[];
    dependencyIds: readonly string[];
  }): Promise<{
    ticket: TicketRecord;
    event: {
      id: string;
      action: "draft_created";
      ticketRevision: number;
      createdAt: Date;
    };
  }>;
  updateDraftTicket(params: {
    ticketId: string;
    actorId: string;
    expectedRevision: number;
    title: string;
    body: string;
    updatedAt: Date;
    sourceRefs?: readonly string[];
  }): Promise<TicketRecord | undefined>;
  countRecentPreviews(
    actorId: string,
    ticketId: string,
    action: ConfirmationAction,
    since: Date,
  ): Promise<number>;
  revokeOpenConfirmations(
    ticketId: string,
    action: ConfirmationAction,
    at: Date,
    excludeConfirmationId?: string,
  ): Promise<void>;
  createConfirmation(params: {
    actorId: string;
    sessionBindingHash: string;
    ticketId: string;
    action: ConfirmationAction;
    expectedRevision: number;
    content: string;
    contentSha256: string;
    tokenSha256: string;
    createdAt: Date;
    expiresAt: Date;
    composerGeneration?: number | null;
    sourceIds: readonly string[];
    dependencyIds?: readonly string[];
  }): Promise<string>;
  consumeConfirmation(confirmationId: string, at: Date): Promise<boolean>;
  markTicketSubmitted(params: {
    ticketId: string;
    actorId: string;
    expectedRevision: number;
    staffId: string;
    contentSha256: string;
    now: Date;
  }): Promise<TicketRecord | undefined>;
  insertSubmittedEvent(params: {
    ticketId: string;
    actorId: string;
    content: string;
    ticketRevision: number;
    idempotencyKey: string;
    requestSha256: string;
    createdAt: Date;
    sourceIds: readonly string[];
  }): Promise<void>;
  readTicketDependencyIds(ticketId: string): Promise<string[]>;
  readTicketSourcesWithTitles(ticketId: string): Promise<
    Array<{
      ordinal: number;
      documentVersionId: string;
      documentTitle: string;
      version: number;
    }>
  >;
  readTicketAttachmentTitles(
    ticketId: string,
  ): Promise<Array<{ id: string; title: string }>>;
  loadReplyDraftProvenance(params: {
    draftId: string;
    ticketId: string;
    actorId: string;
    sessionBindingHash: string;
    expectedRevision: number;
  }): Promise<string[] | null>;
  listSessionReplyDraftDependencies(params: {
    ticketId: string;
    actorId: string;
    sessionBindingHash: string;
    expectedRevision: number;
  }): Promise<string[]>;
  insertReplyDraft(params: {
    ticketId: string;
    actorId: string;
    sessionBindingHash: string;
    expectedRevision: number;
    createdAt: Date;
    dependencyIds: readonly string[];
  }): Promise<string>;
  readConfirmationSources(confirmationId: string): Promise<string[]>;
  readConfirmationDependencies(confirmationId: string): Promise<string[]>;
  markTicketAnswered(params: {
    ticketId: string;
    staffId: string;
    expectedRevision: number;
    now: Date;
  }): Promise<TicketRecord | undefined>;
  insertAnsweredEvent(params: {
    ticketId: string;
    staffId: string;
    content: string;
    ticketRevision: number;
    idempotencyKey: string;
    requestSha256: string;
    createdAt: Date;
    sourceIds: readonly string[];
    dependencyIds: readonly string[];
  }): Promise<void>;
  markTicketClosed(params: {
    ticketId: string;
    actorId: string;
    expectedRevision: number;
    now: Date;
  }): Promise<TicketRecord | undefined>;
  insertClosedEvent(params: {
    ticketId: string;
    actorId: string;
    ticketRevision: number;
    idempotencyKey: string;
    requestSha256: string;
    createdAt: Date;
  }): Promise<void>;
  readVerifiedRetrievedChunks(
    chunkIds: readonly string[],
    referenceAt: Date,
  ): Promise<Array<Omit<CandidateReplyChunk, "score">>>;
  readSelectedSourceChunks(
    versionIds: readonly string[],
    referenceAt: Date,
    limit?: number,
  ): Promise<Array<Omit<CandidateReplyChunk, "score">>>;
  loadTicketDetailRows(
    ticketId: string,
    role: "student" | "staff",
    at: Date,
  ): Promise<TicketDetailRows>;
};

export type TicketReadSession = {
  verifyReadActor(ctx: RequestContext, at: Date): Promise<void>;
  listTickets(params: {
    actorId: string;
    role: "student" | "staff";
    status: TicketStatus | null;
    pageSize: number;
    offset: number;
    at: Date;
  }): Promise<{
    totalItems: number;
    rows: TicketRecord[];
    redactedTicketIds: ReadonlySet<string>;
    sourceRowsByTicket: ReadonlyMap<string, TicketSourceRecord[]>;
  }>;
  findTicketForRead(
    ticketId: string,
    actorId: string,
    role: "student" | "staff",
  ): Promise<TicketRecord | undefined>;
  loadTicketDetailRows(
    ticketId: string,
    role: "student" | "staff",
    at: Date,
  ): Promise<TicketDetailRows>;
};

export type TicketStore = {
  readDraftCreationInputs(params: {
    actorId: string;
    selectedMessageIds: readonly string[];
    sourceRefs: readonly string[];
    referenceAt: Date;
  }): Promise<SelectedChatDraftData>;
  listSelectablePublicSources(at: Date): Promise<SelectablePublicSourceDto[]>;
  verifyReplyGenerationSnapshot(params: {
    ctx: RequestContext;
    ticketId: string;
    expectedRevision: number;
    parentDraftId?: string;
    dependencyIds: readonly string[];
    now: () => Date;
    deadlineAt: number;
    signal: AbortSignal;
  }): Promise<void>;
  withWriteTransaction<T>(
    options: {
      deadlineAt?: number;
      signal?: AbortSignal;
      lockTimeoutMs?: number;
    },
    work: (tx: TicketWriteSession) => Promise<T>,
  ): Promise<T>;
  withReadSnapshot<T>(work: (rx: TicketReadSession) => Promise<T>): Promise<T>;
};

export type TicketConfirmationPruneStore = {
  pruneExpiredUnconsumedConfirmations(now: Date): Promise<number>;
};
