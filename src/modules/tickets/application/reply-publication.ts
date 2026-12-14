import { randomBytes } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  parseConfirmActionInput,
  parseIdempotencyKey,
  parseReplyPreviewInput,
  TICKET_CONFIRMATION_TTL_MS,
  type ActionPreviewDto,
  type ConfirmActionInput,
  type ReplyPreviewInput,
  type TicketDto,
  type TicketSourceRefDto,
} from "../../../contracts/tickets.ts";
import {
  buildActionRequestSha256,
  buildCanonicalTicketReplySnapshot,
  sha256Hex,
} from "../domain/canonical.ts";
import { TicketError } from "../domain/errors.ts";
import { assertCanPublishReply } from "../domain/lifecycle.ts";
import {
  isTicketVersionReadable,
  projectTicketDetail,
} from "../domain/redaction.ts";
import {
  isSessionValidAt,
  PREVIEW_RATE_LIMIT_PER_WINDOW,
  PREVIEW_RATE_LIMIT_WINDOW_MS,
  UUID_RE,
  validateTicketContext,
  verifySessionAt,
} from "../domain/rules.ts";
import type { TicketStore } from "../ports/store.ts";

export type ReplyPublicationDeps = {
  store: TicketStore;
  now: () => Date;
};

export async function previewReply(
  ctx: RequestContext,
  ticketId: string,
  input: ReplyPreviewInput,
  deps: ReplyPublicationDeps,
): Promise<ActionPreviewDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: ReturnType<typeof parseReplyPreviewInput>;
  try {
    parsed = parseReplyPreviewInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();

  return deps.store.withWriteTransaction({}, async (tx) => {
    const sessionRow = await tx.lockSession(ctx.sessionBindingHash, actorId);
    const ticketRow = await tx.lockAssignedTicket(
      canonicalTicketId,
      actorId,
      "update",
    );
    if (!ticketRow || ticketRow.assignedStaffId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    const openConfs = await tx.lockOpenConfirmations(
      ticketRow.id,
      "publish_reply",
    );
    await tx.lockAndVerifyActors([{ userId: actorId, expectedRole: "staff" }]);
    const rateAnchor = verifySessionAt(
      sessionRow,
      ctxNow,
      deps.now(),
      ticketRow.updatedAt,
    );
    assertCanPublishReply(
      ticketRow.status,
      ticketRow.revision,
      parsed.expectedRevision,
    );

    const generation = parsed.composerGeneration;
    if (
      generation !== undefined &&
      openConfs.some(
        (conf) =>
          conf.actorId === actorId &&
          conf.sessionBindingHash === ctx.sessionBindingHash &&
          conf.expectedRevision === ticketRow.revision &&
          conf.composerGeneration !== null &&
          conf.composerGeneration > generation,
      )
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const rateWindowStart = new Date(
      rateAnchor.getTime() - PREVIEW_RATE_LIMIT_WINDOW_MS,
    );
    const recentCount = await tx.countRecentPreviews(
      actorId,
      ticketRow.id,
      "publish_reply",
      rateWindowStart,
    );
    if (recentCount >= PREVIEW_RATE_LIMIT_PER_WINDOW) {
      throw new TicketError("TICKET_CAPACITY");
    }

    const ticketDepIds = await tx.readTicketDependencyIds(ticketRow.id);

    let replyDraftDeps: string[] = [];
    if (parsed.replyDraftId === undefined) {
      // Preview clients predating explicit manual mode still inherit session provenance.
      replyDraftDeps = await tx.listSessionReplyDraftDependencies({
        ticketId: ticketRow.id,
        actorId,
        sessionBindingHash: ctx.sessionBindingHash,
        expectedRevision: ticketRow.revision,
      });
    } else if (parsed.replyDraftId !== null) {
      const loaded = await tx.loadReplyDraftProvenance({
        draftId: parsed.replyDraftId,
        ticketId: ticketRow.id,
        actorId,
        sessionBindingHash: ctx.sessionBindingHash,
        expectedRevision: ticketRow.revision,
      });
      if (!loaded) {
        throw new TicketError("INVALID_INPUT");
      }
      replyDraftDeps = loaded;
    }

    const allDepIds = [
      ...new Set([...parsed.sourceRefs, ...replyDraftDeps, ...ticketDepIds]),
    ];
    const lockedVersions = await tx.lockDocumentVersions(allDepIds);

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

    let selectedSourceDtos: TicketSourceRefDto[] = [];
    if (parsed.sourceRefs.length > 0) {
      const metaRows = await tx.readVersionTitles(parsed.sourceRefs);
      const byId = new Map(metaRows.map((m) => [m.documentVersionId, m]));
      if (byId.size !== parsed.sourceRefs.length) {
        throw new TicketError("INVALID_INPUT");
      }
      selectedSourceDtos = parsed.sourceRefs.map((id) => {
        const meta = byId.get(id)!;
        return {
          documentVersionId: meta.documentVersionId,
          documentTitle: meta.documentTitle,
          version: meta.version,
          redacted: false,
        };
      });
    }

    const snapshot = buildCanonicalTicketReplySnapshot({
      body: parsed.body,
      sourceRefs: parsed.sourceRefs,
      dependencyRefs: allDepIds,
    });
    const confirmationToken = randomBytes(32).toString("base64url");
    const tokenSha256 = sha256Hex(confirmationToken);
    const expiresAt = new Date(
      previewNow.getTime() + TICKET_CONFIRMATION_TTL_MS,
    );

    await tx.revokeOpenConfirmations(ticketRow.id, "publish_reply", previewNow);
    await tx.createConfirmation({
      actorId,
      sessionBindingHash: ctx.sessionBindingHash,
      ticketId: ticketRow.id,
      action: "publish_reply",
      expectedRevision: ticketRow.revision,
      content: parsed.body,
      contentSha256: snapshot.contentSha256,
      tokenSha256,
      createdAt: previewNow,
      expiresAt,
      composerGeneration: generation ?? null,
      sourceIds: parsed.sourceRefs,
      dependencyIds: allDepIds,
    });

    return {
      ticketId: ticketRow.id,
      action: "publish_reply",
      revision: ticketRow.revision,
      title: null,
      body: parsed.body,
      content: parsed.body,
      sourceRefs: selectedSourceDtos,
      contentHash: snapshot.contentSha256,
      confirmationToken,
      expiresAt: expiresAt.toISOString(),
    };
  });
}

export async function publishReply(
  ctx: RequestContext,
  ticketId: string,
  input: ConfirmActionInput,
  idempotencyKey: string,
  deps: ReplyPublicationDeps,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "staff") {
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
    action: "publish_reply",
    ticketId: canonicalTicketId,
    expectedRevision: parsed.expectedRevision,
    contentHash: parsed.contentHash,
    tokenSha256,
  });

  return deps.store.withWriteTransaction({}, async (tx) => {
    const sessionRow = await tx.lockSession(ctx.sessionBindingHash, actorId);
    const ticketRow = await tx.lockAssignedTicket(
      canonicalTicketId,
      actorId,
      "update_nowait",
    );
    if (!ticketRow || ticketRow.assignedStaffId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    const existingEvent = await tx.findIdempotentEvent(
      actorId,
      ticketRow.id,
      "answered",
      validKey,
    );
    if (existingEvent) {
      await tx.lockAndVerifyActors([
        { userId: actorId, expectedRole: "staff" },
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
        "publish_reply",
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
      return projectTicketDetail(ticketRow, detailRows, replayNow, {
        replayStatus: "answered",
      });
    }

    const openConfs = await tx.lockOpenConfirmations(
      ticketRow.id,
      "publish_reply",
    );
    const conf = openConfs.find((c) => c.tokenSha256 === tokenSha256);

    await tx.lockAndVerifyActors([{ userId: actorId, expectedRole: "staff" }]);
    verifySessionAt(sessionRow, ctxNow, deps.now(), ticketRow.updatedAt);
    assertCanPublishReply(
      ticketRow.status,
      ticketRow.revision,
      parsed.expectedRevision,
    );

    if (
      !conf ||
      conf.actorId !== actorId ||
      conf.sessionBindingHash !== ctx.sessionBindingHash ||
      conf.ticketId !== ticketRow.id ||
      conf.action !== "publish_reply" ||
      conf.expectedRevision !== parsed.expectedRevision ||
      conf.contentSha256 !== parsed.contentHash ||
      conf.consumedAt !== null ||
      conf.revokedAt !== null
    ) {
      throw new TicketError("CONFIRMATION_INVALID");
    }

    const orderedConfSourceIds = await tx.readConfirmationSources(conf.id);
    const confDepIds = await tx.readConfirmationDependencies(conf.id);
    const ticketDepIds = await tx.readTicketDependencyIds(ticketRow.id);

    const lockedVersions = await tx.lockDocumentVersions(
      Array.from(
        new Set([...orderedConfSourceIds, ...confDepIds, ...ticketDepIds]),
      ),
    );

    const publishNow = new Date(
      Math.max(
        ctxNow.getTime(),
        deps.now().getTime(),
        ticketRow.updatedAt.getTime(),
        conf.createdAt.getTime(),
      ),
    );
    if (!isSessionValidAt(sessionRow, publishNow)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    if (conf.expiresAt.getTime() <= publishNow.getTime()) {
      throw new TicketError("CONFIRMATION_INVALID");
    }
    for (const ver of lockedVersions) {
      if (!isTicketVersionReadable(ver, publishNow)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    const snapshot = buildCanonicalTicketReplySnapshot({
      body: conf.content,
      sourceRefs: orderedConfSourceIds,
      dependencyRefs: confDepIds,
    });
    if (
      snapshot.contentSha256 !== conf.contentSha256 ||
      snapshot.contentSha256 !== parsed.contentHash
    ) {
      throw new TicketError("TICKET_CONFLICT");
    }

    const consumed = await tx.consumeConfirmation(conf.id, publishNow);
    if (!consumed) {
      throw new TicketError("CONFIRMATION_INVALID");
    }
    await tx.revokeOpenConfirmations(
      ticketRow.id,
      "publish_reply",
      publishNow,
      conf.id,
    );

    const updatedRow = await tx.markTicketAnswered({
      ticketId: ticketRow.id,
      staffId: actorId,
      expectedRevision: parsed.expectedRevision,
      now: publishNow,
    });
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await tx.insertAnsweredEvent({
      ticketId: ticketRow.id,
      staffId: actorId,
      content: conf.content,
      ticketRevision: updatedRow.revision,
      idempotencyKey: validKey,
      requestSha256,
      createdAt: publishNow,
      sourceIds: orderedConfSourceIds,
      dependencyIds: confDepIds,
    });

    const detailRows = await tx.loadTicketDetailRows(
      updatedRow.id,
      role,
      publishNow,
    );
    return projectTicketDetail(updatedRow, detailRows, publishNow);
  });
}
