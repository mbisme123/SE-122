import type { RequestContext } from "../../../contracts/identity.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";
import {
  parseReplyDraftInput,
  TICKET_REDACTED_SOURCE_TITLE,
  type ReplyDraftDto,
  type ReplyDraftInput,
  type TicketSourceRefDto,
  TICKET_REPLY_NO_SOURCE_BODY,
} from "../../../contracts/tickets.ts";
import { TicketError } from "../domain/errors.ts";
import { assertCanDraftReply } from "../domain/lifecycle.ts";
import {
  isTicketVersionReadable,
  type TicketRecord,
} from "../domain/redaction.ts";
import {
  DEFAULT_DEADLINE_MS,
  isSessionValidAt,
  MAX_INT4,
  MAX_OUTPUT_TOKENS,
  MAX_PROMPT_TOKENS,
  TICKET_REPLY_CONFIG_KEY,
  UUID_RE,
  validateTicketContext,
  verifySessionAt,
  type TicketReplyAiInput,
  type TicketReplyAiResult,
  type TicketReplySourceInput,
} from "../domain/rules.ts";
import type { TicketReplyProvider } from "../ports/ai.ts";
import type { CandidateReplyChunk } from "../ports/store.ts";
import {
  awaitWithSignal,
  mapAiDraftError,
  type TicketApplicationDeps,
} from "./shared.ts";

const MAX_SELECTED_CHUNKS = 12;

export type ReplyDraftDeps = Pick<
  TicketApplicationDeps,
  | "store"
  | "replyProvider"
  | "retrieveReplySources"
  | "verifyReplyContextChunks"
  | "permits"
  | "inFlightActors"
  | "now"
  | "deadlineMs"
>;

function mapDeadlineDependencyError(
  error: unknown,
  deadlineSignal: AbortSignal,
  deadlineAt: number,
): never {
  if (error instanceof TicketError) {
    if (
      error.code === "DEPENDENCY_UNAVAILABLE" &&
      (deadlineSignal.aborted || performance.now() >= deadlineAt)
    ) {
      throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
        cause: error,
      });
    }
    throw error;
  }
  if (deadlineSignal.aborted || performance.now() >= deadlineAt) {
    throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, { cause: error });
  }
  throw new TicketError("DEPENDENCY_UNAVAILABLE", undefined, { cause: error });
}

export async function draftTicketReply(
  ctx: RequestContext,
  ticketId: string,
  input: ReplyDraftInput,
  deps: ReplyDraftDeps,
): Promise<ReplyDraftDto> {
  const { actorId, role, now: ctxNow } = validateTicketContext(ctx);
  if (role !== "staff") {
    throw new TicketError("FORBIDDEN");
  }
  if (!UUID_RE.test(ticketId)) {
    throw new TicketError("NOT_FOUND");
  }

  let parsed: ReturnType<typeof parseReplyDraftInput>;
  try {
    parsed = parseReplyDraftInput(input);
  } catch (error) {
    throw new TicketError("INVALID_INPUT", undefined, { cause: error });
  }

  const canonicalTicketId = ticketId.toLowerCase();
  const deadlineMs = deps.deadlineMs ?? DEFAULT_DEADLINE_MS;
  const budgetMs =
    Number.isSafeInteger(deadlineMs) && deadlineMs > 0 && deadlineMs <= MAX_INT4
      ? deadlineMs
      : DEFAULT_DEADLINE_MS;
  const deadlineAt = performance.now() + budgetMs;
  const deadlineSignal = AbortSignal.timeout(budgetMs);

  let preTicketRow: TicketRecord;
  let baseDepIds: string[] = [];
  let attachedSources: { id: string; title: string }[] = [];
  const selectedChunks = new Map<
    string,
    Array<Omit<CandidateReplyChunk, "score">>
  >();
  let selectedSourceMeta = new Map<
    string,
    { documentVersionId: string; documentTitle: string; version: number }
  >();

  try {
    const pre = await deps.store.withWriteTransaction(
      { deadlineAt, signal: deadlineSignal },
      async (tx) => {
        const sessionRow = await tx.lockSession(
          ctx.sessionBindingHash,
          actorId,
        );
        await tx.setStatementDeadline();
        const ticketRow = await tx.lockAssignedTicket(
          canonicalTicketId,
          actorId,
          "share",
        );
        if (!ticketRow || ticketRow.assignedStaffId !== actorId) {
          throw new TicketError("NOT_FOUND");
        }
        await tx.setStatementDeadline();
        await tx.lockAndVerifyActors([
          { userId: actorId, expectedRole: "staff" },
        ]);
        verifySessionAt(sessionRow, ctxNow, deps.now(), ticketRow.updatedAt);
        assertCanDraftReply(
          ticketRow.status,
          ticketRow.revision,
          parsed.expectedRevision,
        );

        await tx.setStatementDeadline();
        const ticketDepIds = await tx.readTicketDependencyIds(ticketRow.id);

        let parentDraftDeps: string[] = [];
        if (parsed.parentDraftId) {
          await tx.setStatementDeadline();
          parentDraftDeps =
            (await tx.loadReplyDraftProvenance({
              draftId: parsed.parentDraftId,
              ticketId: ticketRow.id,
              actorId,
              sessionBindingHash: ctx.sessionBindingHash,
              expectedRevision: ticketRow.revision,
            })) ?? [];
        }

        let attachmentRows: { id: string; title: string }[] = [];
        if (parsed.useAi) {
          await tx.setStatementDeadline();
          attachmentRows = await tx.readTicketAttachmentTitles(ticketRow.id);
        }

        const requiredIds = new Set([
          ...ticketDepIds,
          ...parentDraftDeps,
          ...parsed.sourceRefs,
        ]);
        await tx.setStatementDeadline();
        const lockedPreVersions = await tx.lockDocumentVersions([
          ...requiredIds,
          ...attachmentRows.map((row) => row.id),
        ]);
        const preNow = verifySessionAt(
          sessionRow,
          ctxNow,
          deps.now(),
          ticketRow.updatedAt,
        );
        const readableIds = new Set<string>();
        for (const ver of lockedPreVersions) {
          if (isTicketVersionReadable(ver, preNow)) {
            readableIds.add(ver.id.toLowerCase());
          } else if (requiredIds.has(ver.id.toLowerCase())) {
            throw new TicketError("INVALID_INPUT");
          }
        }
        const localAttached = attachmentRows.filter((row) =>
          readableIds.has(row.id.toLowerCase()),
        );
        const localBaseDepIds = [
          ...new Set([...requiredIds, ...localAttached.map((row) => row.id)]),
        ];

        const localSelectedMeta = new Map<
          string,
          { documentVersionId: string; documentTitle: string; version: number }
        >();
        if (parsed.sourceRefs.length > 0) {
          await tx.setStatementDeadline();
          const metaRows = await tx.readVersionTitles(parsed.sourceRefs);
          for (const m of metaRows) {
            localSelectedMeta.set(m.documentVersionId.toLowerCase(), m);
          }
          if (localSelectedMeta.size !== parsed.sourceRefs.length) {
            throw new TicketError("INVALID_INPUT");
          }
          if (parsed.useAi) {
            for (const id of parsed.sourceRefs) {
              await tx.setStatementDeadline();
              selectedChunks.set(
                id,
                await tx.readSelectedSourceChunks(
                  [id],
                  preNow,
                  MAX_SELECTED_CHUNKS + 1,
                ),
              );
            }
          }
        }

        deadlineSignal.throwIfAborted();
        return {
          preTicketRow: ticketRow,
          baseDepIds: localBaseDepIds,
          attachedSources: localAttached,
          selectedSourceMeta: localSelectedMeta,
        };
      },
    );
    preTicketRow = pre.preTicketRow;
    baseDepIds = pre.baseDepIds;
    attachedSources = pre.attachedSources;
    selectedSourceMeta = pre.selectedSourceMeta;
  } catch (error) {
    mapDeadlineDependencyError(error, deadlineSignal, deadlineAt);
  }

  if (!parsed.useAi) {
    const manualRefs: TicketSourceRefDto[] = parsed.sourceRefs.map((id) => {
      const meta = selectedSourceMeta.get(id)!;
      return {
        documentVersionId: meta.documentVersionId,
        documentTitle: meta.documentTitle,
        version: meta.version,
        redacted: false,
      };
    });
    return {
      ticketId: preTicketRow.id,
      replyDraftId: null,
      expectedRevision: preTicketRow.revision,
      draftMode: "manual",
      insufficientEvidence: false,
      body: parsed.body ?? "",
      sourceRefs: manualRefs,
      configKey: null,
      aiModelId: null,
    };
  }

  if (deps.inFlightActors.has(actorId)) {
    throw new TicketError("TICKET_BUSY");
  }
  deps.inFlightActors.add(actorId);

  let aiResult: TicketReplyAiResult | null = null;
  let usedSources: TicketReplySourceInput[] = [];
  let retrievedDependencyIds: string[] = [];
  try {
    const releasePermit = deps.permits.acquire();
    if (!releasePermit) {
      throw new TicketError("TICKET_CAPACITY");
    }
    try {
      let provider: TicketReplyProvider;
      try {
        provider = deps.replyProvider();
      } catch (error) {
        throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, {
          cause: error,
        });
      }

      const rawQuery = [
        preTicketRow.title,
        preTicketRow.body,
        parsed.body ?? "",
      ]
        .filter((part) => part.trim().length > 0)
        .join("\n")
        .normalize("NFC")
        .replace(/\p{White_Space}+/gu, " ")
        .trim();
      const retrievalQuery = Array.from(rawQuery).slice(0, 4000).join("");
      const retrievalNow = new Date(
        Math.max(
          ctxNow.getTime(),
          deps.now().getTime(),
          preTicketRow.updatedAt.getTime(),
        ),
      );

      let retrievedChunks: RetrievedChunk[];
      const selectedRanking = new Map<string, string[]>();
      const selectedRetrieved: RetrievedChunk[] = [];
      try {
        retrievedChunks = await awaitWithSignal(
          () =>
            deps.retrieveReplySources(
              ctx,
              retrievalQuery,
              retrievalNow,
              deadlineSignal,
              deadlineAt,
            ),
          deadlineSignal,
        );
        for (const [id, chunks] of selectedChunks) {
          if (chunks.length <= MAX_SELECTED_CHUNKS) continue;
          const ranked = (
            await awaitWithSignal(
              () =>
                deps.retrieveReplySources(
                  ctx,
                  retrievalQuery,
                  retrievalNow,
                  deadlineSignal,
                  deadlineAt,
                  id,
                ),
              deadlineSignal,
            )
          ).filter(
            (chunk) =>
              chunk.documentVersionId.toLowerCase() === id &&
              chunk.accessLevel === "public" &&
              UUID_RE.test(chunk.chunkId),
          );
          selectedRetrieved.push(...ranked);
          selectedRanking.set(
            id,
            ranked.map((chunk) => chunk.chunkId.toLowerCase()),
          );
        }
      } catch (error) {
        mapAiDraftError(error);
      }

      const publicRetrieved = retrievedChunks.filter(
        (c) => c.accessLevel === "public" && UUID_RE.test(c.chunkId),
      );
      const scoreByChunkId = new Map<string, number>();
      for (const c of [...publicRetrieved, ...selectedRetrieved]) {
        scoreByChunkId.set(c.chunkId.toLowerCase(), c.score);
      }

      const rawCandidateChunks = await deps.store.withWriteTransaction(
        { deadlineAt, signal: deadlineSignal },
        async (tx) => {
          const sessionRow = await tx.lockSession(
            ctx.sessionBindingHash,
            actorId,
          );
          await tx.setStatementDeadline();
          const currentTicket = await tx.lockAssignedTicket(
            preTicketRow.id,
            actorId,
            "share",
          );
          if (!currentTicket || currentTicket.assignedStaffId !== actorId) {
            throw new TicketError("NOT_FOUND");
          }
          await tx.setStatementDeadline();
          await tx.lockAndVerifyActors([
            { userId: actorId, expectedRole: "staff" },
          ]);
          verifySessionAt(
            sessionRow,
            ctxNow,
            deps.now(),
            currentTicket.updatedAt,
          );
          if (
            currentTicket.status !== "submitted" ||
            currentTicket.revision !== preTicketRow.revision
          ) {
            throw new TicketError("TICKET_CONFLICT");
          }

          await tx.setStatementDeadline();
          const recheckPreVersions = await tx.lockDocumentVersions(baseDepIds);
          const preGenNow = new Date(
            Math.max(
              ctxNow.getTime(),
              deps.now().getTime(),
              currentTicket.updatedAt.getTime(),
            ),
          );
          if (!isSessionValidAt(sessionRow, preGenNow)) {
            throw new TicketError("UNAUTHENTICATED");
          }
          for (const ver of recheckPreVersions) {
            if (!isTicketVersionReadable(ver, preGenNow)) {
              throw new TicketError("INVALID_INPUT");
            }
          }

          const chunkMap = new Map<string, CandidateReplyChunk>();
          const retrievedIds = Array.from(scoreByChunkId.keys());
          if (retrievedIds.length > 0) {
            await tx.setStatementDeadline();
            const verifiedRetrieved = await tx.readVerifiedRetrievedChunks(
              retrievedIds,
              preGenNow,
            );
            for (const row of verifiedRetrieved) {
              const chunkId = row.chunkId.toLowerCase();
              chunkMap.set(chunkId, {
                ...row,
                chunkId,
                documentVersionId: row.documentVersionId.toLowerCase(),
                score: scoreByChunkId.get(chunkId) ?? 0,
              });
            }
          }

          for (const id of selectedChunks.keys()) {
            // Empty scoped results use the same locked read as short sources.
            if (selectedRanking.get(id)?.length) continue;
            await tx.setStatementDeadline();
            const currentChunks = await tx.readSelectedSourceChunks(
              [id],
              preGenNow,
              MAX_SELECTED_CHUNKS,
            );
            selectedRanking.set(
              id,
              currentChunks.map((chunk) => chunk.chunkId.toLowerCase()),
            );
            for (const row of currentChunks) {
              const chunkId = row.chunkId.toLowerCase();
              if (!chunkMap.has(chunkId)) {
                chunkMap.set(chunkId, {
                  ...row,
                  chunkId,
                  documentVersionId: row.documentVersionId.toLowerCase(),
                  score: 1,
                });
              }
            }
          }

          deadlineSignal.throwIfAborted();
          return Array.from(chunkMap.values()).sort(
            (a, b) =>
              b.score - a.score ||
              (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0),
          );
        },
      );

      const verifiedChunks = deps.verifyReplyContextChunks
        ? await (async () => {
            try {
              return await awaitWithSignal(
                () =>
                  deps.verifyReplyContextChunks!(
                    ctx,
                    rawCandidateChunks,
                    retrievalNow,
                  ),
                deadlineSignal,
              );
            } catch (error) {
              mapAiDraftError(error);
            }
          })()
        : rawCandidateChunks;

      const verifiedIds = new Set(verifiedChunks.map((chunk) => chunk.chunkId));
      const perSource = [...selectedRanking.values()].map((ids) =>
        ids.filter((id) => verifiedIds.has(id)),
      );
      const selectedIds = new Set<string>();
      // Take one from each selected source before giving any source another place.
      for (
        let rank = 0;
        rank < MAX_SELECTED_CHUNKS && selectedIds.size < MAX_SELECTED_CHUNKS;
        rank++
      ) {
        for (const ids of perSource) {
          const id = ids[rank];
          if (id && selectedIds.size < MAX_SELECTED_CHUNKS) selectedIds.add(id);
        }
      }
      const eligibleIds = new Set([
        ...selectedIds,
        ...publicRetrieved.map((chunk) => chunk.chunkId.toLowerCase()),
      ]);
      const candidateChunks = verifiedChunks.filter((chunk) =>
        eligibleIds.has(chunk.chunkId),
      );

      if (candidateChunks.length > 0) {
        retrievedDependencyIds = candidateChunks.map(
          (source) => source.documentVersionId,
        );
        let aiInput: TicketReplyAiInput = {
          ticketTitle: preTicketRow.title,
          ticketBody: preTicketRow.body,
          staffDraftHint: parsed.body,
          ticketAttachedSourceTitles: attachedSources.map(
            (source) => source.title,
          ),
          sources: candidateChunks,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        };

        try {
          let tokenCount = await awaitWithSignal(
            () => provider.countTokens(aiInput, deadlineSignal),
            deadlineSignal,
          );
          if (!Number.isSafeInteger(tokenCount) || tokenCount < 0) {
            throw new TicketError("AI_DRAFT_UNAVAILABLE");
          }
          while (tokenCount > MAX_PROMPT_TOKENS && candidateChunks.length > 1) {
            const counts = new Map<string, number>();
            for (const chunk of candidateChunks) {
              counts.set(
                chunk.documentVersionId,
                (counts.get(chunk.documentVersionId) ?? 0) + 1,
              );
            }
            const expendable = candidateChunks.findLastIndex(
              (chunk) =>
                !selectedRanking.has(chunk.documentVersionId) ||
                (counts.get(chunk.documentVersionId) ?? 0) > 1,
            );
            if (expendable < 0) break;
            candidateChunks.splice(expendable, 1);
            aiInput = {
              ...aiInput,
              sources: candidateChunks,
            };
            tokenCount = await awaitWithSignal(
              () => provider.countTokens(aiInput, deadlineSignal),
              deadlineSignal,
            );
            if (!Number.isSafeInteger(tokenCount) || tokenCount < 0) {
              throw new TicketError("AI_DRAFT_UNAVAILABLE");
            }
          }
          await deps.store.verifyReplyGenerationSnapshot({
            ctx,
            ticketId: preTicketRow.id,
            expectedRevision: preTicketRow.revision,
            parentDraftId: parsed.parentDraftId,
            dependencyIds: [...baseDepIds, ...retrievedDependencyIds],
            now: deps.now,
            deadlineAt,
            signal: deadlineSignal,
          });
          if (tokenCount > MAX_PROMPT_TOKENS) {
            throw new TicketError("INVALID_INPUT");
          }

          usedSources = candidateChunks;
          aiResult = await awaitWithSignal(
            () => provider.generateReply(aiInput, deadlineSignal),
            deadlineSignal,
          );
        } catch (error) {
          mapAiDraftError(error);
        }
      }
    } finally {
      releasePermit();
    }
  } finally {
    deps.inFlightActors.delete(actorId);
  }

  const allDepIds = Array.from(
    new Set([
      ...baseDepIds,
      ...retrievedDependencyIds,
      ...(aiResult ? aiResult.sourceVersionIds : []),
    ]),
  ).sort();

  const remainingLockMs = Math.ceil(deadlineAt - performance.now());
  if (remainingLockMs < 1 || deadlineSignal.aborted) {
    throw new TicketError("AI_DRAFT_UNAVAILABLE");
  }

  try {
    return await deps.store.withWriteTransaction(
      {
        deadlineAt,
        signal: deadlineSignal,
        lockTimeoutMs: remainingLockMs,
      },
      async (tx) => {
        const sessionRow = await tx.lockSession(
          ctx.sessionBindingHash,
          actorId,
        );
        await tx.setStatementDeadline();
        const currentTicket = await tx.lockAssignedTicket(
          preTicketRow.id,
          actorId,
          "update",
        );
        if (!currentTicket || currentTicket.assignedStaffId !== actorId) {
          throw new TicketError("NOT_FOUND");
        }
        await tx.setStatementDeadline();
        await tx.lockAndVerifyActors([
          { userId: actorId, expectedRole: "staff" },
        ]);
        verifySessionAt(
          sessionRow,
          ctxNow,
          deps.now(),
          currentTicket.updatedAt,
        );
        if (
          currentTicket.status !== "submitted" ||
          currentTicket.revision !== preTicketRow.revision
        ) {
          throw new TicketError("TICKET_CONFLICT");
        }

        await tx.setStatementDeadline();
        const lockedPostVersions = await tx.lockDocumentVersions(allDepIds);
        const postAiNow = new Date(
          Math.max(
            ctxNow.getTime(),
            deps.now().getTime(),
            currentTicket.updatedAt.getTime(),
          ),
        );
        if (!isSessionValidAt(sessionRow, postAiNow)) {
          throw new TicketError("UNAUTHENTICATED");
        }
        for (const ver of lockedPostVersions) {
          if (!isTicketVersionReadable(ver, postAiNow)) {
            throw new TicketError("INVALID_INPUT");
          }
        }

        let replyDraftId: string | null = null;
        if (aiResult && !aiResult.insufficientEvidence) {
          await tx.setStatementDeadline();
          replyDraftId = await tx.insertReplyDraft({
            ticketId: currentTicket.id,
            actorId,
            sessionBindingHash: ctx.sessionBindingHash,
            expectedRevision: currentTicket.revision,
            createdAt: postAiNow,
            dependencyIds: allDepIds,
          });
        }

        let returnedSourceRefs: TicketSourceRefDto[] = [];
        if (aiResult && !aiResult.insufficientEvidence) {
          const metaById = new Map<
            string,
            {
              documentVersionId: string;
              documentTitle: string;
              version: number | null;
            }
          >();
          for (const src of usedSources) {
            metaById.set(src.documentVersionId, {
              documentVersionId: src.documentVersionId,
              documentTitle: src.documentTitle,
              version: src.version,
            });
          }
          for (const [id, meta] of selectedSourceMeta.entries()) {
            metaById.set(id, meta);
          }
          returnedSourceRefs = aiResult.sourceVersionIds.map((id) => {
            const meta = metaById.get(id);
            return {
              documentVersionId: id,
              documentTitle:
                meta?.documentTitle ?? TICKET_REDACTED_SOURCE_TITLE,
              version: meta?.version ?? null,
              redacted: false,
            };
          });
        }

        if (deadlineSignal.aborted) {
          throw new TicketError("AI_DRAFT_UNAVAILABLE");
        }

        if (!aiResult) {
          return {
            ticketId: currentTicket.id,
            replyDraftId: null,
            expectedRevision: currentTicket.revision,
            draftMode: "ai_assisted",
            insufficientEvidence: true,
            body: TICKET_REPLY_NO_SOURCE_BODY,
            sourceRefs: [],
            configKey: TICKET_REPLY_CONFIG_KEY,
            aiModelId: null,
          };
        }

        return {
          ticketId: currentTicket.id,
          replyDraftId,
          expectedRevision: currentTicket.revision,
          draftMode: "ai_assisted",
          insufficientEvidence: aiResult.insufficientEvidence,
          body: aiResult.body,
          sourceRefs: returnedSourceRefs,
          configKey: TICKET_REPLY_CONFIG_KEY,
          aiModelId: aiResult.modelId,
        };
      },
    );
  } catch (error) {
    mapDeadlineDependencyError(error, deadlineSignal, deadlineAt);
  }
}
