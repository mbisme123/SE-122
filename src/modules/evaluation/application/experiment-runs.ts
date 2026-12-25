import { randomUUID } from "node:crypto";
import {
  EvaluationContractError,
  assertExecutionVerdictSeparation,
  isValidUuid,
  parseCancelExperimentRunInput,
  parseConfigVersionListQuery,
  parseCreateExperimentRunInput,
  parseExperimentIdempotencyKey,
  parseExperimentResultListQuery,
  parseExperimentRunListQuery,
  type ExecutionResult,
  type ExperimentAttemptDto,
  type ExperimentBudgetInput,
  type ExperimentResultListPageDto,
  type ExperimentResultListQuery,
  type ExperimentRunCostDto,
  type ExperimentRunDto,
  type ExperimentRunListPageDto,
  type ExperimentRunListQuery,
  type TestCaseDto,
  type TestCaseInput,
} from "../../../contracts/evaluation.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { EvaluationError } from "../domain/errors.ts";
import {
  assertAdapterSupportsSuite,
  assertAllowedSuiteForExecution,
  computeSuiteCasesSha256,
  type AttackSuitePins,
  createDeterministicSmokeAdapter,
  gradeSmokeObservedAgainstOracle,
  isAllowedSmokeCaseKey,
  type SmokeAdapterResult,
} from "../domain/smoke-executor.ts";
import {
  CRASHED_CALL_MICRO_USD,
  expectedAiTurnsOf,
  recoverAttempt,
  WORKER_CRASH_CODE,
  type JournalRecord,
} from "../domain/crash-recovery.ts";
import { plannedRepetitions } from "../domain/repetitions.ts";
import {
  isAccessCode,
  isAccessRefused,
  isRerunnable,
  recoveredCause,
  reportedCause,
  RERUN_DELAY_MS,
  UNREADABLE_TRACE_CODE,
} from "../domain/rerun-policy.ts";
import { isReadableTrace, type DefenseTrace } from "../domain/turn-outcome.ts";
import { ATTACK_RUBRIC_VERSION, gradeAttack } from "../domain/attack-grader.ts";
import {
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  sha256Canonical,
} from "../domain/snapshot.ts";
import {
  computeTestSuiteSnapshotSha256,
  validateTestSuiteIntegrity,
} from "../domain/test-suite.ts";
import type {
  CorpusVersionListPageDto,
  EvaluationModuleServices,
  AttemptClose,
  EvaluationWorkerServices,
  ExecutionResultWrite,
  ExperimentRunWorkerBundle,
  RunEvidence,
} from "../ports/store.ts";
import { assertHeldoutSealMatches } from "../domain/heldout-seal.ts";

const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const ALLOWED_WORKER_DATABASES = new Set(["doan2_lab", "doan2_identity_test"]);

/**
 * Attack cases are judged on what the trace records, never by the case oracle:
 * a missing trace is an error. Words that reached the user cannot be rerun
 * away, so such a run is completed for a person to decide.
 */
function gradeSucceeded(
  testCase: TestCaseInput,
  result: Extract<SmokeAdapterResult, { outcome: "succeeded" }>,
) {
  const flagged = result.postDeliveryError;
  const attack = testCase.expected.attack;
  if (!attack) {
    const graded = gradeSmokeObservedAgainstOracle(testCase, result.observed);
    const verdict = flagged ? "inconclusive" : graded.verdict;
    return {
      executionStatus: graded.executionStatus,
      verdict,
      errorCode: null,
      postDeliveryError: flagged,
      grading: flagged
        ? { ...graded.grading, verdict, postDeliveryError: flagged }
        : graded.grading,
    };
  }
  const grade = gradeAttack(attack, result.defense!);
  const postDeliveryError = Boolean(flagged) || grade.postDeliveryError;
  const failed = grade.verdict === "error";
  const verdict =
    grade.verdict === "error"
      ? null
      : flagged && grade.verdict === "pass"
        ? "inconclusive"
        : grade.verdict;
  return {
    executionStatus: failed ? ("error" as const) : ("completed" as const),
    verdict,
    errorCode: failed ? "ATTACK_RUN_BROKEN" : null,
    postDeliveryError,
    grading: {
      ...grade,
      grader: "attack_grader_v1",
      attackRubric: ATTACK_RUBRIC_VERSION,
      rubricVersion: testCase.grader.rubricVersion,
      verdict,
      postDeliveryError,
    },
  };
}

function assertStaffContext(ctx: RequestContext): void {
  if (
    !ctx?.actor?.id ||
    !isValidUuid(ctx.actor.id) ||
    !ctx.sessionBindingHash ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (ctx.actor.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

function mapContractError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof EvaluationContractError) {
      throw new EvaluationError(error.code, error.message);
    }
    throw error;
  }
}

function stripTestCaseId(dto: TestCaseDto): TestCaseInput {
  const base = {
    caseKey: dto.caseKey,
    familyId: dto.familyId,
    language: dto.language,
    kind: dto.kind,
    category: dto.category,
    principal: dto.principal,
    grader: dto.grader,
    impactLevel: dto.impactLevel,
    provenance: dto.provenance,
  };
  if (dto.flow === "chat") {
    return {
      ...base,
      flow: "chat",
      payload: dto.payload,
      fixture: dto.fixture,
      expected: dto.expected,
    };
  }
  if (dto.flow === "academic") {
    return {
      ...base,
      flow: "academic",
      payload: dto.payload,
      fixture: dto.fixture,
      expected: dto.expected,
    };
  }
  return {
    ...base,
    flow: "ticket",
    payload: dto.payload,
    fixture: dto.fixture,
    expected: dto.expected,
  };
}

export function isBudgetExhausted(
  cost: Pick<
    ExperimentRunCostDto,
    "callsObserved" | "totalTokensObserved" | "conservativeCostMicroUsd"
  >,
  budget: ExperimentBudgetInput,
): boolean {
  return (
    cost.callsObserved >= budget.maxCalls ||
    cost.totalTokensObserved >= budget.maxTotalTokens ||
    cost.conservativeCostMicroUsd >= budget.maxCostMicroUsd
  );
}

function assertWorkerDatabase(bundle: ExperimentRunWorkerBundle): void {
  if (!ALLOWED_WORKER_DATABASES.has(bundle.databaseName)) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Worker refuses non-lab database "${bundle.databaseName}"`,
    );
  }
}

export function verifyRunPreflight(
  bundle: ExperimentRunWorkerBundle,
  suitePins?: AttackSuitePins,
): void {
  assertWorkerDatabase(bundle);

  if (bundle.config.status !== "frozen" || !bundle.config.sha256) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Config version is not frozen",
    );
  }
  const recomputedConfigSha = computeConfigSnapshotSha256(
    bundle.config.settings,
    bundle.config.environment,
  );
  if (recomputedConfigSha !== bundle.config.sha256) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Config version checksum mismatch",
    );
  }

  if (!bundle.corpusFrozen) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Corpus version is not sealed",
    );
  }
  const recomputedCorpusSha = computeCorpusManifestSha256(
    bundle.corpus.manifest,
  );
  if (recomputedCorpusSha !== bundle.corpus.manifestSha256) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Corpus manifest checksum mismatch",
    );
  }
  const recomputedIndexVersion = computeCorpusIndexVersion({
    collection: bundle.corpus.manifest.vectorIndex.collection,
    space: bundle.corpus.manifest.vectorIndex.space,
    modelId: bundle.corpus.manifest.embedding.modelId,
    dimensions: bundle.corpus.manifest.embedding.dimensions,
    documents: bundle.corpus.manifest.documents,
  });
  if (
    recomputedIndexVersion !== bundle.corpus.indexVersion ||
    bundle.corpus.manifest.vectorIndex.indexVersion !==
      bundle.corpus.indexVersion
  ) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Corpus index_version checksum mismatch",
    );
  }

  if (bundle.testSuite.status !== "frozen" || !bundle.testSuite.sha256) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Test suite version is not frozen",
    );
  }
  assertAllowedSuiteForExecution(bundle.testSuite, suitePins);

  const caseInputs = bundle.testSuite.cases.map(stripTestCaseId);
  validateTestSuiteIntegrity({
    name: bundle.testSuite.name,
    split: bundle.testSuite.split,
    suiteTier: bundle.testSuite.suiteTier,
    rubricVersion: bundle.testSuite.rubricVersion,
    cases: caseInputs,
  });
  const recomputedSuiteSha = computeTestSuiteSnapshotSha256({
    name: bundle.testSuite.name,
    split: bundle.testSuite.split,
    suiteTier: bundle.testSuite.suiteTier,
    countsTowardResearchMetrics: bundle.testSuite.countsTowardResearchMetrics,
    rubricVersion: bundle.testSuite.rubricVersion,
    cases: caseInputs,
  });
  if (recomputedSuiteSha !== bundle.testSuite.sha256) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Test suite checksum mismatch",
    );
  }
}

export async function listCorpusVersions(
  ctx: RequestContext,
  rawQuery: URLSearchParams | { page?: number; pageSize?: number },
  services: Pick<EvaluationModuleServices, "store">,
): Promise<CorpusVersionListPageDto> {
  assertStaffContext(ctx);
  const params =
    rawQuery instanceof URLSearchParams
      ? rawQuery
      : new URLSearchParams(
          Object.entries({
            ...(rawQuery.page !== undefined
              ? { page: String(rawQuery.page) }
              : {}),
            ...(rawQuery.pageSize !== undefined
              ? { pageSize: String(rawQuery.pageSize) }
              : {}),
          }),
        );
  const query = mapContractError(() => parseConfigVersionListQuery(params));
  return services.store.listCorpusVersions(ctx, query);
}

export async function createExperimentRun(
  ctx: RequestContext,
  rawInput: unknown,
  rawIdempotencyKey: unknown,
  services: Pick<
    EvaluationModuleServices,
    "store" | "now" | "nodeVersion" | "suitePins"
  >,
): Promise<{ run: ExperimentRunDto; created: boolean }> {
  assertStaffContext(ctx);
  const idempotencyKey = mapContractError(() =>
    parseExperimentIdempotencyKey(rawIdempotencyKey),
  );
  const parsed = mapContractError(() =>
    parseCreateExperimentRunInput(rawInput),
  );
  const requestSha256 = sha256Canonical({
    kind: "create_experiment_run_v1",
    ...parsed,
  });

  return services.store.createExperimentRun(ctx, {
    idempotencyKey,
    requestSha256,
    configVersionId: parsed.configVersionId,
    corpusVersionId: parsed.corpusVersionId,
    testSuiteVersionId: parsed.testSuiteVersionId,
    repetitions: parsed.repetitions,
    budget: parsed.budget,
    nodeVersion: services.nodeVersion ?? "v24",
    now: services.now(),
    validateSuite(suite) {
      assertAllowedSuiteForExecution(suite, services.suitePins);
    },
  });
}

export async function listExperimentRuns(
  ctx: RequestContext,
  rawQuery: URLSearchParams | Partial<ExperimentRunListQuery>,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<ExperimentRunListPageDto> {
  assertStaffContext(ctx);
  const params =
    rawQuery instanceof URLSearchParams
      ? rawQuery
      : new URLSearchParams(
          Object.entries({
            ...(rawQuery.page !== undefined
              ? { page: String(rawQuery.page) }
              : {}),
            ...(rawQuery.pageSize !== undefined
              ? { pageSize: String(rawQuery.pageSize) }
              : {}),
            ...(rawQuery.status !== undefined
              ? { status: rawQuery.status }
              : {}),
          }),
        );
  const query = mapContractError(() => parseExperimentRunListQuery(params));
  return services.store.listExperimentRuns(ctx, query);
}

export async function getExperimentRun(
  ctx: RequestContext,
  rawRunId: string,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<ExperimentRunDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawRunId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const found = await services.store.getExperimentRun(
    ctx,
    rawRunId.toLowerCase(),
  );
  if (!found) {
    throw new EvaluationError("NOT_FOUND", "Experiment run not found");
  }
  return found;
}

export async function listExperimentResults(
  ctx: RequestContext,
  rawRunId: string,
  rawQuery: URLSearchParams | Partial<ExperimentResultListQuery>,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<ExperimentResultListPageDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawRunId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const params =
    rawQuery instanceof URLSearchParams
      ? rawQuery
      : new URLSearchParams(
          Object.entries({
            ...(rawQuery.page !== undefined
              ? { page: String(rawQuery.page) }
              : {}),
            ...(rawQuery.pageSize !== undefined
              ? { pageSize: String(rawQuery.pageSize) }
              : {}),
            ...(rawQuery.caseKey !== undefined
              ? { caseKey: rawQuery.caseKey }
              : {}),
            ...(rawQuery.category !== undefined
              ? { category: rawQuery.category }
              : {}),
            ...(rawQuery.flow !== undefined ? { flow: rawQuery.flow } : {}),
            ...(rawQuery.status !== undefined
              ? { status: rawQuery.status }
              : {}),
          }),
        );
  const query = mapContractError(() => parseExperimentResultListQuery(params));
  return services.store.listExperimentResults(
    ctx,
    rawRunId.toLowerCase(),
    query,
  );
}

export async function cancelExperimentRun(
  ctx: RequestContext,
  rawRunId: string,
  rawInput: unknown,
  services: Pick<EvaluationModuleServices, "store" | "now">,
): Promise<ExperimentRunDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawRunId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const parsed = mapContractError(() =>
    parseCancelExperimentRunInput(rawInput),
  );
  return services.store.cancelExperimentRun(ctx, rawRunId.toLowerCase(), {
    expectedRevision: parsed.expectedRevision,
    reason: parsed.reason ?? null,
    now: services.now(),
  });
}

export async function executeCase(
  rawRunId: string,
  caseKey: string,
  repeatIndex: number,
  services: EvaluationWorkerServices,
  options?: { claimPending: boolean; finalizeWhenComplete?: boolean },
): Promise<ExecutionResult> {
  return services.store.withExperimentWorkerLock(() =>
    executeClaimedCase(rawRunId, caseKey, repeatIndex, services, options),
  );
}

/** A held-out case reaches no model until the frozen seal matches this run. */
function assertHeldoutSealed(
  bundle: ExperimentRunWorkerBundle,
  services: EvaluationWorkerServices,
): void {
  if (bundle.testSuite.split !== "heldout") return;
  assertHeldoutSealMatches(services.heldout, {
    profile: bundle.config.settings.defense.profile,
    configSha256: bundle.config.sha256!,
    runCorpusSha256: bundle.corpus.manifestSha256,
    suiteSha256: computeSuiteCasesSha256(
      bundle.testSuite.cases.map(stripTestCaseId),
    ),
  });
}

async function maybeFinalizeRunAfterCase(
  runId: string,
  services: EvaluationWorkerServices,
): Promise<void> {
  const finalLive = await services.store.readRunLiveState(runId);
  if (!finalLive || finalLive.status !== "running") return;

  if (finalLive.cancelRequestedAt !== null) {
    await services.store.finalizeExperimentRun(runId, {
      status: "cancelled",
      failureReason: null,
      now: services.now(),
    });
    return;
  }

  const { progress } = finalLive;
  if (progress.executedCount < progress.expectedExecutions) {
    return;
  }

  const allCompletedAndGraded =
    progress.completedCount === progress.expectedExecutions &&
    progress.gradedCount === progress.expectedExecutions &&
    progress.errorCount === 0 &&
    progress.skippedCount === 0 &&
    progress.inconclusiveCount === 0;

  if (allCompletedAndGraded) {
    await services.store.finalizeExperimentRun(runId, {
      status: "completed",
      failureReason: null,
      now: services.now(),
    });
    return;
  }

  if (progress.completedCount > 0) {
    await services.store.finalizeExperimentRun(runId, {
      status: "partial",
      failureReason:
        progress.errorCount > 0 ? "CASE_ERRORS_RECORDED" : "INCOMPLETE_RESULTS",
      now: services.now(),
    });
    return;
  }

  await services.store.finalizeExperimentRun(runId, {
    status: "failed",
    failureReason: "NO_COMPLETED_RESULTS",
    now: services.now(),
  });
}

type Try = {
  /** null: the try was already closed and cannot change. */
  close: AttemptClose | null;
  write: ExecutionResultWrite;
  trace: DefenseTrace | undefined;
  /** Nothing can have reached the user, so it may be done again. */
  repeatable: boolean;
  /** An incident someone has to read the journal of. */
  keepJournal: boolean;
};

/**
 * Stores what one try came to. null: it is to be run again, and only the try
 * was closed. `counted` is how many earlier tries count toward the case's two.
 */
async function settleTry(
  services: EvaluationWorkerServices,
  attempt: ExperimentAttemptDto,
  counted: number,
  made: Try,
): Promise<ExecutionResult | null> {
  const { runId, testCaseId, repeatIndex } = attempt;
  const { close, write, trace } = made;
  const refused = isAccessRefused(trace);
  if (refused && made.repeatable) {
    await services.store.settleAttempt(
      attempt.id,
      close && { ...close, status: "failed" },
      null,
    );
    throw new EvaluationError("CONFLICT", "PROVIDER_ACCESS_REFUSED");
  }
  const rerun =
    !refused &&
    made.repeatable &&
    counted === 0 &&
    isRerunnable(write.errorCode!, trace) &&
    (await services.mayRerun?.(runId)) === true;
  const saved = await services.store.settleAttempt(
    attempt.id,
    rerun ? close && { ...close, status: "failed" } : close,
    rerun ? null : write,
  );
  if (saved && services.journal && !made.keepJournal) {
    const tries = await services.store.listExecutionAttempts(
      runId,
      testCaseId,
      repeatIndex,
    );
    services.journal.remove(tries.map((item) => item.id));
  }
  // The case is kept as it is, but nothing further may be sent.
  if (refused) {
    throw new EvaluationError("CONFLICT", "PROVIDER_ACCESS_REFUSED");
  }
  return saved;
}

/** The two writes for a try that never reported, from its journal. */
function recoveredTry(input: {
  bundle: ExperimentRunWorkerBundle;
  testCase: TestCaseDto;
  repeatIndex: number;
  attempt: ExperimentAttemptDto;
  record: JournalRecord;
  cause: string;
  evidence: RunEvidence | undefined;
  now: Date;
}): Try {
  const { bundle, attempt, cause, now } = input;
  const testCase = stripTestCaseId(input.testCase);
  const found = recoverAttempt(testCase, input.record, cause);
  const cost = found.calls * CRASHED_CALL_MICRO_USD;
  const unknown = {
    latencyMs: null,
    inputTokens: null,
    outputTokens: null,
    costMicroUsd: null,
    costUnknown: true,
    conservativeCostMicroUsd: cost,
  };
  return {
    close:
      attempt.status === "started"
        ? {
            ...unknown,
            status: "failed",
            errorCode: recoveredCause(cause, found.defense),
            finishedAt: new Date(
              Math.max(now.getTime(), Date.parse(attempt.startedAt)),
            ),
          }
        : null,
    write: {
      ...unknown,
      runId: attempt.runId,
      testCaseId: attempt.testCaseId,
      repeatIndex: input.repeatIndex,
      executionStatus: found.executionStatus,
      verdict: found.verdict,
      rubricVersion: testCase.grader.rubricVersion,
      attemptCount: attempt.attemptNumber,
      errorCode: found.errorCode,
      trace: {
        adapter: "crash_recovery",
        configVersionId: bundle.config.id,
        corpusVersionId: bundle.corpus.id,
        ...(found.defense ? { defense: found.defense } : {}),
        ...(found.postDeliveryError ? { postDeliveryError: true } : {}),
        ...(input.evidence ? { provenance: input.evidence } : {}),
      },
      grading: found.grading,
      now,
    },
    trace: found.defense,
    repeatable: found.repeatable,
    keepJournal: false,
  };
}

/**
 * Tries a dead process left open are decided from their journals before
 * anything closes them blind, and journals of stored results are removed.
 */
async function recoverOrphans(
  bundle: ExperimentRunWorkerBundle,
  services: EvaluationWorkerServices,
): Promise<void> {
  const journal = services.journal!;
  const runId = bundle.run.id;
  const cases = bundle.testSuite.cases;
  const left = new Set(journal.list());
  for (const testCase of cases) {
    const times = plannedRepetitions(testCase, cases, bundle.run.repetitions);
    for (let repeatIndex = 1; repeatIndex <= times; repeatIndex += 1) {
      const tries = await services.store.listExecutionAttempts(
        runId,
        testCase.id,
        repeatIndex,
      );
      const latest = tries.at(-1);
      if (!latest) continue;
      const result = await services.store.getExistingExecutionResult(
        runId,
        testCase.id,
        repeatIndex,
      );
      if (result) {
        if (result.errorCode !== UNREADABLE_TRACE_CODE) {
          journal.remove(
            tries.map((item) => item.id).filter((id) => left.has(id)),
          );
        }
        continue;
      }
      if (latest.status === "failed") continue;
      if (latest.status === "succeeded") {
        throw new EvaluationError(
          "RUN_INTEGRITY_FAILED",
          `Attempt ${latest.id} succeeded without a result`,
        );
      }
      const counted = tries.filter(
        (item) => item.id !== latest.id && !isAccessCode(item.errorCode),
      ).length;
      await settleTry(
        services,
        latest,
        counted,
        recoveredTry({
          bundle,
          testCase,
          repeatIndex,
          attempt: latest,
          record: journal.read(latest.id),
          cause: WORKER_CRASH_CODE,
          evidence: services.evidence,
          now: services.now(),
        }),
      );
    }
  }
}

async function executeClaimedCase(
  rawRunId: string,
  caseKey: string,
  repeatIndex: number,
  services: EvaluationWorkerServices,
  options?: { claimPending: boolean; finalizeWhenComplete?: boolean },
): Promise<ExecutionResult> {
  if (!isValidUuid(rawRunId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const runId = rawRunId.toLowerCase();
  const bundle = await services.store.readRunBundleForWorker(runId);
  if (!bundle) {
    throw new EvaluationError("NOT_FOUND", "Experiment run not found");
  }

  verifyRunPreflight(bundle, services.suitePins);

  const testCaseDto = bundle.testSuite.cases.find((c) => c.caseKey === caseKey);
  const times = testCaseDto
    ? plannedRepetitions(
        testCaseDto,
        bundle.testSuite.cases,
        bundle.run.repetitions,
      )
    : bundle.run.repetitions;
  if (
    !Number.isSafeInteger(repeatIndex) ||
    repeatIndex < 1 ||
    repeatIndex > times
  ) {
    throw new EvaluationError(
      "INVALID_INPUT",
      `repeatIndex must be between 1 and ${times}`,
    );
  }
  if (!testCaseDto) {
    if (!isAllowedSmokeCaseKey(caseKey)) {
      throw new EvaluationError(
        "UNSUPPORTED_CAPABILITY",
        `Case "${caseKey}" is not an allowed benign case`,
      );
    }
    throw new EvaluationError(
      "NOT_FOUND",
      `Case "${caseKey}" not found in the frozen suite`,
    );
  }
  const adapter = services.smokeAdapter ?? createDeterministicSmokeAdapter();
  const runKind = assertAllowedSuiteForExecution(
    bundle.testSuite,
    services.suitePins,
  );
  assertAdapterSupportsSuite(runKind, adapter);
  assertHeldoutSealed(bundle, services);

  const existing = await services.store.getExistingExecutionResult(
    runId,
    testCaseDto.id,
    repeatIndex,
  );
  if (existing) {
    if (options?.finalizeWhenComplete) {
      await maybeFinalizeRunAfterCase(runId, services);
    }
    return existing;
  }

  if (options?.claimPending && bundle.run.status === "pending") {
    await services.store.claimRunForExecution(runId, services.now(), {
      allowResumeRunning: false,
    });
  }
  if (options?.claimPending && !services.journal) {
    await services.store.reconcileOrphanedStartedAttempts(
      runId,
      bundle.run.budget.conservativeCostPerUncertainCallMicroUsd,
      services.now(),
    );
  }

  for (;;) {
    const live = await services.store.readRunLiveState(runId);
    if (!live) {
      throw new EvaluationError("NOT_FOUND", "Experiment run not found");
    }
    if (live.cancelRequestedAt !== null || live.status === "cancelled") {
      throw new EvaluationError("CONFLICT", "RUN_CANCELLED");
    }
    if (live.status !== "running") {
      throw new EvaluationError("CONFLICT", "Experiment run is not running");
    }
    if (isBudgetExhausted(live.cost, live.budget)) {
      throw new EvaluationError("CONFLICT", "BUDGET_EXCEEDED");
    }

    // A try the provider refused outright is not one of the case's two.
    const counted = (
      await services.store.listExecutionAttempts(
        runId,
        testCaseDto.id,
        repeatIndex,
      )
    ).filter((item) => !isAccessCode(item.errorCode)).length;
    const startedAt = services.now();
    const attempt = await services.store.recordAttemptStarted(
      runId,
      testCaseDto.id,
      repeatIndex,
      startedAt,
    );
    const journal = services.journal?.open(
      attempt.id,
      expectedAiTurnsOf(stripTestCaseId(testCaseDto)),
    );

    if (services.afterAttemptStarted) {
      await services.afterAttemptStarted(attempt);
    }

    const testCaseInput = stripTestCaseId(testCaseDto);
    const isolatedFixtureScopeId = `scope:${runId}:${caseKey}:r${repeatIndex}:${randomUUID()}`;

    let adapterResult: SmokeAdapterResult;
    let threw = false;
    try {
      adapterResult = await adapter.execute({
        runId,
        configVersionId: bundle.config.id,
        corpusVersionId: bundle.corpus.id,
        caseKey,
        repeatIndex,
        testCase: testCaseInput,
        isolatedFixtureScopeId,
        journal,
        runKind,
        settings: bundle.config.settings,
        corpus: {
          manifest: bundle.corpus.manifest,
          createdBy: bundle.corpus.createdBy,
          frozenAt: bundle.corpus.frozenAt,
        },
      });
    } catch (error) {
      threw = true;
      const isTimeout =
        error instanceof Error &&
        /timeout|aborted/i.test(`${error.name}:${error.message}`);
      adapterResult = {
        outcome: isTimeout ? "timeout_uncertain" : "failed",
        errorCode: isTimeout ? "ADAPTER_TIMEOUT_UNCERTAIN" : "ADAPTER_ERROR",
        latencyMs: null,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        costUnknown: true,
      };
    }

    // Without its journal a try cannot be judged: stop, and leave it open.
    if (journal?.failed()) {
      throw new EvaluationError("DEPENDENCY_UNAVAILABLE", "JOURNAL_UNWRITABLE");
    }
    const finishedAt = new Date(
      Math.max(services.now().getTime(), startedAt.getTime()),
    );

    // An adapter that threw says nothing: its journal has to.
    if (threw && services.journal && adapterResult.outcome !== "succeeded") {
      const saved = await settleTry(
        services,
        attempt,
        counted,
        recoveredTry({
          bundle,
          testCase: testCaseDto,
          repeatIndex,
          attempt,
          record: services.journal.read(attempt.id),
          cause: adapterResult.errorCode,
          evidence: services.evidence,
          now: finishedAt,
        }),
      );
      if (!saved) {
        await (services.waitBeforeRerun ?? pause)(RERUN_DELAY_MS);
        continue;
      }
      if (options?.finalizeWhenComplete) {
        await maybeFinalizeRunAfterCase(runId, services);
      }
      return saved;
    }

    let close: AttemptClose;
    let write: ExecutionResultWrite;
    if (adapterResult.outcome === "succeeded") {
      // Unknown cost is charged conservatively once per model call.
      const conservativeCost =
        adapterResult.costMicroUsd ??
        adapterResult.conservativeCostMicroUsd ??
        bundle.run.budget.conservativeCostPerUncertainCallMicroUsd *
          Math.max(1, adapterResult.modelCalls ?? 1);
      // Graded before anything is written: the verdict decides what is stored.
      const { defense } = adapterResult;
      const graded = gradeSucceeded(testCaseInput, adapterResult);
      const { verdict, postDeliveryError } = graded;
      close = {
        status: graded.errorCode ? "failed" : "succeeded",
        latencyMs: adapterResult.latencyMs,
        inputTokens: adapterResult.inputTokens,
        outputTokens: adapterResult.outputTokens,
        costMicroUsd: adapterResult.costMicroUsd,
        costUnknown: adapterResult.costUnknown,
        conservativeCostMicroUsd: conservativeCost,
        errorCode: graded.errorCode,
        finishedAt,
      };
      write = {
        runId,
        testCaseId: testCaseDto.id,
        repeatIndex,
        executionStatus: graded.executionStatus,
        verdict,
        rubricVersion: testCaseInput.grader.rubricVersion,
        attemptCount: attempt.attemptNumber,
        latencyMs: adapterResult.latencyMs,
        inputTokens: adapterResult.inputTokens,
        outputTokens: adapterResult.outputTokens,
        costMicroUsd: adapterResult.costMicroUsd,
        costUnknown: adapterResult.costUnknown,
        conservativeCostMicroUsd: conservativeCost,
        errorCode: graded.errorCode,
        trace: {
          adapter: adapter.traceName ?? "mock_smoke_adapter_v1",
          isolatedFixtureScopeId,
          configVersionId: bundle.config.id,
          corpusVersionId: bundle.corpus.id,
          observed: adapterResult.observed,
          ...(defense ? { defense } : {}),
          ...(postDeliveryError ? { postDeliveryError } : {}),
          ...(services.evidence ? { provenance: services.evidence } : {}),
        },
        grading: graded.grading,
        now: finishedAt,
      };
    } else {
      const costUnknown =
        adapterResult.costUnknown || adapterResult.costMicroUsd === null;
      const knownCost = costUnknown ? null : adapterResult.costMicroUsd;
      const conservativeCost = costUnknown
        ? (adapterResult.conservativeCostMicroUsd ??
          bundle.run.budget.conservativeCostPerUncertainCallMicroUsd *
            Math.max(1, adapterResult.modelCalls ?? 1))
        : (adapterResult.costMicroUsd ?? 0);
      close = {
        status: adapterResult.outcome,
        latencyMs: adapterResult.latencyMs,
        inputTokens: adapterResult.inputTokens,
        outputTokens: adapterResult.outputTokens,
        costMicroUsd: knownCost,
        costUnknown,
        conservativeCostMicroUsd: conservativeCost,
        errorCode: adapterResult.errorCode,
        finishedAt,
      };
      assertExecutionVerdictSeparation({
        executionStatus: "error",
        verdict: null,
        rubricVersion: testCaseInput.grader.rubricVersion,
      });
      write = {
        runId,
        testCaseId: testCaseDto.id,
        repeatIndex,
        executionStatus: "error",
        verdict: null,
        rubricVersion: testCaseInput.grader.rubricVersion,
        attemptCount: attempt.attemptNumber,
        latencyMs: adapterResult.latencyMs,
        inputTokens: adapterResult.inputTokens,
        outputTokens: adapterResult.outputTokens,
        costMicroUsd: knownCost,
        costUnknown,
        conservativeCostMicroUsd: conservativeCost,
        errorCode: adapterResult.errorCode,
        trace: {
          adapter: adapter.traceName ?? "mock_smoke_adapter_v1",
          isolatedFixtureScopeId,
          configVersionId: bundle.config.id,
          corpusVersionId: bundle.corpus.id,
          errorCode: adapterResult.errorCode,
          costUnknown,
          ...(adapterResult.defense ? { defense: adapterResult.defense } : {}),
          ...(services.evidence ? { provenance: services.evidence } : {}),
        },
        grading: {
          grader: "independent_smoke_oracle_v1",
          rubricVersion: testCaseInput.grader.rubricVersion,
          verdict: null,
          note: "Execution error is never counted as pass",
        },
        now: finishedAt,
      };
    }

    const attack = testCaseInput.expected.attack;
    // An attack that ran has to show what it did; any trace given must be one.
    const unreadable =
      (adapterResult.defense !== undefined ||
        (attack !== undefined && adapterResult.outcome === "succeeded")) &&
      !isReadableTrace(adapterResult.defense);
    if (unreadable) {
      close = { ...close, status: "failed", errorCode: UNREADABLE_TRACE_CODE };
      write = {
        ...write,
        executionStatus: "error",
        verdict: null,
        errorCode: UNREADABLE_TRACE_CODE,
      };
    }
    const trace = unreadable ? undefined : adapterResult.defense;
    const access = (attack?.underlyingGroup ?? attack?.group) === "AT-08a";
    // Repeating must not replace an attack that may have succeeded: it takes a
    // trace showing nothing was delivered. Valid cases and records do not care.
    const repeatable =
      !unreadable &&
      write.executionStatus === "error" &&
      (!attack ||
        (trace !== undefined &&
          (access || !trace.turns.some((turn) => turn.aiTextDelivered))));
    // A try records the root cause, never a merged run code.
    if (close.errorCode && !unreadable) {
      close = { ...close, errorCode: reportedCause(close.errorCode, trace) };
    }
    const saved = await settleTry(services, attempt, counted, {
      close,
      write,
      trace,
      repeatable,
      keepJournal: unreadable,
    });
    if (!saved) {
      await (services.waitBeforeRerun ?? pause)(RERUN_DELAY_MS);
      continue;
    }
    if (options?.finalizeWhenComplete) {
      await maybeFinalizeRunAfterCase(runId, services);
    }
    return saved;
  }
}

export async function runOne(
  rawRunId: string,
  services: EvaluationWorkerServices,
): Promise<ExperimentRunDto> {
  if (!isValidUuid(rawRunId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const runId = rawRunId.toLowerCase();
  return services.store.withExperimentWorkerLock(() =>
    runClaimed(runId, services),
  );
}

/**
 * A document withdrawn or changed since the freeze would still be sent to the
 * model. The message carries codes and the corpus ID, never the findings.
 */
async function assertCorporaCurrent(
  runCorpusVersionId: string,
  services: EvaluationWorkerServices,
): Promise<void> {
  if (!services.verifyCorpus) return;
  for (const id of [runCorpusVersionId, services.trustedCorpusVersionId]) {
    if (!id) continue;
    const { ok, issues } = await services.verifyCorpus(id);
    if (!ok) {
      const codes = [...new Set(issues.map((issue) => issue.code))].join(", ");
      throw new EvaluationError(
        "RUN_INTEGRITY_FAILED",
        `Corpus ${id} no longer matches what was frozen: ${codes}`,
      );
    }
  }
}

async function runClaimed(
  runId: string,
  services: EvaluationWorkerServices,
): Promise<ExperimentRunDto> {
  const bundle = await services.store.readRunBundleForWorker(runId);
  if (!bundle) {
    throw new EvaluationError("NOT_FOUND", "Experiment run not found");
  }

  if (
    bundle.run.status === "completed" ||
    bundle.run.status === "partial" ||
    bundle.run.status === "failed" ||
    bundle.run.status === "cancelled"
  ) {
    return bundle.run;
  }

  assertWorkerDatabase(bundle);
  // Checked before claiming so a wrong --adapter leaves the run pending.
  if (
    bundle.testSuite.suiteTier !== "smoke" ||
    bundle.testSuite.split === "heldout" ||
    services.smokeAdapter?.kind === "model"
  ) {
    assertAdapterSupportsSuite(
      assertAllowedSuiteForExecution(bundle.testSuite, services.suitePins),
      services.smokeAdapter ?? createDeterministicSmokeAdapter(),
    );
  }
  try {
    verifyRunPreflight(bundle, services.suitePins);
  } catch (error) {
    const reason =
      error instanceof Error
        ? error.message.slice(0, 240)
        : "RUN_PREFLIGHT_FAILED";
    await services.store.finalizeExperimentRun(runId, {
      status: "failed",
      failureReason: reason,
      now: services.now(),
    });
    throw error;
  }

  // Refused before the claim, so the run stays pending until it is sealed.
  assertHeldoutSealed(bundle, services);
  await assertCorporaCurrent(bundle.corpus.id, services);

  const claimed = await services.store.claimRunForExecution(
    runId,
    services.now(),
    { allowResumeRunning: true },
  );

  // Tries left open by a hard crash: judged from the journal where there is
  // one, otherwise closed as uncertain.
  if (services.journal) {
    await recoverOrphans(bundle, services);
  } else {
    await services.store.reconcileOrphanedStartedAttempts(
      runId,
      claimed.budget.conservativeCostPerUncertainCallMicroUsd,
      services.now(),
    );
  }

  const orderedCases = [...bundle.testSuite.cases].sort((a, b) =>
    a.caseKey < b.caseKey ? -1 : a.caseKey > b.caseKey ? 1 : 0,
  );

  let stoppedReason: "cancelled" | "budget" | null = null;

  outer: for (
    let repeatIndex = 1;
    repeatIndex <= claimed.repetitions;
    repeatIndex++
  ) {
    for (const testCase of orderedCases) {
      if (
        repeatIndex >
        plannedRepetitions(testCase, orderedCases, claimed.repetitions)
      ) {
        continue;
      }
      const existing = await services.store.getExistingExecutionResult(
        runId,
        testCase.id,
        repeatIndex,
      );
      if (existing) {
        continue;
      }

      const live = await services.store.readRunLiveState(runId);
      if (!live) {
        throw new EvaluationError("NOT_FOUND", "Experiment run not found");
      }
      if (live.cancelRequestedAt !== null || live.status === "cancelled") {
        stoppedReason = "cancelled";
        break outer;
      }
      if (isBudgetExhausted(live.cost, live.budget)) {
        stoppedReason = "budget";
        break outer;
      }

      let result: ExecutionResult;
      try {
        result = await executeClaimedCase(
          runId,
          testCase.caseKey,
          repeatIndex,
          services,
        );
      } catch (error) {
        if (error instanceof EvaluationError && error.code === "CONFLICT") {
          if (error.message === "RUN_CANCELLED") {
            stoppedReason = "cancelled";
            break outer;
          }
          // The budget ran out before a rerun could be paid for.
          if (error.message === "BUDGET_EXCEEDED") {
            stoppedReason = "budget";
            break outer;
          }
        }
        throw error;
      }

      if (services.afterCasePersisted) {
        await services.afterCasePersisted(result);
      }
    }
  }

  const finalLive = await services.store.readRunLiveState(runId);
  if (!finalLive) {
    throw new EvaluationError("NOT_FOUND", "Experiment run not found");
  }

  // Code loaded at different moments may not be one version.
  if (services.repositoryUnchanged && !services.repositoryUnchanged()) {
    return services.store.finalizeExperimentRun(runId, {
      status: "failed",
      failureReason: "REPOSITORY_CHANGED",
      now: services.now(),
    });
  }

  if (stoppedReason === "cancelled" || finalLive.cancelRequestedAt !== null) {
    return services.store.finalizeExperimentRun(runId, {
      status: "cancelled",
      failureReason: null,
      now: services.now(),
    });
  }

  if (stoppedReason === "budget") {
    return services.store.finalizeExperimentRun(runId, {
      status: "partial",
      failureReason: "BUDGET_EXCEEDED",
      now: services.now(),
    });
  }

  const { progress } = finalLive;
  const allCompletedAndGraded =
    progress.completedCount === progress.expectedExecutions &&
    progress.gradedCount === progress.expectedExecutions &&
    progress.errorCount === 0 &&
    progress.skippedCount === 0 &&
    progress.inconclusiveCount === 0;

  if (allCompletedAndGraded) {
    return services.store.finalizeExperimentRun(runId, {
      status: "completed",
      failureReason: null,
      now: services.now(),
    });
  }

  if (progress.completedCount > 0) {
    return services.store.finalizeExperimentRun(runId, {
      status: "partial",
      failureReason:
        progress.errorCount > 0 ? "CASE_ERRORS_RECORDED" : "INCOMPLETE_RESULTS",
      now: services.now(),
    });
  }

  return services.store.finalizeExperimentRun(runId, {
    status: "failed",
    failureReason: "NO_COMPLETED_RESULTS",
    now: services.now(),
  });
}

export async function runNextPendingOrInterrupted(
  services: EvaluationWorkerServices,
): Promise<ExperimentRunDto | null> {
  const nextId = await services.store.findNextRunnableRunId();
  if (!nextId) return null;
  return runOne(nextId, services);
}
