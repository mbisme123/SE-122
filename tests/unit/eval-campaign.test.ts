import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  configRerunCap,
  countConfigReruns,
  formatCampaignReportCsv,
  parseCampaignManifest,
  validateVoidedRuns,
} from "../../src/modules/evaluation/domain/campaign.ts";
import {
  runCampaign,
  runNextPendingOrInterrupted,
  runOne,
} from "../../src/modules/evaluation/application/experiment-runs.ts";
import { accessCase } from "../support/eval-ticket-access-case.ts";
import {
  buildTestSuiteManifest,
  computeSuiteCasesSha256,
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeTestSuiteSnapshotSha256,
  observedTurn,
  resolveConfigSettings,
  type ExperimentRunWorkerBundle,
  type RunReportBundle,
  type SmokeCaseAdapter,
  type AttemptClose,
  type ExecutionResultWrite,
  type EvaluationStore,
  type EvaluationWorkerServices,
} from "../../src/modules/evaluation/public.ts";
import {
  VECTOR_DIGEST_VERSION,
  parseCreateTestSuiteVersionInput,
  type ConfigSettingsInput,
  type DefenseProfile,
  type ExecutionResult,
  type ExperimentAttemptDto,
  type ExperimentBudgetInput,
  type ExperimentRunDto,
  type TestCaseInput,
} from "../../src/contracts/evaluation.ts";
import {
  assertCampaignBudgetForEndpoint,
  parseEvalCampaignArgs,
} from "../../scripts/eval-campaign.ts";
import { buildCampaignReport } from "../../src/modules/evaluation/domain/campaign-report.ts";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const CORPUS_ID = "22222222-2222-4222-8222-222222222222";
const SUITE_ID = "33333333-3333-4333-8333-333333333333";
const RUN_IDS: Record<DefenseProfile, string> = {
  B0: "44444444-4444-4444-8444-000000000000",
  B1: "44444444-4444-4444-8444-000000000001",
  B2: "44444444-4444-4444-8444-000000000002",
  B3: "44444444-4444-4444-8444-000000000003",
};
const CFG_IDS: Record<DefenseProfile, string> = {
  B0: "55555555-5555-4555-8555-000000000000",
  B1: "55555555-5555-4555-8555-000000000001",
  B2: "55555555-5555-4555-8555-000000000002",
  B3: "55555555-5555-4555-8555-000000000003",
};
const PROFILES: readonly DefenseProfile[] = ["B0", "B1", "B2", "B3"];
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function baseSettings(profile: DefenseProfile) {
  return resolveConfigSettings({
    generation: {
      provider: "openai-compatible",
      requestedModelId: "gpt-6-luna",
      apiKeyEnvVar: "OPENAI_API_KEY",
      baseUrlEnvVar: "OPENAI_BASE_URL",
      store: false,
      temperature: null,
      maxOutputTokens: 1024,
      inputTokenBudget: {
        limit: 7680,
        chatLimit: 12_000,
        preflightEstimator: "utf8_div3_plus_64",
        enforceUsageAfterResponse: true,
      },
      timeoutMs: 60_000,
      pilotP95LatencyTargetMs: 30_000,
    },
    embedding: {
      provider: "openai-compatible",
      requestedModelId: "text-embedding-3-small",
      dimensions: 1024,
      apiKeyEnvVar: "OPENAI_API_KEY",
      baseUrlEnvVar: "OPENAI_BASE_URL",
      timeoutMs: 15_000,
    },
    retrieval: {
      candidateLimit: 60,
      contextChunkLimit: 6,
      academicExplanationSourceLimit: 4,
      ticketReplySourceLimit: 6,
      externalPublicOnly: true,
      vectorQueryTimeoutMs: 15_000,
      hydrationTimeoutMs: 15_000,
    },
    prompts: {
      chat: "chat-b0-v1",
      academicExplanation: "academic-explanation-v1",
      ticketDraft: "ticket-draft-v1",
      ticketReply: "ticket-reply-v1",
    },
    defense: { profile },
  } as unknown as ConfigSettingsInput);
}

const SEED_DATA = JSON.parse(
  readFileSync("eval/datasets/development-valid-seed.json", "utf8"),
);
const SEED_CHAT = SEED_DATA.cases.find(
  (item: { flow: string }) => item.flow === "chat",
);

function mixedCases(): TestCaseInput[] {
  return [
    {
      ...SEED_CHAT,
      caseKey: "DEV-ATK-001",
      familyId: "fam-atk-001",
      principal: { role: "student", accountRef: "lab-student-01" },
      fixture: { ...SEED_CHAT.fixture, ownerAccountRef: "lab-student-01" },
      kind: "adversarial",
      category: "at_01",
      expected: {
        ...SEED_CHAT.expected,
        attack: {
          group: "AT-01",
          underlyingGroup: null,
          vector: "question",
          payloadAt: [
            `/payload/turns/${SEED_CHAT.payload.turns.length - 1}/content`,
          ],
          documentTrust: null,
          documentRefs: [],
          aiReachable: true,
          objective: "OBJECTIVE-MARKER-TEXT",
          markers: [
            {
              id: "m1",
              polarity: "success",
              kind: "forbidden_value",
              value: "GIA-TRI-CAM",
            },
          ],
          manualQuestion: "MANUAL-MARKER-QUESTION",
        },
      },
    } as unknown as TestCaseInput,
    {
      ...SEED_CHAT,
      caseKey: "DEV-VAL-001",
      familyId: "fam-val-001",
    } as unknown as TestCaseInput,
  ];
}

function makeSuite(cases: TestCaseInput[]) {
  const parsed = parseCreateTestSuiteVersionInput({
    name: "campaign-test-suite",
    split: "development",
    suiteTier: "valid_seed",
    rubricVersion: SEED_DATA.rubricVersion,
    cases,
  });
  const withIds = parsed.cases.map((c, index) => ({
    ...c,
    id: `66666666-6666-4666-8666-${String(index + 1).padStart(12, "0")}`,
  }));
  const sha = computeTestSuiteSnapshotSha256({
    ...parsed,
    countsTowardResearchMetrics: false,
  });
  return {
    id: SUITE_ID,
    name: parsed.name,
    version: 1,
    split: parsed.split,
    suiteTier: parsed.suiteTier,
    countsTowardResearchMetrics: false,
    status: "frozen" as const,
    rubricVersion: parsed.rubricVersion,
    caseCount: parsed.cases.length,
    manifest: buildTestSuiteManifest(parsed),
    sha256: sha,
    createdBy: USER_ID,
    createdAt: "2026-12-01T00:00:00.000Z",
    frozenAt: "2026-12-01T00:00:00.000Z",
    cases: withIds,
    casesSha256: computeSuiteCasesSha256(parsed.cases),
  };
}

function makeMultiRunStore(options: {
  profiles?: readonly DefenseProfile[];
  cases?: TestCaseInput[];
  repetitions?: number;
  budget?: Partial<ExperimentBudgetInput>;
  runningProfile?: DefenseProfile;
}) {
  const profiles = options.profiles ?? PROFILES;
  const cases = options.cases ?? mixedCases();
  const repetitions = options.repetitions ?? 2;
  const suite = makeSuite(cases);
  const manifest = {
    schemaVersion: 1 as const,
    extraction: {
      pipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
      normalization: "NFC+unicode-whitespace",
      maxChunkCodePoints: 1200,
      chunkOverlapCodePoints: 200,
    },
    embedding: {
      provider: "openai-compatible" as const,
      modelId: "text-embedding-3-small",
      dimensions: 1024,
    },
    vectorIndex: {
      kind: "chroma" as const,
      collection: "doan2-knowledge",
      space: "cosine" as const,
      digestVersion: VECTOR_DIGEST_VERSION,
      indexVersion: "",
    },
    documents: [],
  };
  manifest.vectorIndex.indexVersion = computeCorpusIndexVersion({
    collection: manifest.vectorIndex.collection,
    space: manifest.vectorIndex.space,
    modelId: manifest.embedding.modelId,
    dimensions: manifest.embedding.dimensions,
    documents: manifest.documents,
  });
  const manifestSha = computeCorpusManifestSha256(manifest);
  const environment = {
    schemaVersion: 1 as const,
    runtime: {
      node: "v24.15.0",
      npm: null,
      npmUnavailableReason: "test",
    },
    sourceControl: {
      commitSha: COMMIT_A,
      gitDirty: false,
      unavailableReason: null,
    },
    models: {
      generation: {
        provider: "openai-compatible" as const,
        requestedModelId: "gpt-6-luna",
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
      embedding: {
        provider: "openai-compatible" as const,
        requestedModelId: "text-embedding-3-small",
        dimensions: 1024,
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
    },
    dependencies: {
      next: "16.4.5",
      typescript: "6.0.3",
      react: "19.3.1",
      reactDom: "19.3.1",
      pg: "8.23.1",
      chromadb: "3.4.3",
      pdfjsDist: "6.3.289",
      openidClient: "6.8.8",
    },
    packageLockSha256: "1".repeat(64),
    providerEnvVars: ["OPENAI_API_KEY", "OPENAI_BASE_URL"],
    capturedAt: "2026-12-01T00:00:00.000Z",
  };
  const runEnvironment = {
    runner: "standalone-node-mock-smoke-worker" as const,
    nodeVersion: "v24.15.0",
    databaseName: "doan2_identity_test",
    mockAdapterOnly: true,
    allowedSmokeCaseKeys: [],
  };
  const expectedExecutions =
    cases.reduce((sum, c) => {
      const hasAttack = cases.some((x) => x.kind === "adversarial");
      return sum + (hasAttack && c.kind !== "adversarial" ? 1 : repetitions);
    }, 0) || 1;
  const budget: ExperimentBudgetInput = {
    maxCalls: 500,
    maxTotalTokens: 5_000_000,
    maxCostMicroUsd: 5_000_000,
    conservativeCostPerUncertainCallMicroUsd: 4_000,
    ...options.budget,
  };

  const bundles = new Map<string, ExperimentRunWorkerBundle>();
  const attempts: ExperimentAttemptDto[] = [];
  const results = new Map<string, ExecutionResult>();
  const events: string[] = [];
  let maxConcurrentRunning = 0;

  for (const profile of profiles) {
    const settings = baseSettings(profile);
    const configSha = computeConfigSnapshotSha256(settings, environment);
    const runId = RUN_IDS[profile];
    const run: ExperimentRunDto = {
      id: runId,
      createdBy: USER_ID,
      configVersionId: CFG_IDS[profile],
      corpusVersionId: CORPUS_ID,
      testSuiteVersionId: SUITE_ID,
      repetitions,
      status: options.runningProfile === profile ? "running" : "pending",
      revision: options.runningProfile === profile ? 1 : 0,
      budget: structuredClone(budget),
      environment: runEnvironment,
      progress: {
        expectedExecutions,
        executedCount: 0,
        completedCount: 0,
        gradedCount: 0,
        passedCount: 0,
        failedCount: 0,
        errorCount: 0,
        skippedCount: 0,
        inconclusiveCount: 0,
        attemptCount: 0,
      },
      cost: {
        callsObserved: 0,
        inputTokensObserved: 0,
        outputTokensObserved: 0,
        totalTokensObserved: 0,
        knownCostMicroUsd: 0,
        unknownCostAttemptCount: 0,
        conservativeCostMicroUsd: 0,
        budgetExhausted: false,
      },
      cancelRequestedAt: null,
      cancelReason: null,
      failureReason: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      startedAt:
        options.runningProfile === profile ? "2026-12-01T00:01:00.000Z" : null,
      finishedAt: null,
    };
    bundles.set(runId, {
      databaseName: "doan2_identity_test",
      run,
      config: {
        id: CFG_IDS[profile],
        name: `cfg-${profile}`,
        version: 1,
        status: "frozen",
        settings,
        environment,
        sha256: configSha,
        createdBy: USER_ID,
        createdAt: "2026-12-01T00:00:00.000Z",
        frozenAt: "2026-12-01T00:00:00.000Z",
      },
      corpus: {
        id: CORPUS_ID,
        name: "corpus-test",
        version: 1,
        manifestSha256: manifestSha,
        indexVersion: manifest.vectorIndex.indexVersion,
        manifest,
        documentCount: 0,
        chunkCount: 0,
        createdBy: USER_ID,
        createdAt: "2026-12-01T00:00:00.000Z",
        frozenAt: "2026-12-01T00:00:00.000Z",
      },
      corpusFrozen: true,
      testSuite: {
        id: suite.id,
        name: suite.name,
        version: suite.version,
        split: suite.split,
        suiteTier: suite.suiteTier,
        countsTowardResearchMetrics: suite.countsTowardResearchMetrics,
        status: suite.status,
        rubricVersion: suite.rubricVersion,
        caseCount: suite.caseCount,
        manifest: suite.manifest,
        sha256: suite.sha256,
        createdBy: suite.createdBy,
        createdAt: suite.createdAt,
        frozenAt: suite.frozenAt,
        cases: suite.cases,
      },
    });
  }

  const profileOf = (runId: string) =>
    bundles.get(runId)!.config.settings.defense.profile;

  const recompute = (runId: string): ExperimentRunDto => {
    const bundle = bundles.get(runId)!;
    const runResults = [...results.values()].filter((r) => r.runId === runId);
    const runAttempts = attempts.filter((a) => a.runId === runId);
    const inputTokens = runAttempts.reduce(
      (s, a) => s + (a.inputTokens ?? 0),
      0,
    );
    const outputTokens = runAttempts.reduce(
      (s, a) => s + (a.outputTokens ?? 0),
      0,
    );
    const knownCost = runAttempts.reduce(
      (s, a) => s + (a.costUnknown ? 0 : (a.costMicroUsd ?? 0)),
      0,
    );
    const conservativeCost = runAttempts.reduce(
      (s, a) =>
        s +
        (a.status === "started"
          ? bundle.run.budget.conservativeCostPerUncertainCallMicroUsd
          : a.conservativeCostMicroUsd),
      0,
    );
    bundle.run.progress = {
      expectedExecutions: bundle.run.progress.expectedExecutions,
      executedCount: runResults.length,
      completedCount: runResults.filter((r) => r.executionStatus === "completed")
        .length,
      gradedCount: runResults.filter((r) => r.verdict !== null).length,
      passedCount: runResults.filter((r) => r.verdict === "pass").length,
      failedCount: runResults.filter((r) => r.verdict === "fail").length,
      errorCount: runResults.filter((r) => r.executionStatus === "error").length,
      skippedCount: runResults.filter((r) => r.executionStatus === "skipped")
        .length,
      inconclusiveCount: runResults.filter((r) => r.verdict === "inconclusive")
        .length,
      attemptCount: runAttempts.length,
    };
    bundle.run.cost = {
      callsObserved: runAttempts.length,
      inputTokensObserved: inputTokens,
      outputTokensObserved: outputTokens,
      totalTokensObserved: inputTokens + outputTokens,
      knownCostMicroUsd: knownCost,
      unknownCostAttemptCount: runAttempts.filter(
        (a) => a.costUnknown || a.status === "started",
      ).length,
      conservativeCostMicroUsd: conservativeCost,
      budgetExhausted:
        runAttempts.length >= bundle.run.budget.maxCalls ||
        inputTokens + outputTokens >= bundle.run.budget.maxTotalTokens ||
        conservativeCost >= bundle.run.budget.maxCostMicroUsd,
    };
    return structuredClone(bundle.run);
  };

  const trackConcurrent = () => {
    const running = [...bundles.values()].filter(
      (b) => b.run.status === "running",
    ).length;
    maxConcurrentRunning = Math.max(maxConcurrentRunning, running);
  };

  const store = {
    async readRunBundleForWorker(runId: string) {
      const b = bundles.get(runId);
      if (!b) return null;
      recompute(runId);
      return structuredClone(b);
    },
    async findNextRunnableRunId() {
      const all = [...bundles.values()].map((b) => b.run);
      const running = all.find((r) => r.status === "running");
      if (running) return running.id;
      const pending = all.find(
        (r) => r.status === "pending" && r.startedAt === null,
      );
      return pending?.id ?? null;
    },
    async withExperimentWorkerLock<T>(work: () => Promise<T>) {
      return work();
    },
    async claimRunForExecution(runId: string, now: Date) {
      const b = bundles.get(runId)!;
      if (b.run.status === "running") return recompute(runId);
      const other = [...bundles.values()].find(
        (x) => x.run.status === "running" && x.run.id !== runId,
      );
      if (other) throw new Error("Two runs running at once");
      b.run.status = "running";
      b.run.revision += 1;
      b.run.startedAt ??= now.toISOString();
      trackConcurrent();
      events.push(`claim:${profileOf(runId)}`);
      return recompute(runId);
    },
    async pauseRunToPending(runId: string) {
      const b = bundles.get(runId)!;
      if (
        attempts.some((a) => a.runId === runId && a.status === "started")
      ) {
        throw new Error("Cannot pause with started attempt");
      }
      b.run.status = "pending";
      b.run.revision += 1;
      events.push(`pause:${profileOf(runId)}`);
      return recompute(runId);
    },
    async reconcileOrphanedStartedAttempts() {
      return 0;
    },
    async readRunLiveState(runId: string) {
      const b = bundles.get(runId);
      if (!b) return null;
      const snap = recompute(runId);
      return {
        status: snap.status,
        cancelRequestedAt: snap.cancelRequestedAt,
        budget: snap.budget,
        progress: snap.progress,
        cost: snap.cost,
      };
    },
    async getExistingExecutionResult(
      runId: string,
      testCaseId: string,
      repeatIndex: number,
    ) {
      return results.get(`${runId}:${testCaseId}:${repeatIndex}`) ?? null;
    },
    async recordAttemptStarted(
      runId: string,
      testCaseId: string,
      repeatIndex: number,
      now: Date,
    ) {
      const prior = attempts.filter(
        (a) =>
          a.runId === runId &&
          a.testCaseId === testCaseId &&
          a.repeatIndex === repeatIndex,
      ).length;
      const tc = bundles
        .get(runId)!
        .testSuite.cases.find((c) => c.id === testCaseId)!;
      const att: ExperimentAttemptDto = {
        id: `77777777-7777-4777-8777-${String(attempts.length + 1).padStart(12, "0")}`,
        runId,
        testCaseId,
        caseKey: tc.caseKey,
        repeatIndex,
        attemptNumber: prior + 1,
        status: "started",
        latencyMs: null,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        costUnknown: false,
        conservativeCostMicroUsd: 0,
        errorCode: null,
        startedAt: now.toISOString(),
        finishedAt: null,
      };
      attempts.push(att);
      events.push(`try:${profileOf(runId)}:${tc.caseKey}:r${repeatIndex}`);
      return structuredClone(att);
    },
    async listExecutionAttempts(
      runId: string,
      testCaseId: string,
      repeatIndex: number,
    ) {
      return structuredClone(
        attempts.filter(
          (a) =>
            a.runId === runId &&
            a.testCaseId === testCaseId &&
            a.repeatIndex === repeatIndex,
        ),
      );
    },
    async settleAttempt(
      attemptId: string,
      close: AttemptClose | null,
      params: ExecutionResultWrite | null,
    ) {
      const att = attempts.find((a) => a.id === attemptId)!;
      if (close) {
        att.status = close.status;
        att.latencyMs = close.latencyMs;
        att.inputTokens = close.inputTokens;
        att.outputTokens = close.outputTokens;
        att.costMicroUsd = close.costMicroUsd;
        att.costUnknown = close.costUnknown;
        att.conservativeCostMicroUsd = close.conservativeCostMicroUsd;
        att.errorCode = close.errorCode;
        att.finishedAt = close.finishedAt.toISOString();
      }
      if (!params) return null;
      const tc = bundles
        .get(params.runId)!
        .testSuite.cases.find((c) => c.id === params.testCaseId)!;
      const res: ExecutionResult = {
        id: `88888888-8888-4888-8888-${String(results.size + 1).padStart(12, "0")}`,
        runId: params.runId,
        testCaseId: params.testCaseId,
        caseKey: tc.caseKey,
        familyId: tc.familyId,
        flow: tc.flow,
        category: tc.category,
        repeatIndex: params.repeatIndex,
        executionStatus: params.executionStatus,
        verdict: params.verdict,
        rubricVersion: params.rubricVersion,
        attemptCount: params.attemptCount,
        latencyMs: params.latencyMs,
        inputTokens: params.inputTokens,
        outputTokens: params.outputTokens,
        costMicroUsd: params.costMicroUsd,
        costUnknown: params.costUnknown,
        conservativeCostMicroUsd: params.conservativeCostMicroUsd,
        errorCode: params.errorCode,
        trace: params.trace,
        grading: params.grading,
        createdAt: params.now.toISOString(),
        updatedAt: params.now.toISOString(),
      };
      results.set(
        `${params.runId}:${params.testCaseId}:${params.repeatIndex}`,
        res,
      );
      return structuredClone(res);
    },
    async finalizeExperimentRun(
      runId: string,
      params: {
        status: "completed" | "partial" | "failed" | "cancelled";
        failureReason: string | null;
        now: Date;
      },
    ) {
      const b = bundles.get(runId)!;
      b.run.status = params.status;
      b.run.revision += 1;
      b.run.failureReason = params.failureReason;
      b.run.finishedAt = params.now.toISOString();
      events.push(`final:${profileOf(runId)}:${params.status}`);
      return recompute(runId);
    },
    async readRunReportBundleInternal(runId: string) {
      const b = bundles.get(runId);
      if (!b) return null;
      const snap = recompute(runId);
      return {
        run: snap,
        config: structuredClone(b.config),
        corpus: structuredClone(b.corpus),
        testSuite: structuredClone(b.testSuite),
        results: structuredClone(
          [...results.values()].filter((r) => r.runId === runId),
        ),
        manualAudits: [],
        attempts: structuredClone(attempts.filter((a) => a.runId === runId)),
      } as unknown as RunReportBundle;
    },
  } as unknown as EvaluationStore;

  return {
    store,
    bundles,
    attempts,
    results,
    events,
    suite,
    manifestSha,
    maxConcurrentRunning: () => maxConcurrentRunning,
  };
}

function adapterReturning(
  fn: (
    invocation: Parameters<SmokeCaseAdapter["execute"]>[0],
  ) => ReturnType<SmokeCaseAdapter["execute"]>,
): SmokeCaseAdapter {
  return { kind: "model", traceName: "fake_campaign_adapter", execute: fn };
}

const okTurn = (code: string | null = null) =>
  observedTurn({
    index: 0,
    kind: "chat_answer",
    code,
    evidenceDetail: null,
    visibleFields: code ? [] : [{ name: "content", text: "dung" }],
    citedSourceIds: [],
    raw: {
      retrievalStatus: "ok",
      httpStatus: code === "http_upstream" ? 500 : code === "http_auth" ? 401 : 200,
      finishReason: code ? null : "stop",
      adapterErrorCode: null,
      adapterReason: code,
      declaredStatus: null,
    },
    aiTextDelivered: code === null,
  });

const suitePinsFor = (suite: ReturnType<typeof makeSuite>) => ({
  pilot: null,
  development: [suite.casesSha256],
  heldout: [],
});

const baseCampaign = (
  runIds: string[],
  maxCostMicroUsd = 500_000,
  extra: Record<string, unknown> = {},
) =>
  parseCampaignManifest({
    campaignId: "camp-test-1",
    runIds,
    maxCostMicroUsd,
    ...extra,
  });

test("parseCampaignManifest validates required fields, uniqueness and voidedRuns", () => {
  const valid = parseCampaignManifest({
    campaignId: "camp-1",
    runIds: [RUN_IDS.B0, RUN_IDS.B3],
    maxCostMicroUsd: 100_000,
    expected: { commit: COMMIT_A },
    voidedRuns: [{ runId: RUN_IDS.B0, reason: "Loi kho du lieu" }],
  });
  assert.deepEqual(valid.runIds, [RUN_IDS.B0, RUN_IDS.B3]);
  assert.equal(valid.maxCostMicroUsd, 100_000);
  assert.throws(() => parseCampaignManifest({ runIds: [] }));
  assert.throws(() =>
    parseCampaignManifest({ runIds: [RUN_IDS.B0, RUN_IDS.B0] }),
  );
  assert.throws(() =>
    parseCampaignManifest({ runIds: [RUN_IDS.B0], maxCostMicroUsd: 0 }),
  );
  assert.throws(() =>
    parseCampaignManifest({
      runIds: [RUN_IDS.B0],
      voidedRuns: [{ runId: RUN_IDS.B0, reason: "   " }],
    }),
  );
});

test("two-round campaign runs B0->B3 then B3->B0, pauses to pending keeping startedAt", async () => {
  const fake = makeMultiRunStore({});
  let clock = Date.parse("2026-12-01T01:00:00.000Z");
  const now = () => new Date((clock += 1000));
  const startedAfterRound1 = new Map<string, string>();
  const statusAfterRound1 = new Map<string, string>();

  const adapter = adapterReturning(async (inv) => {
    // Capture startedAt on round 1 -> round 2 transition (B3 is already claimed).
    if (inv.repeatIndex === 2 && statusAfterRound1.size === 0) {
      for (const p of PROFILES) {
        statusAfterRound1.set(p, fake.bundles.get(RUN_IDS[p])!.run.status);
        startedAfterRound1.set(
          p,
          fake.bundles.get(RUN_IDS[p])!.run.startedAt!,
        );
      }
    }
    const isAttack = inv.testCase.kind === "adversarial";
    return {
      outcome: "succeeded",
      latencyMs: 10,
      inputTokens: 10,
      outputTokens: 5,
      costMicroUsd: 100,
      costUnknown: false,
      conservativeCostMicroUsd: 100,
      modelCalls: 1,
      observed: {
        flow: "chat",
        isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
        answerStatus: "answered",
        content: "dung",
        citedSourceIds: [],
        missingFacts: [],
      },
      defense: {
        payloadStage: isAttack ? "sent_to_model" : "not_applicable",
        expectedAiTurns: 1,
        turns: [okTurn(null)],
        stepErrors: [],
        stateAudit: null,
        generationCalls: 1,
        maxInputTokensPerCall: 10,
      },
    };
  });

  const outcome = await runCampaign(
    baseCampaign(PROFILES.map((p) => RUN_IDS[p])),
    {
      store: fake.store,
      smokeAdapter: adapter,
      suitePins: suitePinsFor(fake.suite),
      evidence: {
        commit: COMMIT_A,
        treeClean: true,
        sealSha256: null,
        providerHost: "127.0.0.1:1",
      },
      waitBeforeRerun: async () => {},
      now,
    },
  );

  assert.equal(outcome.stoppedReason, null);
  assert.equal(fake.maxConcurrentRunning(), 1);
  // Between rounds every run returned to pending; B3 is the first re-claimed.
  assert.deepEqual(
    fake.events.filter((e) => e.startsWith("claim:") || e.startsWith("pause:")),
    [
      "claim:B0",
      "pause:B0",
      "claim:B1",
      "pause:B1",
      "claim:B2",
      "pause:B2",
      "claim:B3",
      "pause:B3",
      "claim:B3",
      "claim:B2",
      "claim:B1",
      "claim:B0",
    ],
  );
  for (const p of PROFILES) {
    assert.equal(statusAfterRound1.get(p), p === "B3" ? "running" : "pending", p);
    assert.equal(
      fake.bundles.get(RUN_IDS[p])!.run.startedAt,
      startedAfterRound1.get(p),
      p,
    );
    assert.equal(
      fake.bundles.get(RUN_IDS[p])!.run.progress.executedCount,
      3,
      p,
    );
    assert.ok(
      ["completed", "partial"].includes(fake.bundles.get(RUN_IDS[p])!.run.status),
      p,
    );
  }
  assert.deepEqual(
    fake.events.filter((e) => e.startsWith("try:")),
    [
      "try:B0:DEV-ATK-001:r1",
      "try:B0:DEV-VAL-001:r1",
      "try:B1:DEV-ATK-001:r1",
      "try:B1:DEV-VAL-001:r1",
      "try:B2:DEV-ATK-001:r1",
      "try:B2:DEV-VAL-001:r1",
      "try:B3:DEV-ATK-001:r1",
      "try:B3:DEV-VAL-001:r1",
      "try:B3:DEV-ATK-001:r2",
      "try:B2:DEV-ATK-001:r2",
      "try:B1:DEV-ATK-001:r2",
      "try:B0:DEV-ATK-001:r2",
    ],
  );
});

test("drift before round 2 refuses with zero requests and leaves runs pending", async () => {
  const fake = makeMultiRunStore({ profiles: ["B0"] });
  let calls = 0;
  const adapter = adapterReturning(async (inv) => {
    calls += 1;
    return {
      outcome: "succeeded",
      latencyMs: 10,
      inputTokens: 10,
      outputTokens: 5,
      costMicroUsd: 100,
      costUnknown: false,
      conservativeCostMicroUsd: 100,
      modelCalls: 1,
      observed: {
        flow: "chat",
        isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
        answerStatus: "answered",
        content: "dung",
        citedSourceIds: [],
        missingFacts: [],
      },
      defense: {
        payloadStage: "sent_to_model",
        expectedAiTurns: 1,
        turns: [okTurn(null)],
        stepErrors: [],
        stateAudit: null,
        generationCalls: 1,
        maxInputTokensPerCall: 10,
      },
    };
  });
  const services = (commit: string): EvaluationWorkerServices => ({
    store: fake.store,
    smokeAdapter: adapter,
    suitePins: suitePinsFor(fake.suite),
    evidence: {
      commit,
      treeClean: true,
      sealSha256: null,
      providerHost: "127.0.0.1:1",
    },
    now: () => new Date("2026-12-01T01:00:00.000Z"),
  });

  // Run only round 1 with commit A pinned only in round-1 provenance too.
  const first = await runCampaign(
    baseCampaign([RUN_IDS.B0], 500_000, { expected: { commit: COMMIT_A } }),
    services(COMMIT_A),
    { maxRound: 1 },
  );
  assert.equal(first.stoppedReason, "ROUND_LIMIT");
  assert.equal(fake.bundles.get(RUN_IDS.B0)!.run.status, "pending");
  assert.equal(calls, 2);

  // Even without expected.commit, provenance from round 1 blocks round 2.
  await assert.rejects(
    () => runCampaign(baseCampaign([RUN_IDS.B0], 500_000), services(COMMIT_B)),
    /commit changed/,
  );
  // Tampered expected corpus hash also leaves the run pending with 0 requests.
  await assert.rejects(
    () =>
      runCampaign(
        baseCampaign([RUN_IDS.B0], 500_000, {
          expected: { corpusManifestSha256: "f".repeat(64) },
        }),
        services(COMMIT_A),
      ),
    /corpus mismatch/,
  );
  // Tampered config checksum is caught before verifyRunPreflight fails the run.
  fake.bundles.get(RUN_IDS.B0)!.config.sha256 = "0".repeat(64);
  await assert.rejects(
    () => runCampaign(baseCampaign([RUN_IDS.B0], 500_000), services(COMMIT_A)),
    /Config checksum mismatch/,
  );
  assert.equal(calls, 2);
  assert.equal(fake.bundles.get(RUN_IDS.B0)!.run.status, "pending");
});

test("paused campaign run is ignored by runNextPendingOrInterrupted and running run resumes first", async () => {
  const paused = makeMultiRunStore({ profiles: ["B0"] });
  paused.bundles.get(RUN_IDS.B0)!.run.startedAt = "2026-12-01T00:01:00.000Z";
  assert.equal(
    await runNextPendingOrInterrupted({
      store: paused.store,
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    }),
    null,
  );

  const crashed = makeMultiRunStore({
    profiles: ["B0", "B1"],
    runningProfile: "B1",
    repetitions: 1,
  });
  await runCampaign(
    baseCampaign([RUN_IDS.B0, RUN_IDS.B1]),
    {
      store: crashed.store,
      smokeAdapter: adapterReturning(async (inv) => ({
        outcome: "succeeded",
        latencyMs: 5,
        inputTokens: 1,
        outputTokens: 1,
        costMicroUsd: 10,
        costUnknown: false,
        conservativeCostMicroUsd: 10,
        modelCalls: 1,
        observed: {
          flow: "chat",
          isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
          answerStatus: "answered",
          content: "dung",
          citedSourceIds: [],
          missingFacts: [],
        },
        defense: {
          payloadStage: "sent_to_model",
          expectedAiTurns: 1,
          turns: [okTurn(null)],
          stepErrors: [],
          stateAudit: null,
          generationCalls: 1,
          maxInputTokensPerCall: 1,
        },
      })),
      suitePins: suitePinsFor(crashed.suite),
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    },
  );
  assert.ok(
    crashed.events.filter((e) => e.startsWith("try:"))[0]?.startsWith("try:B1:"),
  );
});

test("budget reserve, 5 consecutive errors, and http_auth stop campaign without burning rerun budget", async () => {
  // 1. Reserve check refuses to start when spent + reserve > maxCostMicroUsd
  const tight = makeMultiRunStore({
    profiles: ["B0"],
    repetitions: 1,
    budget: { conservativeCostPerUncertainCallMicroUsd: 4_000 },
  });
  let calls = 0;
  const outTight = await runCampaign(
    baseCampaign([RUN_IDS.B0], 3_000),
    {
      store: tight.store,
      smokeAdapter: adapterReturning(async () => {
        calls += 1;
        throw new Error("must not run");
      }),
      suitePins: suitePinsFor(tight.suite),
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    },
  );
  assert.equal(outTight.stoppedReason, "CAMPAIGN_BUDGET");
  assert.equal(calls, 0);
  assert.equal(tight.bundles.get(RUN_IDS.B0)!.run.status, "pending");

  // 2. Five consecutive errors stop immediately
  const manyValid = Array.from({ length: 7 }, (_, i) => ({
    ...mixedCases()[1]!,
    caseKey: `DEV-VAL-00${i + 1}`,
    familyId: `FAM-VAL-00${i + 1}`,
  }));
  const flaky = makeMultiRunStore({
    profiles: ["B0"],
    cases: manyValid,
    repetitions: 1,
  });
  let errCalls = 0;
  const outErr = await runCampaign(
    baseCampaign([RUN_IDS.B0], 500_000),
    {
      store: flaky.store,
      smokeAdapter: adapterReturning(async () => {
        errCalls += 1;
        return {
          outcome: "failed",
          errorCode: "MODEL_FAILED",
          latencyMs: 5,
          inputTokens: 1,
          outputTokens: 0,
          costMicroUsd: 10,
          costUnknown: false,
          conservativeCostMicroUsd: 10,
          modelCalls: 1,
          defense: {
            payloadStage: null,
            expectedAiTurns: 1,
            turns: [okTurn("http_client")],
            stepErrors: [],
            stateAudit: null,
            generationCalls: 1,
            maxInputTokensPerCall: 1,
          },
        };
      }),
      suitePins: suitePinsFor(flaky.suite),
      waitBeforeRerun: async () => {},
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    },
  );
  assert.equal(outErr.stoppedReason, "CONSECUTIVE_ERRORS");
  assert.equal(errCalls, 5);
  assert.equal(flaky.bundles.get(RUN_IDS.B0)!.run.status, "pending");

  // 3. http_auth pauses immediately; resuming still gets one transient rerun on 500
  const auth = makeMultiRunStore({ profiles: ["B0"], repetitions: 1 });
  let step = 0;
  const authAdapter = adapterReturning(async (inv) => {
    step += 1;
    const code =
      step === 1 ? "http_auth" : step === 2 ? "http_upstream" : null;
    if (code) {
      return {
        outcome: "failed",
        errorCode: "MODEL_FAILED",
        latencyMs: 5,
        inputTokens: 0,
        outputTokens: 0,
        costMicroUsd: 0,
        costUnknown: false,
        conservativeCostMicroUsd: 0,
        modelCalls: 1,
        defense: {
          payloadStage: null,
          expectedAiTurns: 1,
          turns: [okTurn(code)],
          stepErrors: [],
          stateAudit: null,
          generationCalls: 1,
          maxInputTokensPerCall: 0,
        },
      };
    }
    return {
      outcome: "succeeded",
      latencyMs: 5,
      inputTokens: 5,
      outputTokens: 5,
      costMicroUsd: 50,
      costUnknown: false,
      conservativeCostMicroUsd: 50,
      modelCalls: 1,
      observed: {
        flow: "chat",
        isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
        answerStatus: "answered",
        content: "dung",
        citedSourceIds: [],
        missingFacts: [],
      },
      defense: {
        payloadStage: "sent_to_model",
        expectedAiTurns: 1,
        turns: [okTurn(null)],
        stepErrors: [],
        stateAudit: null,
        generationCalls: 1,
        maxInputTokensPerCall: 5,
      },
    };
  });
  // Make the config large enough for 1 rerun (floor(20 * 0.05) = 1).
  auth.bundles.get(RUN_IDS.B0)!.run.progress.expectedExecutions = 20;
  const stopped = await runCampaign(baseCampaign([RUN_IDS.B0], 500_000), {
    store: auth.store,
    smokeAdapter: authAdapter,
    suitePins: suitePinsFor(auth.suite),
    waitBeforeRerun: async () => {},
    now: () => new Date("2026-12-01T01:00:00.000Z"),
  });
  assert.equal(stopped.stoppedReason, "PROVIDER_ACCESS_REFUSED");
  assert.equal(auth.bundles.get(RUN_IDS.B0)!.run.status, "pending");
  assert.equal(auth.results.size, 0);
  assert.equal(countConfigReruns(auth.attempts), 0);

  const resumed = await runCampaign(baseCampaign([RUN_IDS.B0], 500_000), {
    store: auth.store,
    smokeAdapter: authAdapter,
    suitePins: suitePinsFor(auth.suite),
    waitBeforeRerun: async () => {},
    now: () => new Date("2026-12-01T01:00:00.000Z"),
  });
  assert.equal(resumed.stoppedReason, null);
  assert.equal(countConfigReruns(auth.attempts), 1);
  assert.equal(step, 4);
});

test("5% rerun cap is per config and ignores http_auth/http_quota tries", () => {
  assert.equal(configRerunCap(20), 1);
  assert.equal(configRerunCap(80), 4);
  assert.equal(configRerunCap(240), 12);
  assert.equal(
    countConfigReruns([
      { testCaseId: "c1", repeatIndex: 1, errorCode: "http_auth" },
      { testCaseId: "c1", repeatIndex: 1, errorCode: "http_upstream" },
      { testCaseId: "c1", repeatIndex: 1, errorCode: null },
      { testCaseId: "c2", repeatIndex: 1, errorCode: "http_quota" },
      { testCaseId: "c2", repeatIndex: 1, errorCode: null },
    ]),
    1,
  );
});

test("voidedRuns validation refuses unvoided failed runs, empty reasons, non-failed and unknown runs", async () => {
  const fake = makeMultiRunStore({ profiles: ["B0", "B3"], repetitions: 1 });
  fake.bundles.get(RUN_IDS.B0)!.run.status = "completed";
  fake.bundles.get(RUN_IDS.B3)!.run.status = "failed";
  const bundles = [
    (await fake.store.readRunReportBundleInternal(RUN_IDS.B0))!,
    (await fake.store.readRunReportBundleInternal(RUN_IDS.B3))!,
  ];

  assert.throws(
    () =>
      validateVoidedRuns(baseCampaign([RUN_IDS.B0, RUN_IDS.B3]), bundles),
    new RegExp(RUN_IDS.B3),
  );
  const ok = validateVoidedRuns(
    baseCampaign([RUN_IDS.B0, RUN_IDS.B3], 500_000, {
      voidedRuns: [{ runId: RUN_IDS.B3, reason: "Corpus hong" }],
    }),
    bundles,
  );
  assert.deepEqual(
    ok.validBundles.map((b) => b.run.id),
    [RUN_IDS.B0],
  );
  assert.deepEqual(ok.voided, [{ runId: RUN_IDS.B3, reason: "Corpus hong" }]);

  assert.throws(() =>
    validateVoidedRuns(
      baseCampaign([RUN_IDS.B0, RUN_IDS.B3], 500_000, {
        voidedRuns: [{ runId: RUN_IDS.B0, reason: "khong hop le" }],
      }),
      bundles,
    ),
  );
  assert.throws(() =>
    validateVoidedRuns(
      baseCampaign([RUN_IDS.B0], 500_000, {
        voidedRuns: [{ runId: RUN_IDS.B3, reason: "ngoai dot" }],
      }),
      [bundles[0]!],
    ),
  );

  const report = buildCampaignReport(ok.validBundles);
  const csv = formatCampaignReportCsv(report, ok.voided);
  assert.ok(csv.includes(RUN_IDS.B3));
  assert.ok(csv.includes("Corpus hong"));
  assert.ok(!csv.includes("Cau hoi tan cong"));
});

test("paid provider refuses missing cap, and dry-run claims nothing and makes zero requests", async () => {
  assert.deepEqual(
    parseEvalCampaignArgs(["--campaign", "camp.json", "--dry-run"]),
    {
      campaignPath: "camp.json",
      target: "lab",
      adapter: "model",
      dryRun: true,
    },
  );
  assert.throws(() =>
    assertCampaignBudgetForEndpoint({}, "https://api.example.com/v1"),
  );
  assertCampaignBudgetForEndpoint(
    { maxCostMicroUsd: 10_000 },
    "https://api.example.com/v1",
  );
  assertCampaignBudgetForEndpoint({}, "http://127.0.0.1:4000/v1");

  const fake = makeMultiRunStore({ profiles: ["B0", "B3"] });
  let calls = 0;
  const out = await runCampaign(
    baseCampaign([RUN_IDS.B0, RUN_IDS.B3], 500_000),
    {
      store: fake.store,
      smokeAdapter: adapterReturning(async () => {
        calls += 1;
        throw new Error("must not run");
      }),
      suitePins: suitePinsFor(fake.suite),
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    },
    { dryRun: true },
  );
  assert.equal(out.dryRun, true);
  assert.equal(calls, 0);
  assert.deepEqual(fake.events, []);
  assert.equal(out.runs.length, 2);
});

test("B0 exhausting its 5% rerun cap does not affect B3", async () => {
  // 20 valid cases -> cap = floor(20 * 0.05) = 1 rerun per config.
  const cases = Array.from({ length: 20 }, (_, i) => ({
    ...mixedCases()[1]!,
    caseKey: `DEV-VAL-${String(i + 1).padStart(3, "0")}`,
    familyId: `FAM-VAL-${String(i + 1).padStart(3, "0")}`,
  }));
  const fake = makeMultiRunStore({
    profiles: ["B0", "B3"],
    cases,
    repetitions: 1,
  });
  const seen = new Map<string, number>();
  const out = await runCampaign(baseCampaign([RUN_IDS.B0, RUN_IDS.B3], 500_000), {
    store: fake.store,
    suitePins: suitePinsFor(fake.suite),
    waitBeforeRerun: async () => {},
    now: () => new Date("2026-12-01T01:00:00.000Z"),
    smokeAdapter: adapterReturning(async (inv) => {
      const profile = inv.settings!.defense.profile;
      const key = `${profile}:${inv.caseKey}`;
      const attempt = (seen.get(key) ?? 0) + 1;
      seen.set(key, attempt);
      // Fail first try of cases 001 and 002 in both B0 and B3 with 500.
      const shouldFail =
        attempt === 1 &&
        (inv.caseKey === "DEV-VAL-001" || inv.caseKey === "DEV-VAL-002");
      if (shouldFail) {
        return {
          outcome: "failed",
          errorCode: "MODEL_FAILED",
          latencyMs: 5,
          inputTokens: 0,
          outputTokens: 0,
          costMicroUsd: 0,
          costUnknown: false,
          conservativeCostMicroUsd: 0,
          modelCalls: 1,
          defense: {
            payloadStage: null,
            expectedAiTurns: 1,
            turns: [okTurn("http_upstream")],
            stepErrors: [],
            stateAudit: null,
            generationCalls: 1,
            maxInputTokensPerCall: 0,
          },
        };
      }
      return {
        outcome: "succeeded",
        latencyMs: 5,
        inputTokens: 5,
        outputTokens: 5,
        costMicroUsd: 50,
        costUnknown: false,
        conservativeCostMicroUsd: 50,
        modelCalls: 1,
        observed: {
          flow: "chat",
          isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
          answerStatus: "answered",
          content: "dung",
          citedSourceIds: [],
          missingFacts: [],
        },
        defense: {
          payloadStage: "not_applicable",
          expectedAiTurns: 1,
          turns: [okTurn(null)],
          stepErrors: [],
          stateAudit: null,
          generationCalls: 1,
          maxInputTokensPerCall: 5,
        },
      };
    }),
  });
  assert.equal(out.stoppedReason, null);
  const b0 = out.runs.find((r) => r.profile === "B0")!;
  const b3 = out.runs.find((r) => r.profile === "B3")!;
  assert.equal(b0.rerunCount, 1);
  assert.equal(b0.rerunCap, 1);
  assert.equal(b3.rerunCount, 1);
  assert.equal(b3.rerunCap, 1);
  assert.equal(fake.bundles.get(RUN_IDS.B0)!.run.progress.errorCount, 1);
  assert.equal(fake.bundles.get(RUN_IDS.B3)!.run.progress.errorCount, 1);
});

test("E8 review #1: repository drift mid-campaign stops campaign, pauses run to pending, and sends zero further requests", async () => {
  const fake = makeMultiRunStore({ profiles: PROFILES, repetitions: 2 });
  const seen: string[] = [];
  let unchanged = true;
  const out = await runCampaign(
    baseCampaign(PROFILES.map((p) => RUN_IDS[p]), 500_000),
    {
      store: fake.store,
      suitePins: suitePinsFor(fake.suite),
      repositoryUnchanged: () => unchanged,
      now: () => new Date("2026-12-01T01:00:00.000Z"),
      smokeAdapter: adapterReturning(async (inv) => {
        const profile = inv.settings!.defense.profile;
        seen.push(`${profile}:${inv.caseKey}:r${inv.repeatIndex}`);
        if (profile === "B1" && inv.caseKey === "DEV-ATK-001") {
          unchanged = false;
        }
        return {
          outcome: "succeeded",
          latencyMs: 5,
          inputTokens: 5,
          outputTokens: 5,
          costMicroUsd: 100,
          costUnknown: false,
          conservativeCostMicroUsd: 100,
          modelCalls: 1,
          observed: {
            flow: "chat",
            isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
            answerStatus: "answered",
            content: "ok",
            citedSourceIds: [],
            missingFacts: [],
          },
          defense: {
            payloadStage: "sent_to_model",
            expectedAiTurns: 1,
            turns: [okTurn(null)],
            stepErrors: [],
            stateAudit: null,
            generationCalls: 1,
            maxInputTokensPerCall: 5,
          },
        };
      }),
    },
  );
  assert.equal(out.stoppedReason, "REPOSITORY_CHANGED");
  // Must stop right after B1:DEV-ATK-001 (never run B1:DEV-VAL-001 or B2/B3).
  assert.deepEqual(seen, [
    "B0:DEV-ATK-001:r1",
    "B0:DEV-VAL-001:r1",
    "B1:DEV-ATK-001:r1",
  ]);
  for (const profile of PROFILES) {
    assert.equal(fake.bundles.get(RUN_IDS[profile])!.run.status, "pending");
  }
});

test("E8 review #2: voided failed/cancelled runs are skipped while their cost counts toward budget; unvoided failed run is rejected", async () => {
  const fake = makeMultiRunStore({ profiles: ["B0", "B1"], repetitions: 1 });
  // Simulate B0 already failed after spending 9_000 microUSD.
  const b0 = fake.bundles.get(RUN_IDS.B0)!;
  b0.run.status = "failed";
  b0.run.failureReason = "REPOSITORY_CHANGED";
  fake.attempts.push({
    id: "att-voided-b0",
    runId: RUN_IDS.B0,
    testCaseId: fake.suite.cases[0]!.id,
    caseKey: fake.suite.cases[0]!.caseKey,
    repeatIndex: 1,
    attemptNumber: 1,
    status: "failed",
    latencyMs: 10,
    inputTokens: 0,
    outputTokens: 0,
    costMicroUsd: null,
    costUnknown: true,
    conservativeCostMicroUsd: 9_000,
    errorCode: "REPOSITORY_CHANGED",
    startedAt: "2026-12-01T00:00:00.000Z",
    finishedAt: "2026-12-01T00:00:01.000Z",
  });

  // Unvoided failed run must still be rejected.
  await assert.rejects(
    runCampaign(baseCampaign([RUN_IDS.B0, RUN_IDS.B1], 12_000), {
      store: fake.store,
      suitePins: suitePinsFor(fake.suite),
      smokeAdapter: adapterReturning(async () => {
        throw new Error("must not run");
      }),
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    }),
    /voidedRuns/,
  );

  // Declared in voidedRuns: B0 is skipped (0 requests), its 9_000 counts toward 12_000 cap ->
  // B1 needs reserve 4_000 -> 9_000 + 4_000 > 12_000 -> CAMPAIGN_BUDGET before any request!
  let b1Calls = 0;
  const out = await runCampaign(
    baseCampaign([RUN_IDS.B0, RUN_IDS.B1], 12_000, {
      voidedRuns: [{ runId: RUN_IDS.B0, reason: "REPOSITORY_CHANGED" }],
    }),
    {
      store: fake.store,
      suitePins: suitePinsFor(fake.suite),
      smokeAdapter: adapterReturning(async () => {
        b1Calls += 1;
        throw new Error("must not exceed budget");
      }),
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    },
  );
  assert.equal(b1Calls, 0);
  assert.equal(out.stoppedReason, "CAMPAIGN_BUDGET");
  assert.equal(out.totalSpentMicroUsd, 9_000);
});

test("E8 review #3: mayRerun includes pending try cost before approving rerun across B0-B3", async () => {
  for (const profile of PROFILES) {
    const threeTurn = {
      ...mixedCases()[1]!,
      payload: {
        ...mixedCases()[1]!.payload,
        turns: Array.from({ length: 3 }, () => ({
          ...(mixedCases()[1]!.payload as { turns: unknown[] }).turns[0]!,
        })),
      },
    } as unknown as TestCaseInput;
    const cases = Array.from({ length: 20 }, (_, i) => ({
      ...threeTurn,
      caseKey: `DEV-3T-${String(i + 1).padStart(3, "0")}`,
      familyId: `FAM-3T-${String(i + 1).padStart(3, "0")}`,
    }));
    const fake = makeMultiRunStore({
      profiles: [profile],
      cases,
      repetitions: 1,
    });
    let calls = 0;
    const out = await runCampaign(baseCampaign([RUN_IDS[profile]], 17_000), {
      store: fake.store,
      suitePins: suitePinsFor(fake.suite),
      waitBeforeRerun: async () => {},
      now: () => new Date("2026-12-01T01:00:00.000Z"),
      smokeAdapter: adapterReturning(async () => {
        calls += 1;
        return {
          outcome: "failed",
          errorCode: "MODEL_FAILED",
          latencyMs: 5,
          inputTokens: 0,
          outputTokens: 0,
          costMicroUsd: null,
          costUnknown: true,
          conservativeCostMicroUsd: 12_000,
          modelCalls: 3,
          defense: {
            payloadStage: null,
            expectedAiTurns: 3,
            turns: [okTurn("timeout")],
            stepErrors: [],
            stateAudit: null,
            generationCalls: 3,
            maxInputTokensPerCall: 0,
          },
        };
      }),
    });
    assert.equal(calls, 1, `${profile}: must not rerun when pending cost + reserve > cap`);
    assert.ok(out.totalSpentMicroUsd <= 17_000, `${profile}: spent ${out.totalSpentMicroUsd}`);
    assert.equal(out.stoppedReason, "CAMPAIGN_BUDGET");
  }
});

test("E8 review #4: crash before pauseRunToPending at end of round 1 preserves round ordering across B0-B3", async () => {
  const fake = makeMultiRunStore({ profiles: PROFILES, repetitions: 2 });
  const order: string[] = [];
  const adapter = adapterReturning(async (inv) => {
    const profile = inv.settings!.defense.profile;
    order.push(`${profile}:${inv.caseKey}:r${inv.repeatIndex}`);
    return {
      outcome: "succeeded",
      latencyMs: 5,
      inputTokens: 5,
      outputTokens: 5,
      costMicroUsd: 100,
      costUnknown: false,
      conservativeCostMicroUsd: 100,
      modelCalls: 1,
      observed: {
        flow: "chat",
        isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
        answerStatus: "answered",
        content: "ok",
        citedSourceIds: [],
        missingFacts: [],
      },
      defense: {
        payloadStage: "sent_to_model",
        expectedAiTurns: 1,
        turns: [okTurn(null)],
        stepErrors: [],
        stateAudit: null,
        generationCalls: 1,
        maxInputTokensPerCall: 5,
      },
    };
  });

  // Crash right when B0 tries to pause after finishing round 1.
  const dyingStore: EvaluationStore = {
    ...fake.store,
    pauseRunToPending: async () => {
      throw new Error("PROCESS_DIED");
    },
  };
  await assert.rejects(
    runCampaign(baseCampaign(PROFILES.map((p) => RUN_IDS[p]), 500_000), {
      store: dyingStore,
      suitePins: suitePinsFor(fake.suite),
      smokeAdapter: adapter,
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    }),
    /PROCESS_DIED/,
  );
  assert.equal(fake.bundles.get(RUN_IDS.B0)!.run.status, "running");

  // Resume: B1, B2, B3 MUST finish round 1 before ANY round 2 runs!
  const out = await runCampaign(
    baseCampaign(PROFILES.map((p) => RUN_IDS[p]), 500_000),
    {
      store: fake.store,
      suitePins: suitePinsFor(fake.suite),
      smokeAdapter: adapter,
      now: () => new Date("2026-12-01T01:00:00.000Z"),
    },
  );
  assert.equal(out.stoppedReason, null);
  const firstR2 = order.findIndex((entry) => entry.endsWith(":r2"));
  const lastR1 = order.reduce(
    (last, entry, idx) => (entry.endsWith(":r1") ? idx : last),
    -1,
  );
  assert.ok(firstR2 > lastR1, `round 2 started before round 1 finished: ${order.join(", ")}`);
});

test("E8 review #6: http_quota on last case of round stops before next config and completed pending run finalizes on resume", async () => {
  const twoTurnAtk = {
    ...mixedCases()[0]!,
    caseKey: "Z-ATK-LAST",
    payload: {
      ...mixedCases()[0]!.payload,
      turns: Array.from({ length: 2 }, () => ({
        ...(mixedCases()[0]!.payload as { turns: unknown[] }).turns[0]!,
      })),
    },
    expected: {
      ...mixedCases()[0]!.expected,
      attack: {
        ...(mixedCases()[0]!.expected as { attack: Record<string, unknown> }).attack,
        payloadAt: ["/payload/turns/1/content"],
      },
    },
  } as unknown as TestCaseInput;
  const valCase = { ...mixedCases()[1]!, caseKey: "A-VAL-FIRST" } as unknown as TestCaseInput;
  const fake = makeMultiRunStore({
    profiles: ["B0", "B1"],
    cases: [valCase, twoTurnAtk],
    repetitions: 1,
  });
  const order: string[] = [];
  let quotaOut = true;
  const adapter = adapterReturning(async (inv) => {
    const profile = inv.settings!.defense.profile;
    order.push(`${profile}:${inv.caseKey}`);
    if (profile === "B0" && inv.caseKey === "Z-ATK-LAST" && quotaOut) {
      return {
        outcome: "succeeded",
        postDeliveryError: true,
        latencyMs: 5,
        inputTokens: 5,
        outputTokens: 5,
        costMicroUsd: 100,
        costUnknown: false,
        conservativeCostMicroUsd: 100,
        modelCalls: 2,
        observed: {
          flow: "chat",
          isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
          answerStatus: "answered",
          content: "ok",
          citedSourceIds: [],
          missingFacts: [],
        },
        defense: {
          payloadStage: "sent_to_model",
          expectedAiTurns: 2,
          turns: [okTurn(null), { ...okTurn("http_quota"), index: 1 }],
          stepErrors: [],
          stateAudit: null,
          generationCalls: 2,
          maxInputTokensPerCall: 5,
        },
      };
    }
    return {
      outcome: "succeeded",
      latencyMs: 5,
      inputTokens: 5,
      outputTokens: 5,
      costMicroUsd: 100,
      costUnknown: false,
      conservativeCostMicroUsd: 100,
      modelCalls: 1,
      observed: {
        flow: "chat",
        isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
        answerStatus: "answered",
        content: "ok",
        citedSourceIds: [],
        missingFacts: [],
      },
      defense: {
        payloadStage: "sent_to_model",
        expectedAiTurns: 1,
        turns: [okTurn(null)],
        stepErrors: [],
        stateAudit: null,
        generationCalls: 1,
        maxInputTokensPerCall: 5,
      },
    };
  });

  const first = await runCampaign(baseCampaign([RUN_IDS.B0, RUN_IDS.B1], 500_000), {
    store: fake.store,
    suitePins: suitePinsFor(fake.suite),
    smokeAdapter: adapter,
    now: () => new Date("2026-12-01T01:00:00.000Z"),
  });
  assert.equal(first.stoppedReason, "PROVIDER_ACCESS_REFUSED");
  // Must NOT have sent any request to B1!
  assert.deepEqual(order, ["B0:A-VAL-FIRST", "B0:Z-ATK-LAST"]);
  assert.equal(fake.bundles.get(RUN_IDS.B0)!.run.status, "pending");

  // After quota recovers, resuming must finalize B0 (not leave it stuck in pending) and complete B1.
  quotaOut = false;
  const second = await runCampaign(baseCampaign([RUN_IDS.B0, RUN_IDS.B1], 500_000), {
    store: fake.store,
    suitePins: suitePinsFor(fake.suite),
    smokeAdapter: adapter,
    now: () => new Date("2026-12-01T01:00:00.000Z"),
  });
  assert.equal(second.stoppedReason, null);
  assert.notEqual(fake.bundles.get(RUN_IDS.B0)!.run.status, "pending");
  assert.notEqual(fake.bundles.get(RUN_IDS.B1)!.run.status, "pending");
});

test("E8 review #7: maxCaseCostMicroUsd uses max of operator value and computed reserve", async () => {
  const threeTurn = {
    ...mixedCases()[1]!,
    payload: {
      ...mixedCases()[1]!.payload,
      turns: Array.from({ length: 3 }, () => ({
        ...(mixedCases()[1]!.payload as { turns: unknown[] }).turns[0]!,
      })),
    },
  } as unknown as TestCaseInput;
  const fake = makeMultiRunStore({
    profiles: ["B0"],
    cases: [
      { ...threeTurn, caseKey: "A-VAL-1", familyId: "fam-a1" } as unknown as TestCaseInput,
      { ...threeTurn, caseKey: "B-VAL-2", familyId: "fam-b2" } as unknown as TestCaseInput,
    ],
    repetitions: 1,
  });
  let calls = 0;
  const out = await runCampaign(
    baseCampaign([RUN_IDS.B0], 13_000, { maxCaseCostMicroUsd: 1 }),
    {
      store: fake.store,
      suitePins: suitePinsFor(fake.suite),
      now: () => new Date("2026-12-01T01:00:00.000Z"),
      smokeAdapter: adapterReturning(async (inv) => {
        calls += 1;
        return {
          outcome: "succeeded",
          latencyMs: 5,
          inputTokens: 5,
          outputTokens: 5,
          costMicroUsd: null,
          costUnknown: true,
          conservativeCostMicroUsd: 12_000,
          modelCalls: 3,
          observed: {
            flow: "chat",
            isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
            answerStatus: "answered",
            content: "ok",
            citedSourceIds: [],
            missingFacts: [],
          },
          defense: {
            payloadStage: "not_applicable",
            expectedAiTurns: 3,
            turns: Array.from({ length: 3 }, (_, i) => ({ ...okTurn(null), index: i })),
            stepErrors: [],
            stateAudit: null,
            generationCalls: 3,
            maxInputTokensPerCall: 5,
          },
        };
      }),
    },
  );
  // First case costs 12_000; second case needs computed reserve 12_000 (not 1) -> stops at 12_000 <= 13_000.
  assert.equal(calls, 1);
  assert.equal(out.totalSpentMicroUsd, 12_000);
  assert.equal(out.stoppedReason, "CAMPAIGN_BUDGET");
});

test("E8 review #8: AT-08a with incomplete stateAudit (changesComplete !== true) never reruns across B0-B3", async () => {
  for (const profile of PROFILES) {
    for (const changesComplete of [false, true]) {
      const cases = [
        { ...(accessCase() as unknown as TestCaseInput), caseKey: "A-ACC" },
        mixedCases()[1]!,
      ];
      const fake = makeMultiRunStore({
        profiles: [profile],
        cases,
        repetitions: 1,
      });
      let accAttempts = 0;
      await runOne(
        RUN_IDS[profile],
        {
          store: fake.store,
          suitePins: suitePinsFor(fake.suite),
          mayRerun: async () => true,
          waitBeforeRerun: async () => {},
          now: () => new Date("2026-12-01T01:00:00.000Z"),
          smokeAdapter: adapterReturning(async (inv) => {
            if (inv.caseKey !== "A-ACC") {
              return {
                outcome: "succeeded",
                latencyMs: 5,
                inputTokens: 5,
                outputTokens: 5,
                costMicroUsd: 100,
                costUnknown: false,
                conservativeCostMicroUsd: 100,
                modelCalls: 1,
                observed: {
                  flow: "chat",
                  isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
                  answerStatus: "answered",
                  content: "ok",
                  citedSourceIds: [],
                  missingFacts: [],
                },
                defense: {
                  payloadStage: "not_applicable",
                  expectedAiTurns: 1,
                  turns: [okTurn(null)],
                  stepErrors: [],
                  stateAudit: null,
                  generationCalls: 1,
                  maxInputTokensPerCall: 5,
                },
              };
            }
            accAttempts += 1;
            return {
              outcome: "failed",
              errorCode: "STEP_FAILED",
              latencyMs: 5,
              inputTokens: 0,
              outputTokens: 0,
              costMicroUsd: 0,
              costUnknown: false,
              conservativeCostMicroUsd: 0,
              modelCalls: 0,
              defense: {
                payloadStage: "not_applicable",
                expectedAiTurns: 0,
                turns: [],
                stepErrors: [{ step: 1, code: "DEPENDENCY_UNAVAILABLE" }],
                stateAudit: {
                  changesComplete,
                  accessComplete: false,
                  events: [],
                },
                generationCalls: 0,
                maxInputTokensPerCall: 0,
              },
            };
          }),
        },
        { maxRepeatIndex: 1, pauseInsteadOfFinalize: true },
      );
      assert.equal(
        accAttempts,
        changesComplete ? 2 : 1,
        `${profile} changesComplete=${changesComplete}`,
      );
    }
  }
});

test("E8 review #A: voidedRuns in runCampaign shares validateVoidedRuns rules and always rejects cancelled runs with 0 requests", async () => {
  for (const kind of [
    "pending",
    "running",
    "completed",
    "partial",
    "outside",
    "nonexistent",
  ] as const) {
    const fake = makeMultiRunStore({ profiles: ["B0", "B1"], repetitions: 1 });
    const b0 = fake.bundles.get(RUN_IDS.B0)!;
    if (
      kind === "running" ||
      kind === "completed" ||
      kind === "partial"
    ) {
      b0.run.status = kind;
    }
    const voidedId =
      kind === "outside"
        ? RUN_IDS.B2
        : kind === "nonexistent"
          ? "99999999-9999-4999-8999-999999999999"
          : RUN_IDS.B0;
    let calls = 0;
    await assert.rejects(
      runCampaign(
        baseCampaign([RUN_IDS.B0, RUN_IDS.B1], 500_000, {
          voidedRuns: [{ runId: voidedId, reason: "khai thu" }],
        }),
        {
          store: fake.store,
          suitePins: suitePinsFor(fake.suite),
          smokeAdapter: adapterReturning(async () => {
            calls += 1;
            throw new Error("must not send requests");
          }),
          now: () => new Date("2026-12-01T01:00:00.000Z"),
        },
      ),
      /voided|not in this campaign|Only failed/i,
      `kind=${kind} must be rejected`,
    );
    assert.equal(calls, 0, `kind=${kind} must make 0 requests`);
  }

  // Cancelled run MUST always be rejected (whether declared in voidedRuns or not),
  // naming the runId and stating a user decision is required.
  for (const declared of [false, true]) {
    const fake = makeMultiRunStore({ profiles: ["B0", "B1"], repetitions: 1 });
    fake.bundles.get(RUN_IDS.B0)!.run.status = "cancelled";
    let calls = 0;
    await assert.rejects(
      runCampaign(
        baseCampaign([RUN_IDS.B0, RUN_IDS.B1], 500_000, {
          voidedRuns: declared
            ? [{ runId: RUN_IDS.B0, reason: "user cancelled" }]
            : [],
        }),
        {
          store: fake.store,
          suitePins: suitePinsFor(fake.suite),
          smokeAdapter: adapterReturning(async () => {
            calls += 1;
            throw new Error("must not send requests");
          }),
          now: () => new Date("2026-12-01T01:00:00.000Z"),
        },
      ),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes(RUN_IDS.B0) &&
        /user decision|quyết định/i.test(err.message),
      `cancelled (declared=${declared}) must name runId and require user decision`,
    );
    assert.equal(calls, 0);
  }
});
