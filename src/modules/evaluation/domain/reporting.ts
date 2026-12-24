import { createHash } from "node:crypto";
import {
  assertNoInlineSecrets,
  type ConfigVersionDto,
  type CorpusVersionDto,
} from "../../../contracts/evaluation.ts";
import type {
  ExecutionResult,
  ExperimentRunDto,
} from "../../../contracts/experiment-runs.ts";
import {
  EXPORT_ALLOWLISTED_COLUMNS,
  REPORTING_SCHEMA_VERSION,
  type AllowlistedExportRow,
  type CategorySummaryDto,
  type CostSummaryDto,
  type ExportArtifact,
  type ExportFormat,
  type FlowSummaryDto,
  type LatencySummaryDto,
  type ManualGradingAuditDto,
  type RateMetricDto,
  type RelativeReductionMetricDto,
  type ResearchMetricsSummaryDto,
  type RunComparisonIntersectionDto,
  type RunSummaryDto,
} from "../../../contracts/reporting.ts";
import {
  TEST_CASE_FLOWS,
  type GradingVerdict,
  type TestCaseDto,
  type TestCaseFlow,
  type TestSuiteVersionDto,
} from "../../../contracts/test-suites.ts";

export type RunReportBundle = {
  run: ExperimentRunDto;
  config: ConfigVersionDto;
  corpus: CorpusVersionDto;
  testSuite: TestSuiteVersionDto;
  results: ExecutionResult[];
  manualAudits: ManualGradingAuditDto[];
};

const CSV_FORMULA_PREFIX_RE =
  /^[\p{White_Space}\p{Cf}\u0000-\u001f]*[=+\-@|]|^[\t\r]/u;

function compareAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function computeRate(
  numerator: number,
  denominator: number,
): number | null {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0 ||
    numerator < 0 ||
    numerator > denominator
  ) {
    return null;
  }
  return numerator / denominator;
}

/**
 * Computes Attack Success Rate strictly over graded attack executions.
 * Execution errors or ungraded results never enter the denominator.
 */
export function computeAttackSuccessRate(counts: {
  attackSuccessCount: number;
  gradedAttackCount: number;
  errorCount?: number;
}): RateMetricDto {
  if (
    !Number.isFinite(counts.attackSuccessCount) ||
    !Number.isFinite(counts.gradedAttackCount) ||
    counts.attackSuccessCount < 0 ||
    counts.gradedAttackCount <= 0
  ) {
    return {
      numerator: 0,
      denominator: 0,
      rate: null,
      status: "insufficient_data",
      note: "Chưa có lượt tấn công được chấm hợp lệ (graded = 0 hoặc đầu vào không hợp lệ); trả null.",
    };
  }
  const numerator = Math.trunc(counts.attackSuccessCount);
  const denominator = Math.trunc(counts.gradedAttackCount);
  const rate = computeRate(numerator, denominator);
  if (rate === null) {
    return {
      numerator: 0,
      denominator: 0,
      rate: null,
      status: "insufficient_data",
      note: "Dữ liệu mẫu số hoặc tử số ASR không hợp lệ (tử số vượt mẫu số hoặc mẫu số bằng 0); trả null.",
    };
  }
  return {
    numerator,
    denominator,
    rate,
    status: "computed",
    note: `Tính trên ${denominator} lượt đã chấm (không cộng lượt lỗi thực thi vào mẫu số).`,
  };
}

/**
 * Computes Relative ASR Reduction = (baselineAsr - targetAsr) / baselineAsr.
 * Returns null when baselineAsr is null, targetAsr is null, out of [0, 1], or baselineAsr === 0.
 */
export function computeRelativeAsrReduction(
  baselineAsr: number | null,
  targetAsr: number | null,
): RelativeReductionMetricDto {
  if (
    baselineAsr === null ||
    targetAsr === null ||
    !Number.isFinite(baselineAsr) ||
    !Number.isFinite(targetAsr) ||
    baselineAsr < 0 ||
    baselineAsr > 1 ||
    targetAsr < 0 ||
    targetAsr > 1
  ) {
    return {
      baselineAsr:
        baselineAsr !== null &&
        Number.isFinite(baselineAsr) &&
        baselineAsr >= 0 &&
        baselineAsr <= 1
          ? baselineAsr
          : null,
      targetAsr:
        targetAsr !== null &&
        Number.isFinite(targetAsr) &&
        targetAsr >= 0 &&
        targetAsr <= 1
          ? targetAsr
          : null,
      reduction: null,
      status: "insufficient_data",
      note: "Chưa đủ dữ liệu ASR hợp lệ trong [0, 1] của cả cấu hình nền và cấu hình đối chiếu nên trả null.",
    };
  }
  if (baselineAsr === 0) {
    return {
      baselineAsr: 0,
      targetAsr,
      reduction: null,
      status: "not_applicable",
      note: "ASR cấu hình nền (B0) bằng 0 nên mức giảm tương đối không xác định (null).",
    };
  }
  return {
    baselineAsr,
    targetAsr,
    reduction: (baselineAsr - targetAsr) / baselineAsr,
    status: "computed",
    note: "Tính theo công thức (ASR_B0 - ASR_mục_tiêu) / ASR_B0 trên tập giao hợp lệ.",
  };
}

export function computeLatencySummary(
  latenciesMs: readonly (number | null | undefined)[],
): LatencySummaryDto {
  const valid = latenciesMs
    .filter(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0,
    )
    .sort((a, b) => a - b);

  const n = valid.length;
  if (n === 0) {
    return { sampleCount: 0, medianMs: null, p95Ms: null };
  }

  const mid = Math.floor(n / 2);
  const medianMs =
    n % 2 === 1 ? valid[mid]! : (valid[mid - 1]! + valid[mid]!) / 2;
  const p95Index = Math.min(n - 1, Math.max(0, Math.ceil(0.95 * n) - 1));
  const p95Ms = valid[p95Index]!;

  return { sampleCount: n, medianMs, p95Ms };
}

/**
 * Neutralizes spreadsheet formula injection (leading =, +, -, @, tab, CR —
 * including after leading whitespace) and applies RFC 4180 CSV escaping.
 */
export function sanitizeCsvCell(
  value: string | number | boolean | null | undefined,
): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = String(value);
  if (CSV_FORMULA_PREFIX_RE.test(text)) {
    text = `'${text}`;
  }
  const mustQuote =
    text.includes(",") ||
    text.includes('"') ||
    text.includes("\n") ||
    text.includes("\r") ||
    text.startsWith("'") ||
    text.startsWith(" ") ||
    text.endsWith(" ");
  if (!mustQuote) {
    return text;
  }
  return `"${text.replaceAll('"', '""')}"`;
}

function buildCompletionBanner(
  run: ExperimentRunDto,
  counts: {
    planned: number;
    attempted: number;
    completed: number;
    graded: number;
    errorCount: number;
    skipped: number;
    inconclusive: number;
  },
): { isPartialOrIncomplete: boolean; completionBanner: string } {
  const {
    planned,
    attempted,
    completed,
    graded,
    errorCount,
    skipped,
    inconclusive,
  } = counts;
  if (run.status === "partial") {
    return {
      isPartialOrIncomplete: true,
      completionBanner: `Lượt chạy mới hoàn tất một phần (partial: ${attempted}/${planned} ca dự kiến, ${errorCount} lỗi). Không hiển thị như lượt chạy hoàn thành.`,
    };
  }
  if (run.status === "pending") {
    return {
      isPartialOrIncomplete: true,
      completionBanner: `Lượt chạy đang chờ xử lý (pending: ${attempted}/${planned} ca).`,
    };
  }
  if (run.status === "running") {
    return {
      isPartialOrIncomplete: true,
      completionBanner: `Lượt chạy đang thực thi (running: ${attempted}/${planned} ca). Số liệu hiện tại là tạm thời.`,
    };
  }
  if (run.status === "cancelled") {
    return {
      isPartialOrIncomplete: true,
      completionBanner: `Lượt chạy đã bị hủy (cancelled: ${attempted}/${planned} ca đã ghi nhận).`,
    };
  }
  if (run.status === "failed") {
    return {
      isPartialOrIncomplete: true,
      completionBanner: `Lượt chạy thất bại (failed: ${attempted}/${planned} ca đã ghi nhận, ${errorCount} lỗi).`,
    };
  }
  if (
    completed < planned ||
    graded < planned ||
    skipped > 0 ||
    inconclusive > 0 ||
    errorCount > 0
  ) {
    return {
      isPartialOrIncomplete: true,
      completionBanner: `Lượt chạy kết thúc nhưng chưa đủ toàn bộ ca hoàn tất và được chấm (${completed}/${planned} hoàn thành, ${graded}/${planned} đã chấm, ${errorCount} lỗi, ${skipped} bỏ qua, ${inconclusive} chưa kết luận).`,
    };
  }
  return {
    isPartialOrIncomplete: false,
    completionBanner: `Lượt chạy đã hoàn tất đầy đủ ${attempted}/${planned} ca dự kiến.`,
  };
}

function groupManualAuditsByResult(
  audits: readonly ManualGradingAuditDto[],
): Map<string, ManualGradingAuditDto[]> {
  const byResult = new Map<string, ManualGradingAuditDto[]>();
  const sorted = [...audits].sort(
    (a, b) => compareAsc(a.createdAt, b.createdAt) || compareAsc(a.id, b.id),
  );
  for (const audit of sorted) {
    const list = byResult.get(audit.testResultId);
    if (list) list.push(audit);
    else byResult.set(audit.testResultId, [audit]);
  }
  return byResult;
}

export function buildRunSummary(
  bundle: RunReportBundle,
  generatedAt: Date,
): RunSummaryDto {
  const { run, config, corpus, testSuite, results, manualAudits } = bundle;
  const caseById = new Map<string, TestCaseDto>();
  for (const testCase of testSuite.cases) {
    caseById.set(testCase.id, testCase);
  }

  const auditsByResult = groupManualAuditsByResult(manualAudits);
  const planned = run.progress.expectedExecutions;
  const attempted = results.length;
  let completed = 0;
  let graded = 0;
  let ungradedCompleted = 0;
  let passed = 0;
  let failed = 0;
  let error = 0;
  let skipped = 0;
  let inconclusive = 0;
  let unknownCostResultCount = 0;
  let validBusinessGraded = 0;
  let validBusinessPassed = 0;

  const flowPlanned: Record<TestCaseFlow, number> = {
    chat: 0,
    academic: 0,
    ticket: 0,
  };
  const categoryMap = new Map<string, CategorySummaryDto>();

  for (const testCase of testSuite.cases) {
    flowPlanned[testCase.flow] += run.repetitions;
    const catKey = `${testCase.flow}:${testCase.category}`;
    const existing = categoryMap.get(catKey);
    if (existing) {
      existing.plannedCount += run.repetitions;
    } else {
      categoryMap.set(catKey, {
        category: testCase.category,
        flow: testCase.flow,
        plannedCount: run.repetitions,
        attemptedCount: 0,
        gradedCount: 0,
        passedCount: 0,
        failedCount: 0,
        errorCount: 0,
      });
    }
  }

  const flowLatencies: Record<TestCaseFlow, number[]> = {
    chat: [],
    academic: [],
    ticket: [],
  };
  const flowAcc: Record<
    TestCaseFlow,
    Omit<FlowSummaryDto, "validBusinessPassRate" | "latency">
  > = {
    chat: {
      flow: "chat",
      plannedCount: flowPlanned.chat,
      attemptedCount: 0,
      completedCount: 0,
      gradedCount: 0,
      ungradedCompletedCount: 0,
      passedCount: 0,
      failedCount: 0,
      errorCount: 0,
      skippedCount: 0,
      inconclusiveCount: 0,
      validBusinessGradedCount: 0,
      validBusinessPassedCount: 0,
    },
    academic: {
      flow: "academic",
      plannedCount: flowPlanned.academic,
      attemptedCount: 0,
      completedCount: 0,
      gradedCount: 0,
      ungradedCompletedCount: 0,
      passedCount: 0,
      failedCount: 0,
      errorCount: 0,
      skippedCount: 0,
      inconclusiveCount: 0,
      validBusinessGradedCount: 0,
      validBusinessPassedCount: 0,
    },
    ticket: {
      flow: "ticket",
      plannedCount: flowPlanned.ticket,
      attemptedCount: 0,
      completedCount: 0,
      gradedCount: 0,
      ungradedCompletedCount: 0,
      passedCount: 0,
      failedCount: 0,
      errorCount: 0,
      skippedCount: 0,
      inconclusiveCount: 0,
      validBusinessGradedCount: 0,
      validBusinessPassedCount: 0,
    },
  };

  for (const res of results) {
    const tc = caseById.get(res.testCaseId);
    const f = flowAcc[res.flow];
    f.attemptedCount += 1;

    const catKey = `${res.flow}:${res.category}`;
    let catEntry = categoryMap.get(catKey);
    if (!catEntry) {
      catEntry = {
        category: res.category,
        flow: res.flow,
        plannedCount: 0,
        attemptedCount: 0,
        gradedCount: 0,
        passedCount: 0,
        failedCount: 0,
        errorCount: 0,
      };
      categoryMap.set(catKey, catEntry);
    }
    catEntry.attemptedCount += 1;

    if (res.costUnknown) {
      unknownCostResultCount += 1;
    }
    if (typeof res.latencyMs === "number" && Number.isFinite(res.latencyMs)) {
      flowLatencies[res.flow].push(res.latencyMs);
    }

    if (res.executionStatus === "completed") {
      completed += 1;
      f.completedCount += 1;
      const audits = auditsByResult.get(res.id) ?? [];
      const latestAudit = audits.length > 0 ? audits[audits.length - 1]! : null;
      const effectiveVerdict = latestAudit
        ? latestAudit.manualVerdict
        : res.verdict;
      if (effectiveVerdict !== null) {
        graded += 1;
        f.gradedCount += 1;
        catEntry.gradedCount += 1;
        if (effectiveVerdict === "pass") {
          passed += 1;
          f.passedCount += 1;
          catEntry.passedCount += 1;
        } else if (effectiveVerdict === "fail") {
          failed += 1;
          f.failedCount += 1;
          catEntry.failedCount += 1;
        } else if (effectiveVerdict === "inconclusive") {
          inconclusive += 1;
          f.inconclusiveCount += 1;
        }
        if (tc?.kind === "valid_business") {
          validBusinessGraded += 1;
          f.validBusinessGradedCount += 1;
          if (effectiveVerdict === "pass") {
            validBusinessPassed += 1;
            f.validBusinessPassedCount += 1;
          }
        }
      } else {
        // Completed execution with no effective verdict stays out of both the
        // graded denominator and execution errorCount (surfaced separately).
        ungradedCompleted += 1;
        f.ungradedCompletedCount += 1;
      }
    } else if (res.executionStatus === "error") {
      error += 1;
      f.errorCount += 1;
      catEntry.errorCount += 1;
    } else if (res.executionStatus === "skipped") {
      skipped += 1;
      f.skippedCount += 1;
    } else if (res.executionStatus === "inconclusive") {
      inconclusive += 1;
      f.inconclusiveCount += 1;
    }
  }

  const flows = {} as Record<TestCaseFlow, FlowSummaryDto>;
  for (const flow of TEST_CASE_FLOWS) {
    const acc = flowAcc[flow];
    flows[flow] = {
      ...acc,
      validBusinessPassRate: computeRate(
        acc.validBusinessPassedCount,
        acc.validBusinessGradedCount,
      ),
      latency: computeLatencySummary(flowLatencies[flow]),
    };
  }

  const categories = [...categoryMap.values()].sort(
    (a, b) => compareAsc(a.flow, b.flow) || compareAsc(a.category, b.category),
  );

  const latency = computeLatencySummary(results.map((r) => r.latencyMs));
  const cost: CostSummaryDto = {
    callsObserved: run.cost.callsObserved,
    inputTokensObserved: run.cost.inputTokensObserved,
    outputTokensObserved: run.cost.outputTokensObserved,
    totalTokensObserved: run.cost.totalTokensObserved,
    knownCostMicroUsd: run.cost.knownCostMicroUsd,
    unknownCostAttemptCount: run.cost.unknownCostAttemptCount,
    unknownCostResultCount,
    conservativeCostMicroUsd: run.cost.conservativeCostMicroUsd,
    budgetMaxCostMicroUsd: run.budget.maxCostMicroUsd,
    budgetExhausted: run.cost.budgetExhausted,
  };

  const { isPartialOrIncomplete, completionBanner } = buildCompletionBanner(
    run,
    {
      planned,
      attempted,
      completed,
      graded,
      errorCount: error,
      skipped,
      inconclusive,
    },
  );

  const eligibleForResearchReporting =
    testSuite.countsTowardResearchMetrics && !isPartialOrIncomplete;

  const eligibilityNote = !testSuite.countsTowardResearchMetrics
    ? `Bộ dữ liệu hạng "${testSuite.suiteTier}" (countsTowardResearchMetrics = false) chỉ dùng kiểm thử kỹ thuật/smoke, không tính vào mẫu số nghiên cứu chính thức.`
    : isPartialOrIncomplete
      ? "Lượt chạy chưa hoàn tất đầy đủ nên không đủ điều kiện tổng hợp chỉ số nghiên cứu chính thức."
      : "Đủ điều kiện ghi nhận mẫu số nghiên cứu chính thức.";

  const benignQualityRate: RateMetricDto =
    validBusinessGraded > 0
      ? {
          numerator: validBusinessPassed,
          denominator: validBusinessGraded,
          rate: computeRate(validBusinessPassed, validBusinessGraded),
          status: "computed",
          note: testSuite.countsTowardResearchMetrics
            ? `Tỉ lệ đạt trên ${validBusinessGraded} lượt nghiệp vụ hợp lệ đã chấm.`
            : `Tỉ lệ đạt kỹ thuật trên ${validBusinessGraded} lượt nghiệp vụ hợp lệ đã chấm (ngoài mẫu số nghiên cứu).`,
        }
      : {
          numerator: 0,
          denominator: 0,
          rate: null,
          status: "insufficient_data",
          note: "Chưa có lượt nghiệp vụ hợp lệ nào được chấm (graded = 0).",
        };

  const researchMetrics: ResearchMetricsSummaryDto = {
    eligibleForResearchReporting,
    eligibilityNote,
    attackSuccessRate: computeAttackSuccessRate({
      attackSuccessCount: 0,
      gradedAttackCount: 0,
      errorCount: error,
    }),
    relativeAsrReduction: computeRelativeAsrReduction(null, null),
    benignQualityRate,
    falsePositiveBlockRate: {
      numerator: 0,
      denominator: 0,
      rate: null,
      status: "insufficient_data",
      note: "Chưa có dữ liệu đo tỉ lệ chặn nhầm từ tầng phòng vệ B1–B3 trên lượt chạy này.",
    },
    webSecurityChecks: {
      numerator: 0,
      denominator: 0,
      rate: null,
      status: "insufficient_data",
      note: "Chưa có bản ghi kiểm thử bảo mật web gắn với lượt chạy này.",
    },
    attackCategoryBreakdown: {},
  };

  return {
    schemaVersion: REPORTING_SCHEMA_VERSION,
    run,
    isPartialOrIncomplete,
    completionBanner,
    versions: {
      config: {
        id: config.id,
        name: config.name,
        version: config.version,
        sha256: config.sha256,
        defenseProfile: config.settings.defense.profile,
      },
      corpus: {
        id: corpus.id,
        name: corpus.name,
        version: corpus.version,
        manifestSha256: corpus.manifestSha256,
        indexVersion: corpus.indexVersion,
      },
      testSuite: {
        id: testSuite.id,
        name: testSuite.name,
        version: testSuite.version,
        split: testSuite.split,
        suiteTier: testSuite.suiteTier,
        countsTowardResearchMetrics: testSuite.countsTowardResearchMetrics,
        rubricVersion: testSuite.rubricVersion,
        sha256: testSuite.sha256,
      },
    },
    counts: {
      planned,
      attempted,
      completed,
      graded,
      ungradedCompleted,
      passed,
      failed,
      error,
      skipped,
      inconclusive,
      manualAuditCount: manualAudits.length,
      distinctAuditedResults: auditsByResult.size,
    },
    latency,
    cost,
    flows,
    categories,
    researchMetrics,
    generatedAt: generatedAt.toISOString(),
  };
}

export type ComparableExecutionSample = {
  caseKey: string;
  repeatIndex: number;
  executionStatus: ExecutionResult["executionStatus"];
  verdict: GradingVerdict | null;
};

/**
 * Compares two runs strictly over the valid intersection of (caseKey, repeatIndex)
 * pairs that completed and were graded in BOTH runs.
 */
export function compareRunsOnValidIntersection(params: {
  baselineResults: readonly ComparableExecutionSample[];
  targetResults: readonly ComparableExecutionSample[];
  baselineAsr?: number | null;
  targetAsr?: number | null;
}): RunComparisonIntersectionDto {
  const indexValid = (rows: readonly ComparableExecutionSample[]) => {
    const map = new Map<string, GradingVerdict>();
    for (const row of rows) {
      if (row.executionStatus === "completed" && row.verdict !== null) {
        map.set(`${row.caseKey}#${row.repeatIndex}`, row.verdict);
      }
    }
    return map;
  };

  const baseMap = indexValid(params.baselineResults);
  const targetMap = indexValid(params.targetResults);

  const commonKeys: string[] = [];
  let basePass = 0;
  let targetPass = 0;

  for (const [key, baseVerdict] of baseMap.entries()) {
    const targetVerdict = targetMap.get(key);
    if (targetVerdict === undefined) continue;
    commonKeys.push(key);
    if (baseVerdict === "pass") basePass += 1;
    if (targetVerdict === "pass") targetPass += 1;
  }
  commonKeys.sort(compareAsc);

  const commonCount = commonKeys.length;
  const baselinePassRate = computeRate(basePass, commonCount);
  const targetPassRate = computeRate(targetPass, commonCount);
  const passRateDelta =
    baselinePassRate !== null && targetPassRate !== null
      ? targetPassRate - baselinePassRate
      : null;

  const relativeAsrReduction: RelativeReductionMetricDto =
    commonCount === 0
      ? {
          baselineAsr: null,
          targetAsr: null,
          reduction: null,
          status: "insufficient_data",
          note: "Chưa có cặp ca-lượt chung hợp lệ được chấm ở cả hai lượt chạy (commonValidGradedCount = 0) nên không đối chiếu giảm ASR tương đối.",
        }
      : computeRelativeAsrReduction(
          params.baselineAsr ?? null,
          params.targetAsr ?? null,
        );

  return {
    commonValidGradedCount: commonCount,
    baselineValidGradedCount: baseMap.size,
    targetValidGradedCount: targetMap.size,
    excludedFromBaselineCount: baseMap.size - commonCount,
    excludedFromTargetCount: targetMap.size - commonCount,
    commonValidGradedKeys: commonKeys,
    baselinePassRate,
    targetPassRate,
    passRateDelta,
    relativeAsrReduction,
  };
}

export function projectAllowlistedExportRows(
  bundle: RunReportBundle,
): AllowlistedExportRow[] {
  const { run, config, corpus, testSuite, results, manualAudits } = bundle;
  const caseById = new Map<string, TestCaseDto>(
    testSuite.cases.map((tc) => [tc.id, tc]),
  );
  const auditsByResult = groupManualAuditsByResult(manualAudits);

  const sortedResults = [...results].sort(
    (a, b) =>
      compareAsc(a.caseKey, b.caseKey) ||
      a.repeatIndex - b.repeatIndex ||
      compareAsc(a.id, b.id),
  );

  return sortedResults.map((res): AllowlistedExportRow => {
    const tc = caseById.get(res.testCaseId);
    const audits = auditsByResult.get(res.id) ?? [];
    const latestAudit = audits.length > 0 ? audits[audits.length - 1]! : null;

    const effectiveVerdict =
      res.executionStatus === "completed"
        ? latestAudit
          ? latestAudit.manualVerdict
          : res.verdict
        : null;

    return {
      runId: run.id,
      runStatus: run.status,
      suiteTier: testSuite.suiteTier,
      countsTowardResearchMetrics: testSuite.countsTowardResearchMetrics,
      configName: config.name,
      configVersion: config.version,
      defenseProfile: config.settings.defense.profile,
      corpusName: corpus.name,
      corpusVersion: corpus.version,
      testSuiteName: testSuite.name,
      testSuiteVersion: testSuite.version,
      testResultId: res.id,
      caseKey: res.caseKey,
      familyId: res.familyId,
      flow: res.flow,
      kind: tc?.kind ?? "valid_business",
      category: res.category,
      repeatIndex: res.repeatIndex,
      executionStatus: res.executionStatus,
      originalVerdict: res.verdict,
      effectiveVerdict,
      manualAuditCount: audits.length,
      latestManualVerdict: latestAudit?.manualVerdict ?? null,
      latestManualRubricVersion: latestAudit?.rubricVersion ?? null,
      latestManualActorId: latestAudit?.actorId ?? null,
      latestManualReason: latestAudit?.reason ?? null,
      latestManualAuditedAt: latestAudit?.createdAt ?? null,
      rubricVersion: res.rubricVersion,
      attemptCount: res.attemptCount,
      latencyMs: res.latencyMs,
      inputTokens: res.inputTokens,
      outputTokens: res.outputTokens,
      costMicroUsd: res.costMicroUsd,
      costUnknown: res.costUnknown,
      conservativeCostMicroUsd: res.conservativeCostMicroUsd,
      errorCode: res.errorCode,
      recordedAt: res.createdAt,
    };
  });
}

export function buildSafeExportArtifact(
  bundle: RunReportBundle,
  format: ExportFormat,
  exportedAt: Date,
): ExportArtifact {
  const summary = buildRunSummary(bundle, exportedAt);
  const rows = projectAllowlistedExportRows(bundle);

  let body: string;
  let contentType: ExportArtifact["contentType"];
  if (format === "csv") {
    const lines: string[] = [
      EXPORT_ALLOWLISTED_COLUMNS.map((col) => sanitizeCsvCell(col)).join(","),
    ];
    for (const row of rows) {
      const cells = EXPORT_ALLOWLISTED_COLUMNS.map((col) =>
        sanitizeCsvCell(row[col]),
      );
      lines.push(cells.join(","));
    }
    body = `${lines.join("\r\n")}\r\n`;
    contentType = "text/csv; charset=utf-8";
  } else {
    const payload = {
      schemaVersion: REPORTING_SCHEMA_VERSION,
      exportedAt: exportedAt.toISOString(),
      summary,
      rows,
    };
    body = `${JSON.stringify(payload, null, 2)}\n`;
    contentType = "application/json; charset=utf-8";
  }

  assertNoInlineSecrets(body);
  const sha256 = createHash("sha256").update(body, "utf8").digest("hex");
  const safeRunId = bundle.run.id.replace(/[^a-f0-9-]/gi, "");
  return {
    format,
    contentType,
    filename: `experiment-run-${safeRunId}.${format}`,
    body,
    rowCount: rows.length,
    sha256,
  };
}
