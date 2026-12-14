import { randomBytes } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  parseConfirmActionInput,
  parseIdempotencyKey,
  TICKET_CONFIRMATION_TTL_MS,
  type ActionPreviewDto,
  type ConfirmActionInput,
  type TicketDto,
} from "../../../contracts/tickets.ts";
import {
  buildActionRequestSha256,
  buildCanonicalTicketSubmissionSnapshot,
  sha256Hex,
} from "../domain/canonical.ts";
import { TicketError } from "../domain/errors.ts";
import { assertCanSubmitDraft } from "../domain/lifecycle.ts";
import {
  isTicketVersionReadable,
  projectTicketDetail,
} from "../domain/redaction.ts";
import {
  isSessionValidAt,
  MAX_INT4,
  PREVIEW_RATE_LIMIT_PER_WINDOW,
  PREVIEW_RATE_LIMIT_WINDOW_MS,
  UUID_RE,
  validateTicketContext,
  verifySessionAt,
} from "../domain/rules.ts";
import type { TicketApplicationDeps } from "./shared.ts";

export type SubmissionDeps = Pick<
  TicketApplicationDeps,
  "store" | "defaultStaffTarget" | "now"
>;

export async function previewSubmission(
  ctx: RequestContext,
  ticketId: string,
  expectedRevision: number,
  deps: SubmissionDeps,
): Promise<ActionPreviewDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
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

  const staffTarget = deps.defaultStaffTarget();
  if (!staffTarget) {
    throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
  }

  return deps.store.withWriteTransaction({}, async (tx) => {
    const sessionRow = await tx.lockSession(ctx.sessionBindingHash, actorId);
    const ticketRow = await tx.lockOwnedTicket(ticketId, actorId, false);
    if (!ticketRow || ticketRow.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    await tx.lockOpenConfirmations(ticketRow.id, "submit_ticket");
    try {
      assertCanSubmitDraft(
        ticketRow.status,
        ticketRow.revision,
        expectedRevision,
      );
    } catch (error) {
      await tx.lockAndVerifyActors([
        { userId: actorId, expectedRole: "student" },
      ]);
      verifySessionAt(sessionRow, ctxNow, deps.now(), ticketRow.updatedAt);
      throw error;
    }

    const staffId = await tx.resolveDefaultStaffUserId(staffTarget);
    if (staffId === actorId) {
      throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
    }
    await tx.lockAndVerifyActors([
      { userId: actorId, expectedRole: "student" },
      {
        userId: staffId,
        expectedRole: "staff",
        inactiveError: "DEFAULT_STAFF_UNAVAILABLE",
        wrongRoleError: "DEFAULT_STAFF_UNAVAILABLE",
      },
    ]);
    const rateAnchor = verifySessionAt(
      sessionRow,
      ctxNow,
      deps.now(),
      ticketRow.updatedAt,
    );
    const rateWindowStart = new Date(
      rateAnchor.getTime() - PREVIEW_RATE_LIMIT_WINDOW_MS,
    );
    const recentCount = await tx.countRecentPreviews(
      actorId,
      ticketRow.id,
      "submit_ticket",
      rateWindowStart,
    );
    if (recentCount >= PREVIEW_RATE_LIMIT_PER_WINDOW) {
      throw new TicketError("TICKET_CAPACITY");
    }

    const depIds = await tx.readTicketDependencyIds(ticketRow.id);
    const ticketSourceRows = await tx.readTicketSourcesWithTitles(ticketRow.id);
    const lockedVersions = await tx.lockDocumentVersions([
      ...depIds,
      ...ticketSourceRows.map((s) => s.documentVersionId),
    ]);

    const previewNow = new Date(
      Math.max(
        ctxNow.getTime(),
        deps.now().getTime(),
        ticketRow.updatedAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, previewNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    for (const ver of lockedVersions) {
      if (!isTicketVersionReadable(ver, previewNow)) {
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

    await tx.revokeOpenConfirmations(ticketRow.id, "submit_ticket", previewNow);
    await tx.createConfirmation({
      actorId,
      sessionBindingHash: ctx.sessionBindingHash,
      ticketId: ticketRow.id,
      action: "submit_ticket",
      expectedRevision: ticketRow.revision,
      content: previewContent,
      contentSha256: snapshot.contentSha256,
      tokenSha256,
      createdAt: previewNow,
      expiresAt,
      sourceIds: orderedSourceIds,
    });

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
  });
}

export async function submitTicket(
  ctx: RequestContext,
  ticketId: string,
  input: ConfirmActionInput,
  idempotencyKey: string,
  deps: SubmissionDeps,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let validKey: string;
  let parsed: ReturnType<typeof parseConfirmActionInput>;
  try {
    validKey = parseIdempotencyKey(idempotencyKey);
    parsed = parseConfirmActionInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const tokenSha256 = sha256Hex(parsed.confirmationToken);
  const requestSha256 = buildActionRequestSha256({
    action: "submit_ticket",
    ticketId: canonicalTicketId,
    expectedRevision: parsed.expectedRevision,
    contentHash: parsed.contentHash,
    tokenSha256,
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
      "submitted",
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
      const replayOk = await tx.verifyConfirmationReplaySession(
        ticketRow.id,
        "submit_ticket",
        actorId,
        ctx.sessionBindingHash,
        tokenSha256,
      );
      if (!replayOk) {
        throw new TicketError("CONFIRMATION_INVALID");
      }
      const detailRows = await tx.loadTicketDetailRows(
        ticketRow.id,
        role,
        replayNow,
      );
      return projectTicketDetail(ticketRow, detailRows, replayNow);
    }

    try {
      assertCanSubmitDraft(
        ticketRow.status,
        ticketRow.revision,
        parsed.expectedRevision,
      );
    } catch (error) {
      await tx.lockAndVerifyActors([
        { userId: actorId, expectedRole: "student" },
      ]);
      verifySessionAt(sessionRow, ctxNow, deps.now(), ticketRow.updatedAt);
      throw error;
    }

    const openConfs = await tx.lockOpenConfirmations(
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
      await tx.lockAndVerifyActors([
        { userId: actorId, expectedRole: "student" },
      ]);
      verifySessionAt(sessionRow, ctxNow, deps.now(), ticketRow.updatedAt);
      throw new TicketError("CONFIRMATION_INVALID");
    }

    const staffTarget = deps.defaultStaffTarget();
    if (!staffTarget) {
      await tx.lockAndVerifyActors([
        { userId: actorId, expectedRole: "student" },
      ]);
      throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
    }
    const staffId = await tx.resolveDefaultStaffUserId(staffTarget);
    if (staffId === actorId) {
      throw new TicketError("DEFAULT_STAFF_UNAVAILABLE");
    }
    await tx.lockAndVerifyActors([
      { userId: actorId, expectedRole: "student" },
      {
        userId: staffId,
        expectedRole: "staff",
        inactiveError: "DEFAULT_STAFF_UNAVAILABLE",
        wrongRoleError: "DEFAULT_STAFF_UNAVAILABLE",
      },
    ]);
    verifySessionAt(sessionRow, ctxNow, deps.now(), ticketRow.updatedAt);

    const depIds = await tx.readTicketDependencyIds(ticketRow.id);
    const orderedTicketSourceIds = (
      await tx.readTicketSourcesWithTitles(ticketRow.id)
    ).map((s) => s.documentVersionId);
    const orderedConfSourceIds = await tx.readConfirmationSources(conf.id);

    const lockedVersions = await tx.lockDocumentVersions([
      ...depIds,
      ...orderedTicketSourceIds,
      ...orderedConfSourceIds,
    ]);

    const submitNow = new Date(
      Math.max(
        ctxNow.getTime(),
        deps.now().getTime(),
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
      if (!isTicketVersionReadable(ver, submitNow)) {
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

    const consumed = await tx.consumeConfirmation(conf.id, submitNow);
    if (!consumed) {
      throw new TicketError("CONFIRMATION_INVALID");
    }
    await tx.revokeOpenConfirmations(
      ticketRow.id,
      "submit_ticket",
      submitNow,
      conf.id,
    );

    const updatedRow = await tx.markTicketSubmitted({
      ticketId: ticketRow.id,
      actorId,
      expectedRevision: parsed.expectedRevision,
      staffId,
      contentSha256: snapshot.contentSha256,
      now: submitNow,
    });
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await tx.insertSubmittedEvent({
      ticketId: ticketRow.id,
      actorId,
      content: conf.content,
      ticketRevision: updatedRow.revision,
      idempotencyKey: validKey,
      requestSha256,
      createdAt: submitNow,
      sourceIds: orderedTicketSourceIds,
    });

    const detailRows = await tx.loadTicketDetailRows(
      updatedRow.id,
      role,
      submitNow,
    );
    return projectTicketDetail(updatedRow, detailRows, submitNow);
  });
}
