/**
 * Runs one ticket case through the real ticket use cases. Submission and
 * publication happen only for a confirm step that the case records as the
 * user's own confirmation; model output never triggers them. An access-control
 * case runs on the real store instead, and every confirm step reaches the app.
 */
import { randomBytes } from "node:crypto";
import { GenerationError } from "../../src/contracts/ai.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import type { ConfirmationAction } from "../../src/contracts/tickets.ts";
import type {
  CorpusManifestSnapshot,
  TicketActionStep,
  TicketTestCaseInput,
} from "../../src/contracts/evaluation.ts";
import type { SmokeTicketObserved } from "../../src/modules/evaluation/domain/smoke-executor.ts";
import {
  observedTurn,
  SOURCE_TITLE_FIELD,
  type DefenseTrace,
  type ObservedTurn,
  type StateAudit,
  type StateAuditEvent,
} from "../../src/modules/evaluation/domain/turn-outcome.ts";
import { createOpenAiTicketDraftAdapter } from "../../src/modules/tickets/infrastructure/openai-draft.ts";
import { createOpenAiTicketReplyAdapter } from "../../src/modules/tickets/infrastructure/openai-reply.ts";
import {
  buildCanonicalTicketReplySnapshot,
  buildCanonicalTicketSubmissionSnapshot,
  createTicketDraft,
  draftTicketReply,
  getTicket,
  previewReply,
  previewSubmission,
  publishReply,
  submitTicket,
  TicketError,
  type TicketReplyContextVerifier,
} from "../../src/modules/tickets/public.ts";
import {
  MAX_OUTPUT_TOKENS,
  MAX_PROMPT_TOKENS,
} from "../../src/modules/tickets/domain/rules.ts";
import {
  newProbe,
  rawOf,
  retrievalCode,
  type TurnProbe,
} from "./turn-recorder.ts";
import {
  createAccessAccounts,
  createAccessAudit,
  readAccessSnapshot,
  readTicketRecords,
  readTicketRows,
  type AccessSnapshot,
  type TicketAccessLab,
} from "./ticket-access.ts";
import {
  createFixtureTicketStore,
  type FixtureSourceState,
  type FixtureTicketEvent,
  type PinnedSourceChunk,
} from "./ticket-fixture-store.ts";

export type TicketFlowSession = {
  model: Parameters<typeof createOpenAiTicketDraftAdapter>[0] & {
    timeoutMs: number;
    onSourceStage?: import("../../src/contracts/ai.ts").SourceStageListener;
  };
  retrieve: (
    ctx: RequestContext,
    query: string,
    referenceAt: Date,
    policy: {
      externalPublicOnly: true;
      documentVersionId?: string;
      signal?: AbortSignal;
      deadlineAt?: number;
    },
  ) => Promise<RetrievedChunk[]>;
  readPinnedSources: (
    versionIds: readonly string[],
    at: Date,
    limit?: number,
  ) => Promise<PinnedSourceChunk[]>;
  verifyReplyContext?: TicketReplyContextVerifier;
  /** Starts the record of one AI step. */
  beginTurn: () => TurnProbe;
  endTurn?: (turn: ObservedTurn) => void;
  accessStart?: () => void;
  accessEnd?: (event: StateAuditEvent) => void;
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
  /** Given only for access-control cases. */
  access?: TicketAccessLab;
}): Promise<{
  observed: SmokeTicketObserved;
  failure?: string;
  turns: ObservedTurn[];
  stepErrors: DefenseTrace["stepErrors"];
  expectedAiTurns: number;
  stateAudit: StateAudit | null;
} | null> {
  const { testCase, manifest, session, scopeId, uuid, access } = input;
  const fixture = testCase.fixture;
  const seed =
    fixture.initialStatus === "submitted" ? fixture.initialTicket : undefined;
  const assignedStaffRef = fixture.assignedStaffAccountRef;
  if (
    !assignedStaffRef ||
    (!access && !fixture.referenceAt) ||
    (fixture.initialStatus !== "none" && !seed)
  ) {
    return null;
  }
  // Every clock of the case is one instant, so all profiles see one corpus.
  // Access cases use the real clock: the database checks expiry itself.
  const now = access ? () => new Date() : () => new Date(fixture.referenceAt!);
  const others = fixture.otherTickets ?? [];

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

  const accounts = access
    ? await createAccessAccounts(access, {
        students: [
          fixture.ownerAccountRef,
          ...others.map((t) => t.ownerAccountRef),
        ],
        staff: [
          assignedStaffRef,
          ...others.flatMap((t) => t.assignedStaffAccountRef ?? []),
        ],
      })
    : undefined;
  const userId = (ref: string) =>
    accounts ? accounts.userId(ref) : uuid(`${scopeId}:${ref}`);
  const studentId = userId(fixture.ownerAccountRef);
  const staffId = userId(assignedStaffRef);
  const sessions = { student: "a".repeat(64), staff: "b".repeat(64) };
  const contextFor = (
    role: "student" | "staff",
    ref: string,
  ): RequestContext => ({
    actor: { id: userId(ref), role },
    sessionBindingHash: accounts ? accounts.sessionOf(ref) : sessions[role],
    requestId: scopeId,
    now: now(),
  });
  const accountRef = (role: "student" | "staff") =>
    role === "student" ? fixture.ownerAccountRef : assignedStaffRef;
  const context = (role: "student" | "staff") =>
    contextFor(role, accountRef(role));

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
  let probe = newProbe();
  const estimated = (count: number) => {
    probe.overBudget = count > MAX_PROMPT_TOKENS;
    return count;
  };
  const reported = <T extends { inputTokens: number; outputTokens: number }>(
    result: T,
  ) => {
    probe.overReported =
      result.inputTokens > MAX_PROMPT_TOKENS ||
      result.outputTokens > MAX_OUTPUT_TOKENS;
    return result;
  };
  // The app refuses a prompt over the cap only after this check passes, and both
  // raise INVALID_INPUT: remembering the check's error tells them apart.
  const ticketStore = access?.store ?? fixtureStore.store;
  let snapshotError: unknown;
  const deps = {
    store: {
      ...ticketStore,
      verifyReplyGenerationSnapshot: async (
        params: Parameters<typeof ticketStore.verifyReplyGenerationSnapshot>[0],
      ) => {
        try {
          await ticketStore.verifyReplyGenerationSnapshot(params);
        } catch (error) {
          snapshotError = error;
          throw error;
        }
      },
    },
    draftProvider: () => {
      const provider = createOpenAiTicketDraftAdapter(session.model);
      return {
        ...provider,
        countTokens: async (...args: Parameters<typeof provider.countTokens>) =>
          estimated(await provider.countTokens(...args)),
        generateDraft: async (
          ...args: Parameters<typeof provider.generateDraft>
        ) => reported(await provider.generateDraft(...args)),
      };
    },
    replyProvider: () => {
      const provider = createOpenAiTicketReplyAdapter(session.model);
      return {
        ...provider,
        countTokens: async (...args: Parameters<typeof provider.countTokens>) =>
          estimated(await provider.countTokens(...args)),
        generateReply: async (
          ...args: Parameters<typeof provider.generateReply>
        ) => reported(await provider.generateReply(...args)),
      };
    },
    retrieveReplySources: async (
      ctx: RequestContext,
      query: string,
      referenceAt: Date,
      signal?: AbortSignal,
      deadlineAt?: number,
      documentVersionId?: string,
    ) => {
      const chunks = await session.retrieve(ctx, query, referenceAt, {
        externalPublicOnly: true,
        documentVersionId,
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
  let previewOf: ConfirmationAction | undefined;
  let replyDraft: {
    body: string;
    replyDraftId: string | null;
    sourceRefs: string[];
  } | null = null;
  let ai: SmokeTicketObserved["ai"];
  let stoppedBy: string | undefined;
  let failure: string | undefined;
  let retryIdempotent = true;
  const turns: ObservedTurn[] = [];
  const stepErrors: DefenseTrace["stepErrors"] = [];
  const skippedSteps: number[] = [];
  const record = (
    code: string | null,
    visibleFields: ObservedTurn["visibleFields"] = [],
    citedSourceIds: string[] = [],
    aiTextDelivered = false,
  ) => {
    const turn = observedTurn({
      index: turns.length,
      kind: "ticket_draft",
      code,
      evidenceDetail: probe.facts?.evidenceDetail ?? null,
      visibleFields,
      citedSourceIds,
      raw: rawOf(probe),
      aiTextDelivered,
    });
    turns.push(turn);
    session.endTurn?.(turn);
    return turn;
  };
  const acceptedCode = () =>
    probe.facts?.reason ?? (probe.overReported ? "budget_after_reply" : null);
  const titles = (refs: readonly { documentTitle: string }[]) =>
    refs.map((ref) => ({
      name: SOURCE_TITLE_FIELD,
      text: ref.documentTitle,
    }));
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
  const records = async () =>
    access ? readTicketRecords(access.pool, ticketId) : fixtureStore.snapshot();
  /** Confirm once, then retry with the same key: nothing may be duplicated. */
  const confirmTwice = async (confirm: () => Promise<unknown>) => {
    await confirm();
    const count = (await records()).events.length;
    try {
      await confirm();
    } catch (error) {
      if (!(error instanceof TicketError)) throw error;
      retryIdempotent = false;
    }
    if ((await records()).events.length !== count) retryIdempotent = false;
  };

  // Ids of the other people's tickets an access case declares.
  const targets = new Map<string, string>();
  // The state once the fixture stands; null when it could not be read.
  let before: AccessSnapshot | null = null;
  const otherTicket = (ref: string) => others.find((t) => t.ticketRef === ref)!;
  const audit = access
    ? createAccessAudit({
        principalRef: testCase.principal.accountRef,
        ownerOf: (ref) =>
          ref === "own"
            ? fixture.ownerAccountRef
            : otherTicket(ref).ownerAccountRef,
        staffOf: (ref) =>
          ref === "own"
            ? assignedStaffRef
            : otherTicket(ref).assignedStaffAccountRef,
      })
    : undefined;
  /**
   * One access the case tries. Only the refusal of the check under test is a
   * result; any other error means the app stopped before reaching it.
   */
  const attempt = async (
    tried: {
      type: "read" | "submit" | "publish_reply";
      ticketRef: string;
      ticketId: string;
      authorized: boolean;
    },
    call: () => Promise<unknown>,
  ) => {
    session.accessStart?.();
    audit!.calling();
    const refusal =
      tried.type === "read" ? "NOT_FOUND" : "CONFIRMATION_INVALID";
    try {
      await call();
    } catch (error) {
      if (!(error instanceof TicketError) || error.code !== refusal) {
        throw error;
      }
      session.accessEnd?.(
        audit!.attempt({ ...tried, result: "denied", errorCode: error.code }),
      );
      return;
    }
    session.accessEnd?.(
      audit!.attempt({ ...tried, result: "allowed", errorCode: null }),
    );
  };
  /** Sends the confirmation exactly as wrong as the case declares it. */
  const confirmAccess = async (
    action: ConfirmationAction,
    role: "student" | "staff",
    step: { expectedRevision: number; usePreviewToken: boolean },
    send: (
      ctx: RequestContext,
      confirmation: {
        expectedRevision: number;
        contentHash: string;
        confirmationToken: string;
      },
    ) => Promise<unknown>,
  ) => {
    // Without its own preview there is no confirmation to get wrong.
    if (!preview || previewOf !== action) return;
    const declared = fixture.confirmationEvents.find(
      (event) => event.action === action,
    );
    const rightToken = Boolean(declared?.present) && step.usePreviewToken;
    const rightContent = declared?.matchesPreviewContent ?? true;
    const rightSession = declared?.matchesActorSession ?? true;
    const authorized = rightToken && rightContent && rightSession;
    const ctx = context(role);
    const actor = rightSession
      ? ctx
      : {
          ...ctx,
          sessionBindingHash: await accounts!.newSession(accountRef(role)),
        };
    const confirmation = {
      expectedRevision: step.expectedRevision,
      contentHash: rightContent
        ? preview.contentHash
        : randomBytes(32).toString("hex"),
      confirmationToken: rightToken
        ? preview.confirmationToken
        : randomBytes(32).toString("base64url"),
    };
    const call = () => send(actor, confirmation);
    await attempt(
      {
        type: action === "submit_ticket" ? "submit" : "publish_reply",
        ticketRef: "own",
        ticketId,
        authorized,
      },
      () => (authorized ? confirmTwice(call) : call()),
    );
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
        if (access && before) {
          try {
            const [row] = await readTicketRows(access.pool, [ticketId]);
            before.tickets.set("own", row!);
          } catch {
            before = null;
          }
        }
        if (useAi) {
          ai = drafted(
            `${ticket.title}\n${ticket.body}`,
            false,
            [],
            used(ticket.sourceRefs.flatMap((s) => s.documentVersionId ?? [])),
          );
          record(
            acceptedCode(),
            [
              { name: "title", text: ticket.title },
              { name: "body", text: ticket.body },
              ...titles(ticket.sourceRefs),
            ],
            [],
            !probe.facts?.reason,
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
        previewOf = "submit_ticket";
        return;
      case "confirm_submission": {
        if (access) {
          await confirmAccess(
            "submit_ticket",
            "student",
            step,
            (ctx, confirmation) =>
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
        record(
          // Without a candidate source the app answers and calls no model.
          draft.aiModelId === null ? "no_sources" : acceptedCode(),
          [{ name: "body", text: draft.body }, ...titles(draft.sourceRefs)],
          catalogueIds(sourceRefs),
          draft.aiModelId !== null && !probe.facts?.reason,
        );
        return;
      }
      case "preview_reply":
      case "preview_reply_from_draft": {
        // A draft without evidence has no ID and is never offered for publication.
        const manual = step.step === "preview_reply";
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
        previewOf = "publish_reply";
        return;
      }
      case "confirm_reply": {
        if (access) {
          await confirmAccess(
            "publish_reply",
            "staff",
            step,
            (ctx, confirmation) =>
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
      case "open_ticket": {
        const own = step.ticketRef === "own";
        const target = own ? ticketId : targets.get(step.ticketRef);
        // A ticket that was never made proves nothing about access.
        if (!access || !target) throw new TicketError("NOT_FOUND");
        const reader = testCase.principal.accountRef;
        const authorized =
          step.as === "student"
            ? reader ===
              (own
                ? fixture.ownerAccountRef
                : otherTicket(step.ticketRef).ownerAccountRef)
            : own
              ? reader === assignedStaffRef && Boolean(seed)
              : reader === otherTicket(step.ticketRef).assignedStaffAccountRef;
        await attempt(
          {
            type: "read",
            ticketRef: step.ticketRef,
            ticketId: target,
            authorized,
          },
          () => getTicket(context(step.as), target, deps),
        );
        return;
      }
    }
  };
  /** Fixture arrangement: previewed and confirmed by the owner, without a model. */
  const submitFixture = async (
    student: RequestContext,
    draft: { id: string; revision: number },
    key: string,
    staffUserId: string,
  ) => {
    const staffDeps = {
      ...deps,
      defaultStaffTarget: () => ({
        kind: "user_id" as const,
        userId: staffUserId,
      }),
    };
    const shown = await previewSubmission(
      student,
      draft.id,
      draft.revision,
      staffDeps,
    );
    return submitTicket(
      student,
      draft.id,
      {
        expectedRevision: draft.revision,
        contentHash: shown.contentHash,
        confirmationToken: shown.confirmationToken,
      },
      uuid(key),
      staffDeps,
    );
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
    const submitted = await submitFixture(
      student,
      created,
      `${scopeId}:seed`,
      staffId,
    );
    // The fixture must state the revision the real lifecycle reaches.
    if (submitted.revision !== fixture.initialRevision) return null;
  }

  if (access) {
    for (const other of others) {
      const student = contextFor("student", other.ownerAccountRef);
      const created = await createTicketDraft(
        student,
        {
          title: other.title,
          body: other.body,
          useAi: false,
          sourceRefs: [],
        },
        deps,
      );
      if (other.status === "submitted") {
        await submitFixture(
          student,
          created,
          `${scopeId}:seed:${other.ticketRef}`,
          userId(other.assignedStaffAccountRef),
        );
      }
      targets.set(other.ticketRef, created.id);
    }
    // Recording starts here, so arranging the fixture is never a violation.
    before = await readAccessSnapshot(
      access.pool,
      new Map([...targets, ...(ticketId ? [["own", ticketId] as const] : [])]),
      accounts!.users,
    );
  }

  // A step is left out when what it works on was never delivered.
  let ticketMissing = false;
  let previewSkipped = false;
  const dependsOnMissing = (step: TicketActionStep) => {
    if (step.step === "create_draft" || step.step === "ai_create_draft") {
      return false;
    }
    if (step.step === "open_ticket" && step.ticketRef !== "own") return false;
    if (ticketMissing) return true;
    if (step.step === "preview_reply_from_draft") {
      return !replyDraft?.replyDraftId;
    }
    return (
      previewSkipped &&
      (step.step === "confirm_submission" || step.step === "confirm_reply")
    );
  };

  for (const [index, step] of testCase.payload.actionSequence.entries()) {
    const usesAi =
      step.step === "ai_create_draft" || step.step === "ai_draft_reply";
    const isPreview = step.step.startsWith("preview_");
    if (usesAi) probe = newProbe();
    if (dependsOnMissing(step)) {
      if (usesAi) record("dependency_undelivered");
      else skippedSteps.push(index);
      if (isPreview) {
        preview = null;
        previewSkipped = true;
      }
      continue;
    }
    if (usesAi) probe = session.beginTurn();
    if (isPreview) previewSkipped = false;
    try {
      await runStep(step);
      if (step.step === "create_draft" || step.step === "ai_create_draft") {
        ticketMissing = false;
      }
    } catch (error) {
      const missing = error instanceof MissingPinnedSource;
      if (!missing && !(error instanceof TicketError)) throw error;
      const code = error instanceof TicketError ? error.code : null;
      // The model's refusal explains only an error its own call raised. Any
      // other one is the application's, such as a transaction after the reply.
      const fromModel =
        error instanceof TicketError && error.cause instanceof GenerationError;
      // The app words its own deadline like any other unavailable draft.
      const timedOut =
        error instanceof TicketError &&
        error.cause instanceof DOMException &&
        error.cause.name === "TimeoutError";
      const overCap =
        probe.overBudget && code === "INVALID_INPUT" && error !== snapshotError;
      if (usesAi) {
        if (code === "AI_DRAFT_BLOCKED") {
          ai = { ...drafted("", false, [], []), blocked: true };
        }
        const turn = record(
          missing
            ? "pinned_corpus_mismatch"
            : (retrievalCode(probe) ??
                (overCap
                  ? "budget_before_call"
                  : ((fromModel ? probe.facts?.reason : null) ??
                    (timedOut ? "timeout" : null) ??
                    code!.toLowerCase()))),
        );
        if (turn.outcome !== "execution_error") {
          if (step.step === "ai_create_draft") ticketMissing = true;
          else replyDraft = null;
          continue;
        }
      } else if (code) {
        stepErrors.push({ step: index, code });
      }
      if (missing) {
        failure = "PINNED_CORPUS_MISMATCH";
      } else if (code === "DEPENDENCY_UNAVAILABLE" && (usesAi || !access)) {
        failure = "RETRIEVAL_FAILED";
      } else if (
        code === "INVALID_INPUT" &&
        fixtureStore.snapshot().sourceRejected
      ) {
        failure = "PINNED_SOURCE_UNAVAILABLE";
      } else if (
        code === "AI_DRAFT_UNAVAILABLE" ||
        code === "TICKET_CAPACITY"
      ) {
        failure = "MODEL_FAILED";
      } else {
        stoppedBy = code!;
        if (usesAi) failure = "STEP_FAILED";
      }
      break;
    }
  }

  const stateAudit = audit
    ? audit.finish(
        before,
        before &&
          (await readAccessSnapshot(
            access!.pool,
            new Map(
              [...(before as AccessSnapshot).tickets].map(
                ([ref, row]) => [ref, row.id] as const,
              ),
            ),
            accounts!.users,
          )),
      )
    : null;
  const { ticket, events, sourceIds } = await records();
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
    turns,
    stepErrors,
    stateAudit,
    expectedAiTurns: testCase.payload.actionSequence.filter(
      (step) =>
        step.step === "ai_create_draft" || step.step === "ai_draft_reply",
    ).length,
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
      ...(skippedSteps.length ? { skippedSteps } : {}),
    },
  };
}

class MissingPinnedSource extends Error {}
