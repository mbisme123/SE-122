import type { RequestContext } from "../../../contracts/identity.ts";
import {
  parseTicketDraftInput,
  parseTicketEditInput,
  type TicketDraftInput,
  type TicketDto,
  type TicketEditInput,
  type TicketEventDto,
  type TicketSourceRefDto,
} from "../../../contracts/tickets.ts";
import { TicketError } from "../domain/errors.ts";
import { assertCanEditDraft } from "../domain/lifecycle.ts";
import {
  buildTicketSummaryDto,
  isTicketVersionReadable,
  projectTicketDetail,
} from "../domain/redaction.ts";
import {
  DEFAULT_DEADLINE_MS,
  isSessionValidAt,
  MAX_INT4,
  MAX_OUTPUT_TOKENS,
  MAX_PROMPT_TOKENS,
  TICKET_DRAFT_CONFIG_KEY,
  UUID_RE,
  validateTicketContext,
  type TicketDraftAiInput,
  type TicketDraftAiResult,
} from "../domain/rules.ts";
import type { TicketDraftProvider } from "../ports/ai.ts";
import type { LockedVersionState } from "../ports/store.ts";
import {
  awaitWithSignal,
  mapAiDraftError,
  type TicketApplicationDeps,
} from "./shared.ts";

export type TicketDraftDeps = Pick<
  TicketApplicationDeps,
  | "store"
  | "draftProvider"
  | "permits"
  | "inFlightActors"
  | "now"
  | "deadlineMs"
>;

export async function createTicketDraft(
  ctx: RequestContext,
  input: TicketDraftInput,
  deps: TicketDraftDeps,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "student") {
    throw new TicketError("FORBIDDEN");
  }

  let parsed: ReturnType<typeof parseTicketDraftInput>;
  try {
    parsed = parseTicketDraftInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  let selectedMessages: Array<{
    id: string;
    role: "user" | "assistant";
    status: string | null;
    content: string;
  }> = [];
  let citedVersionIds: string[] = [];
  let selectedSources: Array<{
    documentVersionId: string;
    documentTitle: string;
    version: number;
  }> = [];

  if (parsed.selectedMessageIds.length > 0 || parsed.sourceRefs.length > 0) {
    const loaded = await deps.store.readDraftCreationInputs({
      actorId,
      selectedMessageIds: parsed.selectedMessageIds,
      sourceRefs: parsed.sourceRefs,
      referenceAt: ctxNow,
    });
    selectedMessages = loaded.selectedMessages;
    citedVersionIds = loaded.citedVersionIds;
    selectedSources = loaded.selectedSources;
  }

  let finalTitle = parsed.title ?? "";
  let finalBody = parsed.body ?? "";
  let aiResult: TicketDraftAiResult | null = null;
  let aiLatencyMs: number | null = null;

  if (parsed.useAi) {
    if (deps.inFlightActors.has(actorId)) {
      throw new TicketError("TICKET_BUSY");
    }
    deps.inFlightActors.add(actorId);
    try {
      const releasePermit = deps.permits.acquire();
      if (!releasePermit) {
        throw new TicketError("TICKET_CAPACITY");
      }
      try {
        const aiStartedAt = performance.now();
        const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
        const deadlineSignal = AbortSignal.timeout(
          Number.isFinite(deadlineMs) && deadlineMs > 0
            ? deadlineMs
            : DEFAULT_DEADLINE_MS,
        );

        let provider: TicketDraftProvider;
        try {
          provider = deps.draftProvider();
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
          mapAiDraftError(error);
        }
      } finally {
        releasePermit();
      }
    } finally {
      deps.inFlightActors.delete(actorId);
    }
  }

  return deps.store.withWriteTransaction({}, async (tx) => {
    const allVersionIds = Array.from(
      new Set([...parsed.sourceRefs, ...citedVersionIds]),
    ).sort();

    let lockedVersionRows: LockedVersionState[] = [];
    if (allVersionIds.length > 0) {
      lockedVersionRows = await tx.lockDocumentVersions(allVersionIds);
    }

    const writeNow = deps.now();
    const effectiveCheckAt = new Date(
      Math.max(ctxNow.getTime(), writeNow.getTime()),
    );
    for (const ver of lockedVersionRows) {
      if (!isTicketVersionReadable(ver, effectiveCheckAt)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    if (parsed.useAi && parsed.selectedMessageIds.length > 0) {
      const ok = await tx.reverifySelectedChatMessagesAfterAi({
        actorId,
        messageIds: parsed.selectedMessageIds,
        lockedVersionIds: allVersionIds,
        referenceAt: effectiveCheckAt,
      });
      if (!ok) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    const { ticket: ticketRow, event: eventRow } = await tx.createDraftTicket({
      actorId,
      title: finalTitle,
      body: finalBody,
      draftMode: parsed.useAi ? "ai_assisted" : "manual",
      configKey: parsed.useAi ? TICKET_DRAFT_CONFIG_KEY : null,
      aiModelId: aiResult ? aiResult.modelId : null,
      aiInputTokens: aiResult ? aiResult.inputTokens : null,
      aiOutputTokens: aiResult ? aiResult.outputTokens : null,
      aiLatencyMs,
      now: writeNow,
      sourceIds: selectedSources.map((s) => s.documentVersionId),
      dependencyIds: parsed.useAi ? allVersionIds : [],
    });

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
      ...buildTicketSummaryDto(ticketRow, sourceRefs, false),
      body: ticketRow.body,
      sourceRefs,
      events,
    };
  });
}

export async function editTicketDraft(
  ctx: RequestContext,
  ticketId: string,
  input: TicketEditInput,
  deps: Pick<TicketApplicationDeps, "store" | "now">,
): Promise<TicketDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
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

  const canonicalTicketId = ticketId.toLowerCase();

  return deps.store.withWriteTransaction({}, async (tx) => {
    const sessionRow = await tx.lockSession(ctx.sessionBindingHash, actorId);
    const current = await tx.lockOwnedTicket(canonicalTicketId, actorId, false);
    if (!current || current.ownerId !== actorId) {
      throw new TicketError("NOT_FOUND");
    }

    assertCanEditDraft(
      current.status,
      current.revision,
      parsed.expectedRevision,
    );

    await tx.lockOpenConfirmations(current.id, "submit_ticket");
    await tx.lockAndVerifyActors([
      { userId: actorId, expectedRole: "student" },
    ]);

    let lockedVersionRows: LockedVersionState[] = [];
    if (parsed.sourceRefs !== undefined && parsed.sourceRefs.length > 0) {
      lockedVersionRows = await tx.lockDocumentVersions(parsed.sourceRefs);
    }

    const writeNow = deps.now();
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
    if (!isSessionValidAt(sessionRow, effectiveCheckAt)) {
      throw new TicketError("UNAUTHENTICATED");
    }
    for (const ver of lockedVersionRows) {
      if (!isTicketVersionReadable(ver, effectiveCheckAt)) {
        throw new TicketError("INVALID_INPUT");
      }
    }

    const nextTitle = parsed.title ?? current.title;
    const nextBody = parsed.body ?? current.body;

    const updatedRow = await tx.updateDraftTicket({
      ticketId: canonicalTicketId,
      actorId,
      expectedRevision: parsed.expectedRevision,
      title: nextTitle,
      body: nextBody,
      updatedAt,
      sourceRefs: parsed.sourceRefs,
    });
    if (!updatedRow) {
      throw new TicketError("TICKET_CONFLICT");
    }

    await tx.revokeOpenConfirmations(current.id, "submit_ticket", updatedAt);

    const detailRows = await tx.loadTicketDetailRows(
      updatedRow.id,
      role,
      effectiveCheckAt,
    );
    return projectTicketDetail(updatedRow, detailRows, effectiveCheckAt);
  });
}
