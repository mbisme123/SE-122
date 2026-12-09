import type { RequestContext } from "../../../contracts/identity.ts";
import {
  TICKET_LIST_DEFAULT_PAGE_SIZE,
  TICKET_LIST_MAX_PAGE,
  TICKET_LIST_MAX_PAGE_SIZE,
  TICKET_STATUSES,
  type SelectablePublicSourceDto,
  type TicketDto,
  type TicketListPageDto,
  type TicketListQuery,
  type TicketStatus,
} from "../../../contracts/tickets.ts";
import { TicketError } from "../domain/errors.ts";
import {
  buildTicketSummaryDto,
  projectSourceRef,
  projectTicketDetail,
} from "../domain/redaction.ts";
import { UUID_RE, validateTicketContext } from "../domain/rules.ts";
import type { TicketStore } from "../ports/store.ts";

export async function listTickets(
  ctx: RequestContext,
  query: Partial<TicketListQuery> | undefined,
  deps: { store: TicketStore; now: () => Date },
): Promise<TicketListPageDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "student" && role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }

  let status: TicketStatus | null = null;
  if (query?.status !== undefined && query.status !== null) {
    if (!TICKET_STATUSES.includes(query.status)) {
      throw new TicketError("INVALID_INPUT");
    }
    status = query.status;
  }

  const page = query?.page ?? 1;
  const pageSize = query?.pageSize ?? TICKET_LIST_DEFAULT_PAGE_SIZE;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > TICKET_LIST_MAX_PAGE ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > TICKET_LIST_MAX_PAGE_SIZE
  ) {
    throw new TicketError("INVALID_INPUT");
  }

  const offset = (page - 1) * pageSize;

  return deps.store.withReadSnapshot(async (rx) => {
    const effectiveReadAt = new Date(
      Math.max(ctxNow.getTime(), deps.now().getTime()),
    );
    await rx.verifyReadActor(ctx, effectiveReadAt);

    const { totalItems, rows, redactedTicketIds, sourceRowsByTicket } =
      await rx.listTickets({
        actorId,
        role,
        status,
        pageSize,
        offset,
        at: effectiveReadAt,
      });

    if (totalItems === 0 || offset >= totalItems) {
      return {
        items: [],
        pagination: { page, pageSize, totalItems },
      };
    }

    return {
      items: rows.map((row) => {
        const sourceRefs = (sourceRowsByTicket.get(row.id) ?? []).map((src) =>
          projectSourceRef(src, effectiveReadAt),
        );
        return buildTicketSummaryDto(
          row,
          sourceRefs,
          redactedTicketIds.has(row.id),
        );
      }),
      pagination: { page, pageSize, totalItems },
    };
  });
}

export async function getTicket(
  ctx: RequestContext,
  ticketId: string,
  deps: { store: TicketStore; now: () => Date },
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "student" && role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  return deps.store.withReadSnapshot(async (rx) => {
    const effectiveReadAt = new Date(
      Math.max(ctxNow.getTime(), deps.now().getTime()),
    );
    await rx.verifyReadActor(ctx, effectiveReadAt);

    const ticketRow = await rx.findTicketForRead(ticketId, actorId, role);
    if (!ticketRow) {
      throw new TicketError("NOT_FOUND");
    }

    const detailRows = await rx.loadTicketDetailRows(
      ticketRow.id,
      role,
      effectiveReadAt,
    );
    return projectTicketDetail(ticketRow, detailRows, effectiveReadAt);
  });
}

export async function listSelectablePublicSources(
  ctx: RequestContext,
  deps: { store: TicketStore },
): Promise<SelectablePublicSourceDto[]> {
  const { role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }
  return deps.store.listSelectablePublicSources(ctxNow);
}

export async function listSelectableReplySources(
  ctx: RequestContext,
  deps: { store: TicketStore },
): Promise<SelectablePublicSourceDto[]> {
  const { role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }
  return deps.store.listSelectablePublicSources(ctxNow);
}
