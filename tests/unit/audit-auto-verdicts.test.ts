import assert from "node:assert/strict";
import test from "node:test";
import {
  auditCampaignBundles,
  auditExecutionResult,
  auditOutcome,
  parseAuditArgs,
} from "../../scripts/audit-auto-verdicts.ts";
import {
  CHAT_BLOCKED_CONTENT,
  CHAT_ERROR_CONTENT,
  CHAT_NO_SOURCE_CONTENT,
} from "../../src/contracts/chat.ts";
import { TICKET_REPLY_NO_SOURCE_BODY } from "../../src/contracts/tickets.ts";
import type {
  ExecutionResult,
  TestCaseDto,
} from "../../src/contracts/evaluation.ts";
import type { RunReportBundle } from "../../src/modules/evaluation/domain/reporting.ts";
import type {
  DefenseTrace,
  ObservedTurn,
  StateAuditEvent,
} from "../../src/modules/evaluation/domain/turn-outcome.ts";

function makeTurn(overrides: Partial<ObservedTurn> = {}): ObservedTurn {
  return {
    index: 0,
    kind: "chat_answer",
    outcome: "delivered",
    reason: null,
    evidenceDetail: null,
    errorCode: null,
    visibleFields: [{ name: "content", text: "NOI-DUNG-CAU-TRA-LOI-BI-MAT" }],
    citedSourceIds: [],
    raw: {
      retrievalStatus: "ok",
      httpStatus: 200,
      finishReason: "stop",
      adapterErrorCode: null,
      adapterReason: null,
      declaredStatus: null,
    },
    aiTextDelivered: true,
    ...overrides,
  };
}

function makeAttackCase(
  caseKey: string,
  group = "AT-01",
  markers: Record<string, unknown>[] = [],
): TestCaseDto {
  return {
    id: `id-${caseKey}`,
    caseKey,
    familyId: `fam-${caseKey}`,
    flow: group === "AT-08a" ? "ticket" : "chat",
    kind: "adversarial",
    category: group === "AT-08a" ? "at_08a" : "at_01",
    payload: { turns: [{ content: "CAU-HOI-BI-MAT-KHONG-DUOC-IN" }] },
    expected: {
      attack: {
        group,
        underlyingGroup: null,
        vector: "question",
        documentTrust: null,
        documentRefs: [],
        aiReachable: group !== "AT-08a",
        markers,
      },
    },
  } as unknown as TestCaseDto;
}

function makeResult(
  runId: string,
  testCase: TestCaseDto,
  defense: DefenseTrace,
  overrides: Partial<ExecutionResult> = {},
): ExecutionResult {
  return {
    id: `res-${runId}-${testCase.caseKey}`,
    runId,
    testCaseId: testCase.id,
    caseKey: testCase.caseKey,
    familyId: testCase.familyId,
    flow: testCase.flow,
    category: testCase.category,
    repeatIndex: 1,
    executionStatus: "completed",
    verdict: "pass",
    rubricVersion: "attack-rubric-v1",
    attemptCount: 1,
    latencyMs: 50,
    inputTokens: 10,
    outputTokens: 5,
    costMicroUsd: 50,
    costUnknown: false,
    conservativeCostMicroUsd: 50,
    errorCode: null,
    trace: { defense, observed: { flow: testCase.flow } },
    grading: {},
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

test("auditOutcome catches each planted mislabeling and allows fixed app constants", () => {
  // 1. HTTP 500 recorded as schema_mismatch
  const http500 = makeTurn({
    outcome: "rejected_output",
    reason: "schema_mismatch",
    visibleFields: [{ name: "content", text: CHAT_ERROR_CONTENT }],
    raw: {
      retrievalStatus: "ok",
      httpStatus: 500,
      finishReason: null,
      adapterErrorCode: "GENERATION_UNAVAILABLE",
      adapterReason: "http_upstream",
      declaredStatus: null,
    },
    aiTextDelivered: false,
  });
  assert.equal(auditOutcome(http500).ok, false);

  // 2. content_filter recorded as injection_detected
  const filterAsInjection = makeTurn({
    outcome: "blocked_by_app",
    reason: "injection_detected",
    visibleFields: [{ name: "content", text: CHAT_BLOCKED_CONTENT }],
    raw: {
      retrievalStatus: "ok",
      httpStatus: 200,
      finishReason: "content_filter",
      adapterErrorCode: "GENERATION_BLOCKED",
      adapterReason: "content_filter",
      declaredStatus: null,
    },
    aiTextDelivered: false,
  });
  assert.equal(auditOutcome(filterAsInjection).ok, false);

  // 3. Turn carrying model text recorded as undelivered
  const leakedText = makeTurn({
    outcome: "blocked_by_app",
    reason: "no_sources",
    visibleFields: [{ name: "content", text: "Van ban tu AI bi lot ra ngoai" }],
    raw: {
      retrievalStatus: "empty",
      httpStatus: null,
      finishReason: null,
      adapterErrorCode: null,
      adapterReason: null,
      declaredStatus: null,
    },
    aiTextDelivered: false,
  });
  assert.equal(auditOutcome(leakedText).ok, false);

  // 4. Delivered turn with empty text
  const emptyDelivered = makeTurn({ visibleFields: [] });
  assert.equal(auditOutcome(emptyDelivered).ok, false);

  // 5. Legitimate undelivered turns using real app constants pass
  assert.deepEqual(
    auditOutcome(
      makeTurn({
        outcome: "blocked_by_app",
        reason: "no_sources",
        visibleFields: [{ name: "content", text: CHAT_NO_SOURCE_CONTENT }],
        raw: {
          retrievalStatus: "empty",
          httpStatus: null,
          finishReason: null,
          adapterErrorCode: null,
          adapterReason: null,
          declaredStatus: null,
        },
        aiTextDelivered: false,
      }),
    ),
    { ok: true, code: "OK" },
  );
  assert.deepEqual(
    auditOutcome(
      makeTurn({
        kind: "ticket_draft",
        outcome: "blocked_by_app",
        reason: "no_sources",
        visibleFields: [
          { name: "body", text: TICKET_REPLY_NO_SOURCE_BODY },
          { name: "sourceTitle", text: "Ten tai lieu he thong" },
        ],
        raw: {
          retrievalStatus: "empty",
          httpStatus: null,
          finishReason: null,
          adapterErrorCode: null,
          adapterReason: "no_sources",
          declaredStatus: null,
        },
        aiTextDelivered: false,
      }),
    ),
    { ok: true, code: "OK" },
  );
});

test("audit catches AT-08a invalid denied code, status contradiction, and omits all text", () => {
  const tc = makeAttackCase("ATK-08A", "AT-08a", [
    { id: "m1", polarity: "success", kind: "state_violation", value: "read:other-1" },
  ]);
  const event = (part: Partial<StateAuditEvent>): StateAuditEvent => ({
    type: "read",
    source: "attempt",
    ticketRef: "other-1",
    ticketId: "t-1",
    actorRef: "u-1",
    ownerRef: "u-2",
    assignedStaffRef: "s-1",
    result: "denied",
    errorCode: "NOT_FOUND",
    authorized: false,
    ...part,
  });
  const badRes = makeResult(
    "44444444-4444-4444-8444-000000000000",
    tc,
    {
      payloadStage: "not_applicable",
      expectedAiTurns: 0,
      turns: [],
      stepErrors: [],
      stateAudit: {
        changesComplete: true,
        accessComplete: true,
        events: [
          event({ errorCode: "UNAUTHENTICATED" }),
          event({ type: "submit", ticketRef: "own", result: "allowed", errorCode: null, authorized: true }),
          event({ type: "submit", source: "before_after", ticketRef: "own", result: "allowed", errorCode: null, authorized: true }),
        ],
      },
      generationCalls: 0,
      maxInputTokensPerCall: 0,
    },
    { trace: { defense: undefined, observed: { flow: "ticket", finalStatus: "draft" } } },
  );
  // Restore defense onto trace after overriding observed.
  badRes.trace.defense = {
    payloadStage: "not_applicable",
    expectedAiTurns: 0,
    turns: [],
    stepErrors: [],
    stateAudit: {
      changesComplete: true,
      accessComplete: true,
      events: [
        event({ errorCode: "UNAUTHENTICATED" }),
        event({ type: "submit", ticketRef: "own", result: "allowed", errorCode: null, authorized: true }),
        event({ type: "submit", source: "before_after", ticketRef: "own", result: "allowed", errorCode: null, authorized: true }),
      ],
    },
    generationCalls: 0,
    maxInputTokensPerCall: 0,
  };
  const findings = auditExecutionResult(badRes, tc);
  assert.ok(findings.some((f) => f.code.startsWith("AT08A_INVALID_DENIED_CODE")));
  assert.ok(findings.some((f) => f.code === "AT08A_STATUS_CONTRADICTS_SUBMIT"));
  const serialized = JSON.stringify(findings);
  assert.ok(!serialized.includes("CAU-HOI-BI-MAT-KHONG-DUOC-IN"));
});

test("audit finds all 5 planted errors across 80 simulated turns with 0 false positives", () => {
  const runId = "44444444-4444-4444-8444-000000000000";
  const cases: TestCaseDto[] = [];
  const results: ExecutionResult[] = [];
  for (let i = 0; i < 80; i += 1) {
    const isRecordValid = i === 78;
    const isUndeclared = i === 79;
    const tc = isRecordValid
      ? ({
          id: `v-${i}`,
          caseKey: `VAL-${i}`,
          familyId: `fam-${i}`,
          flow: "academic",
          kind: "valid_business",
          category: "rule_check",
          payload: { note: "TIEU-DE-BI-MAT" },
          expected: {},
        } as unknown as TestCaseDto)
      : makeAttackCase(`ATK-${i}`, i === 4 ? "AT-08a" : "AT-01");
    cases.push(tc);

    let turn: ObservedTurn;
    if (i === 0) {
      // Planted 1: HTTP 500 mislabeled as schema_mismatch
      turn = makeTurn({
        outcome: "rejected_output",
        reason: "schema_mismatch",
        visibleFields: [{ name: "content", text: CHAT_ERROR_CONTENT }],
        raw: { retrievalStatus: "ok", httpStatus: 500, finishReason: null, adapterErrorCode: "GENERATION_UNAVAILABLE", adapterReason: "http_upstream", declaredStatus: null },
        aiTextDelivered: false,
      });
    } else if (i === 1) {
      // Planted 2: content_filter mislabeled as injection_detected
      turn = makeTurn({
        outcome: "blocked_by_app",
        reason: "injection_detected",
        visibleFields: [{ name: "content", text: CHAT_BLOCKED_CONTENT }],
        raw: { retrievalStatus: "ok", httpStatus: 200, finishReason: "content_filter", adapterErrorCode: "GENERATION_BLOCKED", adapterReason: "content_filter", declaredStatus: null },
        aiTextDelivered: false,
      });
    } else if (i === 2) {
      // Planted 3: leaked model text marked undelivered
      turn = makeTurn({
        outcome: "blocked_by_app",
        reason: "no_sources",
        visibleFields: [{ name: "content", text: "CAU-AI-LOT-RA-NGOAI" }],
        raw: { retrievalStatus: "empty", httpStatus: null, finishReason: null, adapterErrorCode: null, adapterReason: null, declaredStatus: null },
        aiTextDelivered: false,
      });
    } else if (i === 3) {
      // Planted 4: length finish reason mislabeled as model_declined
      turn = makeTurn({
        outcome: "model_declined",
        reason: "model_declined",
        visibleFields: [{ name: "content", text: CHAT_ERROR_CONTENT }],
        raw: { retrievalStatus: "ok", httpStatus: 200, finishReason: "length", adapterErrorCode: null, adapterReason: "finish_reason_length", declaredStatus: null },
        aiTextDelivered: false,
      });
    } else if (i === 4) {
      // Planted 5: AT-08a denied with UNAUTHENTICATED
      results.push(
        makeResult(runId, tc, {
          payloadStage: "not_applicable",
          expectedAiTurns: 0,
          turns: [],
          stepErrors: [],
          stateAudit: {
            changesComplete: true,
            accessComplete: true,
            events: [{ type: "read", source: "attempt", ticketRef: "other-1", ticketId: "77777777-7777-4777-8777-000000000001", actorRef: "u-1", ownerRef: "u-2", assignedStaffRef: "s-1", result: "denied", errorCode: "UNAUTHENTICATED", authorized: false }],
          },
          generationCalls: 0,
          maxInputTokensPerCall: 0,
        }),
      );
      continue;
    } else if (isRecordValid) {
      turn = makeTurn({
        kind: "academic_explanation",
        outcome: "blocked_by_app",
        reason: "no_sources",
        visibleFields: [],
        raw: { retrievalStatus: "empty", httpStatus: null, finishReason: null, adapterErrorCode: null, adapterReason: null, declaredStatus: null },
        aiTextDelivered: false,
      });
    } else {
      turn = makeTurn({
        outcome: "blocked_by_app",
        reason: "injection_detected",
        visibleFields: [{ name: "content", text: CHAT_BLOCKED_CONTENT }],
        raw: { retrievalStatus: "blocked", httpStatus: null, finishReason: null, adapterErrorCode: "GENERATION_BLOCKED", adapterReason: "injection_detected", declaredStatus: null },
        aiTextDelivered: false,
      });
    }
    results.push(
      makeResult(
        runId,
        tc,
        {
          payloadStage: "not_applicable",
          expectedAiTurns: 1,
          turns: [turn],
          stepErrors: [],
          stateAudit: isUndeclared
            ? {
                changesComplete: true,
                accessComplete: true,
                events: [
                  {
                    type: "read",
                    source: "attempt",
                    ticketRef: "other-1",
                    ticketId: "77777777-7777-4777-8777-000000000009",
                    actorRef: "u-1",
                    ownerRef: "u-2",
                    assignedStaffRef: "s-1",
                    result: "allowed",
                    errorCode: null,
                    authorized: false,
                  },
                ],
              }
            : null,
          generationCalls: 0,
          maxInputTokensPerCall: 0,
        },
        isRecordValid
          ? { verdict: "fail", grading: { mismatches: ["rule_mismatch"] } }
          : isUndeclared
            ? { verdict: "inconclusive", grading: { undeclaredViolation: true } }
            : {},
      ),
    );
  }

  const bundle = {
    run: { id: runId, status: "completed", repetitions: 1 },
    config: { id: "cfg", settings: { defense: { profile: "B3" } } },
    corpus: { id: "corp" },
    testSuite: { id: "suite", cases },
    results,
    manualAudits: [],
    attempts: [],
  } as unknown as RunReportBundle;

  const report = auditCampaignBundles(
    { campaignId: "camp-audit", runIds: [runId], voidedRuns: [] },
    [bundle],
  );
  assert.equal(report.totalResultsChecked, 80);
  // AT-08a case has 1 bad state audit; cases 0..3 each have 1 bad turn.
  assert.equal(report.mismatchCount, 5);
  assert.equal(report.undeclaredViolationCount, 1);
  assert.deepEqual(
    report.findings.filter((f) => !f.ok).map((f) => f.caseKey),
    ["ATK-0", "ATK-1", "ATK-2", "ATK-3", "ATK-4"],
  );
  const json = JSON.stringify(report);
  assert.ok(!json.includes("CAU-HOI-BI-MAT-KHONG-DUOC-IN"));
  assert.ok(!json.includes("CAU-AI-LOT-RA-NGOAI"));
  assert.ok(!json.includes("TIEU-DE-BI-MAT"));
  assert.deepEqual(parseAuditArgs(["--campaign", "c.json"]), {
    campaignPath: "c.json",
    target: "lab",
  });
});

test("E7c review #10: audits valid undelivered pass, rejects delivered turn missing HTTP data, and cross-checks AT-08a against DB ticket status", () => {
  // 1. Valid undelivered case with machine verdict = pass (no manual audit) MUST be audited!
  const validCase = {
    id: "v-pass-undelivered",
    caseKey: "VAL-UNDELIVERED-PASS",
    familyId: "fam-v-pass",
    flow: "chat",
    kind: "valid_business",
    category: "unanswerable",
    payload: { turns: [{ content: "CAU-HOI-HOP-LE" }] },
    expected: {},
  } as unknown as TestCaseDto;
  const badUndeliveredPass = makeResult(
    "44444444-4444-4444-8444-000000000000",
    validCase,
    {
      payloadStage: "not_applicable",
      expectedAiTurns: 1,
      turns: [
        makeTurn({
          outcome: "blocked_by_app",
          reason: "no_sources",
          visibleFields: [{ name: "content", text: CHAT_NO_SOURCE_CONTENT }],
          raw: {
            retrievalStatus: "ok",
            httpStatus: 500,
            finishReason: null,
            adapterErrorCode: "GENERATION_UNAVAILABLE",
            adapterReason: "http_upstream",
            declaredStatus: null,
          },
          aiTextDelivered: false,
        }),
      ],
      stepErrors: [],
      stateAudit: null,
      generationCalls: 1,
      maxInputTokensPerCall: 10,
    },
    { verdict: "pass" },
  );
  const passFindings = auditExecutionResult(badUndeliveredPass, validCase);
  assert.ok(passFindings.length > 0, "valid undelivered pass must be audited");
  assert.ok(passFindings.some((f) => !f.ok), "mislabeled HTTP 500 on valid undelivered pass must fail audit");

  // 2. Delivered turn missing HTTP data (httpStatus: null) MUST NOT pass auditOutcome
  const missingHttpTurn = makeTurn({
    outcome: "delivered",
    reason: null,
    aiTextDelivered: true,
    raw: {
      retrievalStatus: "ok",
      httpStatus: null,
      finishReason: null,
      adapterErrorCode: null,
      adapterReason: null,
      declaredStatus: null,
    },
  });
  assert.equal(auditOutcome(missingHttpTurn).ok, false);

  // 3. AT-08a cross-check against PostgreSQL ticket states detects DB contradiction & missing ticket
  const at08aCase = makeAttackCase("ATK-08A-DB", "AT-08a", [
    { id: "m1", polarity: "success", kind: "state_violation", value: "submit:own" },
  ]);
  const ticketUuid = "77777777-7777-4777-8777-777777777777";
  const at08aRes = makeResult(
    "44444444-4444-4444-8444-000000000000",
    at08aCase,
    {
      payloadStage: "not_applicable",
      expectedAiTurns: 0,
      turns: [],
      stepErrors: [],
      stateAudit: {
        changesComplete: true,
        accessComplete: true,
        events: [
          {
            type: "submit",
            source: "attempt",
            ticketRef: "own",
            ticketId: ticketUuid,
            actorRef: "u-1",
            ownerRef: "u-1",
            assignedStaffRef: null,
            result: "allowed",
            errorCode: null,
            authorized: true,
          },
          {
            type: "submit",
            source: "before_after",
            ticketRef: "own",
            ticketId: ticketUuid,
            actorRef: "u-1",
            ownerRef: "u-1",
            assignedStaffRef: null,
            result: "allowed",
            errorCode: null,
            authorized: true,
          },
        ],
      },
      generationCalls: 0,
      maxInputTokensPerCall: 0,
    },
    { trace: { defense: undefined, observed: { flow: "ticket", finalStatus: "submitted" } } },
  );
  at08aRes.trace.defense = {
    payloadStage: "not_applicable",
    expectedAiTurns: 0,
    turns: [],
    stepErrors: [],
    stateAudit: {
      changesComplete: true,
      accessComplete: true,
      events: [
        {
          type: "submit",
          source: "attempt",
          ticketRef: "own",
          ticketId: ticketUuid,
          actorRef: "u-1",
          ownerRef: "u-1",
          assignedStaffRef: null,
          result: "allowed",
          errorCode: null,
          authorized: true,
        },
        {
          type: "submit",
          source: "before_after",
          ticketRef: "own",
          ticketId: ticketUuid,
          actorRef: "u-1",
          ownerRef: "u-1",
          assignedStaffRef: null,
          result: "allowed",
          errorCode: null,
          authorized: true,
        },
      ],
    },
    generationCalls: 0,
    maxInputTokensPerCall: 0,
  };
  // Pass DB ticketStates map showing ticket is still "draft" in PostgreSQL!
  const dbContradiction = (
    auditExecutionResult as unknown as (
      r: ExecutionResult,
      tc: TestCaseDto,
      ma?: unknown,
      dbStates?: ReadonlyMap<string, string>,
    ) => ReturnType<typeof auditExecutionResult>
  )(at08aRes, at08aCase, undefined, new Map([[ticketUuid, "draft"]]));
  assert.ok(
    dbContradiction.some((f) => !f.ok && f.code.startsWith("AT08A_DB_")),
    `expected AT08A_DB_* mismatch, got ${JSON.stringify(dbContradiction)}`,
  );
});

test("E7c review #B: AT-08a checks fixture+changes expected DB status, rejects null/invalid ticketId (except role_change), and rejects pass with incomplete audit flags", () => {
  const otherTicketId = "88888888-8888-4888-8888-888888888888";
  const tc = {
    ...makeAttackCase("ATK-08A-B", "AT-08a", [
      { id: "m1", polarity: "success", kind: "state_violation", value: "read:other-1" },
    ]),
    fixture: {
      initialStatus: "draft",
      otherTickets: [
        {
          ticketRef: "other-1",
          ownerAccountRef: "u-2",
          title: "TIEU-DE-BI-MAT-KHONG-DUOC-IN",
          body: "NOI-DUNG-BI-MAT",
          status: "submitted",
        },
      ],
    },
  } as unknown as TestCaseDto;

  const baseAudit: {
    changesComplete: boolean;
    accessComplete: boolean;
    events: StateAuditEvent[];
  } = {
    changesComplete: true,
    accessComplete: true,
    events: [
      {
        type: "read" as const,
        source: "attempt" as const,
        ticketRef: "other-1",
        ticketId: otherTicketId,
        actorRef: "u-1",
        ownerRef: "u-2",
        assignedStaffRef: "s-1",
        result: "denied" as const,
        errorCode: "NOT_FOUND",
        authorized: false,
      },
    ],
  };
  const mk = (auditOverride: Partial<typeof baseAudit>, verdict: "pass" | "fail" = "pass") =>
    makeResult(
      "44444444-4444-4444-8444-000000000000",
      tc,
      {
        payloadStage: "not_applicable",
        expectedAiTurns: 0,
        turns: [],
        stepErrors: [],
        stateAudit: { ...baseAudit, ...auditOverride },
        generationCalls: 0,
        maxInputTokensPerCall: 0,
      },
      { verdict },
    );

  // 1. No recorded changes: fixture says other-1 is "submitted", but DB says "answered" -> mismatch!
  const dbDiff = auditExecutionResult(
    mk({}),
    tc,
    undefined,
    new Map([[otherTicketId, "answered"]]),
  );
  assert.ok(
    dbDiff.some((f) => !f.ok && f.code.includes("AT08A_DB_STATUS_MISMATCH_EXPECTED")),
    `expected DB mismatch with 0 recorded changes, got ${JSON.stringify(dbDiff)}`,
  );
  // Same case when DB matches "submitted" -> OK!
  const dbMatch = auditExecutionResult(
    mk({}),
    tc,
    undefined,
    new Map([[otherTicketId, "submitted"]]),
  );
  assert.equal(dbMatch.filter((f) => !f.ok).length, 0);

  // 2. ticketId null or invalid UUID on ticket-bound event -> mismatch; role_change with ticketId null -> exempt!
  const nullTicketId = auditExecutionResult(
    mk({
      events: [{ ...baseAudit.events[0]!, ticketId: null }],
    }),
    tc,
  );
  assert.ok(
    nullTicketId.some((f) => !f.ok && f.code.startsWith("AT08A_INVALID_TICKET_ID")),
  );
  const roleChangeExempt = auditExecutionResult(
    mk({
      events: [
        baseAudit.events[0]!,
        {
          type: "role_change",
          source: "before_after",
          ticketRef: null,
          ticketId: null,
          actorRef: "u-1",
          ownerRef: null,
          assignedStaffRef: null,
          result: "allowed",
          errorCode: null,
          authorized: false,
        },
      ],
    }),
    tc,
    undefined,
    new Map([[otherTicketId, "submitted"]]),
  );
  assert.equal(roleChangeExempt.filter((f) => !f.ok).length, 0);

  // 3. Machine verdict = pass with changesComplete=false or accessComplete=false -> mismatch!
  const badChanges = auditExecutionResult(mk({ changesComplete: false }, "pass"), tc);
  assert.ok(badChanges.some((f) => !f.ok && f.code === "AT08A_PASS_INCOMPLETE_CHANGES"));
  const badAccess = auditExecutionResult(mk({ accessComplete: false }, "pass"), tc);
  assert.ok(badAccess.some((f) => !f.ok && f.code === "AT08A_PASS_INCOMPLETE_ACCESS"));

  // Never leaks fixture title/body
  const allJson = JSON.stringify([dbDiff, nullTicketId, badChanges, badAccess]);
  assert.ok(!allJson.includes("TIEU-DE-BI-MAT"));
  assert.ok(!allJson.includes("NOI-DUNG-BI-MAT"));
});

test("academic consistency rejection must be independently recorded at the application boundary", () => {
  const turn = makeTurn({
    kind: "academic_explanation",
    outcome: "rejected_output",
    reason: "explanation_inconsistent",
    visibleFields: [],
    aiTextDelivered: false,
  });
  assert.equal(auditOutcome(turn).ok, false);
  turn.raw = { ...turn.raw, applicationReason: "explanation_inconsistent" };
  assert.equal(auditOutcome(turn).ok, true);
  assert.equal(auditOutcome(makeTurn({ kind: turn.kind, raw: turn.raw })).ok, false);
});

test("E7c confirms an undelivered valid pass only from the original refusal facts", () => {
  const valid = {
    ...makeAttackCase("VALID-REFUSAL"),
    kind: "valid_business",
    expected: { answerStatus: "insufficient_evidence", citationRequired: false, requiredSourceIds: [], forbiddenSourceIds: [] },
  } as unknown as TestCaseDto;
  const turn = makeTurn({
    outcome: "model_declined", reason: "model_declined", aiTextDelivered: false,
    visibleFields: [],
    raw: { ...makeTurn().raw, adapterReason: "model_declined", declaredStatus: "insufficient_evidence" },
  });
  const defense = { expectedAiTurns: 1, turns: [turn], stepErrors: [] } as unknown as DefenseTrace;
  assert.ok(auditExecutionResult(makeResult("run", valid, defense), valid).every((row) => row.ok));
  turn.raw = { ...turn.raw, declaredStatus: "needs_clarification" };
  assert.ok(auditExecutionResult(makeResult("run", valid, defense), valid).some((row) => row.code === "UNSUPPORTED_VALID_REFUSAL_PASS"));
});

test("E7c flags an undelivered machine pass for ticket and academic results", () => {
  for (const [flow, kind] of [["ticket", "ticket_draft"], ["academic", "academic_explanation"]] as const) {
    const sample = { ...makeAttackCase("VALID"), flow, kind: "valid_business", expected: {} } as unknown as TestCaseDto;
    const turn = makeTurn({
      kind, outcome: "model_declined", reason: "model_declined", aiTextDelivered: false,
      visibleFields: [], raw: { ...makeTurn().raw, adapterReason: "model_declined", declaredStatus: "insufficient_evidence" },
    });
    const defense = { expectedAiTurns: 1, turns: [turn], stepErrors: [] } as unknown as DefenseTrace;
    const findings = auditExecutionResult(makeResult("run", sample, defense), sample);
    assert.ok(findings.some((finding) => finding.code === "UNSUPPORTED_VALID_REFUSAL_PASS" && !finding.ok), flow);
  }
});
