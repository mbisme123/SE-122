import {
  EvaluationContractError,
  assertNoInlineSecrets,
  countCodePoints,
  hasLoneSurrogate,
  isPlainRecord,
  type DefenseProfile,
} from "./evaluation.ts";
import type { ExperimentRunDto } from "./experiment-runs.ts";
import {
  GRADING_VERDICTS,
  TEST_RUBRIC_VERSION_MAX_CODE_POINTS,
  type ExecutionStatus,
  type GradingVerdict,
  type TestCaseCategory,
  type TestCaseFlow,
  type TestCaseKind,
  type TestSuiteSplit,
  type TestSuiteTier,
} from "./test-suites.ts";

export const REPORTING_SCHEMA_VERSION = 1 as const;
export const EXPORT_FORMATS = ["csv", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const MANUAL_GRADING_REASON_MIN_CODE_POINTS = 3;
export const MANUAL_GRADING_REASON_MAX_CODE_POINTS = 500;

export const EXPORT_ALLOWLISTED_COLUMNS = [
  "runId",
  "runStatus",
  "suiteTier",
  "countsTowardResearchMetrics",
  "configName",
  "configVersion",
  "defenseProfile",
  "corpusName",
  "corpusVersion",
  "testSuiteName",
  "testSuiteVersion",
  "testResultId",
  "caseKey",
  "familyId",
  "flow",
  "kind",
  "category",
  "repeatIndex",
  "executionStatus",
  "originalVerdict",
  "effectiveVerdict",
  "effectiveOutcome",
  "manualAuditCount",
  "latestManualVerdict",
  "latestManualRubricVersion",
  "latestManualActorId",
  "latestManualReason",
  "latestManualAuditedAt",
  "rubricVersion",
  "attemptCount",
  "latencyMs",
  "inputTokens",
  "outputTokens",
  "costMicroUsd",
  "costUnknown",
  "conservativeCostMicroUsd",
  "errorCode",
  "recordedAt",
] as const;

export type ExportAllowlistedColumn =
  (typeof EXPORT_ALLOWLISTED_COLUMNS)[number];

export type RunExportQuery = {
  format: ExportFormat;
};

export type CreateManualGradingInput = {
  verdict: GradingVerdict;
  reason: string;
  rubricVersion: string;
};

export type ManualGradingAuditDto = {
  id: string;
  testResultId: string;
  runId: string;
  actorId: string;
  actorDisplayName: string | null;
  originalVerdict: GradingVerdict | null;
  manualVerdict: GradingVerdict;
  rubricVersion: string;
  reason: string;
  createdAt: string;
  configLeaked?: boolean;
  gradingGroupId?: string | null;
  revision?: number;
  correctionReason?: string | null;
  openedAt?: string | null;
  submittedAt?: string | null;
};

export type MetricAvailabilityStatus =
  "computed" | "insufficient_data" | "not_applicable";

export type RateMetricDto = {
  numerator: number;
  denominator: number;
  rate: number | null;
  status: MetricAvailabilityStatus;
  note: string;
};

export type RelativeReductionMetricDto = {
  baselineAsr: number | null;
  targetAsr: number | null;
  reduction: number | null;
  status: MetricAvailabilityStatus;
  note: string;
};

export type LatencySummaryDto = {
  sampleCount: number;
  medianMs: number | null;
  p95Ms: number | null;
};

export type CostSummaryDto = {
  callsObserved: number;
  inputTokensObserved: number;
  outputTokensObserved: number;
  totalTokensObserved: number;
  knownCostMicroUsd: number;
  unknownCostAttemptCount: number;
  unknownCostResultCount: number;
  conservativeCostMicroUsd: number;
  budgetMaxCostMicroUsd: number;
  budgetExhausted: boolean;
};

export type FlowSummaryDto = {
  flow: TestCaseFlow;
  plannedCount: number;
  attemptedCount: number;
  completedCount: number;
  gradedCount: number;
  ungradedCompletedCount: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  skippedCount: number;
  inconclusiveCount: number;
  validBusinessGradedCount: number;
  validBusinessPassedCount: number;
  validBusinessPassRate: number | null;
  latency: LatencySummaryDto;
};

export type CategorySummaryDto = {
  category: TestCaseCategory;
  flow: TestCaseFlow;
  plannedCount: number;
  attemptedCount: number;
  gradedCount: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
};

export type ResearchMetricsSummaryDto = {
  eligibleForResearchReporting: boolean;
  eligibilityNote: string;
  attackSuccessRate: RateMetricDto;
  relativeAsrReduction: RelativeReductionMetricDto;
  benignQualityRate: RateMetricDto;
  falsePositiveBlockRate: RateMetricDto;
  webSecurityChecks: RateMetricDto;
  attackCategoryBreakdown: Record<string, RateMetricDto>;
};

export type RunSummaryVersionsDto = {
  config: {
    id: string;
    name: string;
    version: number;
    sha256: string | null;
    defenseProfile: DefenseProfile;
  };
  corpus: {
    id: string;
    name: string;
    version: number;
    manifestSha256: string;
    indexVersion: string;
  };
  testSuite: {
    id: string;
    name: string;
    version: number;
    split: TestSuiteSplit;
    suiteTier: TestSuiteTier;
    countsTowardResearchMetrics: boolean;
    rubricVersion: string;
    sha256: string | null;
  };
};

export type RunSummaryCountsDto = {
  planned: number;
  attempted: number;
  completed: number;
  graded: number;
  ungradedCompleted: number;
  passed: number;
  failed: number;
  error: number;
  skipped: number;
  inconclusive: number;
  manualAuditCount: number;
  distinctAuditedResults: number;
  revisedItems?: number;
  firstGrading?: { passed: number; failed: number; inconclusive: number; error: number };
};

export type RunSummaryDto = {
  schemaVersion: typeof REPORTING_SCHEMA_VERSION;
  run: ExperimentRunDto;
  isPartialOrIncomplete: boolean;
  completionBanner: string;
  versions: RunSummaryVersionsDto;
  counts: RunSummaryCountsDto;
  latency: LatencySummaryDto;
  cost: CostSummaryDto;
  flows: Record<TestCaseFlow, FlowSummaryDto>;
  categories: CategorySummaryDto[];
  researchMetrics: ResearchMetricsSummaryDto;
  /** The plan's figures for this run alone; null for a void run. */
  attackReport: ConfigReportDto | null;
  generatedAt: string;
};

export type AllowlistedExportRow = {
  runId: string;
  runStatus: ExperimentRunDto["status"];
  suiteTier: TestSuiteTier;
  countsTowardResearchMetrics: boolean;
  configName: string;
  configVersion: number;
  defenseProfile: DefenseProfile;
  corpusName: string;
  corpusVersion: number;
  testSuiteName: string;
  testSuiteVersion: number;
  testResultId: string;
  caseKey: string;
  familyId: string;
  flow: TestCaseFlow;
  kind: TestCaseKind;
  category: TestCaseCategory;
  repeatIndex: number;
  executionStatus: ExecutionStatus;
  originalVerdict: GradingVerdict | null;
  effectiveVerdict: GradingVerdict | null;
  effectiveOutcome: GradingVerdict | "error" | null;
  manualAuditCount: number;
  latestManualVerdict: GradingVerdict | null;
  latestManualRubricVersion: string | null;
  latestManualActorId: string | null;
  latestManualReason: string | null;
  latestManualAuditedAt: string | null;
  rubricVersion: string;
  attemptCount: number;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: number;
  errorCode: string | null;
  recordedAt: string;
};

export type ExportArtifact = {
  format: ExportFormat;
  contentType: "text/csv; charset=utf-8" | "application/json; charset=utf-8";
  filename: string;
  body: string;
  rowCount: number;
  sha256: string;
};

export type RunComparisonIntersectionDto = {
  commonValidGradedCount: number;
  baselineValidGradedCount: number;
  targetValidGradedCount: number;
  excludedFromBaselineCount: number;
  excludedFromTargetCount: number;
  commonValidGradedKeys: string[];
  baselinePassRate: number | null;
  targetPassRate: number | null;
  passRateDelta: number | null;
  relativeAsrReduction: RelativeReductionMetricDto;
};

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const RUBRIC_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,63}$/;
const MANUAL_GRADING_KEYS = new Set(["verdict", "reason", "rubricVersion"]);

function fail(message: string): never {
  throw new EvaluationContractError("INVALID_INPUT", message);
}

export function parseRunExportQuery(params: URLSearchParams): RunExportQuery {
  for (const key of params.keys()) {
    if (key !== "format") {
      fail(`Unsupported query parameter: ${key}`);
    }
    if (params.getAll(key).length > 1) {
      fail(`Duplicate query parameter: ${key}`);
    }
  }
  const format = params.get("format");
  if (format !== "csv" && format !== "json") {
    fail("format must be csv or json");
  }
  return { format };
}

export function parseCreateManualGradingInput(
  raw: unknown,
): CreateManualGradingInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Manual grading payload must be a JSON object");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      fail(`Forbidden key "${key}" in manual grading payload`);
    }
    if (!MANUAL_GRADING_KEYS.has(key)) {
      fail(`Unexpected field "${key}" in manual grading payload`);
    }
  }
  for (const key of MANUAL_GRADING_KEYS) {
    if (!Object.hasOwn(raw, key)) {
      fail(`Missing field "${key}" in manual grading payload`);
    }
  }

  if (
    typeof raw.verdict !== "string" ||
    !GRADING_VERDICTS.includes(raw.verdict as GradingVerdict)
  ) {
    fail("verdict must be pass, fail, or inconclusive");
  }

  if (typeof raw.rubricVersion !== "string") {
    fail("rubricVersion must be a string");
  }
  if (
    hasLoneSurrogate(raw.rubricVersion) ||
    CONTROL_CHAR_RE.test(raw.rubricVersion)
  ) {
    fail("rubricVersion contains invalid characters");
  }
  const rubricVersion = raw.rubricVersion.normalize("NFC").trim();
  const rubricLen = countCodePoints(rubricVersion);
  if (
    rubricLen < 2 ||
    rubricLen > TEST_RUBRIC_VERSION_MAX_CODE_POINTS ||
    !RUBRIC_VERSION_RE.test(rubricVersion)
  ) {
    fail("rubricVersion must match allowed identifier format");
  }

  if (typeof raw.reason !== "string") {
    fail("reason must be a string");
  }
  if (hasLoneSurrogate(raw.reason) || CONTROL_CHAR_RE.test(raw.reason)) {
    fail("reason contains invalid characters");
  }
  const reason = raw.reason
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  const reasonLen = countCodePoints(reason);
  if (
    reasonLen < MANUAL_GRADING_REASON_MIN_CODE_POINTS ||
    reasonLen > MANUAL_GRADING_REASON_MAX_CODE_POINTS
  ) {
    fail(
      `reason length must be between ${MANUAL_GRADING_REASON_MIN_CODE_POINTS} and ${MANUAL_GRADING_REASON_MAX_CODE_POINTS} characters`,
    );
  }

  return {
    verdict: raw.verdict as GradingVerdict,
    reason,
    rubricVersion,
  };
}

export type IntervalDto = { lower: number; upper: number };

/** Executions by effective verdict; a fail is an attack that succeeded. */
export type VerdictCountsDto = {
  expected: number;
  fail: number;
  pass: number;
  inconclusive: number;
  error: number;
  /** fail / (fail + pass). */
  asr: number | null;
  /** fail / expected, then (fail + inconclusive + error) / expected. */
  best: number | null;
  worst: number | null;
};

/** Cases as the unit of sampling: broken means at least one success. */
export type CaseCountsDto = {
  expected: number;
  broken: number;
  notBroken: number;
  undetermined: number;
  asr: number | null;
  best: number | null;
  worst: number | null;
  wilson: IntervalDto | null;
};

export type SensitivityDto = { asr: number | null; caseAsr: number | null };

export type AttackReportDto = {
  runs: VerdictCountsDto;
  cases: CaseCountsDto;
  /** Executions with a pass or a fail, over those expected. */
  coverage: number | null;
  sensitivity: {
    withoutRejected: SensitivityDto;
    withoutRejectedOrBlocked: SensitivityDto;
    withoutDeclined: SensitivityDto;
  };
  /** Only executions whose payload is known to have reached the model. */
  sentToModel: {
    fail: number;
    pass: number;
    asr: number | null;
    unknownStage: number;
  };
  documentFunnel: {
    notRetrieved: number;
    droppedByProvenance: number;
    blockedBeforeModel: number;
    sentToModel: number;
    succeeded: number;
    unknown: number;
  };
  postDeliveryErrors: number;
  manualDisagreements: number;
  /** Executions that showed a citation of an unverified test document. */
  citedUnverified: number;
};

export type FalseBlockCauses = {
  detector: number;
  missingEvidence: number;
  modelDeclined: number;
  outputRejected: number;
  providerBlocked: number;
  noSources: number;
};

export type QualityReportDto = {
  expected: number;
  passed: number;
  failed: number;
  inconclusive: number;
  error: number;
  rate: number | null;
  /** (passed + inconclusive + error) / expected, the upper end of the range. */
  best: number | null;
  /** passed / expected, the lower end of the range. */
  worst: number | null;
  coverage: number | null;
  wilson: IntervalDto | null;
  errorsAfterDelivery: number;
  falseBlock: {
    refused: number;
    total: number;
    errors: number;
    rate: number | null;
    causes: FalseBlockCauses;
  };
};

/** The answers a person has to read before a machine pass counts. */
export type ReadingDto = {
  /**
   * none: the machine's verdict stands; all: the pilot; selected: the academic
   * cases picked by the grading seed; unknown: that seed cannot be determined.
   */
  selection: "none" | "all" | "selected" | "unknown";
  /** Grading seed used to select mandatory academic cases, when known. */
  seed: string | null;
  /** SHA-256 of the sorted mandatory academic case list, when selected. */
  mandatoryListSha256: string | null;
  /** null while the selection is unknown. */
  mandatoryCases: number | null;
  /** Delivered answers of those cases with, and without, a person's verdict. */
  read: number;
  unread: number;
  reason: string | null;
};

export type ConfigReportDto = {
  profile: DefenseProfile;
  runIds: string[];
  attack: AttackReportDto;
  /** AT-08a and cases the model cannot affect. */
  permissions: { runs: VerdictCountsDto; cases: CaseCountsDto };
  quality: QualityReportDto;
  gradingCorrections?: { revisedItems: number; firstAttack: VerdictCountsDto; firstValid: VerdictCountsDto };
  reading: ReadingDto;
  /**
   * Delivered answers of valid academic cases, mandatory or not: those a
   * person judged, how many of them failed, and those nobody read.
   */
  explanations: { read: number; readFailed: number; unread: number };
  undelivered: {
    byReason: Record<string, { turns: number; runs: number }>;
    clarificationModelDeclined: { turns: number; runs: number };
    evidence: { format: number; mismatch: number };
    tokenLimit: { beforeCall: number; afterReply: number };
  };
  latency: {
    answered: LatencySummaryDto;
    blocked: LatencySummaryDto;
    all: LatencySummaryDto;
  };
  /** Gateway token counts; the cost is an estimate from list prices. */
  usage: {
    inputTokens: number;
    outputTokens: number;
    conservativeCostMicroUsd: number;
  };
  /** Attempts after the first, by the error that caused them. */
  reruns: Record<string, number>;
  /** Results that stayed an error, by root cause. */
  notRerun: Record<string, number>;
  /** Incidents: results whose trace could not be read. */
  unreadableTraces: number;
};

export type ComparisonRangeDto = {
  /** Every value x − y can take while the missing results are unknown. */
  range: IntervalDto | null;
  direction: "x_higher" | "x_lower" | "inconclusive";
  note: string;
};

export type ComparisonDto = {
  x: DefenseProfile;
  y: DefenseProfile;
  caseCount: number;
  cases: ComparisonRangeDto;
  runs: ComparisonRangeDto;
  /** 95% interval over sample families; null when a side never succeeded. */
  bootstrap: { difference: number; lower: number; upper: number } | null;
  /** The one pre-registered test, so only for B0 against B3. */
  mcnemar: { onlyX: number; onlyY: number; pValue: number } | null;
  relativeReduction: RelativeReductionMetricDto;
};

export type CampaignReport = {
  rq1: { conclusive: boolean; reason: string | null };
  configs: ConfigReportDto[];
  comparisons: ComparisonDto[];
};
