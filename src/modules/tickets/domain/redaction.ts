import {
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_SOURCE_TITLE,
  type TicketDraftMode,
  type TicketDto,
  type TicketEventAction,
  type TicketEventDto,
  type TicketSourceRefDto,
  type TicketStatus,
  type TicketSummaryDto,
} from "../../../contracts/tickets.ts";

export type TicketRecord = {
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

export type TicketSourceRecord = {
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

export type TicketEventRecord = {
  id: string;
  action: TicketEventAction;
  ticketRevision: number;
  content: string | null;
  createdAt: Date;
};

export type TicketDetailRows = {
  contentRedacted: boolean;
  sourceRows: TicketSourceRecord[];
  eventRows: TicketEventRecord[];
  eventSourceRows: TicketSourceRecord[];
  redactedAnsweredEventIds: ReadonlySet<string>;
};

export function isTicketVersionReadable(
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

export function projectSourceRef(
  row: TicketSourceRecord,
  at: Date,
): TicketSourceRefDto {
  if (!isTicketVersionReadable(row, at)) {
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

export function buildTicketSummaryDto(
  row: TicketRecord,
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

export function projectTicketDetail(
  ticketRow: TicketRecord,
  detail: TicketDetailRows,
  at: Date,
  options?: { replayStatus?: "answered" },
): TicketDto {
  const sourceRefs = detail.sourceRows.map((row) => projectSourceRef(row, at));

  const answeredEvent =
    options?.replayStatus === "answered"
      ? detail.eventRows.find((ev) => ev.action === "answered")
      : undefined;
  const eventRows = answeredEvent
    ? detail.eventRows.filter(
        (ev) => ev.ticketRevision <= answeredEvent.ticketRevision,
      )
    : detail.eventRows;

  const eventSourceMap = new Map<string, TicketSourceRefDto[]>();
  for (const row of detail.eventSourceRows) {
    const evId = row.eventId!;
    let list = eventSourceMap.get(evId);
    if (!list) {
      list = [];
      eventSourceMap.set(evId, list);
    }
    list.push(projectSourceRef(row, at));
  }

  const events: TicketEventDto[] = eventRows.map((ev) => {
    const evSources = eventSourceMap.get(ev.id) ?? [];
    const hasRedactedEvSrc = evSources.some((s) => s.redacted);
    const evContentRedacted =
      ev.content !== null &&
      (((ev.action === "submitted" || ev.action === "answered") &&
        detail.contentRedacted) ||
        (ev.action === "answered" &&
          detail.redactedAnsweredEventIds.has(ev.id)) ||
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

  const projectedRow: TicketRecord = answeredEvent
    ? {
        ...ticketRow,
        status: "answered",
        revision: answeredEvent.ticketRevision,
        closedAt: null,
        updatedAt: ticketRow.answeredAt ?? answeredEvent.createdAt,
      }
    : ticketRow;

  return {
    ...buildTicketSummaryDto(projectedRow, sourceRefs, detail.contentRedacted),
    body: detail.contentRedacted
      ? TICKET_REDACTED_CONTENT_MESSAGE
      : projectedRow.body,
    sourceRefs,
    events,
  };
}
