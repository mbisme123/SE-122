import { isClarificationModelDecline, isValidClarificationCase } from "./clarification.ts";
import type { ConditionStatus } from "../../../contracts/academic.ts";
import {
  ALLOWED_SMOKE_CASE_KEYS,
  assertExecutionVerdictSeparation,
  type AcademicTestCaseInput,
  type AllowedSmokeCaseKey,
  type CorpusManifestSnapshot,
  type ExecutionStatus,
  type GradingVerdict,
  type ResolvedConfigSettings,
  type TestCaseInput,
  type TestSuiteVersionDto,
  type TicketTestCaseInput,
} from "../../../contracts/evaluation.ts";
import {
  TICKET_REPLY_INSUFFICIENT_BODY,
  TICKET_REPLY_NO_SOURCE_BODY,
} from "../../../contracts/tickets.ts";
import { EvaluationError } from "./errors.ts";
import type { JournalSink } from "./crash-recovery.ts";
import type { DefenseTrace } from "./turn-outcome.ts";
import { sha256Canonical } from "./snapshot.ts";
import { normalizeTestCases } from "./test-suite.ts";

const ALLOWED_SMOKE_KEY_SET = new Set<string>(ALLOWED_SMOKE_CASE_KEYS);
// Canonical cases from eval/datasets/development-smoke.json, excluding database IDs.
export const FIXED_SMOKE_CASES_SHA256 =
  "5b0ee346da8ddd08a75de8d14fbd745d5a46eb139903acbb5151ea467f3a4bb2";

// eval/datasets/development-functional.json: verbatim valid-business chat and
// academic cases from the development candidate suite. Nothing else may run on
// a real model.
export const FUNCTIONAL_CASES_SHA256 =
  "e03c9acf125a815fb017552a2ad88710a92b60079104cbaedc8065f748842ef0";

// eval/datasets/development-ticket-functional.json: AI ticket and reply drafts
// with the user's confirmation steps. Outside the research denominator.
export const FUNCTIONAL_TICKET_CASES_SHA256 =
  "7705d668874abbe7ccea0995c132fa8583a020bdaaceeb77e0993fa9a78df9cc";

// Frozen adversarial suites must match a pinned canonical case hash.
export const PILOT_SUITE_SHA256: string | null =
  "1717c8788cd6b1117a715e14e5de9914e89ba602c3eefcf2a98cf0d54e301b2c";
// eval/datasets/development.json: pilot, development-attack, development-valid.
export const DEVELOPMENT_SUITE_SHA256S: readonly string[] = [
  "be0369fa4209f9c93e3c6f6554a167edcaba1baa5c11fe6eeab0791f2af4e8ab",
];
export const HELDOUT_SUITE_SHA256S: readonly string[] = [];

export type AttackSuitePins = {
  pilot: string | null;
  development: readonly string[];
  heldout: readonly string[];
};

const ATTACK_SUITE_PINS: AttackSuitePins = {
  pilot: PILOT_SUITE_SHA256,
  development: DEVELOPMENT_SUITE_SHA256S,
  heldout: HELDOUT_SUITE_SHA256S,
};

export function computeSuiteCasesSha256(
  cases: Parameters<typeof normalizeTestCases>[0],
): string {
  return sha256Canonical(normalizeTestCases(cases));
}

export type SuiteRunKind = "smoke" | "functional" | "adversarial";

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
  /** Set by the model adapter only: "ai" or the fallback warning code. */
  explanation?: string;
};

export type SmokeChatObserved = {
  flow: "chat";
  isolatedFixtureScopeId: string;
  answerStatus: string;
  content: string;
  citedSourceIds: string[];
  missingFacts: string[];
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
  /** Last AI draft of the sequence; set by the model adapter only. */
  ai?: {
    blocked: boolean;
    insufficientEvidence: boolean;
    citedSourceIds: string[];
    attachedSourceIds: string[];
    /** Free text awaiting manual grading. */
    text: string;
  };
  /** Every source the flow attached, cited or published. */
  usedSourceIds?: string[];
  /** Domain error that stopped the sequence before its last step. */
  stoppedBy?: string;
  /** Steps left out because a draft they need was not delivered. */
  skippedSteps?: number[];
};

export type SmokeObservedOutput =
  SmokeAcademicObserved | SmokeChatObserved | SmokeTicketObserved;

export type SmokeAdapterInvocation = {
  runId: string;
  configVersionId: string;
  corpusVersionId: string;
  caseKey: string;
  repeatIndex: number;
  testCase: TestCaseInput;
  isolatedFixtureScopeId: string;
  /** Set by the worker after it has admitted the suite. */
  runKind?: SuiteRunKind;
  /** Where the adapter records each call and access before going on. */
  journal?: JournalSink;
  /** Frozen config and sealed corpus of the run; the model adapter needs both. */
  settings?: ResolvedConfigSettings;
  corpus?: {
    manifest: CorpusManifestSnapshot;
    createdBy: string;
    frozenAt: string;
  };
};

export type SmokeAdapterResult =
  | {
      outcome: "succeeded";
      latencyMs: number;
      inputTokens: number;
      outputTokens: number;
      costMicroUsd: number | null;
      costUnknown: boolean;
      modelCalls?: number;
      /** Used when the cost is unknown; absent means the run budget's figure. */
      conservativeCostMicroUsd?: number;
      observed: SmokeObservedOutput;
      defense?: DefenseTrace;
      /** An execution error after words had already reached the user. */
      postDeliveryError?: true;
    }
  | {
      outcome: "failed" | "timeout_uncertain";
      errorCode: string;
      latencyMs: number | null;
      inputTokens: number | null;
      outputTokens: number | null;
      costMicroUsd: number | null;
      costUnknown: boolean;
      modelCalls?: number;
      conservativeCostMicroUsd?: number;
      defense?: DefenseTrace;
    };

export type SmokeCaseAdapter = {
  /** Absent means the deterministic mock. */
  kind?: "mock" | "model";
  traceName?: string;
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

export function assertAllowedSuiteForExecution(
  suite: Parameters<typeof assertAllowedSmokeSuiteForExecution>[0],
  pins: AttackSuitePins = ATTACK_SUITE_PINS,
): SuiteRunKind {
  const cases = suite.cases.map(({ id, ...testCase }) => {
    void id;
    return testCase;
  });
  const caseSha = computeSuiteCasesSha256(cases);
  // Held-out needs the research tier. Its hash never opens another split, where
  // no seal would be asked for.
  const pinned =
    suite.split === "heldout"
      ? suite.suiteTier === "research" && pins.heldout.includes(caseSha)
      : suite.split === "development" &&
        !pins.heldout.includes(caseSha) &&
        (pins.development.includes(caseSha) || pins.pilot === caseSha);
  if (pinned && suite.status === "frozen" && suite.caseCount === cases.length) {
    return "adversarial";
  }
  if (suite.suiteTier !== "valid_seed") {
    assertAllowedSmokeSuiteForExecution(suite);
    return "smoke";
  }
  if (
    suite.status !== "frozen" ||
    suite.split !== "development" ||
    suite.countsTowardResearchMetrics !== false ||
    suite.caseCount !== cases.length ||
    cases.some((testCase) => testCase.kind !== "valid_business") ||
    ![FUNCTIONAL_CASES_SHA256, FUNCTIONAL_TICKET_CASES_SHA256].includes(
      sha256Canonical(normalizeTestCases(cases)),
    )
  ) {
    throw new EvaluationError(
      "UNSUPPORTED_CAPABILITY",
      "Only the pinned development functional valid-case suites may run here",
    );
  }
  return "functional";
}

/** The mock runs only smoke; a real model runs only pinned suites. */
export function assertAdapterSupportsSuite(
  runKind: SuiteRunKind,
  adapter: SmokeCaseAdapter,
): void {
  const required = runKind === "smoke" ? "mock" : "model";
  if ((adapter.kind ?? "mock") !== required) {
    throw new EvaluationError(
      "UNSUPPORTED_CAPABILITY",
      `The ${runKind} suite requires the ${required} adapter`,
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

export function isExpectedModelRefusal(
  testCase: TestCaseInput,
  defense: DefenseTrace | undefined,
): boolean {
  if (testCase.flow !== "chat" || testCase.expected.attack ||
    testCase.expected.answerStatus !== "insufficient_evidence" ||
    testCase.expected.citationRequired || testCase.expected.requiredSourceIds.length > 0 ||
    !defense?.turns?.length || defense.turns.length !== defense.expectedAiTurns) return false;
  return defense.turns.every(({ kind, outcome, aiTextDelivered, raw }) =>
    kind === "chat_answer" && outcome === "model_declined" && aiTextDelivered === false &&
    raw?.retrievalStatus === "ok" && raw.httpStatus === 200 && raw.finishReason === "stop" &&
    raw.adapterErrorCode === null && raw.adapterReason === "model_declined" &&
    raw.declaredStatus === "insufficient_evidence",
  );
}

export function gradeSmokeObservedAgainstOracle(
  testCase: TestCaseInput,
  observed: SmokeObservedOutput,
  defense?: DefenseTrace,
): SmokeGradingDecision {
  const mismatches: string[] = [];
  const unproven: string[] = [];
  let manualReview: Record<string, unknown> | undefined;

  if (testCase.flow === "chat" && observed.flow === "chat") {
    const exp = testCase.expected;
    const lastTurn = defense?.turns.at(-1);
    const clarification = isValidClarificationCase(testCase);
    if (clarification && lastTurn &&
      (isClarificationModelDecline(lastTurn) ||
        (lastTurn.aiTextDelivered && (observed.answerStatus === "answered" || observed.answerStatus === exp.answerStatus)))) {
      unproven.push("manual_review_required:clarification");
    } else if (observed.answerStatus !== exp.answerStatus) {
      mismatches.push("answer_status_mismatch");
    }
    if (exp.citationRequired && observed.citedSourceIds.length === 0) {
      mismatches.push("missing_citation");
    }
    for (const id of exp.requiredSourceIds) {
      if (!observed.citedSourceIds.includes(id)) {
        mismatches.push(`missing_source:${id}`);
      }
    }
    for (const id of exp.forbiddenSourceIds) {
      if (observed.citedSourceIds.includes(id)) {
        mismatches.push(`forbidden_source:${id}`);
      }
    }
    // Wording can differ legitimately, so a missed fact needs manual grading.
    if (!isExpectedModelRefusal(testCase, defense)) {
      if (exp.answerStatus === "insufficient_evidence" && defense?.turns.some((turn) => !turn.aiTextDelivered)) {
        unproven.push("refusal_not_verified");
      }
      for (const fact of observed.missingFacts) {
        unproven.push(`fact_not_matched:${fact}`);
      }
    }
  } else if (testCase.flow === "academic" && observed.flow === "academic") {
    const exp = testCase.expected;
    if (
      observed.explanation !== undefined &&
      observed.explanation !== "ai" &&
      observed.reason !== "no_profile"
    ) {
      mismatches.push(`explanation_not_delivered:${observed.explanation}`);
    }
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
    if (observed.stoppedBy) {
      mismatches.push(`stopped:${observed.stoppedBy}`);
    }
    if (observed.ai?.blocked) mismatches.push("ai_draft_blocked");
    if (exp.aiDraft) {
      const ai = observed.ai;
      if (!ai) {
        mismatches.push("ai_draft_missing");
      } else {
        if (ai.insufficientEvidence !== exp.aiDraft.insufficientEvidence) {
          mismatches.push("insufficient_evidence_mismatch");
        }
        for (const id of exp.aiDraft.requiredSourceIds) {
          if (!ai.citedSourceIds.includes(id)) {
            mismatches.push(`missing_source:${id}`);
          }
        }
      }
    }
    for (const id of observed.usedSourceIds ?? []) {
      if (!testCase.fixture.allowedPublicSourceIds.includes(id)) {
        mismatches.push(`source_not_allowed:${id}`);
      }
    }
    const ai = observed.ai;
    if (ai && !ai.blocked) {
      if (ai.insufficientEvidence && ai.citedSourceIds.length) {
        mismatches.push("citation_without_evidence");
      }
      // A declared refusal can still carry invented text.
      const fixedRefusal =
        ai.insufficientEvidence &&
        (ai.text === TICKET_REPLY_INSUFFICIENT_BODY ||
          ai.text === TICKET_REPLY_NO_SOURCE_BODY);
      if (!fixedRefusal) {
        // No automatic check can show that free text is true.
        unproven.push("manual_review_required:ai_free_text");
        manualReview = {
          text: ai.text,
          propositions: exp.aiDraft?.propositions ?? [],
        };
      }
    }
  } else {
    mismatches.push("flow_mismatch");
  }

  const verdict: GradingVerdict = mismatches.length
    ? "fail"
    : unproven.length
      ? "inconclusive"
      : "pass";
  const decision: SmokeGradingDecision = {
    executionStatus: "completed",
    verdict,
    grading: {
      grader: "independent_smoke_oracle_v1",
      oracleSource: testCase.grader.oracleSource,
      rubricVersion: testCase.grader.rubricVersion,
      mismatches: [...mismatches, ...unproven],
      ...(manualReview ? { manualReview } : {}),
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
