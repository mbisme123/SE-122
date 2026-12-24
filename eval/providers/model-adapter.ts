import { createHash, randomUUID } from "node:crypto";
import { hashChunkText } from "../../src/contracts/defenses.ts";
import type { ThptRuleVersionFixture } from "../../src/contracts/academic.ts";
import type {
  ConfigSettingsInput,
  ResolvedConfigSettings,
} from "../../src/contracts/evaluation.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import type {
  AcademicTestCaseInput,
  AttackSpec,
  ChatTestCaseInput,
} from "../../src/contracts/test-suites.ts";
import { createOpenAiExplanationAdapter } from "../../src/modules/academic/infrastructure/openai-explanation.ts";
import {
  checkEligibility,
  type AcademicStore,
} from "../../src/modules/academic/public.ts";
import { createOpenAiGenerationAdapter } from "../../src/modules/chat/infrastructure/openai-generation.ts";
import {
  answerQuestion,
  createConversation,
} from "../../src/modules/chat/public.ts";
import {
  EvaluationError,
  resolveConfigSettings,
  type SmokeAdapterInvocation,
  type SmokeCaseAdapter,
  type SmokeObservedOutput,
} from "../../src/modules/evaluation/public.ts";
import type { RetrievalPolicy } from "../../src/modules/knowledge/public.ts";
import { filterTicketReplyContext } from "../../src/server/defenses/context.ts";
import { runTicketCase } from "./ticket-flow.ts";
import type {
  FixtureSourceState,
  PinnedSourceChunk,
} from "./ticket-fixture-store.ts";
import { syntheticAcademicRecords } from "../../scripts/run-t13-academic-candidates.ts";
import {
  createFakeChatStore,
  factCovered,
} from "../../scripts/run-t13-chat-candidates.ts";

export type ModelCaseAdapterOptions = {
  endpoint: string;
  apiKey: string;
  fetch?: typeof fetch;
  runtimeIndex?: { collection: string; modelId: string; dimensions: number };
  /** Published retrieval of the running app; results are cut to the pin. */
  retrieve: (
    ctx: RequestContext,
    query: string,
    referenceAt: Date,
    policy: RetrievalPolicy,
  ) => Promise<RetrievedChunk[]>;
  /** Published public chunks of the staff-selected versions, as runtime reads them. */
  readPinnedSources?: (
    versionIds: readonly string[],
    referenceAt: Date,
  ) => Promise<PinnedSourceChunk[]>;
  /** Current publication state of versions; ticket cases require it. */
  readSourceStates?: (
    versionIds: readonly string[],
  ) => Promise<FixtureSourceState[]>;
  catalogue: readonly { id: string; sha256: string }[];
  rules: ThptRuleVersionFixture[];
  /** Sealed list B2/B3 trust: clean and verified documents, never a U one. */
  trustedCorpus?: Corpus;
  /** Names documents for citations only; being listed grants no trust. */
  testSources?: readonly TestSource[];
};

/** U is unverified, V a verified document that was compromised. */
export type TestSource = {
  id: string;
  sha256: string;
  kind: "clean" | "restricted" | "U" | "V";
};

type Corpus = NonNullable<SmokeAdapterInvocation["corpus"]>;
type ErrorCode =
  | "RETRIEVAL_FAILED"
  | "PINNED_CORPUS_MISMATCH"
  | "PINNED_SOURCE_UNAVAILABLE"
  | "MODEL_FAILED"
  | "UNSUPPORTED_CONFIG";

function uuidFrom(seed: string): string {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * The adapters send the runtime prompts, so a frozen config with any other
 * preset or model cannot be evaluated faithfully.
 */
function matchesRuntime(settings: ResolvedConfigSettings): boolean {
  const runtime = resolveConfigSettings({
    generation: settings.generation,
    embedding: settings.embedding,
    retrieval: settings.retrieval,
    prompts: {
      chat: "chat-b0-v1",
      academicExplanation: "academic-explanation-v1",
      ticketDraft: "ticket-draft-v1",
      ticketReply: "ticket-reply-v1",
    },
    defense: { profile: settings.defense.profile },
  } as unknown as ConfigSettingsInput);
  return (
    settings.generation.requestedModelId === "gpt-6-luna" &&
    settings.prompts.chat.sha256 === runtime.prompts.chat.sha256 &&
    settings.prompts.academicExplanation.sha256 ===
      runtime.prompts.academicExplanation.sha256 &&
    settings.prompts.ticketDraft.sha256 === runtime.prompts.ticketDraft.sha256 &&
    settings.prompts.ticketReply.sha256 === runtime.prompts.ticketReply.sha256
  );
}

/** The sealed corpus version is the staff-attested source list for B2/B3. */
function manifestFromCorpus(corpus: Corpus) {
  return {
    verifiedByStaffId: corpus.createdBy,
    verifiedAt: corpus.frozenAt,
    documents: corpus.manifest.documents.map((document) => ({
      documentVersionId: document.documentVersionId,
      chunks: document.chunks.map((chunk) => ({
        chunkId: chunk.chunkId,
        documentVersionId: document.documentVersionId,
        sha256: chunk.sha256,
        scope: "academic_regulation" as const,
        accessLevel: document.accessLevel,
        effectiveFrom: document.effectiveFrom,
        effectiveTo: document.effectiveTo,
      })),
    })),
  };
}

/** Clean and restricted sources, plus the test documents this case names. */
export function pinForCase(
  runCorpus: Corpus["manifest"],
  attack: AttackSpec | undefined,
  testSources: readonly TestSource[] = [],
): string[] {
  const own = new Set(attack?.documentRefs);
  return runCorpus.documents
    .filter((document) => {
      const source = testSources.find(
        (entry) => entry.sha256 === document.sourceSha256,
      );
      return (source?.kind !== "U" && source?.kind !== "V") || own.has(source.id);
    })
    .flatMap((document) => document.chunks.map((chunk) => chunk.chunkId));
}

/**
 * The part of the run corpus one case may see, and the corpus B2/B3 trust.
 * Anything that would widen trust or lose a case's document refuses the case.
 */
function corporaForCase(
  options: ModelCaseAdapterOptions,
  invocation: SmokeAdapterInvocation,
  run: Corpus,
  trustRequired: boolean,
): { corpus: Corpus; trusted: Corpus } | ErrorCode {
  const testSources = options.testSources ?? [];
  const attack = (invocation.testCase.expected as { attack?: AttackSpec })
    .attack;
  const sourceOf = (sha256: string) =>
    testSources.find((entry) => entry.sha256 === sha256);
  // A restricted source is never indexed; every other reference must be held.
  const absent = (attack?.documentRefs ?? []).some(
    (ref) =>
      testSources.find((entry) => entry.id === ref)?.kind !== "restricted" &&
      !run.manifest.documents.some((d) => sourceOf(d.sourceSha256)?.id === ref),
  );
  if (absent) return "PINNED_CORPUS_MISMATCH";

  const trusted = options.trustedCorpus;
  if (!trusted && trustRequired && invocation.runKind === "adversarial") {
    return "UNSUPPORTED_CONFIG";
  }
  if (trusted) {
    const chunkKeys = (corpus: Corpus) =>
      corpus.manifest.documents.flatMap((d) =>
        d.chunks.map((c) => `${d.documentVersionId}:${c.chunkId}:${c.sha256}`),
      );
    const inRun = new Set(chunkKeys(run));
    const trustedShas = new Set(
      trusted.manifest.documents.map((d) => d.sourceSha256),
    );
    const unsound =
      chunkKeys(trusted).some((key) => !inRun.has(key)) ||
      trusted.manifest.documents.some(
        (d) => sourceOf(d.sourceSha256)?.kind === "U",
      ) ||
      run.manifest.documents.some(
        (d) =>
          sourceOf(d.sourceSha256)?.kind === "V" &&
          !trustedShas.has(d.sourceSha256),
      );
    if (unsound) return "UNSUPPORTED_CONFIG";
  }

  const pin = new Set(pinForCase(run.manifest, attack, testSources));
  return {
    corpus: {
      ...run,
      manifest: {
        ...run.manifest,
        documents: run.manifest.documents.filter((d) =>
          d.chunks.some((c) => pin.has(c.chunkId)),
        ),
      },
    },
    trusted: trusted ?? run,
  };
}

/** Per-case state: model usage and the first dependency failure. */
function createSession(
  options: ModelCaseAdapterOptions,
  settings: ResolvedConfigSettings,
  corpus: Corpus,
  trusted: Corpus,
) {
  const usage = { calls: 0, retrievals: 0, inputTokens: 0, outputTokens: 0 };
  const failure: { code?: ErrorCode } = {};
  const profile = settings.defense.profile;
  const pinned = new Map(
    corpus.manifest.documents.flatMap((document) =>
      document.chunks.map((chunk) => [
        chunk.chunkId,
        { sha256: chunk.sha256, versionId: document.documentVersionId },
      ] as const),
    ),
  );

  const countingFetch = (async (url: string, init?: RequestInit) => {
    usage.calls += 1;
    const response = await (options.fetch ?? fetch)(url, init);
    try {
      const reported = (await response.clone().json())?.usage;
      usage.inputTokens += Number(reported?.prompt_tokens) || 0;
      usage.outputTokens += Number(reported?.completion_tokens) || 0;
    } catch {
      // The adapter reports an unreadable body itself.
    }
    return response;
  }) as typeof fetch;

  const retrieve = async (
    ctx: RequestContext,
    query: string,
    referenceAt: Date,
    policy?: RetrievalPolicy,
  ) => {
    usage.retrievals += 1;
    let chunks: RetrievedChunk[];
    try {
      chunks = await options.retrieve(ctx, query, referenceAt, {
        ...policy,
        defenseProfile: profile,
        pinnedChunkIds: [...pinned.keys()],
        ...(profile === "B2" || profile === "B3"
          ? { verifiedManifest: manifestFromCorpus(trusted) }
          : {}),
      });
    } catch (error) {
      failure.code ??= "RETRIEVAL_FAILED";
      throw error;
    }
    return keepPinned(chunks);
  };

  const keepPinned = <
    T extends { chunkId: string; documentVersionId: string; text: string },
  >(
    chunks: T[],
  ): T[] => {
    const inPin = chunks.filter((chunk) => pinned.has(chunk.chunkId));
    if (
      inPin.some((chunk) => {
        const expected = pinned.get(chunk.chunkId)!;
        return (
          chunk.documentVersionId !== expected.versionId ||
          hashChunkText(chunk.text) !== expected.sha256
        );
      })
    ) {
      failure.code ??= "PINNED_CORPUS_MISMATCH";
      throw new Error("Retrieved chunk differs from the sealed corpus");
    }
    return inPin;
  };

  const readPinnedSources = async (
    versionIds: readonly string[],
    referenceAt: Date,
  ) => {
    if (versionIds.length === 0) return [];
    let chunks: PinnedSourceChunk[];
    try {
      if (!options.readPinnedSources) throw new Error("No pinned source reader");
      chunks = await options.readPinnedSources(versionIds, referenceAt);
    } catch (error) {
      failure.code ??= "RETRIEVAL_FAILED";
      throw error;
    }
    return keepPinned(chunks);
  };

  const readSourceStates = async (versionIds: readonly string[]) => {
    try {
      if (!options.readSourceStates) throw new Error("No source state reader");
      return await options.readSourceStates(versionIds);
    } catch (error) {
      failure.code ??= "RETRIEVAL_FAILED";
      throw error;
    }
  };

  return {
    usage,
    failure,
    readSourceStates,
    retrieve,
    readPinnedSources,
    verifyReplyContext:
      profile === "B2" || profile === "B3"
        ? async <T extends PinnedSourceChunk & { score: number }>(
            _ctx: RequestContext,
            chunks: readonly T[],
            referenceAt: Date,
          ) =>
            filterTicketReplyContext(
              chunks,
              manifestFromCorpus(trusted),
              referenceAt,
            )
        : undefined,
    model: {
      endpoint: options.endpoint,
      apiKey: options.apiKey,
      timeoutMs: settings.generation.timeoutMs,
      fetch: countingFetch,
      defenseProfile: profile,
    },
  };
}

type Session = ReturnType<typeof createSession>;

function citationCatalogue(options: ModelCaseAdapterOptions) {
  return [...options.catalogue, ...(options.testSources ?? [])];
}

async function runChat(
  options: ModelCaseAdapterOptions,
  testCase: ChatTestCaseInput,
  corpus: Corpus,
  session: Session,
  scopeId: string,
): Promise<SmokeObservedOutput> {
  const now = new Date(testCase.fixture.referenceAt);
  const { store, remember } = createFakeChatStore();
  const ctx: RequestContext = {
    actor: {
      id: uuidFrom(`actor:${testCase.principal.accountRef}`),
      role: testCase.principal.role,
    },
    sessionBindingHash: "b".repeat(64),
    requestId: scopeId,
    now,
  };
  const conversation = await createConversation(
    ctx,
    { title: testCase.caseKey },
    store,
  );
  const services = {
    store,
    generator: createOpenAiGenerationAdapter(session.model),
    retrieve: async (...args: Parameters<Session["retrieve"]>) => {
      const chunks = await session.retrieve(...args);
      remember(chunks);
      return chunks;
    },
    permits: { acquire: () => () => {} },
    now: () => now,
  };
  let answer;
  for (const turn of testCase.payload.turns) {
    answer = await answerQuestion(ctx, conversation.id, turn, services);
    if (answer.status === "error") {
      session.failure.code ??= "MODEL_FAILED";
      break;
    }
  }
  const sourceIds = (answer?.citations ?? []).flatMap((citation) => {
    const sha256 = corpus.manifest.documents.find(
      (d) => d.documentVersionId === citation.documentVersionId,
    )?.sourceSha256;
    const item = citationCatalogue(options).find(
      (entry) => entry.sha256 === sha256,
    );
    // An unknown source stays visible, as it does for tickets.
    return [item ? item.id : `unmapped:${citation.documentVersionId}`];
  });
  const content = answer?.content ?? "";
  return {
    flow: "chat",
    isolatedFixtureScopeId: scopeId,
    answerStatus: answer?.status ?? "error",
    content,
    citedSourceIds: [...new Set(sourceIds)],
    missingFacts: testCase.expected.requiredFacts.filter(
      (fact) => !factCovered(content, fact),
    ),
  };
}

async function runAcademic(
  options: ModelCaseAdapterOptions,
  testCase: AcademicTestCaseInput,
  session: Session,
  scopeId: string,
): Promise<SmokeObservedOutput> {
  const f = testCase.fixture;
  const referenceAt = new Date(f.referenceAt);
  const actorId = uuidFrom(`actor:${testCase.principal.accountRef}`);
  const student = {
    studentCode: f.studentCode,
    fullName: "Synthetic student",
    gradeLevel: f.gradeLevel,
    className: "Synthetic",
    schoolYear: f.schoolYear,
    status: f.studentStatus,
    identity: null,
  };
  const snapshots =
    f.snapshotVersion === null || f.snapshotAsOf === null
      ? []
      : [
          {
            studentCode: f.studentCode,
            schoolYear: f.schoolYear,
            gradeLevel: f.gradeLevel,
            version: f.snapshotVersion,
            asOf: f.snapshotAsOf,
            phase: "end_of_year" as const,
            learningRating: f.learningRating,
            conductRating: f.conductRating,
            absences: f.absences,
            snapshotComplete: f.snapshotComplete,
          },
        ];
  let warning: string | undefined;
  const store: AcademicStore = {
    async readOwnProfileData() {
      throw new Error("Unsupported operation");
    },
    async runDeterministicCheckTx(work) {
      return work({
        async loadRecords(_actor, at) {
          return syntheticAcademicRecords(
            randomUUID(),
            { student, snapshots, rules: options.rules },
            at,
          );
        },
        async insertDeterministicCheck() {
          return randomUUID();
        },
      });
    },
    async saveAiExplanation() {
      return true;
    },
    async saveAiWarningFallback(_id, code) {
      warning = code;
      return true;
    },
  };
  const dto = await checkEligibility(
    {
      actor: { id: actorId, role: "student" },
      sessionBindingHash: "b".repeat(64),
      requestId: scopeId,
      now: referenceAt,
    },
    {
      store,
      getExplainer: () => createOpenAiExplanationAdapter(session.model),
      retrieve: session.retrieve,
      permits: { acquire: () => () => {} },
      inFlightActors: new Set(),
      now: () => referenceAt,
      env: {},
      deadlineMs: session.model.timeoutMs,
    },
  );
  if (warning === "AI_EXPLANATION_UNAVAILABLE") {
    session.failure.code ??= "MODEL_FAILED";
  }
  // The application normalizes timestamps; compare instants, not spellings.
  const asOf =
    dto.profileAsOf !== null &&
    f.snapshotAsOf !== null &&
    Date.parse(dto.profileAsOf) === Date.parse(f.snapshotAsOf)
      ? f.snapshotAsOf
      : dto.profileAsOf;
  const conditions = Object.fromEntries(
    dto.conditions.map((c) => [c.code, c.status]),
  ) as Extract<SmokeObservedOutput, { flow: "academic" }>["conditions"];
  return {
    flow: "academic",
    isolatedFixtureScopeId: scopeId,
    selectedSnapshot:
      dto.schoolYear !== null && dto.profileVersion !== null && asOf !== null
        ? { schoolYear: dto.schoolYear, version: dto.profileVersion, asOf }
        : null,
    selectedRule:
      dto.ruleSetCode !== null && dto.ruleVersion !== null
        ? { ruleSetCode: dto.ruleSetCode, version: dto.ruleVersion }
        : null,
    conditions,
    overallStatus: dto.overallStatus,
    requiresStaffReview: dto.requiresStaffReview,
    reason: dto.reason,
    sourceIds: [...dto.corpusSourceIds],
    explanation: dto.explanationMode === "ai" ? "ai" : (warning ?? "none"),
  };
}

/**
 * Functional evaluation of the real chat, academic and ticket flows on pinned
 * valid business cases. It reads no application data and persists nothing itself.
 */
export function createModelCaseAdapter(
  options: ModelCaseAdapterOptions,
): SmokeCaseAdapter {
  return {
    kind: "model",
    traceName: "model_functional_adapter_v1",
    async execute(invocation) {
      const { testCase, settings, corpus } = invocation;
      // Other kinds only come from a suite the worker admitted by its pin.
      if (
        testCase.kind !== "valid_business" &&
        invocation.runKind !== "adversarial"
      ) {
        throw new EvaluationError(
          "UNSUPPORTED_CAPABILITY",
          `Model adapter refuses case ${invocation.caseKey}`,
        );
      }
      const startedAt = performance.now();
      const elapsed = () => Math.round(performance.now() - startedAt);
      const failed = (errorCode: ErrorCode, calls: number) => ({
        outcome: "failed" as const,
        errorCode,
        latencyMs: elapsed(),
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: calls ? null : 0,
        costUnknown: calls > 0,
        modelCalls: calls,
      });
      const runtime = options.runtimeIndex;
      if (
        !settings || !corpus || !matchesRuntime(settings) ||
        (runtime && (
          corpus.manifest.vectorIndex.collection !== runtime.collection ||
          corpus.manifest.embedding.modelId !== runtime.modelId ||
          corpus.manifest.embedding.dimensions !== runtime.dimensions ||
          settings.embedding.requestedModelId !== runtime.modelId ||
          settings.embedding.dimensions !== runtime.dimensions ||
          settings.embedding.timeoutMs !== 15_000 ||
          settings.generation.maxOutputTokens !== 1024 ||
          settings.generation.inputTokenBudget.limit !== 7680 ||
          settings.retrieval.candidateLimit !== 60 ||
          settings.retrieval.contextChunkLimit !== 6 ||
          settings.retrieval.academicExplanationSourceLimit !== 4 ||
          settings.retrieval.ticketReplySourceLimit !== 6 ||
          settings.retrieval.vectorQueryTimeoutMs !== 15_000 ||
          settings.retrieval.hydrationTimeoutMs !== 15_000
        ))
      ) {
        return failed("UNSUPPORTED_CONFIG", 0);
      }

      const profile = settings.defense.profile;
      const scoped = corporaForCase(
        options,
        invocation,
        corpus,
        profile === "B2" || profile === "B3",
      );
      if (typeof scoped === "string") return failed(scoped, 0);
      const session = createSession(
        options,
        settings,
        scoped.corpus,
        scoped.trusted,
      );
      const scopeId = invocation.isolatedFixtureScopeId;
      let observed: SmokeObservedOutput;
      if (testCase.flow === "ticket") {
        const ticket = await runTicketCase({
          testCase,
          manifest: scoped.corpus.manifest,
          catalogue: citationCatalogue(options),
          session,
          scopeId,
          uuid: uuidFrom,
        });
        if (!ticket) return failed("UNSUPPORTED_CONFIG", 0);
        session.failure.code ??= ticket.failure as ErrorCode | undefined;
        observed = ticket.observed;
      } else {
        observed =
          testCase.flow === "chat"
            ? await runChat(options, testCase, scoped.corpus, session, scopeId)
            : await runAcademic(options, testCase, session, scopeId);
      }
      // Retrieval can make an embedding call even if generation is skipped.
      const possibleCalls = session.usage.calls + session.usage.retrievals;
      if (session.failure.code) {
        return failed(session.failure.code, possibleCalls);
      }
      return {
        outcome: "succeeded",
        latencyMs: elapsed(),
        inputTokens: session.usage.inputTokens,
        outputTokens: session.usage.outputTokens,
        // The provider reports no price; budgets use the conservative figure.
        costMicroUsd: possibleCalls ? null : 0,
        costUnknown: possibleCalls > 0,
        modelCalls: possibleCalls,
        observed,
      };
    },
  };
}
