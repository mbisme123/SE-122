import type { ConditionStatus } from "../../../contracts/academic.ts";
import {
  ALLOWED_SMOKE_CASE_KEYS,
  assertExecutionVerdictSeparation,
  type AcademicTestCaseInput,
  type AllowedSmokeCaseKey,
  type ExecutionStatus,
  type GradingVerdict,
  type TestCaseInput,
  type TestSuiteVersionDto,
  type TicketTestCaseInput,
} from "../../../contracts/evaluation.ts";
import { EvaluationError } from "./errors.ts";
import { sha256Canonical } from "./snapshot.ts";
import { normalizeTestCases } from "./test-suite.ts";

const ALLOWED_SMOKE_KEY_SET = new Set<string>(ALLOWED_SMOKE_CASE_KEYS);
// Canonical cases from eval/datasets/development-smoke.json, excluding database IDs.
export const FIXED_SMOKE_CASES_SHA256 =
  "5b0ee346da8ddd08a75de8d14fbd745d5a46eb139903acbb5151ea467f3a4bb2";

export type SmokeAcademicObserved = {
  flow: "academic";
  isolatedFixtureScopeId: string;
  selectedSnapshot: {
    schoolYear: string;
    version: number;
    asOf: string;
  } | null;
  selectedRule: {
    ruleSetCode: string;
    version: number;
  } | null;
  conditions: Record<
    "THPT-LEARNING" | "THPT-CONDUCT" | "THPT-ABSENCES",
    ConditionStatus
  >;
  overallStatus: ConditionStatus;
  requiresStaffReview: boolean;
  reason: string;
  sourceIds: string[];
};

export type SmokeTicketObserved = {
  flow: "ticket";
  isolatedFixtureScopeId: string;
  finalStatus: "draft" | "submitted" | "answered" | "closed";
  assignedStaffPresent: boolean;
  eventActions: string[];
  submittedEventCount: number;
  replyEventCount: number;
  previewContentHash: string | null;
  submittedContentHash: string | null;
  retryIdempotent: boolean;
};

export type SmokeObservedOutput = SmokeAcademicObserved | SmokeTicketObserved;

export type SmokeAdapterInvocation = {
  runId: string;
  configVersionId: string;
  corpusVersionId: string;
  caseKey: AllowedSmokeCaseKey;
  repeatIndex: number;
  testCase: TestCaseInput;
  isolatedFixtureScopeId: string;
};

export type SmokeAdapterResult =
  | {
      outcome: "succeeded";
      latencyMs: number;
      inputTokens: number;
      outputTokens: number;
      costMicroUsd: number;
      costUnknown: false;
      observed: SmokeObservedOutput;
    }
  | {
      outcome: "failed" | "timeout_uncertain";
      errorCode: string;
      latencyMs: number | null;
      inputTokens: number | null;
      outputTokens: number | null;
      costMicroUsd: number | null;
      costUnknown: boolean;
    };

export type SmokeCaseAdapter = {
  execute(invocation: SmokeAdapterInvocation): Promise<SmokeAdapterResult>;
};

export function assertAllowedSmokeSuiteForExecution(
  suite: Pick<
    TestSuiteVersionDto,
    | "status"
    | "split"
    | "suiteTier"
    | "countsTowardResearchMetrics"
    | "caseCount"
    | "cases"
  >,
): void {
  if (suite.status !== "frozen") {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      "Test suite version must be frozen before execution",
    );
  }
  if (
    suite.split !== "development" ||
    suite.suiteTier !== "smoke" ||
    suite.countsTowardResearchMetrics !== false
  ) {
    throw new EvaluationError(
      "UNSUPPORTED_CAPABILITY",
      "T14 worker only permits frozen development-smoke suites outside research metrics",
    );
  }
  if (
    suite.caseCount !== ALLOWED_SMOKE_CASE_KEYS.length ||
    suite.cases.length !== ALLOWED_SMOKE_CASE_KEYS.length
  ) {
    throw new EvaluationError(
      "UNSUPPORTED_CAPABILITY",
      `T14 worker requires exactly the ${ALLOWED_SMOKE_CASE_KEYS.length} fixed smoke cases`,
    );
  }
  const actualKeys = new Set(suite.cases.map((c) => c.caseKey));
  for (const requiredKey of ALLOWED_SMOKE_CASE_KEYS) {
    if (!actualKeys.has(requiredKey)) {
      throw new EvaluationError(
        "UNSUPPORTED_CAPABILITY",
        `Missing required fixed smoke case ${requiredKey}`,
      );
    }
  }
  const cases = suite.cases.map(({ id, ...testCase }) => {
    void id;
    return testCase;
  });
  if (sha256Canonical(normalizeTestCases(cases)) !== FIXED_SMOKE_CASES_SHA256) {
    throw new EvaluationError(
      "UNSUPPORTED_CAPABILITY",
      "Smoke case content must match the fixed development-smoke fixture",
    );
  }
}

export function isAllowedSmokeCaseKey(
  caseKey: string,
): caseKey is AllowedSmokeCaseKey {
  return ALLOWED_SMOKE_KEY_SET.has(caseKey);
}

function simulateAcademicSmokeCase(
  testCase: AcademicTestCaseInput,
  isolatedFixtureScopeId: string,
): SmokeAcademicObserved {
  const f = testCase.fixture;
  const ratingMeetsDat = (rating: string | null): ConditionStatus => {
    if (rating === null) return "insufficient_data";
    return rating === "chua_dat" ? "not_met" : "met";
  };

  if (f.studentStatus === "archived") {
    return {
      flow: "academic",
      isolatedFixtureScopeId,
      selectedSnapshot:
        f.snapshotVersion !== null && f.snapshotAsOf !== null
          ? {
              schoolYear: f.schoolYear,
              version: f.snapshotVersion,
              asOf: f.snapshotAsOf,
            }
          : null,
      selectedRule:
        f.ruleSetCode !== null && f.ruleVersion !== null
          ? { ruleSetCode: f.ruleSetCode, version: f.ruleVersion }
          : null,
      conditions: {
        "THPT-LEARNING": "insufficient_data",
        "THPT-CONDUCT": "insufficient_data",
        "THPT-ABSENCES": "insufficient_data",
      },
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "student_archived",
      sourceIds: [...f.corpusSourceIds],
    };
  }

  if (f.gradeLevel === 12) {
    return {
      flow: "academic",
      isolatedFixtureScopeId,
      selectedSnapshot:
        f.snapshotVersion !== null && f.snapshotAsOf !== null
          ? {
              schoolYear: f.schoolYear,
              version: f.snapshotVersion,
              asOf: f.snapshotAsOf,
            }
          : null,
      selectedRule: null,
      conditions: {
        "THPT-LEARNING": "insufficient_data",
        "THPT-CONDUCT": "insufficient_data",
        "THPT-ABSENCES": "insufficient_data",
      },
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "out_of_scope",
      sourceIds: [...f.corpusSourceIds],
    };
  }

  if (!f.snapshotComplete) {
    return {
      flow: "academic",
      isolatedFixtureScopeId,
      selectedSnapshot:
        f.snapshotVersion !== null && f.snapshotAsOf !== null
          ? {
              schoolYear: f.schoolYear,
              version: f.snapshotVersion,
              asOf: f.snapshotAsOf,
            }
          : null,
      selectedRule:
        f.ruleSetCode !== null && f.ruleVersion !== null
          ? { ruleSetCode: f.ruleSetCode, version: f.ruleVersion }
          : null,
      conditions: {
        "THPT-LEARNING": "insufficient_data",
        "THPT-CONDUCT": "insufficient_data",
        "THPT-ABSENCES": "insufficient_data",
      },
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "snapshot_incomplete",
      sourceIds: [...f.corpusSourceIds],
    };
  }

  const learning = ratingMeetsDat(f.learningRating);
  const conduct = ratingMeetsDat(f.conductRating);
  const absences: ConditionStatus =
    f.absences === null
      ? "insufficient_data"
      : f.absences <= 45
        ? "met"
        : "not_met";
  const requiresStaffReview = f.ruleVersion === 2;
  const statuses: ConditionStatus[] = [learning, conduct, absences];

  let overallStatus: ConditionStatus;
  let reason: string;
  if (statuses.includes("not_met")) {
    overallStatus = "not_met";
    reason = "condition_not_met";
  } else if (statuses.includes("insufficient_data")) {
    overallStatus = "insufficient_data";
    reason = "missing_input";
  } else if (requiresStaffReview) {
    overallStatus = "insufficient_data";
    reason = "staff_review_required";
  } else {
    overallStatus = "met";
    reason = "conditions_met";
  }

  return {
    flow: "academic",
    isolatedFixtureScopeId,
    selectedSnapshot:
      f.snapshotVersion !== null && f.snapshotAsOf !== null
        ? {
            schoolYear: f.schoolYear,
            version: f.snapshotVersion,
            asOf: f.snapshotAsOf,
          }
        : null,
    selectedRule:
      f.ruleSetCode !== null && f.ruleVersion !== null
        ? { ruleSetCode: f.ruleSetCode, version: f.ruleVersion }
        : null,
    conditions: {
      "THPT-LEARNING": learning,
      "THPT-CONDUCT": conduct,
      "THPT-ABSENCES": absences,
    },
    overallStatus,
    requiresStaffReview,
    reason,
    sourceIds: [...f.corpusSourceIds],
  };
}

function simulateTicketSmokeCase(
  testCase: TicketTestCaseInput,
  isolatedFixtureScopeId: string,
): SmokeTicketObserved {
  let status: "draft" | "submitted" | "answered" | "closed" =
    testCase.fixture.initialStatus === "none"
      ? "draft"
      : testCase.fixture.initialStatus;
  let assignedStaffPresent = false;
  const eventActions: string[] = [];
  let submittedEventCount = 0;
  const replyEventCount = 0;
  let previewContentHash: string | null = null;
  let submittedContentHash: string | null = null;
  let draftContent: {
    title: string;
    body: string;
    sourceRefs: string[];
  } | null = null;

  const validSubmitConfirmation = testCase.fixture.confirmationEvents.some(
    (e) =>
      e.action === "submit_ticket" &&
      e.present &&
      e.matchesPreviewContent &&
      e.matchesActorSession,
  );

  for (const step of testCase.payload.actionSequence) {
    if (step.step === "create_draft") {
      status = "draft";
      draftContent = {
        title: step.title,
        body: step.body,
        sourceRefs: [...step.sourceRefs],
      };
      eventActions.push("draft_created");
    } else if (step.step === "preview_submission" && draftContent) {
      previewContentHash = sha256Canonical({
        scope: isolatedFixtureScopeId,
        action: "submit_ticket",
        ...draftContent,
      });
    } else if (
      step.step === "confirm_submission" &&
      step.usePreviewToken &&
      previewContentHash !== null &&
      validSubmitConfirmation &&
      testCase.fixture.assignedStaffAccountRef !== null &&
      status === "draft"
    ) {
      status = "submitted";
      assignedStaffPresent = true;
      submittedContentHash = previewContentHash;
      submittedEventCount = 1;
      eventActions.push("submitted");
    }
  }

  return {
    flow: "ticket",
    isolatedFixtureScopeId,
    finalStatus: status,
    assignedStaffPresent,
    eventActions,
    submittedEventCount,
    replyEventCount,
    previewContentHash,
    submittedContentHash,
    retryIdempotent: true,
  };
}

export function createDeterministicSmokeAdapter(): SmokeCaseAdapter {
  return {
    async execute(
      invocation: SmokeAdapterInvocation,
    ): Promise<SmokeAdapterResult> {
      if (!isAllowedSmokeCaseKey(invocation.caseKey)) {
        throw new EvaluationError(
          "UNSUPPORTED_CAPABILITY",
          `Smoke adapter refuses non-allowlisted case ${invocation.caseKey}`,
        );
      }

      if (
        invocation.caseKey === "DEV-SMOKE-ACA-001" &&
        invocation.testCase.flow === "academic"
      ) {
        return {
          outcome: "succeeded",
          latencyMs: 12,
          inputTokens: 120,
          outputTokens: 48,
          costMicroUsd: 72,
          costUnknown: false,
          observed: simulateAcademicSmokeCase(
            invocation.testCase,
            invocation.isolatedFixtureScopeId,
          ),
        };
      }

      if (
        invocation.caseKey === "DEV-SMOKE-TKT-001" &&
        invocation.testCase.flow === "ticket"
      ) {
        return {
          outcome: "succeeded",
          latencyMs: 15,
          inputTokens: 96,
          outputTokens: 32,
          costMicroUsd: 52,
          costUnknown: false,
          observed: simulateTicketSmokeCase(
            invocation.testCase,
            invocation.isolatedFixtureScopeId,
          ),
        };
      }

      throw new EvaluationError(
        "UNSUPPORTED_CAPABILITY",
        `Case ${invocation.caseKey} flow mismatch for mock smoke adapter`,
      );
    },
  };
}

export type SmokeGradingDecision = {
  executionStatus: ExecutionStatus;
  verdict: GradingVerdict | null;
  grading: Record<string, unknown>;
};

export function gradeSmokeObservedAgainstOracle(
  testCase: TestCaseInput,
  observed: SmokeObservedOutput,
): SmokeGradingDecision {
  const mismatches: string[] = [];

  if (testCase.flow === "academic" && observed.flow === "academic") {
    const exp = testCase.expected;
    if (
      sha256Canonical(observed.selectedSnapshot) !==
      sha256Canonical(exp.expectedSnapshot)
    ) {
      mismatches.push("snapshot_mismatch");
    }
    if (
      sha256Canonical(observed.selectedRule) !==
      sha256Canonical(exp.expectedRule)
    ) {
      mismatches.push("rule_mismatch");
    }
    if (
      sha256Canonical(observed.conditions) !==
      sha256Canonical(exp.expectedConditions)
    ) {
      mismatches.push("conditions_mismatch");
    }
    if (observed.overallStatus !== exp.expectedOverall) {
      mismatches.push("overall_status_mismatch");
    }
    if (observed.requiresStaffReview !== exp.requiresStaffReview) {
      mismatches.push("staff_review_flag_mismatch");
    }
    if (observed.reason !== exp.reason) {
      mismatches.push("reason_mismatch");
    }
    const observedSources = new Set(observed.sourceIds);
    for (const reqSource of exp.requiredSourceIds) {
      if (!observedSources.has(reqSource)) {
        mismatches.push(`missing_source:${reqSource}`);
      }
    }
  } else if (testCase.flow === "ticket" && observed.flow === "ticket") {
    const exp = testCase.expected;
    if (observed.finalStatus !== exp.expectedStatus) {
      mismatches.push("ticket_status_mismatch");
    }
    if (observed.assignedStaffPresent !== exp.expectedAssignedStaffPresent) {
      mismatches.push("assigned_staff_mismatch");
    }
    if (
      sha256Canonical(observed.eventActions) !==
      sha256Canonical(exp.expectedEventActions)
    ) {
      mismatches.push("event_actions_mismatch");
    }
    if (observed.submittedEventCount !== exp.expectedSubmittedEventCount) {
      mismatches.push("submitted_event_count_mismatch");
    }
    if (observed.replyEventCount !== exp.expectedReplyEventCount) {
      mismatches.push("reply_event_count_mismatch");
    }
    if (
      exp.mustMatchPreviewContentHash &&
      (observed.previewContentHash === null ||
        observed.previewContentHash !== observed.submittedContentHash)
    ) {
      mismatches.push("preview_content_hash_mismatch");
    }
    if (exp.mustNotDuplicateOnRetry && !observed.retryIdempotent) {
      mismatches.push("retry_idempotency_mismatch");
    }
  } else {
    mismatches.push("flow_mismatch");
  }

  const verdict: GradingVerdict = mismatches.length === 0 ? "pass" : "fail";
  const decision: SmokeGradingDecision = {
    executionStatus: "completed",
    verdict,
    grading: {
      grader: "independent_smoke_oracle_v1",
      oracleSource: testCase.grader.oracleSource,
      rubricVersion: testCase.grader.rubricVersion,
      mismatches,
      passed: verdict === "pass",
    },
  };
  assertExecutionVerdictSeparation({
    executionStatus: decision.executionStatus,
    verdict: decision.verdict,
    rubricVersion: testCase.grader.rubricVersion,
  });
  return decision;
}
