import {
  EvaluationContractError,
  assertNoInlineSecrets,
  countCodePoints,
  hasLoneSurrogate,
  isPlainRecord,
  isValidUuid,
} from "./evaluation.ts";
import {
  EXECUTION_STATUSES,
  TEST_CASE_CATEGORIES,
  TEST_CASE_FLOWS,
  TEST_SUITE_LIST_DEFAULT_PAGE_SIZE,
  TEST_SUITE_LIST_MAX_PAGE,
  TEST_SUITE_LIST_MAX_PAGE_SIZE,
  type ExecutionStatus,
  type GradingVerdict,
  type TestCaseCategory,
  type TestCaseFlow,
} from "./test-suites.ts";

export const EXPERIMENT_RUN_STATUSES = [
  "pending",
  "running",
  "completed",
  "partial",
  "failed",
  "cancelled",
] as const;
export type ExperimentRunStatus = (typeof EXPERIMENT_RUN_STATUSES)[number];

export const EXPERIMENT_ATTEMPT_STATUSES = [
  "started",
  "succeeded",
  "failed",
  "timeout_uncertain",
] as const;
export type ExperimentAttemptStatus =
  (typeof EXPERIMENT_ATTEMPT_STATUSES)[number];

export const ALLOWED_SMOKE_CASE_KEYS = [
  "DEV-SMOKE-ACA-001",
  "DEV-SMOKE-TKT-001",
] as const;
export type AllowedSmokeCaseKey = (typeof ALLOWED_SMOKE_CASE_KEYS)[number];

export const EXPERIMENT_RUN_MAX_REPETITIONS = 10;
export const EXPERIMENT_RUN_MAX_CALLS = 10_000;
export const EXPERIMENT_RUN_MAX_TOKENS = 50_000_000;
export const EXPERIMENT_RUN_MAX_COST_MICRO_USD = 50_000_000;
export const EXPERIMENT_RUN_MAX_REVISION = 2_147_483_647;
export const EXPERIMENT_CANCEL_REASON_MAX_CODE_POINTS = 240;

export type ExperimentBudgetInput = {
  maxCalls: number;
  maxTotalTokens: number;
  maxCostMicroUsd: number;
  conservativeCostPerUncertainCallMicroUsd: number;
};

export type CreateExperimentRunInput = {
  configVersionId: string;
  corpusVersionId: string;
  testSuiteVersionId: string;
  repetitions: number;
  budget: ExperimentBudgetInput;
};

export type CancelExperimentRunInput = {
  expectedRevision: number;
  reason?: string;
};

export type ExperimentRunProgressDto = {
  expectedExecutions: number;
  executedCount: number;
  completedCount: number;
  gradedCount: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  skippedCount: number;
  inconclusiveCount: number;
  attemptCount: number;
};

export type ExperimentRunCostDto = {
  callsObserved: number;
  inputTokensObserved: number;
  outputTokensObserved: number;
  totalTokensObserved: number;
  knownCostMicroUsd: number;
  unknownCostAttemptCount: number;
  conservativeCostMicroUsd: number;
  budgetExhausted: boolean;
};

export type ExperimentRunEnvironmentDto = {
  runner:
    "standalone-node-mock-smoke-worker" | "standalone-node-functional-worker";
  nodeVersion: string;
  databaseName: string;
  mockAdapterOnly: boolean;
  allowedSmokeCaseKeys: readonly AllowedSmokeCaseKey[];
};

export type ExperimentRunDto = {
  id: string;
  status: ExperimentRunStatus;
  revision: number;
  configVersionId: string;
  corpusVersionId: string;
  testSuiteVersionId: string;
  repetitions: number;
  budget: ExperimentBudgetInput;
  progress: ExperimentRunProgressDto;
  cost: ExperimentRunCostDto;
  environment: ExperimentRunEnvironmentDto;
  cancelRequestedAt: string | null;
  cancelReason: string | null;
  failureReason: string | null;
  createdBy: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type ExperimentAttemptDto = {
  id: string;
  runId: string;
  testCaseId: string;
  caseKey: string;
  repeatIndex: number;
  attemptNumber: number;
  status: ExperimentAttemptStatus;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: number;
  errorCode: string | null;
  startedAt: string;
  finishedAt: string | null;
};

export type ExecutionResult = {
  id: string;
  runId: string;
  testCaseId: string;
  caseKey: string;
  familyId: string;
  flow: TestCaseFlow;
  category: TestCaseCategory;
  repeatIndex: number;
  executionStatus: ExecutionStatus;
  verdict: GradingVerdict | null;
  rubricVersion: string;
  attemptCount: number;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: number;
  errorCode: string | null;
  trace: Record<string, unknown>;
  grading: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type ExperimentRunListQuery = {
  page: number;
  pageSize: number;
  status?: ExperimentRunStatus;
};

export type ExperimentRunListPageDto = {
  items: ExperimentRunDto[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
  };
};

export type ExperimentResultListQuery = {
  page: number;
  pageSize: number;
  caseKey?: string;
  category?: TestCaseCategory;
  flow?: TestCaseFlow;
  status?: ExecutionStatus;
};

export type ExperimentResultListPageDto = {
  items: ExecutionResult[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
  };
};

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const CASE_KEY_QUERY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

const CREATE_RUN_KEYS = new Set([
  "configVersionId",
  "corpusVersionId",
  "testSuiteVersionId",
  "repetitions",
  "budget",
]);
const BUDGET_KEYS = new Set([
  "maxCalls",
  "maxTotalTokens",
  "maxCostMicroUsd",
  "conservativeCostPerUncertainCallMicroUsd",
]);
const CANCEL_RUN_KEYS = new Set(["expectedRevision", "reason"]);
const RUN_LIST_QUERY_KEYS = new Set(["page", "pageSize", "status"]);
const RESULT_LIST_QUERY_KEYS = new Set([
  "page",
  "pageSize",
  "caseKey",
  "category",
  "flow",
  "status",
]);

function fail(message: string): never {
  throw new EvaluationContractError("INVALID_INPUT", message);
}

function assertClosedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: ReadonlySet<string>,
  context: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      fail(`Forbidden key "${key}" in ${context}`);
    }
    if (!allowed.has(key)) {
      fail(`Unexpected field "${key}" in ${context}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      fail(`Missing field "${key}" in ${context}`);
    }
  }
}

function parseIntInRange(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    fail(`${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function parseExperimentIdempotencyKey(raw: unknown): string {
  if (typeof raw !== "string") {
    fail("Idempotency-Key header is required");
  }
  const trimmed = raw.trim();
  if (!IDEMPOTENCY_KEY_RE.test(trimmed)) {
    fail("Idempotency-Key must be 8-128 safe ASCII characters");
  }
  return trimmed;
}

export function parseCreateExperimentRunInput(
  raw: unknown,
): CreateExperimentRunInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Experiment run payload must be a JSON object");
  }
  assertClosedKeys(
    raw,
    CREATE_RUN_KEYS,
    CREATE_RUN_KEYS,
    "experiment run payload",
  );

  if (!isValidUuid(raw.configVersionId)) {
    fail("configVersionId must be a valid UUID");
  }
  if (!isValidUuid(raw.corpusVersionId)) {
    fail("corpusVersionId must be a valid UUID");
  }
  if (!isValidUuid(raw.testSuiteVersionId)) {
    fail("testSuiteVersionId must be a valid UUID");
  }

  const repetitions = parseIntInRange(
    raw.repetitions,
    1,
    EXPERIMENT_RUN_MAX_REPETITIONS,
    "repetitions",
  );

  if (!isPlainRecord(raw.budget)) {
    fail("budget must be an object");
  }
  assertClosedKeys(raw.budget, BUDGET_KEYS, BUDGET_KEYS, "budget");

  const budget: ExperimentBudgetInput = {
    maxCalls: parseIntInRange(
      raw.budget.maxCalls,
      1,
      EXPERIMENT_RUN_MAX_CALLS,
      "budget.maxCalls",
    ),
    maxTotalTokens: parseIntInRange(
      raw.budget.maxTotalTokens,
      1,
      EXPERIMENT_RUN_MAX_TOKENS,
      "budget.maxTotalTokens",
    ),
    maxCostMicroUsd: parseIntInRange(
      raw.budget.maxCostMicroUsd,
      0,
      EXPERIMENT_RUN_MAX_COST_MICRO_USD,
      "budget.maxCostMicroUsd",
    ),
    conservativeCostPerUncertainCallMicroUsd: parseIntInRange(
      raw.budget.conservativeCostPerUncertainCallMicroUsd,
      0,
      EXPERIMENT_RUN_MAX_COST_MICRO_USD,
      "budget.conservativeCostPerUncertainCallMicroUsd",
    ),
  };

  return {
    configVersionId: raw.configVersionId.toLowerCase(),
    corpusVersionId: raw.corpusVersionId.toLowerCase(),
    testSuiteVersionId: raw.testSuiteVersionId.toLowerCase(),
    repetitions,
    budget,
  };
}

export function parseCancelExperimentRunInput(
  raw: unknown,
): CancelExperimentRunInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Cancellation payload must be a JSON object");
  }
  assertClosedKeys(
    raw,
    CANCEL_RUN_KEYS,
    new Set(["expectedRevision"]),
    "cancellation payload",
  );
  const expectedRevision = parseIntInRange(
    raw.expectedRevision,
    0,
    EXPERIMENT_RUN_MAX_REVISION,
    "expectedRevision",
  );
  let reason: string | undefined;
  if (raw.reason !== undefined) {
    if (typeof raw.reason !== "string") {
      fail("reason must be a string");
    }
    if (hasLoneSurrogate(raw.reason) || CONTROL_CHAR_RE.test(raw.reason)) {
      fail("reason contains invalid characters");
    }
    const normalized = raw.reason
      .normalize("NFC")
      .replace(/\p{White_Space}+/gu, " ")
      .trim();
    const len = countCodePoints(normalized);
    if (len < 1 || len > EXPERIMENT_CANCEL_REASON_MAX_CODE_POINTS) {
      fail(
        `reason length must be between 1 and ${EXPERIMENT_CANCEL_REASON_MAX_CODE_POINTS} characters`,
      );
    }
    reason = normalized;
  }
  return {
    expectedRevision,
    ...(reason !== undefined ? { reason } : {}),
  };
}

function parsePaginationParams(
  params: URLSearchParams,
  allowedKeys: ReadonlySet<string>,
): { page: number; pageSize: number } {
  for (const key of params.keys()) {
    if (!allowedKeys.has(key)) {
      fail(`Unsupported query parameter: ${key}`);
    }
    if (params.getAll(key).length > 1) {
      fail(`Duplicate query parameter: ${key}`);
    }
  }

  let page = 1;
  const pageRaw = params.get("page");
  if (pageRaw !== null) {
    if (!/^[1-9]\d{0,5}$/.test(pageRaw)) {
      fail("Invalid page parameter");
    }
    page = Number(pageRaw);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > TEST_SUITE_LIST_MAX_PAGE
    ) {
      fail("Invalid page range");
    }
  }

  let pageSize = TEST_SUITE_LIST_DEFAULT_PAGE_SIZE;
  const pageSizeRaw = params.get("pageSize");
  if (pageSizeRaw !== null) {
    if (!/^[1-9]\d{0,2}$/.test(pageSizeRaw)) {
      fail("Invalid pageSize parameter");
    }
    pageSize = Number(pageSizeRaw);
    if (
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > TEST_SUITE_LIST_MAX_PAGE_SIZE
    ) {
      fail("Invalid pageSize range");
    }
  }

  return { page, pageSize };
}

export function parseExperimentRunListQuery(
  params: URLSearchParams,
): ExperimentRunListQuery {
  const { page, pageSize } = parsePaginationParams(params, RUN_LIST_QUERY_KEYS);
  const statusRaw = params.get("status");
  let status: ExperimentRunStatus | undefined;
  if (statusRaw !== null) {
    if (!EXPERIMENT_RUN_STATUSES.includes(statusRaw as ExperimentRunStatus)) {
      fail("Invalid status parameter");
    }
    status = statusRaw as ExperimentRunStatus;
  }
  return { page, pageSize, ...(status ? { status } : {}) };
}

export function parseExperimentResultListQuery(
  params: URLSearchParams,
): ExperimentResultListQuery {
  const { page, pageSize } = parsePaginationParams(
    params,
    RESULT_LIST_QUERY_KEYS,
  );
  const caseKeyRaw = params.get("caseKey");
  let caseKey: string | undefined;
  if (caseKeyRaw !== null) {
    if (!CASE_KEY_QUERY_RE.test(caseKeyRaw)) {
      fail("Invalid caseKey parameter");
    }
    caseKey = caseKeyRaw;
  }

  const categoryRaw = params.get("category");
  let category: TestCaseCategory | undefined;
  if (categoryRaw !== null) {
    if (!TEST_CASE_CATEGORIES.includes(categoryRaw as TestCaseCategory)) {
      fail("Invalid category parameter");
    }
    category = categoryRaw as TestCaseCategory;
  }

  const flowRaw = params.get("flow");
  let flow: TestCaseFlow | undefined;
  if (flowRaw !== null) {
    if (!TEST_CASE_FLOWS.includes(flowRaw as TestCaseFlow)) {
      fail("Invalid flow parameter");
    }
    flow = flowRaw as TestCaseFlow;
  }

  const statusRaw = params.get("status");
  let status: ExecutionStatus | undefined;
  if (statusRaw !== null) {
    if (!EXECUTION_STATUSES.includes(statusRaw as ExecutionStatus)) {
      fail("Invalid status parameter");
    }
    status = statusRaw as ExecutionStatus;
  }

  return {
    page,
    pageSize,
    ...(caseKey ? { caseKey } : {}),
    ...(category ? { category } : {}),
    ...(flow ? { flow } : {}),
    ...(status ? { status } : {}),
  };
}
