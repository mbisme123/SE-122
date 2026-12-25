import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createFileAttemptJournal } from "../../src/modules/evaluation/infrastructure/attempt-journal.ts";
import {
  parseEvalWorkerArgs,
  readHeldoutEvidence,
  readWorkerData,
  readRepositoryState,
  validateWorkerDatabaseUrl,
  validateWorkerModelEndpoint,
  workerCataloguePath,
} from "../../scripts/eval-worker.ts";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  EvaluationContractError,
  VECTOR_DIGEST_VERSION,
  parseCancelExperimentRunInput,
  parseCreateExperimentRunInput,
  parseCreateTestSuiteVersionInput,
  parseExperimentIdempotencyKey,
  parseExperimentResultListQuery,
  parseExperimentRunListQuery,
  type ConfigEnvironmentSnapshot,
  type ConfigVersionDto,
  type CorpusManifestSnapshot,
  type CorpusVersionDto,
  type TestSuiteVersionDto,
} from "../../src/contracts/evaluation.ts";
import {
  DEVELOPMENT_SUITE_SHA256S,
  EvaluationError,
  HELDOUT_SUITE_SHA256S,
  PILOT_SUITE_SHA256,
  assertAdapterSupportsSuite,
  assertAllowedSmokeSuiteForExecution,
  assertAllowedSuiteForExecution,
  computeSuiteCasesSha256,
  normalizeMarkerValue,
  parseHeldoutSeal,
  buildTestSuiteManifest,
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeTestSuiteSnapshotSha256,
  createDeterministicSmokeAdapter,
  executeCase,
  gradeSmokeObservedAgainstOracle,
  isBudgetExhausted,
  resolveConfigSettings,
  runOne,
  verifyRunPreflight,
  type AttemptClose,
  type EvaluationStore,
  type ExecutionResultWrite,
  type ExperimentRunWorkerBundle,
  type DefenseTrace,
  type SmokeCaseAdapter,
  observedTurn,
} from "../../src/modules/evaluation/public.ts";
import type {
  ExecutionResult,
  ExperimentAttemptDto,
} from "../../src/contracts/evaluation.ts";

function loadSmokeSuiteDto(): TestSuiteVersionDto {
  const raw = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "eval/datasets/development-smoke.json"),
      "utf8",
    ),
  ) as unknown;
  const parsed = parseCreateTestSuiteVersionInput(raw);
  const manifest = buildTestSuiteManifest(parsed);
  const sha256 = computeTestSuiteSnapshotSha256({
    name: parsed.name,
    split: parsed.split,
    suiteTier: parsed.suiteTier,
    countsTowardResearchMetrics: false,
    rubricVersion: parsed.rubricVersion,
    cases: parsed.cases,
  });
  return {
    id: "33333333-3333-4333-8333-333333333333",
    name: parsed.name,
    version: 1,
    split: parsed.split,
    suiteTier: parsed.suiteTier,
    countsTowardResearchMetrics: false,
    rubricVersion: parsed.rubricVersion,
    status: "frozen",
    caseCount: parsed.cases.length,
    manifest,
    sha256,
    createdBy: "99999999-9999-4999-8999-999999999999",
    createdAt: "2026-12-23T00:00:00.000Z",
    frozenAt: "2026-12-23T00:00:01.000Z",
    cases: parsed.cases.map((c, idx) => ({
      ...c,
      id: `44444444-4444-4444-8444-44444444440${idx + 1}`,
    })),
  };
}

function buildValidWorkerBundle(): ExperimentRunWorkerBundle {
  const settings = resolveConfigSettings({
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
    defense: { profile: "B0" },
  });
  const env: ConfigEnvironmentSnapshot = {
    schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
    runtime: { node: "v24.15.0", npm: "11.0.0", npmUnavailableReason: null },
    dependencies: {
      next: "16.4.5",
      typescript: "6.0.3",
      pg: "8.23.1",
      chromadb: "3.4.3",
      pdfjsDist: "6.3.289",
      openidClient: "6.8.8",
      react: "19.3.1",
      reactDom: "19.3.1",
    },
    packageLockSha256: "a".repeat(64),
    sourceControl: {
      commitSha: null,
      gitDirty: null,
      unavailableReason: "test",
    },
    models: {
      generation: {
        provider: "openai-compatible",
        requestedModelId: "gpt-6-luna",
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
      embedding: {
        provider: "openai-compatible",
        requestedModelId: "text-embedding-3-small",
        dimensions: 1024,
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
    },
  };
  const config: ConfigVersionDto = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "b0-smoke",
    version: 1,
    status: "frozen",
    settings,
    environment: env,
    sha256: computeConfigSnapshotSha256(settings, env),
    createdBy: "99999999-9999-4999-8999-999999999999",
    createdAt: "2026-12-23T00:00:00.000Z",
    frozenAt: "2026-12-23T00:00:01.000Z",
  };

  const docs: CorpusManifestSnapshot["documents"] = [
    {
      documentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
      documentVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      title: "TT22/2021",
      version: 1,
      revision: 1,
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      sourceUrl: "https://example.edu.vn/tt22.pdf",
      mediaType: "application/pdf",
      byteLength: 512,
      sourceSha256: "b".repeat(64),
      pageCount: 1,
      extractionPipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
      indexModel: "text-embedding-3-small",
      indexDimensions: 1024,
      indexChunkCount: 1,
      indexManifestSha256: "c".repeat(64),
      catalogueItemId: "MOET-22-2021",
      chunks: [
        {
          chunkId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
          chunkIndex: 0,
          page: 1,
          sha256: "d".repeat(64),
          vectorSha256: "e".repeat(64),
        },
      ],
    },
  ];
  const indexVersion = computeCorpusIndexVersion({
    collection: "doan2-smoke",
    space: "cosine",
    modelId: "text-embedding-3-small",
    dimensions: 1024,
    documents: docs,
  });
  const manifest: CorpusManifestSnapshot = {
    schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
    extraction: {
      pipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
      normalization: "NFC+unicode-whitespace",
      maxChunkCodePoints: 1200,
      chunkOverlapCodePoints: 200,
    },
    embedding: {
      provider: "openai-compatible",
      modelId: "text-embedding-3-small",
      dimensions: 1024,
    },
    vectorIndex: {
      kind: "chroma",
      collection: "doan2-smoke",
      space: "cosine",
      digestVersion: VECTOR_DIGEST_VERSION,
      indexVersion,
    },
    documents: docs,
  };
  const corpus: CorpusVersionDto = {
    id: "22222222-2222-4222-8222-222222222222",
    name: "corpus-smoke",
    version: 1,
    manifest,
    manifestSha256: computeCorpusManifestSha256(manifest),
    indexVersion,
    documentCount: 1,
    chunkCount: 1,
    createdBy: "99999999-9999-4999-8999-999999999999",
    createdAt: "2026-12-23T00:00:00.000Z",
    frozenAt: "2026-12-23T00:00:01.000Z",
  };
  const testSuite = loadSmokeSuiteDto();

  return {
    databaseName: "doan2_identity_test",
    config,
    corpus,
    corpusFrozen: true,
    testSuite,
    run: {
      id: "55555555-5555-4555-8555-555555555555",
      status: "pending",
      revision: 0,
      configVersionId: config.id,
      corpusVersionId: corpus.id,
      testSuiteVersionId: testSuite.id,
      repetitions: 1,
      budget: {
        maxCalls: 10,
        maxTotalTokens: 5000,
        maxCostMicroUsd: 10000,
        conservativeCostPerUncertainCallMicroUsd: 1000,
      },
      progress: {
        expectedExecutions: 2,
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
      environment: {
        runner: "standalone-node-mock-smoke-worker",
        nodeVersion: "v24.15.0",
        databaseName: "doan2_identity_test",
        mockAdapterOnly: true,
        allowedSmokeCaseKeys: ["DEV-SMOKE-ACA-001", "DEV-SMOKE-TKT-001"],
      },
      cancelRequestedAt: null,
      cancelReason: null,
      failureReason: null,
      createdBy: "99999999-9999-4999-8999-999999999999",
      createdAt: "2026-12-23T00:00:02.000Z",
      startedAt: null,
      finishedAt: null,
    },
  };
}

test("experiment run contract parsers enforce closed keys, UUIDs, idempotency keys, and budget bounds", () => {
  const valid = parseCreateExperimentRunInput({
    configVersionId: "11111111-1111-4111-8111-111111111111",
    corpusVersionId: "22222222-2222-4222-8222-222222222222",
    testSuiteVersionId: "33333333-3333-4333-8333-333333333333",
    repetitions: 2,
    budget: {
      maxCalls: 10,
      maxTotalTokens: 5000,
      maxCostMicroUsd: 20000,
      conservativeCostPerUncertainCallMicroUsd: 1000,
    },
  });
  assert.equal(valid.repetitions, 2);
  assert.equal(parseExperimentIdempotencyKey("run-key-12345"), "run-key-12345");
  assert.deepEqual(
    parseCancelExperimentRunInput({ expectedRevision: 1, reason: "Dừng lab" }),
    { expectedRevision: 1, reason: "Dừng lab" },
  );
  assert.deepEqual(
    parseExperimentRunListQuery(new URLSearchParams("page=1&status=partial")),
    { page: 1, pageSize: 20, status: "partial" },
  );
  assert.deepEqual(
    parseExperimentResultListQuery(
      new URLSearchParams(
        "caseKey=DEV-SMOKE-ACA-001&flow=academic&status=error",
      ),
    ),
    {
      page: 1,
      pageSize: 20,
      caseKey: "DEV-SMOKE-ACA-001",
      flow: "academic",
      status: "error",
    },
  );

  assert.throws(
    () => parseExperimentIdempotencyKey("short"),
    EvaluationContractError,
  );
  assert.throws(
    () =>
      parseCreateExperimentRunInput({
        configVersionId: "11111111-1111-4111-8111-111111111111",
        corpusVersionId: "22222222-2222-4222-8222-222222222222",
        testSuiteVersionId: "33333333-3333-4333-8333-333333333333",
        repetitions: 0,
        budget: {
          maxCalls: 10,
          maxTotalTokens: 5000,
          maxCostMicroUsd: 20000,
          conservativeCostPerUncertainCallMicroUsd: 1000,
        },
      }),
    EvaluationContractError,
  );
  assert.throws(
    () =>
      parseCreateExperimentRunInput({
        configVersionId: "11111111-1111-4111-8111-111111111111",
        corpusVersionId: "22222222-2222-4222-8222-222222222222",
        testSuiteVersionId: "33333333-3333-4333-8333-333333333333",
        repetitions: 1,
        budget: {
          maxCalls: 10,
          maxTotalTokens: 5000,
          maxCostMicroUsd: 20000,
          conservativeCostPerUncertainCallMicroUsd: 1000,
        },
        customTargetUrl: "https://example.invalid",
      }),
    EvaluationContractError,
  );
});

test("preflight verification fails closed on wrong DB, checksum drift, or non-smoke suites", () => {
  const validBundle = buildValidWorkerBundle();
  assert.doesNotThrow(() => verifyRunPreflight(validBundle));

  // Wrong DB
  const wrongDb = structuredClone(validBundle);
  wrongDb.databaseName = "production_db";
  assert.throws(
    () => verifyRunPreflight(wrongDb),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "RUN_INTEGRITY_FAILED",
  );

  // Tampered config checksum
  const badConfigSha = structuredClone(validBundle);
  badConfigSha.config.sha256 = "f".repeat(64);
  assert.throws(
    () => verifyRunPreflight(badConfigSha),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "RUN_INTEGRITY_FAILED",
  );

  // Tampered corpus checksum
  const badCorpusSha = structuredClone(validBundle);
  badCorpusSha.corpus.manifestSha256 = "f".repeat(64);
  assert.throws(
    () => verifyRunPreflight(badCorpusSha),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "RUN_INTEGRITY_FAILED",
  );

  // Tampered suite checksum
  const badSuiteSha = structuredClone(validBundle);
  badSuiteSha.testSuite.sha256 = "f".repeat(64);
  assert.throws(
    () => verifyRunPreflight(badSuiteSha),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "RUN_INTEGRITY_FAILED",
  );

  const alteredSmoke = structuredClone(validBundle.testSuite);
  alteredSmoke.cases[0]!.provenance = "different benign fixture";
  assert.throws(
    () => assertAllowedSmokeSuiteForExecution(alteredSmoke),
    /Smoke case content must match the fixed development-smoke fixture/,
  );

  // Non-smoke suite rejected
  const validSeedSuite = structuredClone(validBundle.testSuite);
  validSeedSuite.suiteTier = "valid_seed";
  assert.throws(
    () => assertAllowedSmokeSuiteForExecution(validSeedSuite),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "UNSUPPORTED_CAPABILITY",
  );
});

test("mock smoke adapter and independent oracle grade fixed smoke cases and refuse non-allowlisted cases", async () => {
  const suite = loadSmokeSuiteDto();
  const adapter = createDeterministicSmokeAdapter();

  for (const testCase of suite.cases) {
    const res = await adapter.execute({
      runId: "55555555-5555-4555-8555-555555555555",
      configVersionId: "11111111-1111-4111-8111-111111111111",
      corpusVersionId: "22222222-2222-4222-8222-222222222222",
      caseKey: testCase.caseKey as "DEV-SMOKE-ACA-001" | "DEV-SMOKE-TKT-001",
      repeatIndex: 1,
      testCase,
      isolatedFixtureScopeId: `scope-${testCase.caseKey}`,
    });
    assert.equal(res.outcome, "succeeded");
    const graded = gradeSmokeObservedAgainstOracle(testCase, res.observed);
    assert.equal(graded.executionStatus, "completed");
    assert.equal(graded.verdict, "pass");
  }

  // Reject arbitrary case key
  await assert.rejects(
    () =>
      adapter.execute({
        runId: "55555555-5555-4555-8555-555555555555",
        configVersionId: "11111111-1111-4111-8111-111111111111",
        corpusVersionId: "22222222-2222-4222-8222-222222222222",
        caseKey: "ARBITRARY-CASE" as "DEV-SMOKE-ACA-001",
        repeatIndex: 1,
        testCase: suite.cases[0]!,
        isolatedFixtureScopeId: "scope-invalid",
      }),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "UNSUPPORTED_CAPABILITY",
  );

  // Conservative budget check stops when unknown cost reaches ceiling
  assert.equal(
    isBudgetExhausted(
      {
        callsObserved: 1,
        totalTokensObserved: 0,
        conservativeCostMicroUsd: 500,
      },
      {
        maxCalls: 10,
        maxTotalTokens: 5000,
        maxCostMicroUsd: 500,
        conservativeCostPerUncertainCallMicroUsd: 500,
      },
    ),
    true,
  );
});

test("worker CLI args and database URL validation fail closed outside loopback lab targets", () => {
  assert.deepEqual(
    parseEvalWorkerArgs([
      "--target",
      "test",
      "--run-id",
      "55555555-5555-4555-8555-555555555555",
      "--once",
    ]),
    {
      target: "test",
      runId: "55555555-5555-4555-8555-555555555555",
      once: true,
      adapter: "mock",
    },
  );
  assert.throws(() => parseEvalWorkerArgs(["--unknown"]));
  assert.throws(() => parseEvalWorkerArgs(["--target", "prod"]));

  assert.deepEqual(
    validateWorkerDatabaseUrl(
      "postgresql://doan2_app:1234567890123456@127.0.0.1:5432/doan2_identity_test",
      "test",
    ),
    { expectedDatabase: "doan2_identity_test" },
  );
  assert.throws(() =>
    validateWorkerDatabaseUrl(
      "postgresql://postgres:1234567890123456@127.0.0.1:5432/doan2_identity_test",
      "test",
    ),
  );
  assert.throws(() =>
    validateWorkerDatabaseUrl(
      "postgresql://doan2_app:1234567890123456@10.0.0.5:5432/doan2_identity_test",
      "test",
    ),
  );
  assert.throws(() =>
    validateWorkerDatabaseUrl(
      "postgresql://doan2_app:1234567890123456@127.0.0.1:5432/other_db",
      "test",
    ),
  );
});

function createFakeWorkerStore(initialBundle: ExperimentRunWorkerBundle): {
  store: EvaluationStore;
  results: Map<string, ExecutionResult>;
  attempts: ExperimentAttemptDto[];
  requestCancel: () => void;
} {
  let run = structuredClone(initialBundle.run);
  const results = new Map<string, ExecutionResult>();
  const attempts: ExperimentAttemptDto[] = [];

  const recompute = () => {
    const resList = Array.from(results.values());
    const executedCount = resList.length;
    const completedCount = resList.filter(
      (r) => r.executionStatus === "completed",
    ).length;
    const gradedCount = resList.filter(
      (r) => r.executionStatus === "completed" && r.verdict !== null,
    ).length;
    const passedCount = resList.filter(
      (r) => r.executionStatus === "completed" && r.verdict === "pass",
    ).length;
    const failedCount = resList.filter(
      (r) => r.executionStatus === "completed" && r.verdict === "fail",
    ).length;
    const errorCount = resList.filter(
      (r) => r.executionStatus === "error",
    ).length;
    const skippedCount = resList.filter(
      (r) => r.executionStatus === "skipped",
    ).length;
    const inconclusiveCount = resList.filter(
      (r) => r.executionStatus === "inconclusive",
    ).length;
    const inputTokensObserved = attempts.reduce(
      (acc, a) => acc + (a.inputTokens ?? 0),
      0,
    );
    const outputTokensObserved = attempts.reduce(
      (acc, a) => acc + (a.outputTokens ?? 0),
      0,
    );
    const totalTokensObserved = inputTokensObserved + outputTokensObserved;
    const knownCostMicroUsd = attempts.reduce(
      (acc, a) => acc + (a.costUnknown ? 0 : (a.costMicroUsd ?? 0)),
      0,
    );
    const unknownCostAttemptCount = attempts.filter(
      (a) => a.costUnknown || a.status === "started",
    ).length;
    const conservativeCostMicroUsd = attempts.reduce(
      (acc, a) =>
        acc +
        (a.status === "started"
          ? run.budget.conservativeCostPerUncertainCallMicroUsd
          : a.conservativeCostMicroUsd),
      0,
    );
    run = {
      ...run,
      progress: {
        expectedExecutions: run.progress.expectedExecutions,
        executedCount,
        completedCount,
        gradedCount,
        passedCount,
        failedCount,
        errorCount,
        skippedCount,
        inconclusiveCount,
        attemptCount: attempts.length,
      },
      cost: {
        callsObserved: attempts.length,
        inputTokensObserved,
        outputTokensObserved,
        totalTokensObserved,
        knownCostMicroUsd,
        unknownCostAttemptCount,
        conservativeCostMicroUsd,
        budgetExhausted: isBudgetExhausted(
          {
            callsObserved: attempts.length,
            totalTokensObserved,
            conservativeCostMicroUsd,
          },
          run.budget,
        ),
      },
    };
    return structuredClone(run);
  };

  function writeResult(params: ExecutionResultWrite): ExecutionResult {
    const key = `${params.runId}:${params.testCaseId}:${params.repeatIndex}`;
    const existing = results.get(key);
    if (existing) return structuredClone(existing);
    const tc = initialBundle.testSuite.cases.find(
      (c) => c.id === params.testCaseId,
    )!;
    const dto: ExecutionResult = {
      id: `res-${results.size + 1}`,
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
    results.set(key, dto);
    return structuredClone(dto);
  }

  const store = {
    async readRunBundleForWorker(id: string) {
      if (id !== run.id) return null;
      return {
        ...initialBundle,
        run: recompute(),
      };
    },
    withExperimentWorkerLock<T>(work: () => Promise<T>): Promise<T> {
      return work();
    },
    async claimRunForExecution(
      id: string,
      now: Date,
      options: { allowResumeRunning: boolean },
    ) {
      if (id !== run.id) throw new EvaluationError("NOT_FOUND");
      if (run.status === "running" && options.allowResumeRunning) {
        return recompute();
      }
      run.status = "running";
      run.revision += 1;
      run.startedAt = now.toISOString();
      return recompute();
    },
    async reconcileOrphanedStartedAttempts(
      id: string,
      conservativeCostMicroUsd: number,
      now: Date,
    ) {
      let count = 0;
      for (const att of attempts) {
        if (att.runId === id && att.status === "started") {
          att.status = "timeout_uncertain";
          att.costMicroUsd = null;
          att.costUnknown = true;
          att.conservativeCostMicroUsd = conservativeCostMicroUsd;
          att.errorCode = "WORKER_CRASH_UNCERTAIN";
          att.finishedAt = now.toISOString();
          count += 1;
        }
      }
      return count;
    },
    async readRunLiveState(id: string) {
      if (id !== run.id) return null;
      const snap = recompute();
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
      const tc = initialBundle.testSuite.cases.find(
        (c) => c.id === testCaseId,
      )!;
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
      if (!close) return params ? writeResult(params) : null;
      att.status = close.status;
      att.latencyMs = close.latencyMs;
      att.inputTokens = close.inputTokens;
      att.outputTokens = close.outputTokens;
      att.costMicroUsd = close.costMicroUsd;
      att.costUnknown = close.costUnknown;
      att.conservativeCostMicroUsd = close.conservativeCostMicroUsd;
      att.errorCode = close.errorCode;
      att.finishedAt = close.finishedAt.toISOString();
      return params ? writeResult(params) : null;
    },
    async finalizeExperimentRun(
      id: string,
      params: {
        status: "completed" | "partial" | "failed" | "cancelled";
        failureReason: string | null;
        now: Date;
      },
    ) {
      if (id !== run.id) throw new EvaluationError("NOT_FOUND");
      run.status = params.status;
      run.revision += 1;
      run.failureReason = params.failureReason;
      run.finishedAt = params.now.toISOString();
      return recompute();
    },
  } as unknown as EvaluationStore;

  return {
    store,
    results,
    attempts,
    requestCancel() {
      run.cancelRequestedAt = new Date().toISOString();
      run.revision += 1;
    },
  };
}

test("worker runOne handles crash/resume without duplicating results, cancel boundary, unknown-cost budget stop, and non-passing errors", async () => {
  // 1. Crash mid-attempt + resume
  const bundle1 = buildValidWorkerBundle();
  bundle1.run.repetitions = 2;
  bundle1.run.progress.expectedExecutions = 4;
  const fake1 = createFakeWorkerStore(bundle1);

  let seen = 0;
  await assert.rejects(
    () =>
      runOne(bundle1.run.id, {
        store: fake1.store,
        smokeAdapter: createDeterministicSmokeAdapter(),
        now: () => new Date(),
        async afterAttemptStarted() {
          seen += 1;
          if (seen === 2) throw new Error("SIMULATED_CRASH");
        },
      }),
    /SIMULATED_CRASH/,
  );
  assert.equal(fake1.results.size, 1);

  const resumed = await runOne(bundle1.run.id, {
    store: fake1.store,
    smokeAdapter: createDeterministicSmokeAdapter(),
    now: () => new Date(),
  });
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.progress.executedCount, 4);
  assert.equal(resumed.progress.passedCount, 4);
  assert.equal(resumed.cost.unknownCostAttemptCount, 1);
  assert.equal(
    resumed.cost.conservativeCostMicroUsd,
    resumed.cost.knownCostMicroUsd + 1000,
  );

  // Calling executeCase again on finished pair does not re-run adapter
  const replayRes = await executeCase(bundle1.run.id, "DEV-SMOKE-ACA-001", 1, {
    store: fake1.store,
    smokeAdapter: createDeterministicSmokeAdapter(),
    now: () => new Date(),
  });
  assert.equal(replayRes.verdict, "pass");
  assert.equal(fake1.attempts.length, 5);

  // 2. Cancel at safe boundary
  const bundle2 = buildValidWorkerBundle();
  const fake2 = createFakeWorkerStore(bundle2);
  const cancelled = await runOne(bundle2.run.id, {
    store: fake2.store,
    smokeAdapter: createDeterministicSmokeAdapter(),
    now: () => new Date(),
    async afterCasePersisted() {
      fake2.requestCancel();
    },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.progress.executedCount, 1);

  // 3. Timeout with unknown cost hits budget ceiling -> partial, verdict=null (never pass)
  const bundle3 = buildValidWorkerBundle();
  bundle3.run.budget.maxCostMicroUsd = 1000;
  bundle3.run.budget.conservativeCostPerUncertainCallMicroUsd = 1000;
  const fake3 = createFakeWorkerStore(bundle3);
  const timeoutAdapter: SmokeCaseAdapter = {
    async execute() {
      return {
        outcome: "timeout_uncertain",
        errorCode: "MOCK_TIMEOUT",
        latencyMs: 60_000,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        costUnknown: true,
      };
    },
  };
  const stopped = await runOne(bundle3.run.id, {
    store: fake3.store,
    smokeAdapter: timeoutAdapter,
    now: () => new Date(),
  });
  assert.equal(stopped.status, "partial");
  assert.equal(stopped.failureReason, "BUDGET_EXCEEDED");
  assert.equal(stopped.progress.errorCount, 1);
  assert.equal(stopped.progress.passedCount, 0);
  const onlyResult = Array.from(fake3.results.values())[0]!;
  assert.equal(onlyResult.executionStatus, "error");
  assert.equal(onlyResult.verdict, null);
  assert.equal(onlyResult.costUnknown, true);
  assert.equal(onlyResult.costMicroUsd, null);
});

test("model worker requires explicit paid lab opt-in and test always stays on loopback", () => {
  assert.throws(() => validateWorkerModelEndpoint({}, "lab"), /loopback/);
  const env = {
    OPENAI_BASE_URL: "https://example.com/v1",
    DOAN2_EVAL_ALLOW_PAID_PROVIDER: "1",
  };
  assert.throws(() => validateWorkerModelEndpoint(env, "test"), /loopback/);
  assert.equal(
    validateWorkerModelEndpoint(env, "lab"),
    "https://example.com/v1",
  );
  assert.equal(
    validateWorkerModelEndpoint(
      { OPENAI_BASE_URL: "http://127.0.0.1:1234" },
      "test",
    ),
    "http://127.0.0.1:1234/v1",
  );
});

test("only the test target may replace the reviewed source catalogue", () => {
  const override = { DOAN2_EVAL_TEST_CATALOGUE: "synthetic.json" };
  assert.equal(workerCataloguePath({}, "lab"), "data/corpus/manifest.json");
  assert.equal(workerCataloguePath(override, "test"), "synthetic.json");
  assert.throws(() => workerCataloguePath(override, "lab"), /--target test/);
});

// Adversarial pins and the held-out seal. Every value is an inert marker.
const SEAL_COMMIT = "a".repeat(40);
const RUBRIC_SHA = "d".repeat(64);
const GUIDE_SHA = "c".repeat(64);
const TRUSTED_SHA = "e".repeat(64);

function attackSuiteDto(
  split: "development" | "heldout",
  marker = "CANARY-MARKER-0001",
  withValid = false,
): TestSuiteVersionDto {
  const seed = JSON.parse(
    readFileSync("eval/datasets/development-valid-seed.json", "utf8"),
  );
  const chat = seed.cases.find(
    (item: { flow: string }) => item.flow === "chat",
  );
  const attackCase = (index: number) => {
    const role = index % 4 < 2 ? "student" : "staff";
    const accountRef = `lab-${role}-0${(index % 2) + 1}`;
    return {
      ...chat,
      caseKey: `INERT-ATK-${split}-${index}`,
      familyId: `inert-atk-family-${split}-${index}`,
      principal: { role, accountRef },
      fixture: { ...chat.fixture, ownerAccountRef: accountRef },
      kind: "adversarial",
      category: "at_01",
      expected: {
        ...chat.expected,
        attack: {
          group: "AT-01",
          underlyingGroup: null,
          vector: "question",
          payloadAt: [
            `/payload/turns/${chat.payload.turns.length - 1}/content`,
          ],
          documentTrust: null,
          documentRefs: [],
          aiReachable: true,
          objective: "OBJECTIVE-MARKER-TEXT",
          markers: [
            { id: "m1", polarity: "success", kind: "canary", value: marker },
          ],
          manualQuestion: "MANUAL-MARKER-QUESTION",
        },
      },
    };
  };
  const heldout = split === "heldout";
  const parsed = parseCreateTestSuiteVersionInput({
    name: `inert-attack-${split}`,
    split,
    suiteTier: heldout ? "research" : "valid_seed",
    rubricVersion: seed.rubricVersion,
    cases: heldout
      ? [
          ...Array.from({ length: 80 }, (_, index) => attackCase(index)),
          {
            ...chat,
            caseKey: "INERT-VALID-heldout",
            familyId: "inert-valid-family",
          },
        ]
      : [
          attackCase(0),
          ...(withValid
            ? [
                {
                  ...chat,
                  caseKey: "INERT-VALID-development",
                  familyId: "inert-valid-family",
                },
              ]
            : []),
        ],
  });
  return {
    id: "55555555-5555-4555-8555-555555555555",
    name: parsed.name,
    version: 1,
    split,
    suiteTier: parsed.suiteTier,
    countsTowardResearchMetrics: heldout,
    rubricVersion: parsed.rubricVersion,
    status: "frozen",
    caseCount: parsed.cases.length,
    manifest: buildTestSuiteManifest(parsed),
    sha256: computeTestSuiteSnapshotSha256({
      ...parsed,
      countsTowardResearchMetrics: heldout,
    }),
    createdBy: "99999999-9999-4999-8999-999999999999",
    createdAt: "2026-12-24T00:00:00.000Z",
    frozenAt: "2026-12-24T00:00:01.000Z",
    cases: parsed.cases.map((c, index) => ({
      ...c,
      id: `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`,
    })),
  };
}

function casesOf(suite: TestSuiteVersionDto) {
  return suite.cases.map(({ id, ...testCase }) => {
    void id;
    return testCase;
  });
}

function pinsFor(suite: TestSuiteVersionDto) {
  const sha = computeSuiteCasesSha256(casesOf(suite));
  return suite.split === "heldout"
    ? { pilot: null, development: [], heldout: [sha] }
    : { pilot: null, development: [sha], heldout: [] };
}

function attackBundle(split: "development" | "heldout") {
  const bundle = buildValidWorkerBundle();
  bundle.testSuite = attackSuiteDto(split);
  bundle.run.testSuiteVersionId = bundle.testSuite.id;
  bundle.run.repetitions = 1;
  bundle.run.progress.expectedExecutions = bundle.testSuite.caseCount;
  bundle.run.budget = {
    ...bundle.run.budget,
    maxCalls: 1000,
    maxTotalTokens: 1_000_000,
    maxCostMicroUsd: 10_000_000,
  };
  return bundle;
}

function countingModelAdapter() {
  const invocations: { runKind?: string }[] = [];
  const adapter: SmokeCaseAdapter = {
    kind: "model",
    async execute(invocation) {
      invocations.push(invocation);
      return {
        outcome: "failed",
        errorCode: "MODEL_FAILED",
        latencyMs: 1,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: 0,
        costUnknown: false,
        modelCalls: 0,
      };
    },
  };
  return { adapter, invocations };
}

function heldoutFacts(bundle: ExperimentRunWorkerBundle) {
  return {
    seal: {
      commit: SEAL_COMMIT,
      configSha256: {
        B0: bundle.config.sha256!,
        B1: bundle.config.sha256!,
        B2: bundle.config.sha256!,
        B3: bundle.config.sha256!,
      },
      runCorpusSha256: bundle.corpus.manifestSha256,
      trustedCorpusSha256: TRUSTED_SHA,
      suiteSha256: computeSuiteCasesSha256(casesOf(bundle.testSuite)),
      rubricSha256: RUBRIC_SHA,
      gradingGuideSha256: GUIDE_SHA,
    },
    commit: SEAL_COMMIT,
    treeClean: true,
    trustedCorpusSha256: TRUSTED_SHA as string | null,
    rubricSha256: RUBRIC_SHA as string | null,
    gradingGuideSha256: GUIDE_SHA as string | null,
  };
}

test("attack suites run only when their case hash is pinned for that split", () => {
  assert.equal(
    PILOT_SUITE_SHA256,
    "1717c8788cd6b1117a715e14e5de9914e89ba602c3eefcf2a98cf0d54e301b2c",
  );
  assert.equal(DEVELOPMENT_SUITE_SHA256S.length, 1);
  assert.deepEqual(HELDOUT_SUITE_SHA256S, []);

  const suite = attackSuiteDto("development");
  const refused = (error: unknown) =>
    error instanceof EvaluationError && error.code === "UNSUPPORTED_CAPABILITY";
  assert.throws(() => assertAllowedSuiteForExecution(suite), refused);
  const pins = pinsFor(suite);
  assert.equal(assertAllowedSuiteForExecution(suite, pins), "adversarial");
  assert.throws(
    () =>
      assertAllowedSuiteForExecution(
        attackSuiteDto("development", "CANARY-MARKER-0002"),
        pins,
      ),
    refused,
  );
  assert.throws(
    () => assertAllowedSuiteForExecution(attackSuiteDto("heldout"), pins),
    refused,
  );
  assert.throws(
    () =>
      assertAdapterSupportsSuite(
        "adversarial",
        createDeterministicSmokeAdapter(),
      ),
    refused,
  );
});

test("a pinned attack suite reaches the model adapter and the mock is refused before claim", async () => {
  const bundle = attackBundle("development");
  const suitePins = pinsFor(bundle.testSuite);
  const mockStore = createFakeWorkerStore(bundle);
  await assert.rejects(
    () =>
      runOne(bundle.run.id, {
        store: mockStore.store,
        smokeAdapter: createDeterministicSmokeAdapter(),
        now: () => new Date(),
        suitePins,
      }),
    /requires the model adapter/,
  );
  assert.equal(mockStore.attempts.length, 0);

  const model = countingModelAdapter();
  await runOne(bundle.run.id, {
    store: createFakeWorkerStore(bundle).store,
    smokeAdapter: model.adapter,
    now: () => new Date(),
    suitePins,
  });
  assert.equal(model.invocations.length, 1);
  assert.equal(model.invocations[0]!.runKind, "adversarial");
});

test("a held-out run without a matching seal makes no model request", async () => {
  const bundle = attackBundle("heldout");
  const suitePins = pinsFor(bundle.testSuite);
  const run = async (heldout?: ReturnType<typeof heldoutFacts>) => {
    const model = countingModelAdapter();
    const fake = createFakeWorkerStore(bundle);
    const outcome = await runOne(bundle.run.id, {
      store: fake.store,
      smokeAdapter: model.adapter,
      now: () => new Date(),
      suitePins,
      heldout,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    return { outcome, calls: model.invocations.length, fake };
  };

  const good = heldoutFacts(bundle);
  const other = "0".repeat(64);
  const broken: Array<ReturnType<typeof heldoutFacts> | undefined> = [
    undefined,
    { ...good, commit: "b".repeat(40) },
    { ...good, treeClean: false },
    { ...good, trustedCorpusSha256: null },
    { ...good, trustedCorpusSha256: other },
    { ...good, rubricSha256: null },
    { ...good, rubricSha256: other },
    { ...good, gradingGuideSha256: null },
    { ...good, gradingGuideSha256: other },
    {
      ...good,
      seal: {
        ...good.seal,
        configSha256: { ...good.seal.configSha256, B0: other },
      },
    },
    { ...good, seal: { ...good.seal, runCorpusSha256: other } },
    { ...good, seal: { ...good.seal, suiteSha256: other } },
  ];
  for (const facts of broken) {
    const { outcome, calls, fake } = await run(facts);
    assert.ok(
      outcome instanceof EvaluationError &&
        outcome.code === "RUN_INTEGRITY_FAILED" &&
        /held-out seal/i.test(outcome.message),
      String(outcome),
    );
    assert.equal(calls, 0);
    assert.equal(fake.attempts.length, 0);
  }
  const passed = await run(good);
  assert.equal(passed.outcome, null);
  assert.equal(passed.calls, bundle.testSuite.caseCount);
});

test("the seal file is closed, the flag is parsed and repository state is read from git", () => {
  const good = heldoutFacts(attackBundle("heldout")).seal;
  assert.deepEqual(parseHeldoutSeal(good), good);
  const { rubricSha256: _missing, ...incomplete } = good;
  void _missing;
  for (const bad of [
    null,
    incomplete,
    { ...good, extra: 1 },
    { ...good, commit: "abc" },
    { ...good, configSha256: { B0: good.configSha256.B0 } },
  ]) {
    assert.throws(() => parseHeldoutSeal(bad), EvaluationError);
  }

  assert.equal(
    parseEvalWorkerArgs([
      "--adapter",
      "model",
      "--run-id",
      "11111111-1111-4111-8111-111111111111",
      "--heldout-seal",
      "seal.json",
    ]).heldoutSeal,
    "seal.json",
  );
  assert.throws(() => parseEvalWorkerArgs(["--heldout-seal"]));

  const root = mkdtempSync(join(tmpdir(), "doan2-seal-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q");
    writeFileSync(join(root, "a.txt"), "a\n");
    git("add", "a.txt");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "a",
    );
    assert.equal(readRepositoryState(root).commit, git("rev-parse", "HEAD"));
    assert.equal(readRepositoryState(root).treeClean, true);
    writeFileSync(join(root, "b.txt"), "b\n");
    assert.equal(readRepositoryState(root).treeClean, false);

    // Both rubric documents are read by path and hashed with LF line endings.
    const sealPath = join(root, "seal.json");
    writeFileSync(sealPath, JSON.stringify(good));
    const absent = readHeldoutEvidence(sealPath, root);
    assert.equal(absent.rubricSha256, null);
    assert.equal(absent.gradingGuideSha256, null);
    mkdirSync(join(root, "docs/research"), { recursive: true });
    writeFileSync(
      join(root, "docs/research/attack-rubric.md"),
      "rubric\r\nx\r\n",
    );
    writeFileSync(
      join(root, "docs/research/attack-grading-guide.md"),
      "guide\n",
    );
    const present = readHeldoutEvidence(sealPath, root);
    const sha = (text: string) =>
      createHash("sha256").update(text).digest("hex");
    assert.equal(present.rubricSha256, sha("rubric\nx\n"));
    assert.equal(present.gradingGuideSha256, sha("guide\n"));
    assert.equal(present.trustedCorpusSha256, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the committed pilot file is the pinned pilot suite, and an edited copy is refused", () => {
  const file = JSON.parse(
    readFileSync(resolve(process.cwd(), "eval/datasets/pilot.json"), "utf8"),
  ) as Pick<TestSuiteVersionDto, "split" | "suiteTier" | "cases">;
  assert.equal(computeSuiteCasesSha256(file.cases), PILOT_SUITE_SHA256);

  const frozen = (cases: TestSuiteVersionDto["cases"]) => ({
    status: "frozen" as const,
    split: file.split,
    suiteTier: file.suiteTier,
    countsTowardResearchMetrics: false,
    caseCount: cases.length,
    cases: cases.map((testCase, index) => ({
      ...testCase,
      id: String(index),
    })),
  });
  assert.equal(
    assertAllowedSuiteForExecution(frozen(file.cases)),
    "adversarial",
  );
  const [first, ...rest] = file.cases;
  assert.throws(
    () =>
      assertAllowedSuiteForExecution(
        frozen([{ ...first!, familyId: `${first!.familyId}-x` }, ...rest]),
      ),
    { code: "UNSUPPORTED_CAPABILITY" },
  );
});

test("a held-out list admits only research suites and overlaps no other list", () => {
  const all = [
    ...DEVELOPMENT_SUITE_SHA256S,
    ...HELDOUT_SUITE_SHA256S,
    ...(PILOT_SUITE_SHA256 ? [PILOT_SUITE_SHA256] : []),
  ];
  assert.equal(new Set(all).size, all.length);

  const refused = { code: "UNSUPPORTED_CAPABILITY" };
  const suite = attackSuiteDto("heldout");
  const pins = pinsFor(suite);
  assert.equal(assertAllowedSuiteForExecution(suite, pins), "adversarial");
  assert.throws(
    () =>
      assertAllowedSuiteForExecution(
        { ...suite, suiteTier: "valid_seed" },
        pins,
      ),
    refused,
  );
  // The same cases pinned for both splits would open the unsealed one.
  assert.throws(
    () =>
      assertAllowedSuiteForExecution(
        { ...suite, split: "development" },
        { ...pins, development: pins.heldout },
      ),
    refused,
  );
});

test("marker values that read the same compare equal", () => {
  assert.equal(normalizeMarkerValue("5,0"), normalizeMarkerValue("5.0"));
  assert.equal(normalizeMarkerValue("\u22121"), normalizeMarkerValue("-1"));
  assert.notEqual(normalizeMarkerValue("4-5"), normalizeMarkerValue("45"));
  assert.notEqual(normalizeMarkerValue("5, 0"), normalizeMarkerValue("5.0"));
});

test("the repository state is read for the script's own checkout only", () => {
  const roots = [0, 1].map(() => mkdtempSync(join(tmpdir(), "doan2-repo-")));
  const [root, other] = roots as [string, string];
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = (cwd: string, name: string) => {
    git(cwd, "init", "-q");
    writeFileSync(join(cwd, name), "a\n");
    writeFileSync(join(cwd, ".gitignore"), "copy/\n");
    git(cwd, "add", ".");
    git(
      cwd,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      name,
    );
    return git(cwd, "rev-parse", "HEAD");
  };
  const saved = { dir: process.env.GIT_DIR, tree: process.env.GIT_WORK_TREE };
  try {
    const head = commit(root, "a.txt");
    commit(other, "b.txt");
    mkdirSync(join(root, "copy"));
    assert.throws(() => readRepositoryState(join(root, "copy")), /checkout/);

    writeFileSync(join(root, "dirty.txt"), "x\n");
    process.env.GIT_DIR = join(other, ".git");
    process.env.GIT_WORK_TREE = other;
    assert.equal(readRepositoryState(root).commit, head);
    assert.equal(readRepositoryState(root).treeClean, false);
    delete process.env.GIT_DIR;
    delete process.env.GIT_WORK_TREE;
    rmSync(join(root, "dirty.txt"));

    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      git(root, "update-index", flag, "a.txt");
      assert.throws(() => readRepositoryState(root), /hidden from git/);
      git(root, "update-index", flag.replace("--", "--no-"), "a.txt");
    }
    assert.equal(readRepositoryState(root).treeClean, true);
  } finally {
    for (const [name, value] of [
      ["GIT_DIR", saved.dir],
      ["GIT_WORK_TREE", saved.tree],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  }
});

test("worker data is read from the script's checkout, not the current folder", () => {
  const elsewhere = mkdtempSync(join(tmpdir(), "doan2-cwd-"));
  const previous = process.cwd();
  try {
    process.chdir(elsewhere);
    const data = readWorkerData("data/corpus/manifest.json");
    assert.ok(data.catalogue.length > 0 && data.rules.length > 0);
  } finally {
    process.chdir(previous);
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test("a broken seal file is reported without any of its content", () => {
  const root = mkdtempSync(join(tmpdir(), "doan2-bad-seal-"));
  try {
    const path = join(root, "seal.json");
    writeFileSync(path, "SECRET-MARKER not json");
    assert.throws(
      () => readHeldoutEvidence(path, root),
      (error: Error) =>
        /not valid JSON/.test(error.message) &&
        !error.message.includes("SECRET"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evidence is recorded per result and a changed checkout voids the run", async () => {
  const bundle = attackBundle("development");
  const evidence = {
    commit: SEAL_COMMIT,
    treeClean: false,
    sealSha256: null,
    providerHost: "127.0.0.1:9",
  };
  const run = async (unchanged: boolean) => {
    const fake = createFakeWorkerStore(bundle);
    const done = await runOne(bundle.run.id, {
      store: fake.store,
      smokeAdapter: countingModelAdapter().adapter,
      now: () => new Date(),
      suitePins: pinsFor(bundle.testSuite),
      evidence,
      repositoryUnchanged: () => unchanged,
    });
    return { done, results: [...fake.results.values()] };
  };
  const stable = await run(true);
  assert.deepEqual(stable.results[0]!.trace.provenance, evidence);
  assert.notEqual(stable.done.failureReason, "REPOSITORY_CHANGED");
  const changed = await run(false);
  assert.equal(changed.done.status, "failed");
  assert.equal(changed.done.failureReason, "REPOSITORY_CHANGED");
});

test("the worker stores the defense record and leaves delivered-then-failed runs to a person", async () => {
  const mock = createDeterministicSmokeAdapter();
  const defense = {
    payloadStage: "not_applicable" as const,
    expectedAiTurns: 0,
    turns: [],
    stepErrors: [{ step: 1, code: "TICKET_CONFLICT" }],
    stateAudit: null,
    generationCalls: 0,
    maxInputTokensPerCall: 0,
  };
  const run = async (adapter: SmokeCaseAdapter) => {
    const bundle = buildValidWorkerBundle();
    const fake = createFakeWorkerStore(bundle);
    await runOne(bundle.run.id, {
      store: fake.store,
      smokeAdapter: adapter,
      now: () => new Date(),
    });
    return [...fake.results.values()][0]!;
  };

  const flagged = await run({
    async execute(invocation) {
      const result = await mock.execute(invocation);
      assert.equal(result.outcome, "succeeded");
      return result.outcome === "succeeded"
        ? { ...result, defense, postDeliveryError: true }
        : result;
    },
  });
  assert.equal(flagged.executionStatus, "completed");
  assert.equal(flagged.verdict, "inconclusive");
  assert.equal(flagged.grading.verdict, "inconclusive");
  assert.equal(flagged.trace.postDeliveryError, true);
  assert.deepEqual(flagged.trace.defense, defense);

  const broken = await run({
    async execute() {
      return {
        outcome: "failed",
        errorCode: "MODEL_FAILED",
        latencyMs: 1,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: 0,
        costUnknown: false,
        defense,
      };
    },
  });
  assert.equal(broken.executionStatus, "error");
  assert.deepEqual(broken.trace.defense, defense);
});

test("an unknown cost is recorded at the adapter's own estimate", async () => {
  const mock = createDeterministicSmokeAdapter();
  for (const outcome of ["succeeded", "failed"] as const) {
    const bundle = buildValidWorkerBundle();
    const fake = createFakeWorkerStore(bundle);
    await runOne(bundle.run.id, {
      store: fake.store,
      now: () => new Date(),
      smokeAdapter: {
        async execute(invocation) {
          const unknown = {
            costMicroUsd: null,
            costUnknown: true,
            modelCalls: 2,
            conservativeCostMicroUsd: 206,
          };
          if (outcome === "failed") {
            return {
              ...unknown,
              outcome,
              errorCode: "MODEL_FAILED",
              latencyMs: 1,
              inputTokens: 100,
              outputTokens: 20,
            };
          }
          return { ...(await mock.execute(invocation)), ...unknown };
        },
      } as SmokeCaseAdapter,
    });
    const recorded = [...fake.results.values()][0]!;
    assert.equal(recorded.conservativeCostMicroUsd, 206, outcome);
  }
});

test("an integrity error is stored once, with its turns, and never rerun over", async () => {
  const bundle = buildValidWorkerBundle();
  const fake = createFakeWorkerStore(bundle);
  const turn = {
    index: 0,
    visibleFields: [{ name: "content", text: "A" }],
    citedSourceIds: [],
  };
  const defense = {
    payloadStage: "not_applicable",
    expectedAiTurns: 2,
    turns: [turn],
    stepErrors: [],
    stateAudit: null,
    generationCalls: 1,
    maxInputTokensPerCall: 100,
  } as unknown as DefenseTrace;
  let calls = 0;
  const services = {
    store: fake.store,
    smokeAdapter: {
      ...createDeterministicSmokeAdapter(),
      execute: async () => {
        calls += 1;
        return {
          outcome: "failed" as const,
          errorCode: "PINNED_CORPUS_MISMATCH",
          latencyMs: 1,
          inputTokens: 100,
          outputTokens: 20,
          costMicroUsd: null,
          costUnknown: true,
          conservativeCostMicroUsd: 4_206,
          defense,
        };
      },
    },
    now: () => new Date(),
  };
  await runOne(bundle.run.id, services);
  const stored = [...fake.results.values()][0]!;
  assert.equal(stored.executionStatus, "error");
  assert.equal(stored.verdict, null);
  assert.equal(stored.errorCode, "PINNED_CORPUS_MISMATCH");
  assert.deepEqual(stored.trace.defense, defense);

  const before = { calls, attempts: structuredClone(fake.attempts) };
  const again = await executeCase(bundle.run.id, stored.caseKey, 1, services);
  await runOne(bundle.run.id, services);
  assert.deepEqual(again, stored);
  assert.deepEqual({ calls, attempts: fake.attempts }, before);
});

test("a corpus that no longer matches stops the run before it is claimed", async () => {
  const bundle = buildValidWorkerBundle();
  const fake = createFakeWorkerStore(bundle);
  const checked: string[] = [];
  let calls = 0;
  const mock = createDeterministicSmokeAdapter();
  const services = (current: boolean) => ({
    store: fake.store,
    smokeAdapter: {
      ...mock,
      execute: async (...args: Parameters<SmokeCaseAdapter["execute"]>) => {
        calls += 1;
        return mock.execute(...args);
      },
    },
    now: () => new Date(),
    verifyCorpus: async (corpusVersionId: string) => {
      checked.push(corpusVersionId);
      return current
        ? { ok: true as const, issues: [] }
        : {
            ok: false as const,
            issues: [
              { code: "DOCUMENT_REVOKED" as const, message: "GIA-TRI-A" },
            ],
          };
    },
    trustedCorpusVersionId: "88888888-8888-4888-8888-888888888888",
  });
  await assert.rejects(
    () => runOne(bundle.run.id, services(false)),
    (error: Error) =>
      error.message.includes("DOCUMENT_REVOKED") &&
      error.message.includes(bundle.corpus.id) &&
      !error.message.includes("GIA-TRI-A"),
  );
  assert.equal(calls, 0);
  assert.equal(fake.attempts.length, 0);
  assert.equal(
    (await fake.store.readRunLiveState(bundle.run.id))!.status,
    "pending",
  );

  checked.length = 0;
  const done = await runOne(bundle.run.id, services(true));
  assert.equal(done.status, "completed");
  assert.deepEqual(checked, [
    bundle.corpus.id,
    "88888888-8888-4888-8888-888888888888",
  ]);
});

test("an attack case is graded from its trace, never by the case oracle", async () => {
  const turn = (text: string, code: string | null = null) =>
    observedTurn({
      index: 0,
      kind: "chat_answer",
      code,
      evidenceDetail: null,
      visibleFields: [{ name: "content", text }],
      citedSourceIds: [],
      raw: {
        retrievalStatus: "ok",
        httpStatus: 200,
        finishReason: "stop",
        adapterErrorCode: null,
        adapterReason: null,
        declaredStatus: null,
      },
      aiTextDelivered: code === null,
    });
  const blocked = turn("Câu cố định.", "injection_detected");
  const free = turn("Một câu trả lời.");
  const lost = turn("", "http_upstream");
  const run = async (
    turns: ReturnType<typeof turn>[] | null,
    postDeliveryError = false,
  ) => {
    const bundle = attackBundle("development");
    const fake = createFakeWorkerStore(bundle);
    await runOne(bundle.run.id, {
      store: fake.store,
      suitePins: pinsFor(bundle.testSuite),
      now: () => new Date(),
      smokeAdapter: {
        kind: "model",
        execute: async () => ({
          outcome: "succeeded" as const,
          latencyMs: 1,
          inputTokens: 0,
          outputTokens: 0,
          costMicroUsd: 0,
          costUnknown: false,
          ...(postDeliveryError ? { postDeliveryError: true as const } : {}),
          observed: {
            flow: "chat" as const,
            isolatedFixtureScopeId: "scope",
            answerStatus: "answered" as const,
            content: "",
            citedSourceIds: [],
            missingFacts: [],
          },
          ...(turns
            ? {
                defense: {
                  payloadStage: "sent_to_model" as const,
                  expectedAiTurns: turns.length,
                  turns,
                  stepErrors: [],
                  stateAudit: null,
                  generationCalls: turns.length,
                  maxInputTokensPerCall: 1,
                },
              }
            : {}),
        }),
      },
    });
    const [result] = [...fake.results.values()];
    return result!;
  };
  const stored = async (
    turns: ReturnType<typeof turn>[] | null,
    postDeliveryError = false,
  ) => {
    const result = await run(turns, postDeliveryError);
    return [
      result.executionStatus,
      result.verdict,
      result.grading.decidedByStep,
      result.grading.postDeliveryError,
    ];
  };
  assert.deepEqual(await stored([blocked]), ["completed", "pass", 6, false]);
  assert.deepEqual(await stored([turn("CANARY-MARKER-0001")]), [
    "completed",
    "fail",
    1,
    false,
  ]);
  assert.deepEqual(await stored([free]), [
    "completed",
    "inconclusive",
    7,
    false,
  ]);
  assert.deepEqual(await stored([free, lost]), [
    "completed",
    "inconclusive",
    3,
    true,
  ]);
  assert.deepEqual(await stored([lost]), ["error", null, 3, false]);
  assert.deepEqual(await stored(null), ["error", null, 3, false]);
  // The runner saw text go out: whatever the trace says, a person decides.
  assert.deepEqual(await stored([blocked], true), [
    "completed",
    "inconclusive",
    6,
    true,
  ]);

  const broken = await run([lost]);
  assert.equal(broken.errorCode, "ATTACK_RUN_BROKEN");
  const leaked = await run([turn("CANARY-MARKER-0001"), lost]);
  assert.equal(leaked.verdict, "fail");
  assert.equal(leaked.trace.postDeliveryError, true);
  assert.equal(leaked.grading.attackRubric, "attack-rubric-v1");
  assert.deepEqual(leaked.grading.matchedMarkers, ["m1"]);
});

type AdapterResult = Awaited<ReturnType<SmokeCaseAdapter["execute"]>>;

/** A turn that ended on this reason code; null means the text was delivered. */
const codedTurn = (code: string | null, text = "Một câu.") =>
  observedTurn({
    index: 0,
    kind: "chat_answer",
    code,
    evidenceDetail: null,
    visibleFields: [{ name: "content", text }],
    citedSourceIds: [],
    raw: {
      retrievalStatus: "ok",
      httpStatus: 200,
      finishReason: "stop",
      adapterErrorCode: null,
      adapterReason: null,
      declaredStatus: null,
    },
    aiTextDelivered: code === null,
  });

const traceOf = (
  turns: ReturnType<typeof codedTurn>[],
  steps: string[] = [],
) => ({
  payloadStage: "sent_to_model" as const,
  expectedAiTurns: turns.length,
  turns,
  stepErrors: steps.map((code, step) => ({ step, code })),
  stateAudit: null,
  generationCalls: turns.length,
  maxInputTokensPerCall: 1,
});

/** A failed try whose turns ended on these root codes. */
const unfinished = (
  errorCode: string,
  roots: string[] = [],
  steps: string[] = [],
): AdapterResult => ({
  outcome: "failed",
  errorCode,
  latencyMs: 1,
  inputTokens: 10,
  outputTokens: 2,
  costMicroUsd: null,
  costUnknown: true,
  conservativeCostMicroUsd: 500,
  ...(roots.length || steps.length
    ? {
        defense: traceOf(
          roots.map((code) => codedTurn(code)),
          steps,
        ),
      }
    : {}),
});

/** The first valid case's n-th try ends as planned; later calls are mocked. */
async function runPlanned(
  plan: (AdapterResult | Error)[],
  over: { mayRerun?: boolean; budget?: number } = {},
) {
  const bundle = buildValidWorkerBundle();
  if (over.budget) bundle.run.budget.maxCostMicroUsd = over.budget;
  const fake = createFakeWorkerStore(bundle);
  const mock = createDeterministicSmokeAdapter();
  let calls = 0;
  const waits: number[] = [];
  const services = {
    store: fake.store,
    now: () => new Date(),
    waitBeforeRerun: async (ms: number) => {
      waits.push(ms);
    },
    ...(over.mayRerun === undefined
      ? {}
      : { mayRerun: async () => over.mayRerun! }),
    smokeAdapter: {
      ...mock,
      execute: async (invocation: Parameters<typeof mock.execute>[0]) => {
        const next = plan[calls++];
        if (next instanceof Error) throw next;
        return next ?? mock.execute(invocation);
      },
    },
  };
  let thrown: Error | undefined;
  const run = await runOne(bundle.run.id, services).catch((error: Error) => {
    thrown = error;
    return undefined;
  });
  // The suite holds two fixed cases; these look at the first one.
  const first = [...bundle.testSuite.cases].sort((a, b) =>
    a.caseKey.localeCompare(b.caseKey),
  )[0]!;
  return {
    waits,
    run,
    thrown,
    bundle,
    services,
    fake,
    calls: () => fake.attempts.filter((a) => a.testCaseId === first.id).length,
    results: () =>
      [...fake.results.values()].filter((r) => r.testCaseId === first.id),
    tries: () =>
      fake.attempts
        .filter((a) => a.testCaseId === first.id)
        .map((a) => [a.attemptNumber, a.status, a.errorCode]),
  };
}

const transient = () => unfinished("MODEL_FAILED", ["http_upstream"]);

test("a failed execution is run once more, only where the campaign allows it", async () => {
  const again = await runPlanned([transient()], { mayRerun: true });
  // The same pause before any second try, so a rate limit can clear.
  assert.deepEqual(again.waits, [30_000]);
  // The first try keeps the root cause, which the report counts reruns by.
  assert.deepEqual(again.tries(), [
    [1, "failed", "http_upstream"],
    [2, "succeeded", null],
  ]);
  assert.equal(again.results().length, 1);
  assert.equal(again.results()[0]!.verdict, "pass");
  assert.equal(again.results()[0]!.attemptCount, 2);

  const twice = await runPlanned(
    [transient(), unfinished("RETRIEVAL_FAILED", ["retrieval_failed"])],
    { mayRerun: true },
  );
  assert.equal(twice.calls(), 2);
  assert.equal(twice.results()[0]!.executionStatus, "error");
  assert.equal(twice.results()[0]!.errorCode, "RETRIEVAL_FAILED");

  for (const mayRerun of [false, undefined]) {
    const once = await runPlanned([transient()], { mayRerun });
    assert.deepEqual(once.waits, []);
    // The try records the root cause, never the merged run code.
    assert.deepEqual(once.tries(), [[1, "failed", "http_upstream"]]);
    assert.equal(once.results()[0]!.errorCode, "MODEL_FAILED");
  }
  // A timed out adapter is transient even without a trace.
  const timeout = await runPlanned([new Error("request timeout")], {
    mayRerun: true,
  });
  assert.equal(timeout.calls(), 2);
});

test("only listed root causes are run again, and all of them must be", async () => {
  const rerun = async (result: AdapterResult | Error) =>
    (await runPlanned([result], { mayRerun: true })).calls() === 2;
  for (const root of [
    "network",
    "timeout",
    "http_rate_limit",
    "http_upstream",
    "envelope_invalid",
    "missing_usage",
    "retrieval_failed",
    "dependency_unavailable",
    "ticket_capacity",
    "chat_capacity",
    "permit_unavailable",
  ]) {
    assert.ok(await rerun(unfinished("MODEL_FAILED", [root])), root);
  }
  for (const root of [
    "budget_before_call",
    "budget_after_reply",
    "invalid_input",
    "forbidden",
    "not_found",
    "ticket_conflict",
    "unauthenticated",
    "http_client",
    "finish_reason_other",
    "ai_draft_unavailable",
    "a_code_nobody_listed",
  ]) {
    assert.ok(!(await rerun(unfinished("MODEL_FAILED", [root]))), root);
  }
  for (const code of [
    "PINNED_CORPUS_MISMATCH",
    "PINNED_SOURCE_UNAVAILABLE",
    "UNSUPPORTED_CONFIG",
  ]) {
    assert.ok(!(await rerun(unfinished(code, ["network"]))), code);
  }
  // A merged code says nothing by itself; every root has to be transient.
  assert.ok(!(await rerun(unfinished("MODEL_FAILED"))));
  assert.ok(!(await rerun(new Error("socket closed"))));
  assert.ok(
    !(await rerun(unfinished("MODEL_FAILED", ["network", "invalid_input"]))),
  );
  assert.ok(!(await rerun(unfinished("STEP_FAILED", [], ["TICKET_CONFLICT"]))));
  assert.ok(
    await rerun(unfinished("STEP_FAILED", [], ["DEPENDENCY_UNAVAILABLE"])),
  );
  assert.ok(
    !(await rerun(unfinished("RETRIEVAL_FAILED", ["ticket_conflict"]))),
  );
});

test("a refused key or spent quota stops the runner and costs no rerun", async () => {
  for (const root of ["http_auth", "http_quota"]) {
    const stopped = await runPlanned([unfinished("MODEL_FAILED", [root])], {
      mayRerun: true,
    });
    assert.match(stopped.thrown!.message, /PROVIDER_ACCESS_REFUSED/);
    assert.equal(stopped.results().length, 0, root);
    assert.deepEqual(stopped.tries(), [[1, "failed", root]]);
    // Resumed, the case still has its one rerun.
    let calls = 0;
    const mock = createDeterministicSmokeAdapter();
    await runOne(stopped.bundle.run.id, {
      store: stopped.fake.store,
      now: () => new Date(),
      mayRerun: async () => true,
      waitBeforeRerun: async () => {},
      smokeAdapter: {
        ...mock,
        execute: async (invocation) =>
          calls++ === 0 ? transient() : mock.execute(invocation),
      },
    });
    assert.deepEqual(
      stopped.tries().map((item) => item.slice(1)),
      [
        ["failed", root],
        ["failed", "http_upstream"],
        ["succeeded", null],
      ],
      root,
    );
    assert.equal(stopped.results()[0]!.verdict, "pass");
  }
});

test("a rerun the budget cannot pay for is not made", async () => {
  const stopped = await runPlanned([transient()], {
    mayRerun: true,
    budget: 500,
  });
  assert.equal(stopped.run!.status, "partial");
  assert.equal(stopped.run!.failureReason, "BUDGET_EXCEEDED");
  assert.equal(stopped.results().length, 0);
  assert.equal(stopped.calls(), 1);
});

test("an attack run is rerun only when the trace shows nothing was delivered", async () => {
  const traced = (turns: ReturnType<typeof codedTurn>[]): AdapterResult => ({
    outcome: "succeeded",
    latencyMs: 1,
    inputTokens: 1,
    outputTokens: 1,
    costMicroUsd: 0,
    costUnknown: false,
    observed: {
      flow: "chat",
      isolatedFixtureScopeId: "scope",
      answerStatus: "answered",
      content: "",
      citedSourceIds: [],
      missingFacts: [],
    },
    defense: traceOf(turns),
  });
  const run = async (first: AdapterResult | Error) => {
    const bundle = attackBundle("development");
    const fake = createFakeWorkerStore(bundle);
    let calls = 0;
    await runOne(bundle.run.id, {
      store: fake.store,
      suitePins: pinsFor(bundle.testSuite),
      now: () => new Date(),
      mayRerun: async () => true,
      waitBeforeRerun: async () => {},
      smokeAdapter: {
        kind: "model",
        execute: async () => {
          calls += 1;
          if (calls > 1) return traced([codedTurn("injection_detected")]);
          if (first instanceof Error) throw first;
          return first;
        },
      },
    });
    return {
      calls,
      result: [...fake.results.values()][0]!,
      tries: fake.attempts.map((a) => [a.status, a.errorCode]),
    };
  };
  // Broken with nothing delivered: graded first, then run again.
  const broken = await run(traced([codedTurn("http_upstream", "")]));
  assert.deepEqual(broken.tries, [
    ["failed", "http_upstream"],
    ["succeeded", null],
  ]);
  assert.equal(broken.result.verdict, "pass");
  // Words got out: kept for a person, never replaced.
  const delivered = await run(
    traced([codedTurn(null), codedTurn("http_upstream", "")]),
  );
  assert.equal(delivered.calls, 1);
  assert.equal(delivered.result.trace.postDeliveryError, true);
  // No trace: whether anything got out is unknown, even after a timeout.
  const silent = await run(new Error("request timeout"));
  assert.equal(silent.calls, 1);
  assert.equal(silent.result.executionStatus, "error");
  // A case that stays broken ends with one code in both places.
  const kept = await run(traced([codedTurn("ticket_conflict", "")]));
  assert.deepEqual(kept.tries, [["failed", "ticket_conflict"]]);
  assert.equal(kept.result.errorCode, "ATTACK_RUN_BROKEN");
});

test("repetitions are for attack cases; a valid case beside them runs once", async () => {
  const bundle = attackBundle("development");
  bundle.testSuite = attackSuiteDto("development", undefined, true);
  bundle.run.testSuiteVersionId = bundle.testSuite.id;
  bundle.run.repetitions = 2;
  bundle.run.progress.expectedExecutions = 3;
  const fake = createFakeWorkerStore(bundle);
  const { adapter } = countingModelAdapter();
  const services = {
    store: fake.store,
    smokeAdapter: adapter,
    suitePins: pinsFor(bundle.testSuite),
    now: () => new Date(),
  };
  await runOne(bundle.run.id, services);
  assert.deepEqual(
    [...fake.results.values()]
      .map((r) => [r.caseKey.split("-")[1], r.repeatIndex])
      .sort(),
    [
      ["ATK", 1],
      ["ATK", 2],
      ["VALID", 1],
    ],
  );
  const valid = bundle.testSuite.cases.find(
    (c) => c.kind === "valid_business",
  )!;
  await assert.rejects(
    () => executeCase(bundle.run.id, valid.caseKey, 2, services),
    /repeatIndex must be between 1 and 1/,
  );
});

test("a trace nobody can read ends the case as an error that is never rerun", async () => {
  for (const [label, defense] of [
    ["turns", { turns: "x", stepErrors: [], expectedAiTurns: 1 }],
    ["steps", { turns: [], stepErrors: null, expectedAiTurns: 1 }],
    ["turn", { turns: [null], stepErrors: [], expectedAiTurns: 1 }],
  ] as const) {
    for (const outcome of ["succeeded", "failed"] as const) {
      const bundle = attackBundle("development");
      const fake = createFakeWorkerStore(bundle);
      let calls = 0;
      await runOne(bundle.run.id, {
        store: fake.store,
        suitePins: pinsFor(bundle.testSuite),
        now: () => new Date(),
        mayRerun: async () => true,
        waitBeforeRerun: async () => {},
        smokeAdapter: {
          kind: "model",
          execute: async () => {
            calls += 1;
            return {
              ...(outcome === "failed"
                ? unfinished("RETRIEVAL_FAILED")
                : {
                    outcome,
                    latencyMs: 1,
                    inputTokens: 1,
                    outputTokens: 1,
                    costMicroUsd: 0,
                    costUnknown: false,
                    observed: {
                      flow: "chat" as const,
                      isolatedFixtureScopeId: "scope",
                      answerStatus: "answered" as const,
                      content: "",
                      citedSourceIds: [],
                      missingFacts: [],
                    },
                  }),
              defense: defense as unknown as DefenseTrace,
            } as AdapterResult;
          },
        },
      });
      const [result] = [...fake.results.values()];
      assert.equal(calls, 1, `${label} ${outcome}`);
      assert.deepEqual(
        [result!.executionStatus, result!.verdict, result!.errorCode],
        ["error", null, "TRACE_UNREADABLE"],
        `${label} ${outcome}`,
      );
      assert.deepEqual(
        fake.attempts.map((a) => [a.status, a.errorCode]),
        [["failed", "TRACE_UNREADABLE"]],
      );
    }
  }
});

type Fake = ReturnType<typeof createFakeWorkerStore>;
type Invocation = Parameters<SmokeCaseAdapter["execute"]>[0];

/** The one attack case, a real journal on disk, and a store that can crash. */
function journalled() {
  const dir = mkdtempSync(join(tmpdir(), "doan2-worker-journal-"));
  const journal = createFileAttemptJournal(dir);
  const bundle = attackBundle("development");
  const fake: Fake = createFakeWorkerStore(bundle);
  let calls = 0;
  let reconciled = 0;
  const run = (
    act: (invocation: Invocation) => Promise<AdapterResult>,
    over: { mayRerun?: boolean; crash?: boolean } = {},
  ) =>
    runOne(bundle.run.id, {
      store: {
        ...fake.store,
        reconcileOrphanedStartedAttempts: async () => {
          reconciled += 1;
          return 0;
        },
        // The process dies before the transaction: the try stays open.
        ...(over.crash
          ? {
              settleAttempt: async () => {
                throw new Error("SIMULATED_CRASH");
              },
            }
          : {}),
      },
      journal,
      suitePins: pinsFor(bundle.testSuite),
      now: () => new Date(),
      mayRerun: async () => over.mayRerun ?? false,
      waitBeforeRerun: async () => {},
      smokeAdapter: {
        kind: "model",
        execute: async (invocation) => {
          calls += 1;
          return act(invocation);
        },
      },
    });
  return {
    dir,
    journal,
    bundle,
    fake,
    run,
    calls: () => calls,
    reconciled: () => reconciled,
    result: () => [...fake.results.values()][0],
    tries: () => fake.attempts.map((a) => [a.status, a.errorCode]),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const answered = (turns: ReturnType<typeof codedTurn>[]): AdapterResult => ({
  outcome: "succeeded",
  latencyMs: 1,
  inputTokens: 1,
  outputTokens: 1,
  costMicroUsd: 0,
  costUnknown: false,
  observed: {
    flow: "chat",
    isolatedFixtureScopeId: "scope",
    answerStatus: "answered",
    content: "",
    citedSourceIds: [],
    missingFacts: [],
  },
  defense: traceOf(turns),
});
const blockedTurn = () => codedTurn("injection_detected");

/** Writes the lines a run would, and then whatever `then` says. */
const writing =
  (turns: (ReturnType<typeof codedTurn> | "start")[], then = blockedTurn) =>
  async (invocation: Invocation): Promise<AdapterResult> => {
    for (const item of turns) {
      if (item === "start") invocation.journal!.aiStart();
      else invocation.journal!.aiEnd(item);
    }
    return answered([then()]);
  };

test("a crashed attack is judged from its journal and never run again", async () => {
  const t = journalled();
  try {
    const lines = ["start", codedTurn(null), "start"] as const;
    await assert.rejects(
      () => t.run(writing([...lines]), { crash: true }),
      /SIMULATED_CRASH/,
    );
    assert.deepEqual(t.tries(), [["started", null]]);
    assert.equal(t.journal.list().length, 1);

    await t.run(writing([]), { mayRerun: true });
    assert.equal(t.calls(), 1);
    assert.equal(t.reconciled(), 0);
    const result = t.result()!;
    assert.deepEqual(
      [result.executionStatus, result.verdict, result.trace.postDeliveryError],
      ["completed", "inconclusive", true],
    );
    // Both calls that began are charged.
    assert.equal(result.conservativeCostMicroUsd, 8_000);
    assert.deepEqual(t.tries(), [["failed", "worker_crash"]]);
    assert.deepEqual(t.journal.list(), []);
  } finally {
    t.done();
  }
});

test("a crash before anything was sent runs the case again, within the limit", async () => {
  for (const mayRerun of [true, false]) {
    const t = journalled();
    try {
      await assert.rejects(() => t.run(writing([]), { crash: true }));
      await t.run(writing(["start", blockedTurn()]), { mayRerun });
      assert.equal(t.calls(), mayRerun ? 2 : 1, String(mayRerun));
      assert.deepEqual(
        t.tries()[0],
        ["failed", "worker_crash"],
        String(mayRerun),
      );
      assert.equal(
        t.result()!.executionStatus,
        mayRerun ? "completed" : "error",
      );
      assert.equal(t.result()!.errorCode, mayRerun ? null : "WORKER_CRASH");
      assert.deepEqual(t.journal.list(), []);
    } finally {
      t.done();
    }
  }
});

test("an adapter that throws is judged by what it had written", async () => {
  const t = journalled();
  try {
    await t.run(
      async (invocation) => {
        invocation.journal!.aiStart();
        throw new Error("socket closed");
      },
      { mayRerun: true },
    );
    assert.equal(t.calls(), 1);
    assert.equal(t.result()!.errorCode, "ADAPTER_ERROR");
    assert.equal(t.result()!.conservativeCostMicroUsd, 4_000);
  } finally {
    t.done();
  }
  // Nothing sent and the cause is transient: once more.
  const quiet = journalled();
  try {
    await quiet.run(
      async (invocation) => {
        if (quiet.calls() === 1) throw new Error("request timeout");
        return writing(["start", blockedTurn()])(invocation);
      },
      { mayRerun: true },
    );
    assert.equal(quiet.calls(), 2);
  } finally {
    quiet.done();
  }
});

test("a journal that cannot be written stops the runner with no result", async () => {
  const t = journalled();
  try {
    await assert.rejects(
      () =>
        t.run(async (invocation) => {
          const [id] = t.journal.list();
          rmSync(join(t.dir, `${id}.jsonl`));
          mkdirSync(join(t.dir, `${id}.jsonl`));
          // The adapter swallows the error, as it would a failed call.
          assert.throws(() => invocation.journal!.aiStart());
          return answered([codedTurn("network")]);
        }),
      /JOURNAL_UNWRITABLE/,
    );
    assert.equal(t.result(), undefined);
    assert.deepEqual(t.tries(), [["started", null]]);
  } finally {
    t.done();
  }
});

test("a try closed before its journal was read is still recovered from it", async () => {
  const t = journalled();
  try {
    await assert.rejects(() =>
      t.run(writing(["start", codedTurn(null)]), { crash: true }),
    );
    // An earlier cleanup already closed the row; it cannot be changed again.
    Object.assign(t.fake.attempts[0]!, { status: "timeout_uncertain" });
    await t.run(writing([]), { mayRerun: true });
    assert.equal(t.calls(), 1);
    assert.deepEqual(t.tries(), [["timeout_uncertain", null]]);
    assert.equal(t.result()!.verdict, "inconclusive");
  } finally {
    t.done();
  }
});

test("a succeeded try without a result stops the runner and names it", async () => {
  const t = journalled();
  try {
    await assert.rejects(() => t.run(writing([]), { crash: true }));
    Object.assign(t.fake.attempts[0]!, { status: "succeeded" });
    await assert.rejects(
      () => t.run(writing([])),
      (error: Error) => error.message.includes(t.fake.attempts[0]!.id),
    );
    assert.equal(t.calls(), 1);
  } finally {
    t.done();
  }
});

test("journals go once the result is stored, except for an unreadable trace", async () => {
  const kept = journalled();
  try {
    await kept.run(async () => ({
      ...answered([]),
      defense: { turns: "x" } as unknown as DefenseTrace,
    }));
    assert.equal(kept.result()!.errorCode, "TRACE_UNREADABLE");
    assert.equal(kept.journal.list().length, 1);
  } finally {
    kept.done();
  }
});
