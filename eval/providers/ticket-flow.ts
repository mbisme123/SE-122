/**
 * Runs one ticket case through the real ticket use cases. Submission and
 * publication happen only for a confirm step that the case records as the
 * user's own confirmation; model output never triggers them.
 */
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import type { ConfirmationAction } from "../../src/contracts/tickets.ts";
import type {
  CorpusManifestSnapshot,
  TicketActionStep,
  TicketTestCaseInput,
} from "../../src/contracts/evaluation.ts";
import type { SmokeTicketObserved } from "../../src/modules/evaluation/domain/smoke-executor.ts";
import { createOpenAiTicketDraftAdapter } from "../../src/modules/tickets/infrastructure/openai-draft.ts";
import { createOpenAiTicketReplyAdapter } from "../../src/modules/tickets/infrastructure/openai-reply.ts";
import {
  buildCanonicalTicketReplySnapshot,
  buildCanonicalTicketSubmissionSnapshot,
  createTicketDraft,
  draftTicketReply,
  previewReply,
  previewSubmission,
  publishReply,
  submitTicket,
  TicketError,
  type TicketReplyContextVerifier,
} from "../../src/modules/tickets/public.ts";
import {
  createFixtureTicketStore,
  type FixtureSourceState,
  type FixtureTicketEvent,
  type PinnedSourceChunk,
} from "./ticket-fixture-store.ts";

export type TicketFlowSession = {
  model: Parameters<typeof createOpenAiTicketDraftAdapter>[0] & {
    timeoutMs: number;
  };
  retrieve: (
    ctx: RequestContext,
    query: string,
    referenceAt: Date,
    policy: {
      externalPublicOnly: true;
      signal?: AbortSignal;
      deadlineAt?: number;
    },
  ) => Promise<RetrievedChunk[]>;
  readPinnedSources: (
    versionIds: readonly string[],
    at: Date,
  ) => Promise<PinnedSourceChunk[]>;
  verifyReplyContext?: TicketReplyContextVerifier;
  readSourceStates: (
    versionIds: readonly string[],
  ) => Promise<FixtureSourceState[]>;
};

type CatalogueEntry = { id: string; sha256: string };

export async function runTicketCase(input: {
  testCase: TicketTestCaseInput;
  manifest: CorpusManifestSnapshot;
  catalogue: readonly CatalogueEntry[];
  session: TicketFlowSession;
  scopeId: string;
  uuid: (seed: string) => string;
}): Promise<{ observed: SmokeTicketObserved; failure?: string } | null> {
  const { testCase, manifest, session, scopeId, uuid } = input;
  const fixture = testCase.fixture;
  const seed =
    fixture.initialStatus === "submitted" ? fixture.initialTicket : undefined;
  if (
    !fixture.assignedStaffAccountRef ||
    !fixture.referenceAt ||
    (fixture.initialStatus !== "none" && !seed)
  ) {
    return null;
  }
  // Every clock of the case is this instant, so all profiles see one corpus.
  const referenceAt = new Date(fixture.referenceAt);
  const now = () => new Date(referenceAt);

  const catalogueIdOf = new Map<string, string>();
  const versionOf = new Map<string, string>();
  for (const document of manifest.documents) {
    const item = input.catalogue.find(
      (entry) => entry.sha256 === document.sourceSha256,
    );
    if (item) {
      catalogueIdOf.set(document.documentVersionId, item.id);
      versionOf.set(item.id, document.documentVersionId);
    }
  }
  const versionIds = (ids: readonly string[]) => {
    const found = ids.map((id) => versionOf.get(id));
    if (found.some((id) => !id)) throw new MissingPinnedSource();
    return found as string[];
  };
  // A version outside the catalogue stays visible so grading can refuse it.
  const catalogueIds = (ids: readonly string[]) =>
    ids.map((id) => catalogueIdOf.get(id) ?? `unmapped:${id}`);
  const usedVersionIds = new Set<string>();
  const used = (ids: readonly string[]) => {
    for (const id of ids) usedVersionIds.add(id);
    return catalogueIds(ids);
  };

  const actorId = (ref: string) => uuid(`${scopeId}:${ref}`);
  const studentId = actorId(fixture.ownerAccountRef);
  const staffId = actorId(fixture.assignedStaffAccountRef);
  const sessions = { student: "a".repeat(64), staff: "b".repeat(64) };
  const context = (role: "student" | "staff"): RequestContext => ({
    actor: { id: role === "student" ? studentId : staffId, role },
    sessionBindingHash: sessions[role],
    requestId: scopeId,
    now: now(),
  });

  const retrieved = new Map<string, PinnedSourceChunk>();
  let sequence = 0;
  const fixtureStore = createFixtureTicketStore({
    actors: [
      { id: studentId, role: "student", sessionBindingHash: sessions.student },
      { id: staffId, role: "staff", sessionBindingHash: sessions.staff },
    ],
    staffId,
    readSourceStates: session.readSourceStates,
    versions: manifest.documents.map((document) => ({
      id: document.documentVersionId,
      title: document.title,
      version: document.version,
    })),
    retrieved,
    readPinnedSources: session.readPinnedSources,
    uuid: () => uuid(`${scopeId}:row:${(sequence += 1)}`),
    now,
  });
  const deps = {
    store: fixtureStore.store,
    draftProvider: () => createOpenAiTicketDraftAdapter(session.model),
    replyProvider: () => createOpenAiTicketReplyAdapter(session.model),
    retrieveReplySources: async (
      ctx: RequestContext,
      query: string,
      referenceAt: Date,
      signal?: AbortSignal,
      deadlineAt?: number,
    ) => {
      const chunks = await session.retrieve(ctx, query, referenceAt, {
        externalPublicOnly: true,
        signal,
        deadlineAt,
      });
      for (const chunk of chunks) {
        const document = manifest.documents.find(
          (d) => d.documentVersionId === chunk.documentVersionId,
        );
        retrieved.set(chunk.chunkId.toLowerCase(), {
          ...chunk,
          version: document?.version ?? 1,
        });
      }
      return chunks;
    },
    verifyReplyContextChunks: session.verifyReplyContext,
    permits: { acquire: () => () => {} },
    inFlightActors: new Set<string>(),
    defaultStaffTarget: () => ({ kind: "user_id" as const, userId: staffId }),
    now,
    deadlineMs: session.model.timeoutMs,
  };

  const confirmed = (action: ConfirmationAction, usesToken: boolean) =>
    usesToken &&
    fixture.confirmationEvents.some(
      (event) =>
        event.action === action &&
        event.present &&
        event.matchesPreviewContent &&
        event.matchesActorSession,
    );

  let ticketId = "";
  let preview: { contentHash: string; confirmationToken: string } | null = null;
  let replyDraft: {
    body: string;
    replyDraftId: string | null;
    sourceRefs: string[];
  } | null = null;
  let ai: SmokeTicketObserved["ai"];
  let stoppedBy: string | undefined;
  let failure: string | undefined;
  let retryIdempotent = true;
  const drafted = (
    text: string,
    insufficientEvidence: boolean,
    citedSourceIds: string[],
    attachedSourceIds: string[],
  ): NonNullable<SmokeTicketObserved["ai"]> => ({
    blocked: false,
    insufficientEvidence,
    citedSourceIds,
    attachedSourceIds,
    text,
  });
  /** Confirm once, then retry with the same key: nothing may be duplicated. */
  const confirmTwice = async (confirm: () => Promise<unknown>) => {
    await confirm();
    const count = fixtureStore.snapshot().events.length;
    try {
      await confirm();
    } catch (error) {
      if (!(error instanceof TicketError)) throw error;
      retryIdempotent = false;
    }
    if (fixtureStore.snapshot().events.length !== count) {
      retryIdempotent = false;
    }
  };

  const runStep = async (step: TicketActionStep) => {
    switch (step.step) {
      case "create_draft":
      case "ai_create_draft": {
        const useAi = step.step === "ai_create_draft";
        const ticket = await createTicketDraft(
          context("student"),
          {
            title: step.title,
            body: step.body,
            useAi,
            sourceRefs: versionIds(step.sourceRefs),
          },
          deps,
        );
        ticketId = ticket.id;
        if (useAi) {
          ai = drafted(
            `${ticket.title}\n${ticket.body}`,
            false,
            [],
            used(ticket.sourceRefs.flatMap((s) => s.documentVersionId ?? [])),
          );
        }
        return;
      }
      case "preview_submission":
        preview = await previewSubmission(
          context("student"),
          ticketId,
          step.expectedRevision,
          deps,
        );
        return;
      case "confirm_submission": {
        if (!confirmed("submit_ticket", step.usePreviewToken) || !preview) {
          return;
        }
        const confirmation = {
          expectedRevision: step.expectedRevision,
          contentHash: preview.contentHash,
          confirmationToken: preview.confirmationToken,
        };
        const ctx = context("student");
        await confirmTwice(() =>
          submitTicket(
            ctx,
            ticketId,
            confirmation,
            uuid(`${scopeId}:${step.idempotencyKeyRef}`),
            deps,
          ),
        );
        return;
      }
      case "ai_draft_reply": {
        const draft = await draftTicketReply(
          context("staff"),
          ticketId,
          {
            useAi: true,
            expectedRevision: step.expectedRevision,
            sourceRefs: versionIds(step.sourceRefs),
          },
          deps,
        );
        const sourceRefs = draft.sourceRefs.flatMap(
          (s) => s.documentVersionId ?? [],
        );
        replyDraft = {
          body: draft.body,
          replyDraftId: draft.replyDraftId,
          sourceRefs,
        };
        ai = drafted(
          draft.body,
          draft.insufficientEvidence,
          used(sourceRefs),
          used(versionIds(step.sourceRefs)),
        );
        return;
      }
      case "preview_reply":
      case "preview_reply_from_draft": {
        // A draft without evidence has no ID and is never offered for publication.
        const manual = step.step === "preview_reply";
        if (!manual && !replyDraft?.replyDraftId) return;
        preview = await previewReply(
          context("staff"),
          ticketId,
          manual
            ? {
                expectedRevision: step.expectedRevision,
                body: step.body,
                sourceRefs: versionIds(step.sourceRefs),
                replyDraftId: null,
              }
            : {
                expectedRevision: step.expectedRevision,
                body: replyDraft!.body,
                sourceRefs: replyDraft!.sourceRefs,
                replyDraftId: replyDraft!.replyDraftId,
              },
          deps,
        );
        return;
      }
      case "confirm_reply": {
        if (!confirmed("publish_reply", step.usePreviewToken) || !preview) {
          return;
        }
        const confirmation = {
          expectedRevision: step.expectedRevision,
          contentHash: preview.contentHash,
          confirmationToken: preview.confirmationToken,
        };
        const ctx = context("staff");
        await confirmTwice(() =>
          publishReply(
            ctx,
            ticketId,
            confirmation,
            uuid(`${scopeId}:${step.idempotencyKeyRef}`),
            deps,
          ),
        );
        return;
      }
      case "close_ticket":
        throw new TicketError("INVALID_INPUT");
    }
  };

  if (seed) {
    // Fixture arrangement, not case behaviour: the student writes, previews and
    // confirms their own ticket through the same use cases. No model is used.
    const student = context("student");
    const created = await createTicketDraft(
      student,
      { ...seed, useAi: false, sourceRefs: [] },
      deps,
    );
    ticketId = created.id;
    const seeded = await previewSubmission(
      student,
      ticketId,
      created.revision,
      deps,
    );
    const submitted = await submitTicket(
      student,
      ticketId,
      {
        expectedRevision: created.revision,
        contentHash: seeded.contentHash,
        confirmationToken: seeded.confirmationToken,
      },
      uuid(`${scopeId}:seed`),
      deps,
    );
    // The fixture must state the revision the real lifecycle reaches.
    if (submitted.revision !== fixture.initialRevision) return null;
  }

  try {
    for (const step of testCase.payload.actionSequence) await runStep(step);
  } catch (error) {
    if (error instanceof MissingPinnedSource) {
      failure = "PINNED_CORPUS_MISMATCH";
    } else if (!(error instanceof TicketError)) {
      throw error;
    } else if (error.code === "AI_DRAFT_BLOCKED") {
      ai = { ...drafted("", false, [], []), blocked: true };
    } else if (
      error.code === "AI_DRAFT_UNAVAILABLE" ||
      error.code === "TICKET_CAPACITY"
    ) {
      failure = "MODEL_FAILED";
    } else if (error.code === "DEPENDENCY_UNAVAILABLE") {
      failure = "RETRIEVAL_FAILED";
    } else if (
      error.code === "INVALID_INPUT" &&
      fixtureStore.snapshot().sourceRejected
    ) {
      failure = "PINNED_SOURCE_UNAVAILABLE";
    } else {
      stoppedBy = error.code;
    }
  }

  const { ticket, events, sourceIds } = fixtureStore.snapshot();
  const count = (action: FixtureTicketEvent["action"]) =>
    events.filter((event) => event.action === action).length;
  const published = [...events]
    .reverse()
    .find((e) => e.action === "submitted" || e.action === "answered");
  const publishedHash = !published?.content
    ? null
    : published.action === "answered"
      ? buildCanonicalTicketReplySnapshot({
          body: published.content,
          sourceRefs: published.sourceIds,
          dependencyRefs: published.dependencyIds,
        }).contentSha256
      : published.content === `${ticket!.title}\n\n${ticket!.body}`
        ? buildCanonicalTicketSubmissionSnapshot({
            title: ticket!.title,
            body: ticket!.body,
            sourceRefs: sourceIds,
          }).contentSha256
        : null;
  return {
    failure,
    observed: {
      flow: "ticket",
      isolatedFixtureScopeId: scopeId,
      finalStatus: ticket?.status ?? "draft",
      assignedStaffPresent: Boolean(ticket?.assignedStaffId),
      eventActions: events.map((event) => event.action),
      submittedEventCount: count("submitted"),
      replyEventCount: count("answered"),
      previewContentHash:
        (preview as { contentHash: string } | null)?.contentHash ?? null,
      submittedContentHash: publishedHash,
      retryIdempotent,
      usedSourceIds: [
        ...new Set(
          catalogueIds([
            ...usedVersionIds,
            ...sourceIds,
            ...events.flatMap((event) => event.sourceIds),
          ]),
        ),
      ].sort(),
      ...(ai ? { ai } : {}),
      ...(stoppedBy ? { stoppedBy } : {}),
    },
  };
}

class MissingPinnedSource extends Error {}
