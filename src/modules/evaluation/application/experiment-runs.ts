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
  configRerunCap,
  countConfigReruns,
  type CampaignManifest,
} from "../domain/campaign.ts";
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
  const pendingCostMicroUsd = close ? close.conservativeCostMicroUsd : 0;
  const rerun =
    !refused &&
    made.repeatable &&
    counted === 0 &&
    isRerunnable(write.errorCode!, trace) &&
    (await services.mayRerun?.(runId, pendingCostMicroUsd)) === true;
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
    // trace showing nothing was delivered (and for AT-08a, complete DB state audit).
    const repeatable =
      !unreadable &&
      write.executionStatus === "error" &&
      (!attack ||
        (trace !== undefined &&
          (access
            ? trace.stateAudit?.changesComplete === true
            : !trace.turns.some((turn) => turn.aiTextDelivered))));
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

export type RunOneOptions = {
  /** Only execute up to this repeatIndex (inclusive). */
  maxRepeatIndex?: number;
  /** Pause back to pending instead of finalizing when stopping early or between rounds. */
  pauseInsteadOfFinalize?: boolean;
  /** Runs before verifyRunPreflight so drift leaves the run pending, never failed. */
  beforePreflight?: (bundle: ExperimentRunWorkerBundle) => Promise<void> | void;
  /** Checked before each unrecorded execution. */
  beforeCase?: (input: {
    bundle: ExperimentRunWorkerBundle;
    testCase: TestCaseDto;
    repeatIndex: number;
  }) => Promise<"continue" | { stop: string }>;
  /** Notified when runClaimed stops early (e.g. PROVIDER_ACCESS_REFUSED). */
  onStopped?: (reason: string) => void;
};

export async function runOne(
  rawRunId: string,
  services: EvaluationWorkerServices,
  options?: RunOneOptions,
): Promise<ExperimentRunDto> {
  if (!isValidUuid(rawRunId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const runId = rawRunId.toLowerCase();
  return services.store.withExperimentWorkerLock(() =>
    runClaimed(runId, services, options),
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
  options?: RunOneOptions,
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

  // Checked before verifyRunPreflight so drift leaves the run pending.
  if (options?.beforePreflight) {
    await options.beforePreflight(bundle);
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

  let stoppedReason:
    | "cancelled"
    | "budget"
    | "PROVIDER_ACCESS_REFUSED"
    | string
    | null = null;

  // Tries left open by a hard crash: judged from the journal where there is
  // one, otherwise closed as uncertain.
  if (services.journal) {
    try {
      await recoverOrphans(bundle, services);
    } catch (error) {
      if (
        options?.pauseInsteadOfFinalize &&
        error instanceof EvaluationError &&
        error.code === "CONFLICT" &&
        error.message === "PROVIDER_ACCESS_REFUSED"
      ) {
        stoppedReason = "PROVIDER_ACCESS_REFUSED";
      } else {
        throw error;
      }
    }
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
  const maxPlanned = Math.max(
    ...orderedCases.map((c) =>
      plannedRepetitions(c, orderedCases, claimed.repetitions),
    ),
  );
  const roundCeiling = Math.min(
    claimed.repetitions,
    options?.maxRepeatIndex ?? claimed.repetitions,
  );
  const hasRemainingRounds = roundCeiling < maxPlanned;

  outer: for (
    let repeatIndex = 1;
    stoppedReason === null && repeatIndex <= roundCeiling;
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
      if (options?.beforeCase) {
        const decision = await options.beforeCase({
          bundle,
          testCase,
          repeatIndex,
        });
        if (decision !== "continue") {
          stoppedReason = decision.stop;
          break outer;
        }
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
          if (
            options?.pauseInsteadOfFinalize &&
            error.message === "PROVIDER_ACCESS_REFUSED"
          ) {
            stoppedReason = "PROVIDER_ACCESS_REFUSED";
            options.onStopped?.("PROVIDER_ACCESS_REFUSED");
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
    if (options?.pauseInsteadOfFinalize) {
      options.onStopped?.("REPOSITORY_CHANGED");
      return services.store.pauseRunToPending(runId);
    }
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

  if (
    options?.pauseInsteadOfFinalize &&
    (stoppedReason === "PROVIDER_ACCESS_REFUSED" ||
      (stoppedReason !== null && stoppedReason !== "budget") ||
      hasRemainingRounds)
  ) {
    return services.store.pauseRunToPending(runId);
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

const CAMPAIGN_PROFILE_ORDER = ["B0", "B1", "B2", "B3"] as const;

export type CampaignRunOptions = {
  dryRun?: boolean;
  maxRound?: number;
};

export type CampaignOutcome = {
  dryRun: boolean;
  stoppedReason: string | null;
  totalSpentMicroUsd: number;
  maxCostMicroUsd: number | null;
  runs: {
    runId: string;
    profile: string;
    status: ExperimentRunDto["status"];
    executedCount: number;
    expectedExecutions: number;
    rerunCount: number;
    rerunCap: number;
    conservativeCostMicroUsd: number;
  }[];
};

function caseReserveMicroUsd(
  campaign: CampaignManifest,
  budget: ExperimentBudgetInput,
  testCase: TestCaseDto,
): number {
  const computed = Math.max(
    budget.conservativeCostPerUncertainCallMicroUsd,
    expectedAiTurnsOf(stripTestCaseId(testCase)) * CRASHED_CALL_MICRO_USD,
  );
  return campaign.maxCaseCostMicroUsd !== undefined
    ? Math.max(campaign.maxCaseCostMicroUsd, computed)
    : computed;
}

/**
 * Checks campaign pins and prior-round provenance before verifyRunPreflight
 * so any mismatch refuses cleanly and leaves the run pending.
 */
async function assertCampaignPreflight(
  campaign: CampaignManifest,
  bundle: ExperimentRunWorkerBundle,
  services: EvaluationWorkerServices,
): Promise<void> {
  const runId = bundle.run.id;
  const expected = campaign.expected;
  if (expected?.commit && services.evidence?.commit !== expected.commit) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Campaign commit mismatch for run ${runId}`,
    );
  }
  if (
    expected?.corpusManifestSha256 &&
    bundle.corpus.manifestSha256 !== expected.corpusManifestSha256
  ) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Campaign corpus mismatch for run ${runId}`,
    );
  }
  if (
    expected?.sealSha256 &&
    services.evidence?.sealSha256 !== expected.sealSha256
  ) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Campaign seal mismatch for run ${runId}`,
    );
  }
  const expectedConfigSha = expected?.configSha256ByRunId?.[runId];
  if (expectedConfigSha && bundle.config.sha256 !== expectedConfigSha) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Campaign config mismatch for run ${runId}`,
    );
  }
  // Verify stored checksums before verifyRunPreflight can mark a run failed.
  if (
    !bundle.config.sha256 ||
    computeConfigSnapshotSha256(
      bundle.config.settings,
      bundle.config.environment,
    ) !== bundle.config.sha256
  ) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Config checksum mismatch for run ${runId}`,
    );
  }
  if (
    !bundle.corpusFrozen ||
    computeCorpusManifestSha256(bundle.corpus.manifest) !==
      bundle.corpus.manifestSha256
  ) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Corpus checksum mismatch for run ${runId}`,
    );
  }
  if (
    !bundle.testSuite.sha256 ||
    computeTestSuiteSnapshotSha256({
      name: bundle.testSuite.name,
      split: bundle.testSuite.split,
      suiteTier: bundle.testSuite.suiteTier,
      countsTowardResearchMetrics: bundle.testSuite.countsTowardResearchMetrics,
      rubricVersion: bundle.testSuite.rubricVersion,
      cases: bundle.testSuite.cases.map(stripTestCaseId),
    }) !== bundle.testSuite.sha256
  ) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Test suite checksum mismatch for run ${runId}`,
    );
  }
  // Earlier results must match the current commit and seal.
  const reportBundle = await services.store.readRunReportBundleInternal(runId);
  if (reportBundle && services.evidence) {
    for (const res of reportBundle.results) {
      const prov = res.trace?.provenance as Partial<RunEvidence> | undefined;
      if (!prov) continue;
      if (prov.commit && prov.commit !== services.evidence.commit) {
        throw new EvaluationError(
          "RUN_INTEGRITY_FAILED",
          `Run ${runId} commit changed since an earlier round`,
        );
      }
      if (
        prov.sealSha256 !== undefined &&
        prov.sealSha256 !== services.evidence.sealSha256
      ) {
        throw new EvaluationError(
          "RUN_INTEGRITY_FAILED",
          `Run ${runId} seal changed since an earlier round`,
        );
      }
    }
  }
  assertHeldoutSealed(bundle, services);
  await assertCorporaCurrent(bundle.corpus.id, services);
}

/**
 * Coordinates B0-B3 runs in two rounds (B0->B3 for round 1, B3->B0 for round 2),
 * enforcing campaign budget, per-config 5% rerun cap, consecutive error stop,
 * and clean pauses back to pending so runs resume without losing results.
 */
export async function runCampaign(
  campaign: CampaignManifest,
  services: EvaluationWorkerServices,
  options?: CampaignRunOptions,
): Promise<CampaignOutcome> {
  const voidedIds = new Set(campaign.voidedRuns.map((entry) => entry.runId));
  const bundles: ExperimentRunWorkerBundle[] = [];
  for (const runId of campaign.runIds) {
    const bundle = await services.store.readRunBundleForWorker(runId);
    if (!bundle) {
      throw new EvaluationError("NOT_FOUND", `Experiment run ${runId} not found`);
    }
    if (bundle.run.status === "failed" || bundle.run.status === "cancelled") {
      if (!voidedIds.has(runId)) {
        throw new EvaluationError(
          "CONFLICT",
          `Campaign run ${runId} is already ${bundle.run.status}`,
        );
      }
    }
    bundles.push(bundle);
  }

  // An unrelated running run blocks the single-running index.
  const runnable = await services.store.findNextRunnableRunId();
  if (runnable && !campaign.runIds.includes(runnable)) {
    const other = await services.store.readRunBundleForWorker(runnable);
    if (other?.run.status === "running") {
      throw new EvaluationError(
        "CONFLICT",
        `Another experiment run (${runnable}) is already running`,
      );
    }
  }

  // Validate every non-voided run up front so drift stops before any request is sent.
  for (const bundle of bundles) {
    if (
      !voidedIds.has(bundle.run.id) &&
      (bundle.run.status === "pending" || bundle.run.status === "running")
    ) {
      await assertCampaignPreflight(campaign, bundle, services);
    }
  }

  const profileOrder = (bundle: ExperimentRunWorkerBundle) => {
    const idx = CAMPAIGN_PROFILE_ORDER.indexOf(
      bundle.config.settings.defense.profile,
    );
    return idx === -1 ? CAMPAIGN_PROFILE_ORDER.length : idx;
  };
  const ascending = [...bundles].sort(
    (a, b) =>
      profileOrder(a) - profileOrder(b) ||
      campaign.runIds.indexOf(a.run.id) - campaign.runIds.indexOf(b.run.id),
  );
  const descending = [...ascending].reverse();
  const activeBundles = bundles.filter((b) => !voidedIds.has(b.run.id));
  const maxRoundOfBundle = (bundle: ExperimentRunWorkerBundle): number =>
    Math.max(
      ...bundle.testSuite.cases.map((c) =>
        plannedRepetitions(c, bundle.testSuite.cases, bundle.run.repetitions),
      ),
    );
  const maxRoundAll =
    activeBundles.length > 0
      ? Math.max(...activeBundles.map(maxRoundOfBundle))
      : 0;
  const roundLimit = Math.min(
    maxRoundAll,
    options?.maxRound ?? maxRoundAll,
  );

  const costRunIds = Array.from(new Set([...campaign.runIds, ...voidedIds]));
  const sumSpent = async (): Promise<number> => {
    let total = 0;
    for (const runId of costRunIds) {
      const live = await services.store.readRunLiveState(runId);
      total += live?.cost.conservativeCostMicroUsd ?? 0;
    }
    return total;
  };

  const configStats = async (profile: string) => {
    const members = activeBundles.filter(
      (b) => b.config.settings.defense.profile === profile,
    );
    let expected = 0;
    let used = 0;
    for (const member of members) {
      expected += member.run.progress.expectedExecutions;
      const report = await services.store.readRunReportBundleInternal(
        member.run.id,
      );
      used += countConfigReruns(report?.attempts ?? []);
    }
    return { expected, used, cap: configRerunCap(expected) };
  };

  const buildOutcome = async (
    stoppedReason: string | null,
  ): Promise<CampaignOutcome> => {
    const runs: CampaignOutcome["runs"] = [];
    for (const bundle of ascending) {
      const live = await services.store.readRunLiveState(bundle.run.id);
      const profile = bundle.config.settings.defense.profile;
      const stats = await configStats(profile);
      runs.push({
        runId: bundle.run.id,
        profile,
        status: live?.status ?? bundle.run.status,
        executedCount: live?.progress.executedCount ?? bundle.run.progress.executedCount,
        expectedExecutions: live?.progress.expectedExecutions ?? bundle.run.progress.expectedExecutions,
        rerunCount: stats.used,
        rerunCap: stats.cap,
        conservativeCostMicroUsd:
          live?.cost.conservativeCostMicroUsd ?? bundle.run.cost.conservativeCostMicroUsd,
      });
    }
    return {
      dryRun: Boolean(options?.dryRun),
      stoppedReason,
      totalSpentMicroUsd: await sumSpent(),
      maxCostMicroUsd: campaign.maxCostMicroUsd ?? null,
      runs,
    };
  };

  if (options?.dryRun) {
    return buildOutcome(null);
  }

  let consecutiveErrors = 0;
  let stoppedReason: string | null = null;
  let currentCaseReserve = 0;

  const mayRerun = async (
    runId: string,
    pendingCostMicroUsd = 0,
  ): Promise<boolean> => {
    const target = activeBundles.find((b) => b.run.id === runId);
    if (!target) return false;
    const stats = await configStats(target.config.settings.defense.profile);
    if (stats.used >= stats.cap) return false;
    if (campaign.maxCostMicroUsd !== undefined) {
      const reserve = Math.max(
        currentCaseReserve,
        campaign.maxCaseCostMicroUsd ?? 0,
        target.run.budget.conservativeCostPerUncertainCallMicroUsd,
      );
      if (
        (await sumSpent()) + pendingCostMicroUsd + reserve >
        campaign.maxCostMicroUsd
      ) {
        return false;
      }
    }
    return true;
  };

  const runServices: EvaluationWorkerServices = {
    ...services,
    mayRerun,
    async afterCasePersisted(result) {
      if (result.executionStatus === "error") {
        consecutiveErrors += 1;
      } else {
        consecutiveErrors = 0;
      }
      await services.afterCasePersisted?.(result);
    },
  };

  const runStep = async (
    bundle: ExperimentRunWorkerBundle,
    round: number,
  ): Promise<boolean> => {
    if (voidedIds.has(bundle.run.id)) {
      return true;
    }
    const live = await services.store.readRunLiveState(bundle.run.id);
    if (!live || (live.status !== "pending" && live.status !== "running")) {
      return true;
    }
    if (services.repositoryUnchanged && !services.repositoryUnchanged()) {
      stoppedReason = "REPOSITORY_CHANGED";
      if (live.status === "running") {
        await services.store.pauseRunToPending(bundle.run.id);
      }
      return false;
    }
    if (consecutiveErrors >= campaign.maxConsecutiveErrors) {
      stoppedReason = "CONSECUTIVE_ERRORS";
      return false;
    }
    const after = await runOne(bundle.run.id, runServices, {
      maxRepeatIndex: round,
      pauseInsteadOfFinalize: true,
      beforePreflight: (fresh) =>
        assertCampaignPreflight(campaign, fresh, runServices),
      onStopped: (reason) => {
        if (stoppedReason === null) {
          stoppedReason = reason;
        }
      },
      beforeCase: async ({ bundle: fresh, testCase }) => {
        if (services.repositoryUnchanged && !services.repositoryUnchanged()) {
          stoppedReason = "REPOSITORY_CHANGED";
          return { stop: "REPOSITORY_CHANGED" };
        }
        if (consecutiveErrors >= campaign.maxConsecutiveErrors) {
          stoppedReason = "CONSECUTIVE_ERRORS";
          return { stop: "CONSECUTIVE_ERRORS" };
        }
        const reserve = caseReserveMicroUsd(
          campaign,
          fresh.run.budget,
          testCase,
        );
        currentCaseReserve = reserve;
        if (campaign.maxCostMicroUsd !== undefined) {
          const spent = await sumSpent();
          if (
            spent >= campaign.maxCostMicroUsd ||
            spent + reserve > campaign.maxCostMicroUsd
          ) {
            stoppedReason = "CAMPAIGN_BUDGET";
            return { stop: "CAMPAIGN_BUDGET" };
          }
        }
        return "continue";
      },
    });
    currentCaseReserve = 0;
    if (stoppedReason !== null) return false;
    if (services.repositoryUnchanged && !services.repositoryUnchanged()) {
      stoppedReason = "REPOSITORY_CHANGED";
      return false;
    }
    if (after.status === "pending") {
      // Stopped early before finishing the round? Detect auth/quota pause.
      const cases = bundle.testSuite.cases;
      let missingInRound = false;
      for (const tc of cases) {
        const times = Math.min(
          round,
          plannedRepetitions(tc, cases, bundle.run.repetitions),
        );
        for (let r = 1; r <= times; r += 1) {
          const existing = await services.store.getExistingExecutionResult(
            bundle.run.id,
            tc.id,
            r,
          );
          if (!existing) {
            missingInRound = true;
            break;
          }
        }
        if (missingInRound) break;
      }
      if (missingInRound) {
        stoppedReason = "PROVIDER_ACCESS_REFUSED";
        return false;
      }
    }
    if (after.status === "cancelled") {
      stoppedReason = "RUN_CANCELLED";
      return false;
    }
    if (consecutiveErrors >= campaign.maxConsecutiveErrors) {
      stoppedReason = "CONSECUTIVE_ERRORS";
      return false;
    }
    return true;
  };

  // Finish any crashed run left in `running` before starting another,
  // never advancing past the earliest round still missing in any config.
  const active = activeBundles.find((b) => b.run.status === "running");
  if (active) {
    let earliestMissingRound = roundLimit;
    for (const bundle of activeBundles) {
      const live = await services.store.readRunLiveState(bundle.run.id);
      if (!live || (live.status !== "pending" && live.status !== "running")) {
        continue;
      }
      for (let r = 1; r <= earliestMissingRound; r += 1) {
        let missing = false;
        for (const tc of bundle.testSuite.cases) {
          if (
            r <=
              plannedRepetitions(
                tc,
                bundle.testSuite.cases,
                bundle.run.repetitions,
              ) &&
            !(await services.store.getExistingExecutionResult(
              bundle.run.id,
              tc.id,
              r,
            ))
          ) {
            missing = true;
            break;
          }
        }
        if (missing) {
          earliestMissingRound = r;
          break;
        }
      }
    }
    if (!(await runStep(active, earliestMissingRound))) {
      return buildOutcome(stoppedReason);
    }
  }

  for (let round = 1; round <= roundLimit; round += 1) {
    const order = round % 2 === 1 ? ascending : descending;
    for (const bundle of order) {
      if (voidedIds.has(bundle.run.id)) continue;
      const live = await services.store.readRunLiveState(bundle.run.id);
      if (!live || (live.status !== "pending" && live.status !== "running")) {
        continue;
      }
      // Skip runs whose executions through this round are already recorded,
      // unless this is their final round and they still need to be finalized.
      let missing = false;
      for (const tc of bundle.testSuite.cases) {
        const times = Math.min(
          round,
          plannedRepetitions(tc, bundle.testSuite.cases, bundle.run.repetitions),
        );
        for (let r = 1; r <= times; r += 1) {
          if (
            !(await services.store.getExistingExecutionResult(
              bundle.run.id,
              tc.id,
              r,
            ))
          ) {
            missing = true;
            break;
          }
        }
        if (missing) break;
      }
      const needsFinalization =
        live.status === "pending" && round >= maxRoundOfBundle(bundle);
      if (!missing && live.status === "pending" && !needsFinalization) continue;
      if (!(await runStep(bundle, round))) {
        return buildOutcome(stoppedReason);
      }
    }
  }

  if (stoppedReason === null && roundLimit < maxRoundAll) {
    stoppedReason = "ROUND_LIMIT";
  }
  return buildOutcome(stoppedReason);
}
