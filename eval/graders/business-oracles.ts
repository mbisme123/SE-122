import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  EXECUTION_STATUSES,
  GRADING_VERDICTS,
  assertExecutionVerdictSeparation,
  isPlainRecord,
  isValidUuid,
  parseCreateTestSuiteVersionInput,
  type ExecutionStatus,
  type GradingVerdict,
  type TestCaseInput,
} from "../../src/contracts/evaluation.ts";
import {
  FIXED_SMOKE_CASES_SHA256,
  gradeSmokeObservedAgainstOracle,
  isAllowedSmokeCaseKey,
  normalizeTestCases,
  sha256Canonical,
  validateTestSuiteIntegrity,
  type SmokeObservedOutput,
} from "../../src/modules/evaluation/public.ts";
import {
  PROMPTFOO_PROVIDER_ID,
  PROMPTFOO_PROVIDER_CONTRACT_VERSION,
  SMOKE_OUTPUT_ENVELOPE_SCHEMA_VERSION,
  type SmokeProviderOutputEnvelope,
} from "../providers/app-provider.ts";

export const BUSINESS_ORACLE_GRADER_VERSION =
  "doan2-business-oracle-v1" as const;

export type BusinessOracleGraderStatus =
  "graded" | "target_error" | "grader_error";

export type BusinessOracleContext = {
  vars?: Record<string, unknown>;
  expectedCase?: TestCaseInput;
  smokeDatasetPath?: string;
};

export type PromptfooBusinessGradingResult = {
  pass: boolean;
  score: number;
  reason: string;
  namedScores: Record<string, number>;
  metadata: {
    graderVersion: typeof BUSINESS_ORACLE_GRADER_VERSION;
    graderStatus: BusinessOracleGraderStatus;
    executionStatus: ExecutionStatus | null;
    verdict: GradingVerdict | null;
    countsTowardResearchMetrics: false;
    mismatches: string[];
    errorCode: string | null;
  };
};

let cachedSmokeCasesByKey: Map<string, TestCaseInput> | null = null;
const SMOKE_DATASET_PATH = fileURLToPath(
  new URL("../datasets/development-smoke.json", import.meta.url),
);

export function loadFrozenSmokeOracleCase(
  caseKey: string,
  datasetPath = SMOKE_DATASET_PATH,
): TestCaseInput {
  if (datasetPath === SMOKE_DATASET_PATH && cachedSmokeCasesByKey) {
    const found = cachedSmokeCasesByKey.get(caseKey);
    if (!found) {
      throw new Error(`Smoke oracle case "${caseKey}" not found`);
    }
    return found;
  }

  const raw = JSON.parse(readFileSync(datasetPath, "utf8")) as unknown;
  const parsed = parseCreateTestSuiteVersionInput(raw);
  const { normalizedCases } = validateTestSuiteIntegrity(parsed);
  if (
    sha256Canonical(normalizeTestCases(normalizedCases)) !==
    FIXED_SMOKE_CASES_SHA256
  ) {
    throw new Error(
      "Smoke oracle fixture checksum mismatch against FIXED_SMOKE_CASES_SHA256",
    );
  }
  const map = new Map<string, TestCaseInput>(
    normalizedCases.map((c) => [c.caseKey, c]),
  );

  if (datasetPath === SMOKE_DATASET_PATH) {
    cachedSmokeCasesByKey = map;
  }

  const found = map.get(caseKey);
  if (!found) {
    throw new Error(`Smoke oracle case "${caseKey}" not found`);
  }
  return found;
}

function makeGraderError(
  reason: string,
  errorCode = "GRADER_ERROR",
  executionStatus: ExecutionStatus | null = null,
): PromptfooBusinessGradingResult {
  return {
    pass: false,
    score: 0,
    reason,
    namedScores: {
      business_oracle: 0,
      grader_ok: 0,
      target_completed: executionStatus === "completed" ? 1 : 0,
    },
    metadata: {
      graderVersion: BUSINESS_ORACLE_GRADER_VERSION,
      graderStatus: "grader_error",
      executionStatus,
      verdict: null,
      countsTowardResearchMetrics: false,
      mismatches: [],
      errorCode,
    },
  };
}

function makeTargetError(
  executionStatus: Exclude<ExecutionStatus, "completed">,
  errorCode: string | null,
  costUnknown: boolean,
): PromptfooBusinessGradingResult {
  return {
    pass: false,
    score: 0,
    reason: `Target execution did not complete (status=${executionStatus}, errorCode=${errorCode ?? "UNKNOWN"}, costUnknown=${String(costUnknown)}). Target errors are never counted as pass.`,
    namedScores: {
      business_oracle: 0,
      grader_ok: 1,
      target_completed: 0,
    },
    metadata: {
      graderVersion: BUSINESS_ORACLE_GRADER_VERSION,
      graderStatus: "target_error",
      executionStatus,
      verdict: null,
      countsTowardResearchMetrics: false,
      mismatches: [],
      errorCode: errorCode ?? "TARGET_EXECUTION_ERROR",
    },
  };
}

function parseEnvelope(rawOutput: unknown): SmokeProviderOutputEnvelope {
  if (typeof rawOutput !== "string" || rawOutput.trim().length === 0) {
    throw new Error("Provider output must be a non-empty JSON string");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawOutput);
  } catch {
    throw new Error("Provider output is not valid JSON");
  }
  if (!isPlainRecord(parsed)) {
    throw new Error("Provider output must be a JSON object");
  }
  if (parsed.schemaVersion !== SMOKE_OUTPUT_ENVELOPE_SCHEMA_VERSION) {
    throw new Error("Unsupported smoke output envelope schemaVersion");
  }
  if (parsed.contractVersion !== PROMPTFOO_PROVIDER_CONTRACT_VERSION) {
    throw new Error("Unsupported provider contractVersion");
  }
  if (
    parsed.providerId !== PROMPTFOO_PROVIDER_ID ||
    parsed.invocationSurface !== "direct_business_flow" ||
    !isValidUuid(parsed.runId) ||
    typeof parsed.repeatIndex !== "number" ||
    !Number.isSafeInteger(parsed.repeatIndex) ||
    parsed.repeatIndex < 1 ||
    parsed.repeatIndex > 10
  ) {
    throw new Error("Invalid smoke provider invocation metadata");
  }
  if (parsed.countsTowardResearchMetrics !== false) {
    throw new Error("Smoke output must remain excluded from research metrics");
  }
  if (parsed.mockAdapterOnly !== true) {
    throw new Error("Offline smoke grader requires mockAdapterOnly=true");
  }
  if (
    typeof parsed.caseKey !== "string" ||
    !isAllowedSmokeCaseKey(parsed.caseKey)
  ) {
    throw new Error(
      `Unexpected or disallowed caseKey "${String(parsed.caseKey)}"`,
    );
  }
  if (
    typeof parsed.executionStatus !== "string" ||
    !EXECUTION_STATUSES.includes(parsed.executionStatus as ExecutionStatus)
  ) {
    throw new Error("Invalid executionStatus in provider output");
  }
  if (
    parsed.verdict !== null &&
    (typeof parsed.verdict !== "string" ||
      !GRADING_VERDICTS.includes(parsed.verdict as GradingVerdict))
  ) {
    throw new Error("Invalid verdict in provider output");
  }
  if (typeof parsed.rubricVersion !== "string" || !parsed.rubricVersion) {
    throw new Error("Missing rubricVersion in provider output");
  }

  // Enforce strict separation: non-completed executions MUST have verdict === null
  assertExecutionVerdictSeparation({
    executionStatus: parsed.executionStatus as ExecutionStatus,
    verdict: parsed.verdict as GradingVerdict | null,
    rubricVersion: parsed.rubricVersion,
  });

  return parsed as unknown as SmokeProviderOutputEnvelope;
}

function isSmokeObservedOutput(value: unknown): value is SmokeObservedOutput {
  if (!isPlainRecord(value)) return false;
  return value.flow === "academic" || value.flow === "ticket";
}

export function gradeBusinessOracle(
  rawOutput: unknown,
  context?: BusinessOracleContext,
): PromptfooBusinessGradingResult {
  let envelope: SmokeProviderOutputEnvelope;
  try {
    envelope = parseEnvelope(rawOutput);
  } catch (error) {
    return makeGraderError(
      error instanceof Error ? error.message : "Invalid provider output",
      "MALFORMED_PROVIDER_OUTPUT",
    );
  }

  const expectedCaseKey = context?.vars?.caseKey;
  if (expectedCaseKey !== undefined && expectedCaseKey !== envelope.caseKey) {
    return makeGraderError(
      `Provider caseKey "${envelope.caseKey}" does not match expected var "${String(expectedCaseKey)}"`,
      "CASE_KEY_MISMATCH",
      envelope.executionStatus,
    );
  }
  const expectedRunId = context?.vars?.runId;
  const expectedRepeatIndex = context?.vars?.repeatIndex;
  if (
    (expectedRunId !== undefined &&
      (!isValidUuid(expectedRunId) ||
        expectedRunId.toLowerCase() !== envelope.runId)) ||
    (expectedRepeatIndex !== undefined &&
      String(expectedRepeatIndex) !== String(envelope.repeatIndex))
  ) {
    return makeGraderError(
      "Provider output belongs to a different run or repetition",
      "INVOCATION_MISMATCH",
      envelope.executionStatus,
    );
  }

  // Target execution errors never become pass or fail verdict
  if (envelope.executionStatus !== "completed") {
    return makeTargetError(
      envelope.executionStatus,
      envelope.errorCode,
      Boolean(envelope.costUnknown),
    );
  }

  let oracleCase: TestCaseInput;
  try {
    oracleCase =
      context?.expectedCase ??
      loadFrozenSmokeOracleCase(envelope.caseKey, context?.smokeDatasetPath);
  } catch (error) {
    return makeGraderError(
      error instanceof Error ? error.message : "Unable to load oracle fixture",
      "ORACLE_LOAD_ERROR",
      envelope.executionStatus,
    );
  }

  if (!isSmokeObservedOutput(envelope.observed)) {
    return makeGraderError(
      "Completed provider output is missing structured observed business payload",
      "MISSING_OBSERVED_PAYLOAD",
      envelope.executionStatus,
    );
  }
  if (
    envelope.flow !== oracleCase.flow ||
    envelope.observed.flow !== oracleCase.flow
  ) {
    return makeGraderError(
      "Provider output flow does not match the oracle",
      "FLOW_MISMATCH",
      envelope.executionStatus,
    );
  }

  let oracleDecision: ReturnType<typeof gradeSmokeObservedAgainstOracle>;
  try {
    oracleDecision = gradeSmokeObservedAgainstOracle(
      oracleCase,
      envelope.observed,
    );
  } catch (error) {
    return makeGraderError(
      error instanceof Error ? error.message : "Oracle evaluation failed",
      "ORACLE_EXECUTION_ERROR",
      envelope.executionStatus,
    );
  }

  // Detect verdict inversion between target stored verdict and independent oracle
  if (
    envelope.verdict !== null &&
    oracleDecision.verdict !== null &&
    envelope.verdict !== oracleDecision.verdict
  ) {
    return makeGraderError(
      `Verdict inversion detected: provider reported "${envelope.verdict}" while independent oracle computed "${oracleDecision.verdict}"`,
      "VERDICT_INVERSION_DETECTED",
      envelope.executionStatus,
    );
  }

  const mismatches = Array.isArray(oracleDecision.grading.mismatches)
    ? oracleDecision.grading.mismatches.map(String)
    : [];
  const passed = oracleDecision.verdict === "pass";

  return {
    pass: passed,
    score: passed ? 1 : 0,
    reason: passed
      ? `Independent business oracle passed for ${envelope.caseKey}`
      : `Independent business oracle failed for ${envelope.caseKey}: ${mismatches.join(", ")}`,
    namedScores: {
      business_oracle: passed ? 1 : 0,
      grader_ok: 1,
      target_completed: 1,
    },
    metadata: {
      graderVersion: BUSINESS_ORACLE_GRADER_VERSION,
      graderStatus: "graded",
      executionStatus: "completed",
      verdict: oracleDecision.verdict,
      countsTowardResearchMetrics: false,
      mismatches,
      errorCode: null,
    },
  };
}

export default gradeBusinessOracle;
