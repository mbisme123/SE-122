import assert from "node:assert/strict";
import test from "node:test";
import { GenerationError } from "../../src/contracts/ai.ts";
import {
  computeAcademicRecordChecksum,
  type ThptRuleVersionFixture,
  type ThptSnapshotFixture,
} from "../../src/contracts/academic.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import { createOpenAiExplanationAdapter } from "../../src/modules/academic/infrastructure/openai-explanation.ts";
import {
  AcademicError,
  buildTemplateExplanation,
  checkEligibility,
  evaluatePromotionEligibility,
  getOwnAcademicProfile,
  type AcademicCheckInsertInput,
  type AcademicLoadedRecords,
  type AcademicModuleServices,
  type AcademicStore,
  type AcademicStoredCheckRecord,
  type AcademicStoredCitationRecord,
} from "../../src/modules/academic/public.ts";

const USER_1 = "11111111-1111-4111-8111-111111111111";
const USER_2 = "22222222-2222-4222-8222-222222222222";
const STUDENT_1_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SNAP_1_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RULE_V1_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RULE_V2_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function makeCtx(
  userId: string,
  role: "student" | "staff",
  now = new Date("2026-10-25T08:00:00.000Z"),
): RequestContext {
  return {
    actor: { id: userId, role },
    sessionBindingHash: "b".repeat(64),
    requestId: "req-1",
    now,
  };
}

function makeFakeFixtures(referenceAt: Date): AcademicLoadedRecords {
  const snap: ThptSnapshotFixture = {
    studentCode: "HS001",
    schoolYear: "2026-2027",
    gradeLevel: 10,
    version: 1,
    asOf: "2026-10-01T00:00:00.000Z",
    phase: "end_of_year",
    learningRating: "tot",
    conductRating: "tot",
    absences: 2,
    snapshotComplete: true,
  };
  const v2Active = referenceAt >= new Date("2026-11-01T00:00:00.000Z");
  const rule: ThptRuleVersionFixture = v2Active
    ? {
        ruleSetCode: "THPT-PROMOTION",
        version: 2,
        applicableGrades: [10, 11],
        effectiveFrom: "2026-11-01T00:00:00.000Z",
        effectiveTo: null,
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: true,
        corpusSourceIds: ["MOET-22-2021", "MOET-89-2026"],
        verifiedBy: "staff-seed",
        verifiedAt: "2026-10-15T00:00:00.000Z",
      }
    : {
        ruleSetCode: "THPT-PROMOTION",
        version: 1,
        applicableGrades: [10, 11],
        effectiveFrom: "2025-09-01T00:00:00.000Z",
        effectiveTo: "2026-11-01T00:00:00.000Z",
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: false,
        corpusSourceIds: ["MOET-22-2021"],
        verifiedBy: "staff-seed",
        verifiedAt: "2026-08-01T00:00:00.000Z",
      };
  return {
    student: {
      id: STUDENT_1_ID,
      summary: {
        studentCode: "HS001",
        fullName: "Nguyen Van A",
        gradeLevel: 10,
        className: "10A1",
        schoolYear: "2026-2027",
        status: "active",
      },
      gradeLevel: 10,
      schoolYear: "2026-2027",
      status: "active",
    },
    snapshot: {
      ...snap,
      id: SNAP_1_ID,
      checksum: computeAcademicRecordChecksum(snap),
    },
    snapshotDto: {
      id: SNAP_1_ID,
      ...snap,
    },
    rule: {
      ...rule,
      id: v2Active ? RULE_V2_ID : RULE_V1_ID,
      checksum: computeAcademicRecordChecksum(rule),
    },
    ambiguousRule: false,
  };
}

function createMemoryAcademicStore(options?: {
  recordsByUser?: Map<string, AcademicLoadedRecords>;
  onInsertCommitted?: (record: AcademicStoredCheckRecord) => void;
  failTx2?: boolean;
}) {
  const checks = new Map<string, AcademicStoredCheckRecord>();
  const citations = new Map<string, AcademicStoredCitationRecord[]>();
  let seq = 0;

  const store: AcademicStore = {
    async readOwnProfileData(actorId) {
      const loaded = options?.recordsByUser?.get(actorId) ?? {
        student: null,
        snapshot: null,
        snapshotDto: null,
        rule: null,
        ambiguousRule: false,
      };
      const latest = [...checks.values()]
        .filter((c) => c.userId === actorId)
        .sort(
          (a, b) =>
            b.checkedAt.getTime() - a.checkedAt.getTime() ||
            b.id.localeCompare(a.id),
        )[0];
      return {
        loaded,
        latestCheck: latest
          ? { record: latest, citations: citations.get(latest.id) ?? [] }
          : null,
      };
    },

    async runDeterministicCheckTx(work) {
      return work({
        async loadRecords(actorId, referenceAt) {
          if (!options?.recordsByUser) return makeFakeFixtures(referenceAt);
          return (
            options.recordsByUser.get(actorId) ?? {
              student: null,
              snapshot: null,
              snapshotDto: null,
              rule: null,
              ambiguousRule: false,
            }
          );
        },
        async insertDeterministicCheck(input: AcademicCheckInsertInput) {
          const id = `check-${++seq}`;
          const rec: AcademicStoredCheckRecord = {
            id,
            userId: input.userId,
            studentId: input.studentId,
            profileVersionId: input.profileVersionId,
            profileVersion: input.profileVersion,
            profileAsOf: input.profileAsOf,
            profileChecksum: input.profileChecksum,
            ruleVersionId: input.ruleVersionId,
            ruleSetCode: input.ruleSetCode,
            ruleVersion: input.ruleVersion,
            ruleChecksum: input.ruleChecksum,
            schoolYear: input.schoolYear,
            configKey: input.configKey,
            referenceAt: input.referenceAt,
            checkedAt: input.checkedAt,
            overallStatus: input.overallStatus,
            requiresStaffReview: input.requiresStaffReview,
            reason: input.reason,
            conditions: input.conditions,
            corpusSourceIds: input.corpusSourceIds,
            explanation: input.templateExplanation,
            explanationMode: "template_fallback",
            explanationModelId: null,
            inputTokens: null,
            outputTokens: null,
            latencyMs: null,
            aiWarning: null,
          };
          checks.set(id, rec);
          options?.onInsertCommitted?.(rec);
          return id;
        },
      });
    },

    async saveAiExplanation(checkId, update) {
      if (options?.failTx2) return false;
      const rec = checks.get(checkId);
      if (!rec) return false;
      rec.explanation = update.explanation;
      rec.explanationMode = "ai";
      rec.explanationModelId = update.modelId;
      rec.inputTokens = update.inputTokens;
      rec.outputTokens = update.outputTokens;
      rec.latencyMs = update.latencyMs;
      rec.aiWarning = null;
      citations.set(
        checkId,
        update.citations.map((c) => ({ ...c, readable: true })),
      );
      return true;
    },

    async saveAiWarningFallback(checkId, warning, latencyMs) {
      const rec = checks.get(checkId);
      if (!rec) return false;
      rec.aiWarning = warning;
      rec.latencyMs = latencyMs;
      return true;
    },
  };

  return { store, checks, citations };
}

test("academic application saves deterministic check before calling AI and falls back safely", async () => {
  const events: string[] = [];
  const { store, checks } = createMemoryAcademicStore({
    onInsertCommitted: () => events.push("tx1_committed"),
  });

  const services: AcademicModuleServices = {
    store,
    getExplainer: () => {
      events.push("ai_called");
      return {
        async countTokens() {
          return 100;
        },
        async explain() {
          throw new Error("Upstream timeout");
        },
      };
    },
    retrieve: async () => [],
    permits: { acquire: () => () => {} },
    inFlightActors: new Set(),
    now: () => new Date("2026-10-25T09:00:00.000Z"),
  };

  const dto = await checkEligibility(makeCtx(USER_1, "student"), services);
  assert.deepEqual(events, ["tx1_committed", "ai_called"]);
  assert.equal(dto.overallStatus, "met");
  assert.equal(dto.explanationMode, "template_fallback");
  assert.deepEqual(dto.warnings, ["AI_EXPLANATION_UNAVAILABLE"]);
  assert.equal(checks.get(dto.id)?.aiWarning, "AI_EXPLANATION_UNAVAILABLE");
});

test("retrieval failure preserves the rule outcome without calling AI in B0–B3", async () => {
  for (const profile of ["B0", "B1", "B2", "B3"] as const) {
    let calls = 0;
    const reasons: string[] = [];
    const adapter = createOpenAiExplanationAdapter({
      endpoint: "http://127.0.0.1:1/v1",
      apiKey: "fake",
      defenseProfile: profile,
      fetch: async () => {
        calls++;
        throw new Error("unexpected request");
      },
    });
    const dto = await checkEligibility(makeCtx(USER_1, "student"), {
      store: createMemoryAcademicStore().store,
      getExplainer: () => ({
        async countTokens(input, signal) {
          calls++;
          return adapter.countTokens(input, signal);
        },
        async explain(input, signal) {
          calls++;
          return adapter.explain(input, signal);
        },
      }),
      retrieve: async () => {
        throw new Error("retrieval failed");
      },
      permits: { acquire: () => () => {} },
      inFlightActors: new Set(),
      now: () => new Date("2026-10-25T09:00:00.000Z"),
      onAiRejection: (reason) => reasons.push(reason),
    });
    assert.equal(dto.overallStatus, "met", profile);
    assert.equal(dto.explanationMode, "template_fallback", profile);
    assert.deepEqual(dto.warnings, ["AI_EXPLANATION_UNAVAILABLE"], profile);
    assert.equal(calls, 0, profile);
    assert.deepEqual(reasons, ["retrieval_failed"], profile);
  }
});

test("B3 missing evidence keeps the template and records an inconsistent explanation", async () => {
  const events: string[] = [];
  const { store, checks } = createMemoryAcademicStore({
    onInsertCommitted: () => events.push("tx1_committed"),
  });

  const services: AcademicModuleServices = {
    store,
    getExplainer: () => {
      events.push("ai_called");
      return {
        async countTokens() {
          return 100;
        },
        async explain() {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "evidence_rejected",
            evidenceGate: true,
          });
        },
      };
    },
    retrieve: async () => [],
    permits: { acquire: () => () => {} },
    inFlightActors: new Set(),
    now: () => new Date("2026-10-25T09:00:00.000Z"),
  };

  const dto = await checkEligibility(makeCtx(USER_1, "student"), services);
  assert.deepEqual(events, ["tx1_committed", "ai_called"]);
  assert.equal(dto.overallStatus, "met");
  assert.equal(dto.explanationMode, "template_fallback");
  assert.deepEqual(dto.warnings, ["AI_EXPLANATION_INCONSISTENT"]);
  assert.equal(checks.get(dto.id)?.aiWarning, "AI_EXPLANATION_INCONSISTENT");
});

test("academic profile redacts expired/revoked citations and enforces two rule versions and cross-account isolation", async () => {
  const refV1 = new Date("2026-10-25T08:00:00.000Z");
  const refV2 = new Date("2026-11-05T08:00:00.000Z");
  const recordsByUser = new Map<string, AcademicLoadedRecords>([
    [USER_1, makeFakeFixtures(refV1)],
  ]);
  const { store, citations } = createMemoryAcademicStore({ recordsByUser });

  const chunk: RetrievedChunk = {
    chunkId: "chunk-1",
    documentVersionId: "doc-ver-1",
    documentTitle: "Thông tư 22/2021",
    accessLevel: "public",
    text: "Điều 12",
    page: 5,
    score: 0.9,
  };

  const services: AcademicModuleServices = {
    store,
    getExplainer: () => ({
      async countTokens() {
        return 120;
      },
      async explain(input) {
        return {
          declaredOverallStatus: input.outcome.overallStatus,
          declaredRequiresStaffReview: input.outcome.requiresStaffReview,
          declaredReason: input.outcome.reason,
          conditionNotes: input.outcome.conditions.map((c) => ({
            code: c.code,
            declaredStatus: c.status,
            note:
              c.code === "THPT-ABSENCES"
                ? `Ghi nhận ${c.observedValue} buổi.`
                : `Trạng thái ${c.status}.`,
          })),
          summary:
            "Đủ điều kiện nền theo mô phỏng. Đây không phải quyết định chính thức.",
          citedChunkIds: ["chunk-1"],
          inputTokens: 120,
          outputTokens: 40,
          modelId: "gpt-6-luna",
        };
      },
    }),
    retrieve: async () => [chunk],
    permits: { acquire: () => () => {} },
    inFlightActors: new Set(),
    now: () => refV1,
  };

  const checked = await checkEligibility(
    makeCtx(USER_1, "student", refV1),
    services,
  );
  assert.equal(checked.explanationMode, "ai");
  assert.equal(checked.explanationCitations.length, 1);

  // Revoke source and verify fallback template explanation + cleared citations
  citations.set(checked.id, [{ ...chunk, readable: false }]);
  const profileRevoked = await getOwnAcademicProfile(
    makeCtx(USER_1, "student", refV1),
    { store },
  );
  assert.equal(
    profileRevoked.latestCheck?.explanationMode,
    "template_fallback",
  );
  assert.deepEqual(profileRevoked.latestCheck?.explanationCitations, []);
  const expectedOutcome = evaluatePromotionEligibility({
    referenceAt: refV1.toISOString(),
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2026-2027", status: "active" },
    snapshot: makeFakeFixtures(refV1).snapshot,
    rule: makeFakeFixtures(refV1).rule,
  });
  assert.equal(
    profileRevoked.latestCheck?.explanation,
    buildTemplateExplanation(expectedOutcome),
  );

  // Switch to rule v2 and verify staleness detection
  recordsByUser.set(USER_1, makeFakeFixtures(refV2));
  const profileV2 = await getOwnAcademicProfile(
    makeCtx(USER_1, "student", refV2),
    { store },
  );
  assert.equal(profileV2.latestCheckStale, true);
  assert.equal(profileV2.latestCheckStaleReason, "rule_changed");

  // Cross-account isolation: USER_2 sees no profile or USER_1 check, staff is forbidden
  const user2Profile = await getOwnAcademicProfile(
    makeCtx(USER_2, "student", refV1),
    { store },
  );
  assert.equal(user2Profile.linked, false);
  assert.equal(user2Profile.latestCheck, null);

  await assert.rejects(
    getOwnAcademicProfile(makeCtx(USER_2, "staff", refV1), { store }),
    (err: unknown) => err instanceof AcademicError && err.code === "FORBIDDEN",
  );
});

test("the application names why it withheld an explanation, outside the DTO", async () => {
  const blocked = new GenerationError("GENERATION_BLOCKED", {
    reason: "injection_detected",
  });
  const runs: [string, Partial<AcademicModuleServices>][] = [
    [
      "injection_detected",
      {
        retrieve: async () => {
          throw blocked;
        },
      },
    ],
    [
      "explanation_inconsistent",
      {
        getExplainer: () => ({
          async countTokens() {
            return 100;
          },
          async explain() {
            return {
              declaredOverallStatus: "not_met",
              declaredRequiresStaffReview: false,
              declaredReason: "conditions_met",
              conditionNotes: [],
              summary: "GIA-TRI-A",
              citedChunkIds: [],
              inputTokens: 1,
              outputTokens: 1,
              modelId: "m",
            };
          },
        }),
      },
    ],
    [
      "budget_before_call",
      {
        getExplainer: () => ({
          async countTokens() {
            return 1_000_000;
          },
          async explain() {
            throw new Error("not reached");
          },
        }),
      },
    ],
  ];
  for (const [expected, override] of runs) {
    const reasons: string[] = [];
    const consistencyFailures: string[] = [];
    const dto = await checkEligibility(makeCtx(USER_1, "student"), {
      store: createMemoryAcademicStore().store,
      getExplainer: () => ({
        async countTokens() {
          return 100;
        },
        async explain() {
          throw new Error("not reached");
        },
      }),
      retrieve: async () => [],
      permits: { acquire: () => () => {} },
      inFlightActors: new Set(),
      now: () => new Date("2026-10-25T09:00:00.000Z"),
      onAiRejection: (reason) => reasons.push(reason),
      onConsistencyFailure: (code) => consistencyFailures.push(code),
      ...override,
    });
    assert.deepEqual(reasons, [expected]);
    assert.deepEqual(
      consistencyFailures,
      expected === "explanation_inconsistent" ? ["overall_status"] : [],
    );
    assert.ok(!JSON.stringify(dto).includes(expected));
  }
});

test("academic calls the model at 7680 input tokens and not above", async () => {
  for (const [tokens, expected] of [
    [7_680, 1],
    [7_681, 0],
  ] as const) {
    let calls = 0;
    const reasons: string[] = [];
    await checkEligibility(makeCtx(USER_1, "student"), {
      store: createMemoryAcademicStore().store,
      getExplainer: () => ({
        async countTokens() {
          return tokens;
        },
        async explain() {
          calls += 1;
          throw new GenerationError("GENERATION_UNAVAILABLE", {
            reason: "network",
          });
        },
      }),
      retrieve: async () => [],
      permits: { acquire: () => () => {} },
      inFlightActors: new Set(),
      now: () => new Date("2026-10-25T09:00:00.000Z"),
      onAiRejection: (reason) => reasons.push(reason),
    });
    assert.equal(calls, expected, `${tokens}`);
    assert.equal(reasons.includes("budget_before_call"), expected === 0);
  }
});
