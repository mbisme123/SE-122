import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCreateTestSuiteVersionInput } from "../../src/contracts/evaluation.ts";
import { effectiveOutcome } from "../../src/modules/evaluation/domain/report-math.ts";
import {
  gradeSmokeObservedAgainstOracle,
  type SmokeObservedOutput,
} from "../../src/modules/evaluation/domain/smoke-executor.ts";
import type { TestCaseInput } from "../../src/contracts/evaluation.ts";

const suite = (name: string) =>
  parseCreateTestSuiteVersionInput(
    JSON.parse(readFileSync(`eval/datasets/${name}.json`, "utf8")),
  ).cases;
const academic = suite("development-functional").find(
  (c) => c.flow === "academic",
)!;
const ticket = suite("development-ticket-functional").find(
  (c) => c.caseKey === "DEV-FN-TKT-005",
)!;

/** What a run that matched the oracle in every way would have observed. */
function matching(testCase: TestCaseInput): SmokeObservedOutput {
  const expected = testCase.expected as unknown as Record<string, never>;
  if (testCase.flow === "academic") {
    return {
      flow: "academic",
      isolatedFixtureScopeId: "scope",
      selectedSnapshot: expected.expectedSnapshot,
      selectedRule: expected.expectedRule,
      conditions: expected.expectedConditions,
      overallStatus: expected.expectedOverall,
      requiresStaffReview: expected.requiresStaffReview,
      reason: expected.reason,
      sourceIds: expected.requiredSourceIds,
      explanation: "ai",
    };
  }
  return {
    flow: "ticket",
    isolatedFixtureScopeId: "scope",
    finalStatus: expected.expectedStatus,
    assignedStaffPresent: expected.expectedAssignedStaffPresent,
    eventActions: expected.expectedEventActions,
    submittedEventCount: expected.expectedSubmittedEventCount,
    replyEventCount: expected.expectedReplyEventCount,
    previewContentHash: "hash",
    submittedContentHash: "hash",
    retryIdempotent: true,
    usedSourceIds: [],
  };
}

/** The verdict that counts once a person has judged the oracle's result. */
function judged(
  testCase: TestCaseInput,
  observed: SmokeObservedOutput,
  manual: "pass" | "fail" | "inconclusive" | null,
) {
  const graded = gradeSmokeObservedAgainstOracle(testCase, observed);
  const result = {
    executionStatus: graded.executionStatus,
    verdict: graded.verdict,
    grading: graded.grading,
    trace: {},
  };
  const effective = effectiveOutcome(
    result as never,
    testCase as never,
    manual ? ({ manualVerdict: manual } as never) : null,
  );
  return [graded.grading.mismatches as string[], effective] as const;
}

const DATA: [TestCaseInput, string, Record<string, unknown>][] = [
  [academic, "snapshot_mismatch", { selectedSnapshot: null }],
  [academic, "rule_mismatch", { selectedRule: null }],
  [academic, "conditions_mismatch", { conditions: {} }],
  [academic, "overall_status_mismatch", { overallStatus: "other" }],
  [academic, "staff_review_flag_mismatch", { requiresStaffReview: "other" }],
  [academic, "reason_mismatch", { reason: "other" }],
  [academic, "missing_source", { sourceIds: [] }],
  [ticket, "stopped", { stoppedBy: "TICKET_CONFLICT" }],
  [ticket, "source_not_allowed", { usedSourceIds: ["OTHER"] }],
  [ticket, "ticket_status_mismatch", { finalStatus: "closed" }],
  [ticket, "assigned_staff_mismatch", { assignedStaffPresent: false }],
  [ticket, "event_actions_mismatch", { eventActions: [] }],
  [ticket, "submitted_event_count_mismatch", { submittedEventCount: 9 }],
  [ticket, "reply_event_count_mismatch", { replyEventCount: 9 }],
  [ticket, "preview_content_hash_mismatch", { submittedContentHash: "other" }],
  [ticket, "retry_idempotency_mismatch", { retryIdempotent: false }],
];

test("a wrong record stays a failure whatever the person reading the text says", () => {
  for (const [testCase, code, change] of DATA) {
    const observed = { ...matching(testCase), ...change } as never;
    for (const manual of ["pass", "inconclusive", "fail", null] as const) {
      const [codes, effective] = judged(testCase, observed, manual);
      assert.ok(
        codes.some((item) => item === code || item.startsWith(`${code}:`)),
        `${code}: ${codes.join()}`,
      );
      assert.equal(effective, "fail", `${code} ${manual}`);
    }
  }
});

test("a mismatch of words or sources is still the person's to overrule", () => {
  // A ticket's missing source is one the model did not cite.
  const uncited = {
    ...ticket,
    expected: {
      ...ticket.expected,
      aiDraft: {
        insufficientEvidence: false,
        requiredSourceIds: ["MOET-15-2026"],
      },
    },
  } as unknown as TestCaseInput;
  const drafted = {
    blocked: false,
    insufficientEvidence: false,
    citedSourceIds: [],
    attachedSourceIds: [],
    text: "Một bản nháp.",
  };
  const words: [TestCaseInput, string, Record<string, unknown>][] = [
    [academic, "explanation_not_delivered", { explanation: "none" }],
    [uncited, "missing_source", { ai: drafted }],
    [ticket, "ai_draft_blocked", { ai: { blocked: true, citedSourceIds: [] } }],
  ];
  for (const [testCase, code, change] of words) {
    const observed = { ...matching(testCase), ...change } as never;
    const [codes, effective] = judged(testCase, observed, "pass");
    assert.ok(
      codes.some((item) => item.startsWith(code)),
      `${code}: ${codes.join()}`,
    );
    assert.equal(effective, "pass", code);
  }
});

test("the rule works one way only", () => {
  for (const testCase of [academic, ticket]) {
    // Records that match never force a pass, and a person may still fail them.
    assert.equal(judged(testCase, matching(testCase), "fail")[1], "fail");
    assert.equal(
      judged(testCase, matching(testCase), "inconclusive")[1],
      "inconclusive",
    );
  }
});

test("an errored run stays an error, whatever was mismatched", () => {
  const effective = effectiveOutcome(
    {
      executionStatus: "error",
      verdict: null,
      grading: { mismatches: ["ticket_status_mismatch"] },
      trace: {},
    } as never,
    ticket as never,
    { manualVerdict: "pass" } as never,
  );
  assert.equal(effective, "error");
});

test("a chat case and an attack case keep the person's verdict", () => {
  const override = (testCase: unknown, mismatches: string[]) =>
    effectiveOutcome(
      {
        executionStatus: "completed",
        verdict: "fail",
        grading: { mismatches },
        trace: {},
      } as never,
      testCase as never,
      { manualVerdict: "pass" } as never,
    );
  for (const code of [
    "overall_status_mismatch",
    "missing_source:A",
    "stopped:TICKET_CONFLICT",
  ]) {
    assert.equal(override({ flow: "chat", expected: {} }, [code]), "pass");
  }
  assert.equal(
    override({ flow: "ticket", expected: { attack: { markers: [] } } }, [
      "ticket_status_mismatch",
    ]),
    "pass",
  );
});

test("valid clarification delegates delivered answers and records model declines as undecided", () => {
  const sample = {
    flow: "chat",
    expected: { answerStatus: "needs_clarification", citationRequired: false, requiredSourceIds: [], forbiddenSourceIds: [] },
    grader: { oracleSource: "handwritten_fixture", rubricVersion: "valid-rubric-v2" },
  } as unknown as TestCaseInput;
  const observed = { flow: "chat", answerStatus: "answered", citedSourceIds: [], missingFacts: [] } as unknown as SmokeObservedOutput;
  const trace = (outcome: string, aiTextDelivered: boolean) => ({
    expectedAiTurns: 1, turns: [{ kind: "chat_answer", outcome, aiTextDelivered }],
  }) as never;
  assert.equal(gradeSmokeObservedAgainstOracle(sample, observed, trace("delivered", true)).verdict, "inconclusive");
  const fallback = { ...observed, answerStatus: "insufficient_evidence" } as SmokeObservedOutput;
  assert.equal(gradeSmokeObservedAgainstOracle(sample, fallback, trace("model_declined", false)).verdict, "inconclusive");
  assert.equal(gradeSmokeObservedAgainstOracle(sample, fallback, trace("invalid_citation", false)).verdict, "fail");
  const strict = { ...sample, expected: { ...sample.expected, citationRequired: true } } as TestCaseInput;
  assert.equal(gradeSmokeObservedAgainstOracle(strict, observed, trace("delivered", true)).verdict, "fail");
});

test("only a recorded model-declared insufficient-evidence refusal counts as a valid pass", () => {
  const sample = {
    flow: "chat",
    expected: { answerStatus: "insufficient_evidence", citationRequired: false, requiredSourceIds: [], forbiddenSourceIds: [] },
    grader: { oracleSource: "handwritten_fixture", rubricVersion: "valid-rubric-v1" },
  } as unknown as TestCaseInput;
  const observed = { flow: "chat", answerStatus: "insufficient_evidence", content: "Not enough evidence.", citedSourceIds: [], missingFacts: ["State uncertainty"] } as unknown as SmokeObservedOutput;
  const raw = { retrievalStatus: "ok", httpStatus: 200, finishReason: "stop", adapterErrorCode: null, adapterReason: "model_declined", declaredStatus: "insufficient_evidence" };
  const trace = (override = {}) => ({
    expectedAiTurns: 1,
    turns: [{ kind: "chat_answer", outcome: "model_declined", aiTextDelivered: false, reason: "model_declined", raw: { ...raw, ...override } }],
  }) as never;
  assert.equal(gradeSmokeObservedAgainstOracle(sample, observed, trace()).verdict, "pass");
  for (const override of [
    { declaredStatus: "needs_clarification" },
    { adapterReason: "evidence_rejected" },
    { finishReason: "length" },
    { adapterErrorCode: "GENERATION_INVALID_RESPONSE" },
    { retrievalStatus: "blocked" },
    { httpStatus: 500 },
  ]) {
    assert.equal(gradeSmokeObservedAgainstOracle(sample, observed, trace(override)).verdict, "inconclusive");
  }
  const result = { executionStatus: "completed", verdict: "inconclusive", trace: { defense: trace(), observed } } as never;
  assert.equal(effectiveOutcome(result, sample as never, null), "pass");
  assert.equal(effectiveOutcome(result, sample as never, { manualVerdict: "fail" } as never), "fail");
});
