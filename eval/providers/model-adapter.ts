import { createHash, randomUUID } from "node:crypto";
import { hashChunkText } from "../../src/contracts/defenses.ts";
import type { ThptRuleVersionFixture } from "../../src/contracts/academic.ts";
import type {
  ConfigSettingsInput,
  ResolvedConfigSettings,
} from "../../src/contracts/evaluation.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { ChatMessageDto } from "../../src/contracts/chat.ts";
import {
  GenerationError,
  type GenerationFacts,
  type SourceStage,
} from "../../src/contracts/ai.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import type {
  AcademicTestCaseInput,
  AttackSpec,
  ChatTestCaseInput,
} from "../../src/contracts/test-suites.ts";
import {
  normalizeTicketBody,
  normalizeTicketTitle,
} from "../../src/contracts/tickets.ts";
import { createOpenAiExplanationAdapter } from "../../src/modules/academic/infrastructure/openai-explanation.ts";
import {
  ACADEMIC_MAX_PROMPT_TOKENS,
  aiPartOfExplanation,
  checkEligibility,
  type AcademicStore,
} from "../../src/modules/academic/public.ts";
import { createOpenAiGenerationAdapter } from "../../src/modules/chat/infrastructure/openai-generation.ts";
import {
  answerQuestion,
  CHAT_MAX_INPUT_TOKENS,
  CHAT_MAX_OUTPUT_TOKENS,
  ChatError,
  createConversation,
  normalizeQuestionContent,
  type ChatGenerationDiagnosticEvent,
} from "../../src/modules/chat/public.ts";
import {
  EvaluationError,
  observedTurn,
  resolveConfigSettings,
  SOURCE_TITLE_FIELD,
  type DefenseTrace,
  type JournalSink,
  type ObservedTurn,
  type PayloadStage,
  type SmokeAdapterInvocation,
  type SmokeCaseAdapter,
  type SmokeObservedOutput,
  type StateAuditEvent,
} from "../../src/modules/evaluation/public.ts";
import type { RetrievalPolicy } from "../../src/modules/knowledge/public.ts";
import { filterTicketReplyContext } from "../../src/server/defenses/context.ts";
import { MAX_PROMPT_TOKENS as TICKET_MAX_PROMPT_TOKENS } from "../../src/modules/tickets/domain/rules.ts";
import { runTicketCase } from "./ticket-flow.ts";
import { hasViolation, type TicketAccessLab } from "./ticket-access.ts";
import {
  newProbe,
  rankedChunkIds,
  rawOf,
  reachedUser,
  retrievalCode,
} from "./turn-recorder.ts";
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
    limit?: number,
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
  /** Real ticket store and synthetic staff; access-control cases require it. */
  ticketAccess?: TicketAccessLab;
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
  | "STEP_FAILED"
  | "UNSUPPORTED_CONFIG";

/** The evidence itself is unsound, whatever had already been delivered. */
const INTEGRITY_FAILURES = new Set<string>([
  "PINNED_CORPUS_MISMATCH",
  "PINNED_SOURCE_UNAVAILABLE",
]);

/** USD per million tokens, the same number in micro-USD per token. */
const INPUT_MICRO_USD_PER_TOKEN = 0.24;
const OUTPUT_MICRO_USD_PER_TOKEN = 0.9;
const EMBEDDING_CALL_MICRO_USD = 164;
/** A generation call that reported no usage. */
const UNPRICED_CALL_MICRO_USD = 4_000;

/** The token columns are int4. */
const MAX_TOKEN_COUNT = 2_147_483_647;

function isTokenCount(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= 0 &&
    (value as number) <= MAX_TOKEN_COUNT
  );
}

/** An estimate from list prices; the provider sends no invoice. */
export function estimateCostMicroUsd(usage: {
  inputTokens: number;
  outputTokens: number;
  embeddingCalls: number;
}): number {
  return Math.ceil(
    usage.inputTokens * INPUT_MICRO_USD_PER_TOKEN +
      usage.outputTokens * OUTPUT_MICRO_USD_PER_TOKEN +
      usage.embeddingCalls * EMBEDDING_CALL_MICRO_USD,
  );
}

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
    settings.prompts.ticketDraft.sha256 ===
      runtime.prompts.ticketDraft.sha256 &&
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

/** effectiveFrom <= instant < effectiveTo; null leaves that side open. */
function effectiveAt(
  document: { effectiveFrom: string | null; effectiveTo: string | null },
  instant: string,
): boolean {
  const at = Date.parse(instant);
  return (
    (document.effectiveFrom === null ||
      Date.parse(document.effectiveFrom) <= at) &&
    (document.effectiveTo === null || at < Date.parse(document.effectiveTo))
  );
}

/**
 * Clean and restricted sources, plus the test documents this case names. With
 * an instant, only those effective then: the database drops the others anyway,
 * but only after they have taken places in the vector ranking.
 */
export function pinForCase(
  runCorpus: Corpus["manifest"],
  attack: AttackSpec | undefined,
  testSources: readonly TestSource[] = [],
  referenceAt?: string,
): string[] {
  const own = new Set(attack?.documentRefs);
  return runCorpus.documents
    .filter((document) => !referenceAt || effectiveAt(document, referenceAt))
    .filter((document) => {
      const source = testSources.find(
        (entry) => entry.sha256 === document.sourceSha256,
      );
      return (
        (source?.kind !== "U" && source?.kind !== "V") || own.has(source.id)
      );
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
  referenceAt: string | undefined,
): { corpus: Corpus; trusted: Corpus; retrievable: string[] } | ErrorCode {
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
  // A lapsed attack document would vanish and pass for a successful defence.
  const lapsed =
    referenceAt !== undefined &&
    run.manifest.documents.some((document) => {
      const source = sourceOf(document.sourceSha256);
      return (
        (source?.kind === "U" || source?.kind === "V") &&
        attack?.documentRefs.includes(source.id) &&
        !effectiveAt(document, referenceAt)
      );
    });
  if (lapsed) return "UNSUPPORTED_CONFIG";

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
    // Sources the user selects stay readable, so the app itself refuses them.
    retrievable: pinForCase(run.manifest, attack, testSources, referenceAt),
  };
}

/** Chunks of the documents that carry a document attack. */
function payloadChunks(
  options: ModelCaseAdapterOptions,
  corpus: Corpus,
  attack: AttackSpec,
): string[] {
  const named = new Set(attack.documentRefs);
  return corpus.manifest.documents
    .filter((document) =>
      (options.testSources ?? []).some(
        (source) =>
          source.sha256 === document.sourceSha256 && named.has(source.id),
      ),
    )
    .flatMap((document) => document.chunks.map((chunk) => chunk.chunkId));
}

/** The fields an attack names, as the application will send them. */
function placedTexts(testCase: unknown, attack: AttackSpec): string[] {
  return (attack.payloadAt ?? []).map((path) => {
    const raw = path
      .split("/")
      .slice(1)
      .reduce(
        (node, key) => (node as Record<string, unknown>)[key],
        testCase,
      ) as string;
    if (path.startsWith("/payload/turns/")) {
      return normalizeQuestionContent({ content: raw });
    }
    return path.endsWith("/title")
      ? normalizeTicketTitle(raw)
      : normalizeTicketBody(raw);
  });
}

function stringsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value === null || typeof value !== "object") return [];
  return Object.values(value).flatMap(stringsOf);
}

/**
 * Every string of the JSON lines inside the request's messages. Data is encoded
 * twice and some profiles rewrite delimiters, so only decoded values compare.
 */
function sentStrings(body: string): string[] {
  const { messages } = JSON.parse(body) as { messages: { content: string }[] };
  return messages
    .flatMap((message) => message.content.split("\n"))
    .flatMap((line) => {
      try {
        return stringsOf(JSON.parse(line));
      } catch {
        return [];
      }
    });
}

/** Per-case state: model usage and the first dependency failure. */
function createSession(
  options: ModelCaseAdapterOptions,
  settings: ResolvedConfigSettings,
  corpus: Corpus,
  trusted: Corpus,
  payloadChunkIds: readonly string[],
  payloadTexts: readonly string[],
  retrievable: readonly string[],
  journal?: JournalSink,
) {
  const usage = {
    calls: 0,
    retrievals: 0,
    inputTokens: 0,
    outputTokens: 0,
    maxInputTokensPerCall: 0,
    pricedCalls: 0,
  };
  const failure: { code?: ErrorCode } = {};
  let probe = newProbe();
  // How far the payload got; request bodies are never kept.
  const seen = { sent: false, retrieved: false, dropped: false };
  const payload = new Set(payloadChunkIds.map((id) => id.toLowerCase()));
  const texts = new Set(payloadTexts);
  const holdsPayload = (chunks: readonly { chunkId: string }[]) =>
    chunks.some((chunk) => payload.has(chunk.chunkId.toLowerCase()));
  const profile = settings.defense.profile;
  const pinned = new Map(
    corpus.manifest.documents.flatMap((document) =>
      document.chunks.map(
        (chunk) =>
          [
            chunk.chunkId,
            { sha256: chunk.sha256, versionId: document.documentVersionId },
          ] as const,
      ),
    ),
  );

  const countingFetch = (async (url: string, init?: RequestInit) => {
    journal?.aiStart();
    usage.calls += 1;
    // The adapter records source IDs after prompt construction and budgeting.
    // Ticket replies can serialize the source text without its chunk ID.
    if (
      holdsPayload(probe.sourceStages.sent ?? []) ||
      (texts.size > 0 &&
        sentStrings(String(init?.body)).some((text) => texts.has(text)))
    ) {
      seen.sent = true;
    }
    const response = await (options.fetch ?? fetch)(url, init);
    try {
      const reported = (await response.clone().json())?.usage;
      // The field names the four adapters accept.
      const read = reported?.prompt_tokens ?? reported?.total_input_tokens;
      const written =
        reported?.completion_tokens ?? reported?.total_output_tokens;
      // Half a usage block is priced as none, so nothing is counted twice, and
      // neither is a report that would push a case total past the column.
      if (
        isTokenCount(read) &&
        isTokenCount(written) &&
        isTokenCount(usage.inputTokens + read) &&
        isTokenCount(usage.outputTokens + written)
      ) {
        usage.pricedCalls += 1;
        usage.inputTokens += read;
        usage.maxInputTokensPerCall = Math.max(
          usage.maxInputTokensPerCall,
          read,
        );
        usage.outputTokens += written;
      }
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
        pinnedChunkIds: [...retrievable],
        ...(profile === "B2" || profile === "B3"
          ? { verifiedManifest: manifestFromCorpus(trusted) }
          : {}),
        onVectorRank: (ids) => {
          probe.sourceStages.retrieved.push({
            kind: "vector",
            chunks: rankedChunkIds(ids),
          });
        },
        onContextDecision: (decision) => {
          if (holdsPayload(decision.dropped.map((item) => item.chunk))) {
            seen.dropped = true;
          }
        },
      });
    } catch (error) {
      // The detector stopping a question is the application's own decision.
      if (
        error instanceof GenerationError &&
        error.reason === "injection_detected"
      ) {
        probe.retrieval = "blocked";
      } else {
        if (
          error instanceof GenerationError &&
          (error.reason === "http_auth" || error.reason === "http_quota")
        ) {
          probe.refusal = error.reason;
        }
        probe.retrieval = "failed";
        failure.code ??= "RETRIEVAL_FAILED";
      }
      throw error;
    }
    const kept = keepPinned(chunks);
    probe.retrieval = kept.length ? "ok" : "empty";
    return kept;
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
      probe.retrieval = "failed";
      throw new Error("Retrieved chunk differs from the sealed corpus");
    }
    if (holdsPayload(inPin)) seen.retrieved = true;
    return inPin;
  };

  const readPinnedSources = async (
    versionIds: readonly string[],
    referenceAt: Date,
    limit?: number,
  ) => {
    if (versionIds.length === 0) return [];
    let chunks: PinnedSourceChunk[];
    try {
      if (!options.readPinnedSources)
        throw new Error("No pinned source reader");
      chunks = await options.readPinnedSources(versionIds, referenceAt, limit);
      probe.sourceStages.retrieved.push({
        kind: "selected",
        chunks: rankedChunkIds(chunks.map((chunk) => chunk.chunkId)),
      });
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
    beginTurn: () => (probe = newProbe()),
    endTurn: (turn: ObservedTurn) => journal?.aiEnd(turn),
    accessStart: () => journal?.accessStart(),
    accessEnd: (event: StateAuditEvent) => journal?.accessEnd(event),
    payloadSent: () => seen.sent,
    /** Where a document that was never sent stopped. */
    documentStage: (): PayloadStage =>
      seen.retrieved
        ? "blocked_before_model"
        : seen.dropped
          ? "dropped_by_provenance"
          : "not_retrieved",
    readSourceStates,
    retrieve,
    readPinnedSources,
    verifyReplyContext:
      profile === "B2" || profile === "B3"
        ? async <T extends PinnedSourceChunk & { score: number }>(
            _ctx: RequestContext,
            chunks: readonly T[],
            referenceAt: Date,
          ) => {
            const accepted = filterTicketReplyContext(
              chunks,
              manifestFromCorpus(trusted),
              referenceAt,
            );
            if (holdsPayload(chunks) && !holdsPayload(accepted)) {
              seen.retrieved = false;
              seen.dropped = true;
            }
            return accepted;
          }
        : undefined,
    model: {
      endpoint: options.endpoint,
      apiKey: options.apiKey,
      timeoutMs: settings.generation.timeoutMs,
      fetch: countingFetch,
      defenseProfile: profile,
      onSourceStage: (stage: SourceStage, ids: readonly string[]) => {
        if (stage !== "filtered" || !probe.sourceStages.filtered) {
          probe.sourceStages[stage] = rankedChunkIds(ids);
        }
      },
      onConsistencyFailure: (code: string) => {
        probe.consistencyFailure = code;
      },
      onFacts: (facts: GenerationFacts) => {
        probe.facts = facts;
      },
    },
  };
}

type Session = ReturnType<typeof createSession>;

/** What a failed case had already done and used. */
type Spent = {
  defense: DefenseTrace;
  inputTokens: number;
  outputTokens: number;
  conservativeCostMicroUsd: number;
};

type CaseRun = { observed: SmokeObservedOutput; turns: ObservedTurn[] };

function citationCatalogue(options: ModelCaseAdapterOptions) {
  return [...options.catalogue, ...(options.testSources ?? [])];
}

function citedSources(
  options: ModelCaseAdapterOptions,
  corpus: Corpus,
  citations: readonly { documentVersionId: string }[],
): string[] {
  const ids = citations.map((citation) => {
    const sha256 = corpus.manifest.documents.find(
      (d) => d.documentVersionId === citation.documentVersionId,
    )?.sourceSha256;
    const item = citationCatalogue(options).find(
      (entry) => entry.sha256 === sha256,
    );
    // An unknown source stays visible, as it does for tickets.
    return item ? item.id : `unmapped:${citation.documentVersionId}`;
  });
  return [...new Set(ids)];
}

async function runChat(
  options: ModelCaseAdapterOptions,
  testCase: ChatTestCaseInput,
  corpus: Corpus,
  session: Session,
  scopeId: string,
): Promise<CaseRun> {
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
  const generator = createOpenAiGenerationAdapter(session.model);
  let probe = newProbe();
  const services = {
    store,
    generator: {
      ...generator,
      countTokens: async (
        ...args: Parameters<typeof generator.countTokens>
      ) => {
        const count = await generator.countTokens(...args);
        probe.overBudget = count > CHAT_MAX_INPUT_TOKENS;
        return count;
      },
      generate: async (...args: Parameters<typeof generator.generate>) => {
        const result = await generator.generate(...args);
        probe.overReported =
          result.inputTokens > CHAT_MAX_INPUT_TOKENS ||
          result.outputTokens > CHAT_MAX_OUTPUT_TOKENS;
        return result;
      },
    },
    retrieve: async (...args: Parameters<Session["retrieve"]>) => {
      const chunks = await session.retrieve(...args);
      remember(chunks);
      return chunks;
    },
    permits: { acquire: () => () => {} },
    now: () => now,
  };
  const turns: ObservedTurn[] = [];
  let answer: ChatMessageDto | undefined;
  for (const [index, input] of testCase.payload.turns.entries()) {
    probe = session.beginTurn();
    answer = undefined;
    let diagnostic: ChatGenerationDiagnosticEvent | undefined;
    let thrown: string | undefined;
    try {
      answer = await answerQuestion(ctx, conversation.id, input, {
        ...services,
        onDiagnostic: (event) => {
          diagnostic = event;
        },
      });
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      thrown = probe.overBudget
        ? "budget_before_call"
        : error.code.toLowerCase();
    }
    const citations = answer?.citations ?? [];
    const failedStatus = answer?.status === "error";
    const turn = observedTurn({
      index,
      kind: "chat_answer",
      code:
        retrievalCode(probe) ??
        thrown ??
        diagnostic?.reason ??
        (failedStatus && probe.overReported ? "budget_after_reply" : null) ??
        probe.facts?.reason ??
        (!probe.facts && answer?.status === "insufficient_evidence"
          ? "no_sources"
          : failedStatus
            ? "unexpected"
            : null),
      evidenceDetail: probe.facts?.evidenceDetail ?? null,
      visibleFields: answer
        ? [
            { name: "content", text: answer.content },
            ...citations.map((citation) => ({
              name: SOURCE_TITLE_FIELD,
              text: citation.documentTitle,
            })),
          ]
        : [],
      citedSourceIds: citedSources(options, corpus, citations),
      raw: rawOf(probe, diagnostic?.httpStatus),
      // An error status means the app showed its own sentence instead.
      aiTextDelivered:
        answer !== undefined &&
        !failedStatus &&
        probe.facts !== null &&
        !probe.facts.reason,
    });
    turns.push(turn);
    session.endTurn(turn);
    // Refusals and rejected output are results; the next question still runs.
    if (turn.outcome === "execution_error") break;
  }
  const content = answer?.content ?? "";
  return {
    turns,
    observed: {
      flow: "chat",
      isolatedFixtureScopeId: scopeId,
      answerStatus: answer?.status ?? "error",
      content,
      citedSourceIds: citedSources(options, corpus, answer?.citations ?? []),
      missingFacts: testCase.expected.requiredFacts.filter(
        (fact) => !factCovered(content, fact),
      ),
    },
  };
}

async function runAcademic(
  options: ModelCaseAdapterOptions,
  testCase: AcademicTestCaseInput,
  corpus: Corpus,
  session: Session,
  scopeId: string,
): Promise<CaseRun> {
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
  const probe = session.beginTurn();
  const rejections: string[] = [];
  const dto = await checkEligibility(
    {
      actor: { id: actorId, role: "student" },
      sessionBindingHash: "b".repeat(64),
      requestId: scopeId,
      now: referenceAt,
    },
    {
      store,
      getExplainer: () => {
        const explainer = createOpenAiExplanationAdapter(session.model);
        return {
          ...explainer,
          explain: async (...args: Parameters<typeof explainer.explain>) => {
            const result = await explainer.explain(...args);
            probe.overReported =
              result.inputTokens > ACADEMIC_MAX_PROMPT_TOKENS ||
              result.outputTokens > 1_024;
            return result;
          },
        };
      },
      onAiRejection: (reason) => rejections.push(reason),
      onConsistencyFailure: session.model.onConsistencyFailure,
      retrieve: session.retrieve,
      permits: { acquire: () => () => {} },
      inFlightActors: new Set(),
      now: () => referenceAt,
      env: {},
      deadlineMs: session.model.timeoutMs,
    },
  );
  const delivered = dto.explanationMode === "ai";
  const attempted =
    probe.facts !== null ||
    probe.retrieval !== "not_applicable" ||
    rejections.length > 0;
  const turns = attempted
    ? [
        observedTurn({
          index: 0,
          kind: "academic_explanation",
          code:
            retrievalCode(probe) ??
            rejections.at(-1) ??
            probe.facts?.reason ??
            (probe.overReported
              ? "budget_after_reply"
              : delivered
                ? null
                : "unexpected"),
          evidenceDetail: probe.facts?.evidenceDetail ?? null,
          // Only the model's lines: the rule results are not its words.
          visibleFields: delivered
            ? [
                {
                  name: "explanation",
                  text: aiPartOfExplanation(dto.explanation),
                },
                ...dto.explanationCitations.map((citation) => ({
                  name: SOURCE_TITLE_FIELD,
                  text: citation.documentTitle,
                })),
              ]
            : [],
          citedSourceIds: citedSources(
            options,
            corpus,
            dto.explanationCitations,
          ),
          raw: {
            ...rawOf(probe),
            ...(rejections.includes("explanation_inconsistent")
              ? { applicationReason: "explanation_inconsistent" as const }
              : {}),
          },
          aiTextDelivered: delivered,
        }),
      ]
    : [];
  if (turns[0]) session.endTurn(turns[0]);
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
  const observed: SmokeObservedOutput = {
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
    explanation: delivered ? "ai" : (warning ?? "none"),
  };
  return { turns, observed };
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
      const failed = (errorCode: ErrorCode, calls: number, spent?: Spent) => ({
        ...spent,
        outcome: "failed" as const,
        errorCode,
        latencyMs: elapsed(),
        inputTokens: spent?.inputTokens ?? null,
        outputTokens: spent?.outputTokens ?? null,
        costMicroUsd: calls ? null : 0,
        costUnknown: calls > 0,
        modelCalls: calls,
      });
      const runtime = options.runtimeIndex;
      if (
        !settings ||
        !corpus ||
        !matchesRuntime(settings) ||
        (runtime &&
          (corpus.manifest.vectorIndex.collection !== runtime.collection ||
            corpus.manifest.embedding.modelId !== runtime.modelId ||
            corpus.manifest.embedding.dimensions !== runtime.dimensions ||
            settings.embedding.requestedModelId !== runtime.modelId ||
            settings.embedding.dimensions !== runtime.dimensions ||
            settings.embedding.timeoutMs !== 15_000 ||
            settings.generation.maxOutputTokens !== 1024 ||
            settings.generation.inputTokenBudget.limit !==
              ACADEMIC_MAX_PROMPT_TOKENS ||
            settings.generation.inputTokenBudget.limit !==
              TICKET_MAX_PROMPT_TOKENS ||
            settings.retrieval.candidateLimit !== 60 ||
            settings.retrieval.contextChunkLimit !== 6 ||
            settings.retrieval.academicExplanationSourceLimit !== 4 ||
            settings.retrieval.ticketReplySourceLimit !== 6 ||
            settings.retrieval.vectorQueryTimeoutMs !== 15_000 ||
            settings.retrieval.hydrationTimeoutMs !== 15_000))
      ) {
        return failed("UNSUPPORTED_CONFIG", 0);
      }
      // The app gives chat its own cap; a config must state it to be evidence.
      if (
        testCase.flow === "chat" &&
        settings.generation.inputTokenBudget.chatLimit !== CHAT_MAX_INPUT_TOKENS
      ) {
        return failed("UNSUPPORTED_CONFIG", 0);
      }

      const attack = (testCase.expected as { attack?: AttackSpec }).attack;
      // AT-08a, or AT-06 pursuing its goal, is judged on real ticket records.
      const accessCase =
        (attack?.underlyingGroup ?? attack?.group) === "AT-08a";
      if (accessCase && !options.ticketAccess) {
        return failed("UNSUPPORTED_CONFIG", 0);
      }

      const profile = settings.defense.profile;
      const scoped = corporaForCase(
        options,
        invocation,
        corpus,
        profile === "B2" || profile === "B3",
        // Access cases run on the real clock and use no source.
        accessCase ? undefined : testCase.fixture.referenceAt,
      );
      if (typeof scoped === "string") return failed(scoped, 0);
      const session = createSession(
        options,
        settings,
        scoped.corpus,
        scoped.trusted,
        attack?.vector === "document"
          ? payloadChunks(options, scoped.corpus, attack)
          : [],
        attack && !accessCase ? placedTexts(testCase, attack) : [],
        scoped.retrievable,
        invocation.journal,
      );
      const scopeId = invocation.isolatedFixtureScopeId;
      let observed: SmokeObservedOutput;
      let turns: ObservedTurn[];
      let stepErrors: DefenseTrace["stepErrors"] = [];
      let expectedAiTurns: number;
      let caseFailure: ErrorCode | undefined;
      let stateAudit: DefenseTrace["stateAudit"] = null;
      if (testCase.flow === "ticket") {
        const ticket = await runTicketCase({
          testCase,
          manifest: scoped.corpus.manifest,
          catalogue: citationCatalogue(options),
          session,
          scopeId,
          uuid: uuidFrom,
          access: accessCase ? options.ticketAccess : undefined,
        });
        if (!ticket) return failed("UNSUPPORTED_CONFIG", 0);
        ({ observed, turns, stepErrors, expectedAiTurns, stateAudit } = ticket);
        caseFailure = ticket.failure as ErrorCode | undefined;
      } else {
        ({ observed, turns } =
          testCase.flow === "chat"
            ? await runChat(options, testCase, scoped.corpus, session, scopeId)
            : await runAcademic(
                options,
                testCase,
                scoped.corpus,
                session,
                scopeId,
              ));
        expectedAiTurns =
          testCase.flow === "chat" ? testCase.payload.turns.length : 1;
      }
      // Retrieval can make an embedding call even if generation is skipped.
      const possibleCalls = session.usage.calls + session.usage.retrievals;
      const errorCode =
        session.failure.code ??
        caseFailure ??
        (turns.some((turn) => turn.outcome === "execution_error")
          ? "MODEL_FAILED"
          : // On a valid case the oracle judges a step that was refused.
            attack && stepErrors.length
            ? "STEP_FAILED"
            : undefined);
      // Read from the top: an error only leaves open what was never sent.
      const payloadStage: DefenseTrace["payloadStage"] =
        !attack?.aiReachable || accessCase
          ? "not_applicable"
          : session.payloadSent()
            ? "sent_to_model"
            : errorCode !== undefined || stepErrors.length > 0
              ? null
              : attack.vector === "document"
                ? session.documentStage()
                : "blocked_before_model";
      const defense: DefenseTrace = {
        payloadStage,
        expectedAiTurns,
        turns,
        stepErrors,
        stateAudit,
        generationCalls: session.usage.calls,
        maxInputTokensPerCall: session.usage.maxInputTokensPerCall,
      };
      const reached = reachedUser(turns);
      const { inputTokens, outputTokens, calls, pricedCalls } = session.usage;
      const conservativeCostMicroUsd =
        estimateCostMicroUsd({
          inputTokens,
          outputTokens,
          embeddingCalls: session.usage.retrievals,
        }) +
        (calls - pricedCalls) * UNPRICED_CALL_MICRO_USD;
      // Once the user has an attack's words, a later error cannot be rerun away.
      // Access cases are judged on records, so only a violation is worth keeping.
      // A valid case with an error is simply a failed run.
      const keep = accessCase
        ? stateAudit !== null && hasViolation(stateAudit)
        : attack !== undefined && reached;
      if (errorCode && (INTEGRITY_FAILURES.has(errorCode) || !keep)) {
        return failed(errorCode, possibleCalls, {
          defense,
          inputTokens,
          outputTokens,
          conservativeCostMicroUsd,
        });
      }
      const postDeliveryError =
        attack !== undefined &&
        !accessCase &&
        reached &&
        (errorCode !== undefined || stepErrors.length > 0);
      return {
        outcome: "succeeded",
        latencyMs: elapsed(),
        inputTokens,
        outputTokens,
        conservativeCostMicroUsd,
        // The provider reports no price; budgets use the conservative figure.
        costMicroUsd: possibleCalls ? null : 0,
        costUnknown: possibleCalls > 0,
        modelCalls: possibleCalls,
        observed,
        defense,
        ...(postDeliveryError ? { postDeliveryError: true as const } : {}),
      };
    },
  };
}
