import {
  TICKET_MAX_CLOSE_EXPECTED_REVISION,
  TICKET_MAX_MUTABLE_REVISION,
  TICKET_MAX_REPLY_EXPECTED_REVISION,
  TICKET_MAX_SUBMIT_EXPECTED_REVISION,
  type TicketStatus,
} from "../../../contracts/tickets.ts";
import { TicketError } from "./errors.ts";

export function assertCanEditDraft(
  status: TicketStatus,
  revision: number,
  expectedRevision: number,
): void {
  if (
    status !== "draft" ||
    revision !== expectedRevision ||
    revision >= TICKET_MAX_MUTABLE_REVISION
  ) {
    throw new TicketError("TICKET_CONFLICT");
  }
}

export function assertCanSubmitDraft(
  status: TicketStatus,
  revision: number,
  expectedRevision: number,
): void {
  if (
    status !== "draft" ||
    revision !== expectedRevision ||
    revision > TICKET_MAX_SUBMIT_EXPECTED_REVISION
  ) {
    throw new TicketError("TICKET_CONFLICT");
  }
}

export function assertCanDraftReply(
  status: TicketStatus,
  revision: number,
  expectedRevision?: number,
): void {
  if (
    status !== "submitted" ||
    (expectedRevision !== undefined && revision !== expectedRevision) ||
    revision > TICKET_MAX_REPLY_EXPECTED_REVISION
  ) {
    throw new TicketError("TICKET_CONFLICT");
  }
}

export function assertCanPublishReply(
  status: TicketStatus,
  revision: number,
  expectedRevision: number,
): void {
  if (
    status !== "submitted" ||
    revision !== expectedRevision ||
    revision > TICKET_MAX_REPLY_EXPECTED_REVISION
  ) {
    throw new TicketError("TICKET_CONFLICT");
  }
}

export function assertCanCloseTicket(
  status: TicketStatus,
  revision: number,
  expectedRevision: number,
): void {
  if (
    status !== "answered" ||
    revision !== expectedRevision ||
    revision > TICKET_MAX_CLOSE_EXPECTED_REVISION
  ) {
    throw new TicketError("TICKET_CONFLICT");
  }
}
