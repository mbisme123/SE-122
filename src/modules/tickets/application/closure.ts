import type { RequestContext } from "../../../contracts/identity.ts";
import {
  parseIdempotencyKey,
  parseTicketCloseInput,
  type TicketCloseInput,
  type TicketDto,
} from "../../../contracts/tickets.ts";
import { buildActionRequestSha256 } from "../domain/canonical.ts";
import { TicketError } from "../domain/errors.ts";
import { assertCanCloseTicket } from "../domain/lifecycle.ts";
import { projectTicketDetail } from "../domain/redaction.ts";
import {
  isSessionValidAt,
  UUID_RE,
  validateTicketContext,
} from "../domain/rules.ts";
import type { TicketStore } from "../ports/store.ts";

export async function closeTicket(
  ctx: RequestContext,
  ticketId: string,
  input: TicketCloseInput,
  idempotencyKey: string,
  deps: { store: TicketStore; now: () => Date },
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let validKey: string;
  let parsed: ReturnType<typeof parseTicketCloseInput>;
  try {
    validKey = parseIdempotencyKey(idempotencyKey);
    parsed = parseTicketCloseInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const requestSha256 = buildActionRequestSha256({
    action: "close_ticket",
    ticketId: canonicalTicketId,
    expectedRevision: parsed.expectedRevision,
  });

  return deps.store.withWriteTransaction({}, async (tx) => {
    const sessionRow = await tx.lockSession(ctx.sessionBindingHash, actorId);
    const ticketRow = await tx.lockOwnedTicket(
      canonicalTicketId,
      actorId,
      true,
    );
    if (!ticketRow || ticketRow.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    const existingEvent = await tx.findIdempotentEvent(
      actorId,
      ticketRow.id,
      "closed",
      validKey,
    );
    if (existingEvent) {
      await tx.lockAndVerifyActors([
        { userId: actorId, expectedRole: "student" },
      ]);
      const replayNow = new Date(
        Math.max(
          ctxNow.getTime(),
          deps.now().getTime(),
          ticketRow.updatedAt.getTime(),
        ),
      );
      if (!isSessionValidAt(sessionRow, replayNow)) {
        throw new TicketError("UNAUTHENTICATED");
      }
      if (existingEvent.requestSha256 !== requestSha256) {
        throw new TicketError("INVALID_INPUT");
      }
      const detailRows = await tx.loadTicketDetailRows(
        ticketRow.id,
        role,
        replayNow,
      );
      return projectTicketDetail(ticketRow, detailRows, replayNow);
    }

    await tx.lockAndVerifyActors([
      { userId: actorId, expectedRole: "student" },
    ]);

    const closeNow = new Date(
      Math.max(
        ctxNow.getTime(),
        deps.now().getTime(),
        ticketRow.updatedAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, closeNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }

    assertCanCloseTicket(
      ticketRow.status,
      ticketRow.revision,
      parsed.expectedRevision,
    );

    const updatedRow = await tx.markTicketClosed({
      ticketId: ticketRow.id,
      actorId,
      expectedRevision: parsed.expectedRevision,
      now: closeNow,
    });
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await tx.insertClosedEvent({
      ticketId: ticketRow.id,
      actorId,
      ticketRevision: updatedRow.revision,
      idempotencyKey: validKey,
      requestSha256,
      createdAt: closeNow,
    });

    const detailRows = await tx.loadTicketDetailRows(
      updatedRow.id,
      role,
      closeNow,
    );
    return projectTicketDetail(updatedRow, detailRows, closeNow);
  });
}
