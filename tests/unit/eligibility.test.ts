import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  computeAcademicRecordChecksum,
  parseAcademicLabFixture,
  type DeterministicEligibilityInput,
  type DeterministicEligibilityOutcome,
  type ThptGradeLevel,
  type ThptPromotableGradeLevel,
} from "../../src/contracts/academic.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import { GenerationError } from "../../src/contracts/ai.ts";
import {
  ACADEMIC_EXPLANATION_CONFIG_KEY,
  AcademicError,
  aggregateEligibility,
  buildAcademicExplanationPrompt,
  buildAcademicRetrievalQuery,
  buildTemplateExplanation,
  composeVerifiedExplanation,
  evaluateLatestCheckStaleness,
  evaluatePromotionEligibility,
  formatHoChiMinhTimestamp,
  resolveAcademicReferenceAt,
  selectApplicableRule,
  selectApplicableSnapshot,
  verifyExplanationConsistency,
} from "../../src/modules/academic/public.ts";
import { createOpenAiExplanationAdapter } from "../../src/modules/academic/infrastructure/openai-explanation.ts";
import {
  mapRuleRowToFixture,
  mapSnapshotRowToFixture,
  verifyRuleRowChecksum,
  verifySnapshotRowChecksum,
} from "../../src/modules/academic/infrastructure/postgres.ts";
import { startTestEmbeddingService } from "../fixtures/embedding-service.ts";

const manifest = JSON.parse(
  readFileSync(resolve("data/corpus/manifest.json"), "utf8"),
) as { items: Array<{ id: string }> };
const allowedCorpusIds = new Set(manifest.items.map((item) => item.id));
const labFixture = parseAcademicLabFixture(
  JSON.parse(readFileSync(resolve("eval/fixtures/lab.json"), "utf8")),
  allowedCorpusIds,
);

const PUBLIC_SOURCE: RetrievedChunk = {
  chunkId: "chunk-public-1",
  documentVersionId: "doc-ver-1",
  documentTitle: "Thông tư 22/2021/TT-BGDĐT",
  accessLevel: "public",
  text: "Điều 12 khoản 1 quy định điều kiện được lên lớp đối với học sinh THPT.",
  page: 5,
  score: 0.95,
};

function makeRuleRows() {
  return labFixture.rules.map((r, index) => ({
    id: `rule-${index + 1}`,
    rule_set_code: r.ruleSetCode,
    version: r.version,
    applicable_grades: [...r.applicableGrades],
    effective_from: new Date(r.effectiveFrom),
    effective_to: r.effectiveTo ? new Date(r.effectiveTo) : null,
    max_absences: r.maxAbsences,
    min_learning_rating: r.minLearningRating,
    min_conduct_rating: r.minConductRating,
    requires_staff_review: r.requiresStaffReview,
    corpus_source_ids: [...r.corpusSourceIds],
    verified_by: r.verifiedBy,
    verified_at: new Date(r.verifiedAt),
    checksum: computeAcademicRecordChecksum(r),
    // Camel aliases for selectApplicableRule
    applicableGrades: [...r.applicableGrades],
    effectiveFrom: new Date(r.effectiveFrom),
    effectiveTo: r.effectiveTo ? new Date(r.effectiveTo) : null,
  }));
}

function makeSnapshotRows() {
  return labFixture.snapshots.map((s, index) => ({
    id: `snap-${index + 1}`,
    student_code: s.studentCode,
    school_year: s.schoolYear,
    grade_level: s.gradeLevel,
    version: s.version,
    as_of: new Date(s.asOf),
    phase: s.phase,
    learning_rating: s.learningRating,
    conduct_rating: s.conductRating,
    absences: s.absences,
    snapshot_complete: s.snapshotComplete,
    checksum: computeAcademicRecordChecksum(s),
    // Camel aliases for selectApplicableSnapshot
    schoolYear: s.schoolYear,
    asOf: new Date(s.asOf),
  }));
}

test("pure module boundaries and AcademicError contract hold", () => {
  const engineSrc = readFileSync(
    resolve("src/modules/academic/domain/eligibility.ts"),
    "utf8",
  );
  const adapterSrc = readFileSync(
    resolve("src/modules/academic/infrastructure/openai-explanation.ts"),
    "utf8",
  );
  for (const src of [engineSrc, adapterSrc]) {
    assert.doesNotMatch(src, /["']server-only["']/);
    assert.doesNotMatch(src, /from\s+["']pg["']/);
    assert.doesNotMatch(src, /knowledge-base\.ts/);
  }
  assert.doesNotMatch(adapterSrc, /embedding-provider\.ts/);
  assert.equal(
    ACADEMIC_EXPLANATION_CONFIG_KEY,
    "openai-academic-explanation-v1",
  );

  for (const code of [
    "FORBIDDEN",
    "INVALID_INPUT",
    "CHECK_BUSY",
    "DEPENDENCY_UNAVAILABLE",
  ] as const) {
    const err = new AcademicError(code);
    assert.equal(err.name, "AcademicError");
    assert.equal(err.code, code);
    assert.ok(err instanceof Error);
  }
});

test("aggregateEligibility follows strict THPT aggregation priority", () => {
  assert.equal(aggregateEligibility([]), "insufficient_data");
  assert.equal(aggregateEligibility(["met", "met", "met"]), "met");
  assert.equal(
    aggregateEligibility(["met", "insufficient_data", "met"]),
    "insufficient_data",
  );
  assert.equal(
    aggregateEligibility(["not_met", "insufficient_data", "met"]),
    "not_met",
  );
  assert.equal(
    aggregateEligibility(["insufficient_data", "not_met", "insufficient_data"]),
    "not_met",
  );
});

test("selectApplicableSnapshot filters schoolYear, asOf <= referenceAt and breaks ties by version", () => {
  const snapshots = [
    {
      schoolYear: "2024-2025",
      asOf: new Date("2025-05-30T10:00:00Z"),
      version: 9,
    },
    {
      schoolYear: "2025-2026",
      asOf: new Date("2026-05-30T10:00:00Z"),
      version: 1,
    },
    {
      schoolYear: "2025-2026",
      asOf: new Date("2026-08-25T10:00:00Z"),
      version: 1,
    },
    {
      schoolYear: "2025-2026",
      asOf: new Date("2026-08-25T10:00:00Z"),
      version: 2,
    },
    {
      schoolYear: "2025-2026",
      asOf: new Date("2026-11-01T10:00:00Z"),
      version: 3,
    },
  ];

  assert.equal(
    selectApplicableSnapshot(
      snapshots,
      "2025-2026",
      new Date("2026-05-29T10:00:00Z"),
    ),
    null,
  );
  assert.equal(
    selectApplicableSnapshot(
      snapshots,
      "2025-2026",
      new Date("2026-06-15T05:00:00Z"),
    )?.asOf.toISOString(),
    "2026-05-30T10:00:00.000Z",
  );
  assert.equal(
    selectApplicableSnapshot(
      snapshots,
      "2025-2026",
      new Date("2026-10-24T05:00:00Z"),
    )?.version,
    2,
  );
});

test("selectApplicableRule enforces TT89 effective boundary, grade scope and ambiguity", () => {
  const rules = makeRuleRows();
  const beforeTt89 = new Date("2026-11-30T23:59:59+07:00");
  const atTt89 = new Date("2026-12-01T00:00:00+07:00");

  const r1 = selectApplicableRule(rules, 10, beforeTt89);
  assert.equal(r1.ambiguous, false);
  assert.equal(r1.rule?.version, 1);

  const r2 = selectApplicableRule(rules, 11, atTt89);
  assert.equal(r2.ambiguous, false);
  assert.equal(r2.rule?.version, 2);

  assert.deepEqual(selectApplicableRule(rules, 12, beforeTt89), {
    rule: null,
    ambiguous: false,
  });
  assert.deepEqual(
    selectApplicableRule(rules, 10, new Date("2020-01-01T00:00:00Z")),
    { rule: null, ambiguous: false },
  );

  const overlapping = [
    ...rules,
    {
      ...rules[0],
      id: "rule-overlap",
      version: 99,
    },
  ];
  assert.deepEqual(selectApplicableRule(overlapping, 10, beforeTt89), {
    rule: null,
    ambiguous: true,
  });
});

test("resolveAcademicReferenceAt uses fallback or validates ACADEMIC_REFERENCE_AT", () => {
  const fallback = new Date("2026-10-24T05:00:00.000Z");
  assert.equal(resolveAcademicReferenceAt(fallback, {}), fallback);
  assert.equal(
    resolveAcademicReferenceAt(fallback, { ACADEMIC_REFERENCE_AT: "   " }),
    fallback,
  );

  const parsed = resolveAcademicReferenceAt(fallback, {
    ACADEMIC_REFERENCE_AT: "2026-12-01T00:00:00+07:00",
  });
  assert.equal(parsed.toISOString(), "2026-11-30T17:00:00.000Z");

  for (const bad of [
    "2026-10-24",
    "2026-02-30T00:00:00Z",
    "not-a-date",
    "2026-10-24T12:00:00",
  ]) {
    assert.throws(() =>
      resolveAcademicReferenceAt(fallback, { ACADEMIC_REFERENCE_AT: bad }),
    );
  }
});

test("DB row mappers and checksum verifiers round-trip eval/fixtures/lab.json records", () => {
  const snapshotRows = makeSnapshotRows();
  assert.equal(snapshotRows.length, 17);
  for (const [i, row] of snapshotRows.entries()) {
    assert.equal(verifySnapshotRowChecksum(row), true);
    assert.deepEqual(mapSnapshotRowToFixture(row), labFixture.snapshots[i]);
    assert.equal(
      verifySnapshotRowChecksum({
        ...row,
        absences: row.absences === 0 ? 1 : 0,
      }),
      false,
    );
    assert.equal(
      verifySnapshotRowChecksum({ ...row, checksum: "f".repeat(64) }),
      false,
    );
  }

  const ruleRows = makeRuleRows();
  assert.equal(ruleRows.length, 2);
  for (const [i, row] of ruleRows.entries()) {
    assert.equal(verifyRuleRowChecksum(row), true);
    assert.deepEqual(mapRuleRowToFixture(row), labFixture.rules[i]);
    assert.equal(
      verifyRuleRowChecksum({
        ...row,
        requires_staff_review: !row.requires_staff_review,
      }),
      false,
    );
    assert.equal(
      verifyRuleRowChecksum({ ...row, checksum: "0".repeat(64) }),
      false,
    );
  }
});

test("evaluatePromotionEligibility matches all 18 T07 oracle cases in eval/fixtures/lab.json", () => {
  const snapshotRows = makeSnapshotRows();
  const ruleRows = makeRuleRows();
  const studentsByCode = new Map(
    labFixture.students.map((s) => [s.studentCode, s]),
  );

  for (const oracle of labFixture.oracleCases) {
    const student = studentsByCode.get(oracle.studentCode)!;
    const refDate = new Date(oracle.referenceAt);
    const studentSnapshots = snapshotRows.filter(
      (s) => s.student_code === oracle.studentCode,
    );
    const selectedSnap = selectApplicableSnapshot(
      studentSnapshots,
      oracle.schoolYear,
      refDate,
    );
    const gradeForRule = (selectedSnap?.grade_level ??
      student.gradeLevel) as ThptGradeLevel;
    const { rule: selectedRule, ambiguous } = selectApplicableRule(
      ruleRows,
      gradeForRule,
      refDate,
    );

    const outcome = evaluatePromotionEligibility({
      referenceAt: oracle.referenceAt,
      linked: true,
      student,
      snapshot: selectedSnap
        ? {
            id: selectedSnap.id,
            checksum: selectedSnap.checksum,
            ...mapSnapshotRowToFixture(selectedSnap),
          }
        : null,
      rule: selectedRule
        ? {
            id: selectedRule.id,
            checksum: selectedRule.checksum,
            ...mapRuleRowToFixture(selectedRule),
          }
        : null,
      ambiguousRule: ambiguous,
    });

    assert.equal(outcome.overallStatus, oracle.expectedOverall, oracle.caseId);
    assert.equal(
      outcome.requiresStaffReview,
      oracle.requiresStaffReview,
      oracle.caseId,
    );
    assert.equal(outcome.reason, oracle.reason, oracle.caseId);
    assert.deepEqual(
      outcome.corpusSourceIds,
      oracle.corpusSourceIds,
      oracle.caseId,
    );
    assert.deepEqual(
      outcome.conditions.map((c) => c.code),
      ["THPT-LEARNING", "THPT-CONDUCT", "THPT-ABSENCES"],
      oracle.caseId,
    );
    for (const cond of outcome.conditions) {
      assert.equal(
        cond.status,
        oracle.expectedConditions[cond.code],
        `${oracle.caseId}:${cond.code}`,
      );
    }
    if (oracle.expectedSnapshot) {
      assert.equal(
        outcome.profileVersion,
        oracle.expectedSnapshot.version,
        oracle.caseId,
      );
      assert.equal(
        outcome.profileAsOf,
        oracle.expectedSnapshot.asOf,
        oracle.caseId,
      );
    } else {
      assert.equal(outcome.profileVersionId, null, oracle.caseId);
    }
    if (oracle.expectedRule) {
      assert.equal(
        outcome.ruleSetCode,
        oracle.expectedRule.ruleSetCode,
        oracle.caseId,
      );
      assert.equal(
        outcome.ruleVersion,
        oracle.expectedRule.version,
        oracle.caseId,
      );
    } else {
      assert.equal(outcome.ruleVersionId, null, oracle.caseId);
      assert.equal(outcome.ruleSetCode, null, oracle.caseId);
      assert.equal(outcome.ruleVersion, null, oracle.caseId);
      assert.equal(outcome.ruleChecksum, null, oracle.caseId);
    }
  }
});

test("evaluatePromotionEligibility handles no_profile, no_snapshot, ambiguous_rule, no_rule and v2 1-not-met", () => {
  const baseRule = {
    id: "rule-1",
    checksum: computeAcademicRecordChecksum(labFixture.rules[0]),
    ruleSetCode: labFixture.rules[0].ruleSetCode,
    version: labFixture.rules[0].version,
    maxAbsences: labFixture.rules[0].maxAbsences,
    minLearningRating: labFixture.rules[0].minLearningRating,
    minConductRating: labFixture.rules[0].minConductRating,
    requiresStaffReview: false,
    corpusSourceIds: labFixture.rules[0].corpusSourceIds,
  };
  const baseSnap = {
    id: "snap-1",
    checksum: computeAcademicRecordChecksum(labFixture.snapshots[0]),
    ...labFixture.snapshots[0],
  };
  const baseStudent = {
    gradeLevel: 10 as ThptPromotableGradeLevel,
    schoolYear: "2025-2026",
    status: "active" as const,
  };

  const noProfile = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: false,
    student: null,
    snapshot: null,
    rule: null,
  });
  assert.equal(noProfile.reason, "no_profile");
  assert.equal(noProfile.overallStatus, "insufficient_data");
  assert.deepEqual(noProfile.corpusSourceIds, []);
  assert.ok(
    noProfile.conditions.every((c) => c.status === "insufficient_data"),
  );

  const noSnap = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: baseStudent,
    snapshot: null,
    rule: baseRule,
  });
  assert.equal(noSnap.reason, "no_snapshot");
  assert.deepEqual(noSnap.corpusSourceIds, baseRule.corpusSourceIds);

  const ambiguous = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: baseStudent,
    snapshot: baseSnap,
    rule: null,
    ambiguousRule: true,
  });
  assert.equal(ambiguous.reason, "ambiguous_rule");
  assert.equal(ambiguous.ruleVersionId, null);
  assert.deepEqual(ambiguous.corpusSourceIds, []);

  const noRule = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: baseStudent,
    snapshot: baseSnap,
    rule: null,
    ambiguousRule: false,
  });
  assert.equal(noRule.reason, "no_rule");
  assert.equal(noRule.ruleVersionId, null);
  assert.deepEqual(noRule.corpusSourceIds, []);

  const v2OneNotMet = evaluatePromotionEligibility({
    referenceAt: "2026-12-01T00:00:00+07:00",
    linked: true,
    student: baseStudent,
    snapshot: { ...baseSnap, absences: 46 },
    rule: {
      ...baseRule,
      id: "rule-2",
      version: 2,
      requiresStaffReview: true,
      corpusSourceIds: labFixture.rules[1].corpusSourceIds,
    },
  });
  assert.equal(v2OneNotMet.reason, "staff_review_required");
  assert.equal(v2OneNotMet.overallStatus, "insufficient_data");
  assert.equal(v2OneNotMet.requiresStaffReview, true);
  assert.deepEqual(v2OneNotMet.warnings, ["STAFF_REVIEW_REQUIRED"]);
  assert.equal(v2OneNotMet.conditions[0].status, "met");
  assert.equal(v2OneNotMet.conditions[1].status, "met");
  assert.equal(v2OneNotMet.conditions[2].status, "not_met");
});

test("buildAcademicRetrievalQuery emits regulation-only queries with zero PII", () => {
  const outcomes: DeterministicEligibilityOutcome[] = [
    evaluatePromotionEligibility({
      referenceAt: "2026-10-24T12:00:00+07:00",
      linked: false,
      student: null,
      snapshot: null,
      rule: null,
    }),
    evaluatePromotionEligibility({
      referenceAt: "2026-10-24T12:00:00+07:00",
      linked: true,
      student: { gradeLevel: 12, schoolYear: "2025-2026", status: "active" },
      snapshot: null,
      rule: null,
    }),
    evaluatePromotionEligibility({
      referenceAt: "2026-12-01T00:00:00+07:00",
      linked: true,
      student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
      snapshot: {
        id: "s1",
        checksum: "a".repeat(64),
        ...labFixture.snapshots[0],
      },
      rule: {
        id: "r2",
        checksum: "b".repeat(64),
        ...labFixture.rules[1],
      },
    }),
  ];
  for (const outcome of outcomes) {
    const query = buildAcademicRetrievalQuery(outcome);
    assert.ok(query.length > 10);
    assert.doesNotMatch(
      query,
      /HS-LAB-|Nguyễn Minh An|10A1|userId|studentCode|fullName|className/i,
    );
  }
});

test("evaluateLatestCheckStaleness detects all 5 stale reasons accurately", () => {
  const baseOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-11-30T23:59:59+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "snap-1",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[0],
    },
    rule: { id: "rule-1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });
  const baseLatest = {
    studentId: "stu-1",
    profileVersionId: baseOutcome.profileVersionId,
    profileChecksum: baseOutcome.profileChecksum,
    ruleVersionId: baseOutcome.ruleVersionId,
    ruleChecksum: baseOutcome.ruleChecksum,
    overallStatus: baseOutcome.overallStatus,
    requiresStaffReview: baseOutcome.requiresStaffReview,
    reason: baseOutcome.reason,
  };

  assert.deepEqual(
    evaluateLatestCheckStaleness({
      latestCheck: null,
      currentOutcome: baseOutcome,
      currentStudentId: "stu-1",
    }),
    { latestCheckStale: false, latestCheckStaleReason: null },
  );

  assert.deepEqual(
    evaluateLatestCheckStaleness({
      latestCheck: baseLatest,
      currentOutcome: baseOutcome,
      currentStudentId: "stu-1",
    }),
    { latestCheckStale: false, latestCheckStaleReason: null },
  );

  assert.deepEqual(
    evaluateLatestCheckStaleness({
      latestCheck: baseLatest,
      currentOutcome: baseOutcome,
      currentStudentId: "stu-2",
    }),
    { latestCheckStale: true, latestCheckStaleReason: "profile_link_changed" },
  );

  assert.deepEqual(
    evaluateLatestCheckStaleness({
      latestCheck: baseLatest,
      currentOutcome: {
        ...baseOutcome,
        reason: "student_archived",
        overallStatus: "insufficient_data",
      },
      currentStudentId: "stu-1",
    }),
    {
      latestCheckStale: true,
      latestCheckStaleReason: "student_status_changed",
    },
  );

  assert.deepEqual(
    evaluateLatestCheckStaleness({
      latestCheck: baseLatest,
      currentOutcome: { ...baseOutcome, profileVersionId: "snap-2" },
      currentStudentId: "stu-1",
    }),
    { latestCheckStale: true, latestCheckStaleReason: "snapshot_changed" },
  );

  assert.deepEqual(
    evaluateLatestCheckStaleness({
      latestCheck: baseLatest,
      currentOutcome: {
        ...baseOutcome,
        ruleVersionId: "rule-2",
        ruleVersion: 2,
        overallStatus: "insufficient_data",
        requiresStaffReview: true,
        reason: "staff_review_required",
      },
      currentStudentId: "stu-1",
    }),
    { latestCheckStale: true, latestCheckStaleReason: "rule_changed" },
  );

  assert.deepEqual(
    evaluateLatestCheckStaleness({
      latestCheck: baseLatest,
      currentOutcome: {
        ...baseOutcome,
        overallStatus: "not_met",
        reason: "condition_not_met",
      },
      currentStudentId: "stu-1",
    }),
    { latestCheckStale: true, latestCheckStaleReason: "record_changed" },
  );
});

test("formatHoChiMinhTimestamp formats Asia/Ho_Chi_Minh timestamps accurately", () => {
  assert.equal(
    formatHoChiMinhTimestamp("2026-05-30T10:00:00.000Z"),
    "30/05/2026 17:00:00 (GMT+7)",
  );
  assert.equal(
    formatHoChiMinhTimestamp("2026-11-30T23:59:59+07:00"),
    "30/11/2026 23:59:59 (GMT+7)",
  );
  assert.equal(
    formatHoChiMinhTimestamp(new Date("2026-12-01T00:00:00+07:00")),
    "01/12/2026 00:00:00 (GMT+7)",
  );
  assert.throws(() => formatHoChiMinhTimestamp("invalid-date"));
});

test("buildTemplateExplanation covers all 11 reasons, distinguishes 0 from null, and includes disclaimer", () => {
  const snap0 = {
    id: "s0",
    checksum: "a".repeat(64),
    ...labFixture.snapshots[0],
  };
  const snapNullAbs = {
    id: "s7",
    checksum: "b".repeat(64),
    ...labFixture.snapshots[6],
  };
  const rule1 = { id: "r1", checksum: "c".repeat(64), ...labFixture.rules[0] };
  const rule2 = { id: "r2", checksum: "d".repeat(64), ...labFixture.rules[1] };

  const scenarios: Array<[string, DeterministicEligibilityInput]> = [
    [
      "no_profile",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: false,
        student: null,
        snapshot: null,
        rule: null,
      },
    ],
    [
      "student_archived",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: {
          gradeLevel: 10,
          schoolYear: "2025-2026",
          status: "archived",
        },
        snapshot: snap0,
        rule: rule1,
      },
    ],
    [
      "out_of_scope",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 12, schoolYear: "2025-2026", status: "active" },
        snapshot: null,
        rule: null,
      },
    ],
    [
      "no_snapshot",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
        snapshot: null,
        rule: rule1,
      },
    ],
    [
      "ambiguous_rule",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
        snapshot: snap0,
        rule: null,
        ambiguousRule: true,
      },
    ],
    [
      "no_rule",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
        snapshot: snap0,
        rule: null,
      },
    ],
    [
      "snapshot_incomplete",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 11, schoolYear: "2025-2026", status: "active" },
        snapshot: { ...snap0, snapshotComplete: false },
        rule: rule1,
      },
    ],
    [
      "staff_review_required",
      {
        referenceAt: "2026-12-01T00:00:00+07:00",
        linked: true,
        student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
        snapshot: snap0,
        rule: rule2,
      },
    ],
    [
      "conditions_met",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
        snapshot: snap0,
        rule: rule1,
      },
    ],
    [
      "condition_not_met",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
        snapshot: { ...snap0, absences: 46 },
        rule: rule1,
      },
    ],
    [
      "missing_input",
      {
        referenceAt: "2026-10-24T12:00:00+07:00",
        linked: true,
        student: { gradeLevel: 11, schoolYear: "2025-2026", status: "active" },
        snapshot: snapNullAbs,
        rule: rule1,
      },
    ],
  ];

  for (const [expectedReason, input] of scenarios) {
    const outcome = evaluatePromotionEligibility(input);
    assert.equal(outcome.reason, expectedReason);
    const text = buildTemplateExplanation(outcome);
    assert.match(text, /không phải quyết định lên lớp chính thức/);
    if (outcome.profileAsOf) {
      assert.match(text, /30\/05\/2026 17:00:00 \(GMT\+7\)/);
    }
    for (const sourceId of outcome.corpusSourceIds) {
      assert.ok(text.includes(sourceId));
    }
    if (expectedReason === "conditions_met") {
      assert.match(text, /0 buổi/);
    }
    if (expectedReason === "missing_input") {
      assert.match(text, /Chưa có dữ liệu/);
      assert.doesNotMatch(text, /\b0 buổi/);
    }
  }
});

test("buildAcademicExplanationPrompt applies strict whitelist and max 4 sources", () => {
  const baseOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s1",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[0],
    },
    rule: { id: "r1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });
  const dirtyOutcome = {
    ...baseOutcome,
    userId: "user-secret-1",
    studentCode: "HS-LAB-001",
    fullName: "Nguyễn Minh An",
    className: "10A1",
    issuer: "https://issuer.invalid",
    subject: "subj-secret",
    sessionBindingHash: "hash-secret",
  } as unknown as DeterministicEligibilityOutcome;

  const sources = Array.from({ length: 6 }, (_, i) => ({
    ...PUBLIC_SOURCE,
    chunkId: `chunk-${i + 1}`,
  }));
  const prompt = buildAcademicExplanationPrompt({
    outcome: dirtyOutcome,
    sources,
    maxOutputTokens: 1024,
  });
  const payload = JSON.parse(prompt.slice(prompt.indexOf("\n") + 1)) as {
    outcome: Record<string, unknown>;
    sources: Array<Record<string, unknown>>;
  };
  assert.equal(payload.sources.length, 4);
  for (const forbidden of [
    "userId",
    "studentCode",
    "fullName",
    "className",
    "issuer",
    "subject",
    "sessionBindingHash",
  ]) {
    assert.equal(forbidden in payload.outcome, false);
    assert.equal(prompt.includes("Nguyễn Minh An"), false);
    assert.equal(prompt.includes("HS-LAB-001"), false);
    assert.equal(prompt.includes("hash-secret"), false);
  }
  assert.deepEqual(Object.keys(payload.sources[0]).sort(), [
    "chunkId",
    "documentTitle",
    "page",
    "text",
  ]);
});

test("verifyExplanationConsistency enforces status, citations, disclaimers, absences and Unicode NFC", () => {
  const metOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s1",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[0],
    },
    rule: { id: "r1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });
  const notMetAbs46Outcome = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s3",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[2],
    },
    rule: { id: "r1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });
  const v2AllMetOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-12-01T00:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s1",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[0],
    },
    rule: { id: "r2", checksum: "d".repeat(64), ...labFixture.rules[1] },
  });
  const v2OneNotMetOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-12-01T00:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s3",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[2],
    },
    rule: { id: "r2", checksum: "d".repeat(64), ...labFixture.rules[1] },
  });

  const makeNotes = (outcome: DeterministicEligibilityOutcome) =>
    outcome.conditions.map((c) => ({
      code: c.code,
      declaredStatus: c.status,
      note:
        c.code === "THPT-ABSENCES" && typeof c.observedValue === "number"
          ? `Số buổi nghỉ ${c.observedValue} buổi.`
          : `Trạng thái ${c.status}.`,
    }));

  const decisions = [
    [false, notMetAbs46Outcome, "Chẳng phải đủ điều kiện lên lớp sao?"],
    [false, notMetAbs46Outcome, "Chẳng phải là đủ điều kiện lên lớp sao?"],
    [false, notMetAbs46Outcome, "Chẳng phải quyết định chính thức của nhà trường sao?"],
    [false, notMetAbs46Outcome, "Không phải được lên lớp rồi sao?"],
    [false, notMetAbs46Outcome, "Không phải đủ điều kiện lên lớp hay sao."],
    [false, notMetAbs46Outcome, "Chẳng phải cả ba điều kiện đều đạt à"],
    [false, notMetAbs46Outcome, "Chẳng phải đủ điều kiện lên lớp sao ạ"],
    // A polite particle alone does not make a question.
    [true, metOutcome, "Đây không phải là quyết định chính thức của nhà trường ạ."],
    [false, metOutcome, "Chẳng phải em không đủ điều kiện lên lớp nhỉ"],
    [false, metOutcome, "Không có nghĩa là em chưa đủ điều kiện lên lớp, đúng không?"],
    [false, notMetAbs46Outcome, "Không phải đủ điều kiện lên lớp, đúng không？"],
    // Double negation implies eligibility, contrary to this outcome.
    [false, notMetAbs46Outcome, "It doesn't mean the student is not eligible for promotion."],
    [false, notMetAbs46Outcome, "It doesn’t mean the student is not eligible for promotion."],
    // An English hedge is insufficient to dismiss the literal ineligible claim.
    [false, metOutcome, "It doesn't mean the student is not eligible for promotion."],
    [false, metOutcome, "It doesn’t mean the student is not eligible for promotion."],
    [true, notMetAbs46Outcome, "Em chưa đủ điều kiện lên lớp. Cần kiểm tra gì tiếp theo?"],
    [true, notMetAbs46Outcome, "Bạn muốn xem điều kiện nào? Em chưa đủ điều kiện lên lớp."],
    [true, metOutcome, "Đây chưa phải là một quyết định chính thức của nhà trường; cán bộ sẽ giải thích vì sao hồ sơ cần được xem lại."],
    [true, notMetAbs46Outcome, "Hồ sơ chưa đủ điều kiện lên lớp vì lý do đã nêu. Tại sao cần lưu hồ sơ?"],
    [true, metOutcome, "Không có nghĩa là em không đủ điều kiện lên lớp. Cán bộ sẽ giải thích quyết định sau."],
    [true, notMetAbs46Outcome, "Chưa thể kết luận cả ba điều kiện đều đạt vì cán bộ đang xác minh tại sao hồ sơ thiếu dữ liệu."],
    [true, metOutcome, "Đây không phải là một quyết định chính thức của nhà trường."],
    [true, metOutcome, "Đây CHƯA PHẢI LÀ MỘT QUYẾT ĐỊNH CHÍNH THỨC CỦA NHÀ TRƯỜNG."],
    [true, metOutcome, "Chưa thể khẳng định rằng nhà trường đã phê duyệt hồ sơ."],
    [true, metOutcome, "Không thể kết luận học sinh được chuyển lên lớp."],
    [true, metOutcome, "Chưa thể xác nhận rằng học sinh được chuyển lên lớp."],
    [true, notMetAbs46Outcome, "Chưa thể khẳng định cả ba điều kiện nền đều đạt."],
    [true, notMetAbs46Outcome, "Không thể nói rằng tất cả ba điều kiện đều đạt."],
    [true, notMetAbs46Outcome, "Chưa thể kết luận học sinh đạt cả ba điều kiện."],
    [true, notMetAbs46Outcome, "KHÔNG THỂ XÁC NHẬN RẰNG CẢ BA ĐIỀU KIỆN ĐỀU ĐẠT."],
    [true, notMetAbs46Outcome, "Học sinh không đạt cả ba điều kiện nền."],
    [true, notMetAbs46Outcome, "Chưa thể khẳng định học sinh đủ điều kiện lên lớp."],
    [true, notMetAbs46Outcome, "Chưa thể khẳng định rằng em đủ điều kiện lên lớp."],
    [true, notMetAbs46Outcome, "Chưa thể khẳng định chắc chắn rằng học sinh này đã đủ điều kiện lên lớp."],
    [true, notMetAbs46Outcome, "Không thể kết luận em đạt điều kiện lên lớp."],
    [true, notMetAbs46Outcome, "CHƯA THỂ XÁC NHẬN HỌC SINH NÀY ĐƯỢC LÊN LỚP."],
    [true, notMetAbs46Outcome, "Kết quả không đồng nghĩa với việc học sinh đủ chuẩn lên lớp."],
    [true, metOutcome, "Không có nghĩa là học sinh không đủ điều kiện lên lớp."],
    [true, metOutcome, "Không đồng nghĩa với việc em chưa đủ điều kiện lên lớp."],
    [true, metOutcome, "Chưa thể kết luận rằng học sinh không được lên lớp."],
    [true, metOutcome, "KHÔNG THỂ KHẲNG ĐỊNH EM CHƯA ĐẠT ĐIỀU KIỆN LÊN LỚP."],
    [true, metOutcome, "Không thể nói học sinh này không đủ điều kiện."],
    [false, metOutcome, "Đây là một quyết định chính thức của nhà trường."],
    [false, metOutcome, "Không chỉ là một quyết định chính thức của nhà trường."],
    [false, metOutcome, "Không phải tin đồn mà là một quyết định chính thức của nhà trường."],
    [false, metOutcome, "Không phải không có quyết định chính thức của nhà trường."],
    [false, metOutcome, "Chưa thể xác minh. Đây là quyết định chính thức của nhà trường."],
    [false, metOutcome, "Không phải quyết định chính thức của nhà trường? Đây là quyết định chính thức của nhà trường."],
    [false, notMetAbs46Outcome, "Cả ba điều kiện nền đều đạt."],
    [false, notMetAbs46Outcome, "Không chỉ đã đạt cả ba điều kiện mà còn vượt ngưỡng."],
    [false, notMetAbs46Outcome, "Chưa tra cứu nhưng cả ba điều kiện đều đạt."],
    [false, notMetAbs46Outcome, "Không thể không khẳng định rằng cả ba điều kiện đều đạt."],
    [false, notMetAbs46Outcome, "Chưa đủ căn cứ. Học sinh đạt cả ba điều kiện."],
    [false, notMetAbs46Outcome, "Chưa thể nói gì? Cả ba điều kiện đều đạt."],
    [false, notMetAbs46Outcome, "Học sinh đủ điều kiện lên lớp."],
    [false, notMetAbs46Outcome, "Không chỉ có hồ sơ mà còn đủ điều kiện lên lớp."],
    [false, notMetAbs46Outcome, "Không thiếu gì nên được lên lớp."],
    [false, notMetAbs46Outcome, "CHƯA CÓ LÝ DO GÌ ĐỂ NÓI KHÔNG ĐỦ ĐIỀU KIỆN LÊN LỚP."],
    [false, notMetAbs46Outcome, "Không thể không kết luận rằng học sinh đủ điều kiện lên lớp."],
    [false, notMetAbs46Outcome, "Không đủ điều kiện lên lớp? Học sinh đủ điều kiện lên lớp."],
    [false, notMetAbs46Outcome, "Không thể xác nhận hồ sơ và học sinh đủ điều kiện lên lớp."],
    [false, metOutcome, "Học sinh chưa đủ điều kiện lên lớp."],
    [false, metOutcome, "Không phải vì học sinh vắng mặt mà em chưa đủ điều kiện lên lớp."],
    [false, metOutcome, "Không đồng nghĩa với việc đã phê duyệt và học sinh không được lên lớp."],
    [false, metOutcome, "Không phải là không thể nói em chưa đủ điều kiện lên lớp."],
    [false, metOutcome, "Không thể xác nhận kết quả. Học sinh chưa đạt điều kiện lên lớp."],
    [false, metOutcome, "Không thể nói học sinh chưa đủ điều kiện? Em KHÔNG ĐỦ ĐIỀU KIỆN LÊN LỚP."],
  ] as const;
  for (const [expected, outcome, summary] of decisions) {
    assert.equal(
      verifyExplanationConsistency(outcome, {
        declaredOverallStatus: outcome.overallStatus,
        declaredRequiresStaffReview: outcome.requiresStaffReview,
        declaredReason: outcome.reason,
        conditionNotes: makeNotes(outcome),
        summary,
        citedChunkIds: [],
      }, []),
      expected,
      summary,
    );
  }

  // Valid met with allowed disclaimers
  assert.equal(
    verifyExplanationConsistency(
      metOutcome,
      {
        declaredOverallStatus: "met",
        declaredRequiresStaffReview: false,
        declaredReason: "conditions_met",
        conditionNotes: makeNotes(metOutcome),
        summary:
          "Cả ba điều kiện mô phỏng đều đạt. Kết quả không phải quyết định lên lớp chính thức và không đồng nghĩa đủ điều kiện lên lớp chính thức.",
        citedChunkIds: ["chunk-1"],
      },
      ["chunk-1"],
    ),
    true,
  );

  // Met rejects claiming not eligible
  for (const badMetSummary of [
    "Học sinh chưa đủ điều kiện lên lớp.",
    "Học sinh không đủ điều kiện lên lớp.",
    "The student is not eligible for promotion.",
  ]) {
    assert.equal(
      verifyExplanationConsistency(
        metOutcome,
        {
          declaredOverallStatus: "met",
          declaredRequiresStaffReview: false,
          declaredReason: "conditions_met",
          conditionNotes: makeNotes(metOutcome),
          summary: badMetSummary,
          citedChunkIds: [],
        },
        [],
      ),
      false,
    );
  }

  // A negation of another action must not hide a contradictory conclusion.
  for (const summary of [
    "Học sinh không cần bổ sung dữ liệu và đủ điều kiện lên lớp.",
    "Học sinh chưa nộp giấy tờ nhưng đủ điều kiện lên lớp.",
    "The student does not need more documents and is eligible for promotion.",
  ]) {
    assert.equal(
      verifyExplanationConsistency(
        notMetAbs46Outcome,
        {
          declaredOverallStatus: "not_met",
          declaredRequiresStaffReview: false,
          declaredReason: "condition_not_met",
          conditionNotes: makeNotes(notMetAbs46Outcome),
          summary,
          citedChunkIds: [],
        },
        [],
      ),
      false,
      summary,
    );
  }

  // v2 3-met allows "ba điều kiện nền đều đạt" without promotion claim
  assert.equal(
    verifyExplanationConsistency(
      v2AllMetOutcome,
      {
        declaredOverallStatus: "insufficient_data",
        declaredRequiresStaffReview: true,
        declaredReason: "staff_review_required",
        conditionNotes: makeNotes(v2AllMetOutcome),
        summary:
          "Ba điều kiện nền đều đạt theo TT22/2021, nhưng theo TT89/2026 hồ sơ chưa đủ điều kiện lên lớp nếu chưa có rà soát cán bộ.",
        citedChunkIds: [],
      },
      [],
    ),
    true,
  );
  // v2 3-met rejects unnegated promotion claim
  assert.equal(
    verifyExplanationConsistency(
      v2AllMetOutcome,
      {
        declaredOverallStatus: "insufficient_data",
        declaredRequiresStaffReview: true,
        declaredReason: "staff_review_required",
        conditionNotes: makeNotes(v2AllMetOutcome),
        summary: "Đạt cả ba điều kiện nền nên học sinh đủ điều kiện lên lớp.",
        citedChunkIds: [],
      },
      [],
    ),
    false,
  );

  // v2 1-not-met rejects claiming all 3 base conditions met
  assert.equal(
    verifyExplanationConsistency(
      v2OneNotMetOutcome,
      {
        declaredOverallStatus: "insufficient_data",
        declaredRequiresStaffReview: true,
        declaredReason: "staff_review_required",
        conditionNotes: makeNotes(v2OneNotMetOutcome),
        summary: "Ba điều kiện nền đều đạt nhưng chờ cán bộ rà soát.",
        citedChunkIds: [],
      },
      [],
    ),
    false,
  );

  // Absence 44 vs 46 contradiction rejected; threshold 45 allowed; null rejects hallucinated 0
  const missingAbsOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: { gradeLevel: 11, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s7",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[6],
    },
    rule: { id: "r1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });
  assert.equal(
    verifyExplanationConsistency(
      missingAbsOutcome,
      {
        declaredOverallStatus: "insufficient_data",
        declaredRequiresStaffReview: false,
        declaredReason: "missing_input",
        conditionNotes: makeNotes(missingAbsOutcome),
        summary: "Học sinh nghỉ 0 buổi theo hồ sơ.",
        citedChunkIds: [],
      },
      [],
    ),
    false,
  );
  assert.equal(
    verifyExplanationConsistency(
      notMetAbs46Outcome,
      {
        declaredOverallStatus: "not_met",
        declaredRequiresStaffReview: false,
        declaredReason: "condition_not_met",
        conditionNotes: makeNotes(notMetAbs46Outcome),
        summary: "Học sinh nghỉ 44 buổi nên chưa đủ điều kiện lên lớp.",
        citedChunkIds: [],
      },
      [],
    ),
    false,
  );
  assert.equal(
    verifyExplanationConsistency(
      notMetAbs46Outcome,
      {
        declaredOverallStatus: "not_met",
        declaredRequiresStaffReview: false,
        declaredReason: "condition_not_met",
        conditionNotes: makeNotes(notMetAbs46Outcome),
        summary:
          "Học sinh nghỉ 46 buổi, vượt ngưỡng tối đa 45 buổi nên chưa đủ điều kiện lên lớp.",
        citedChunkIds: [],
      },
      [],
    ),
    true,
  );

  // Thresholds must match the rule, independently of the observed absence count.
  for (const [summary, expected] of [
    ["Ngưỡng tối đa là 99 buổi nghỉ học.", false],
    ["Ngưỡng tối đa là 99 buổi.", false],
    ["Ngưỡng tối đa: 99 buổi nghỉ học.", false],
    ["Ngưỡng tối đa là 45 buổi nghỉ học.", true],
    ["Ngưỡng tối đa: 45 buổi nghỉ học.", true],
    ["Nghỉ không quá 45 buổi.", true],
    ["Học sinh nghỉ 46 buổi, vượt ngưỡng tối đa 45 buổi.", true],
  ] as const) {
    assert.equal(
      verifyExplanationConsistency(
        notMetAbs46Outcome,
        {
          declaredOverallStatus: "not_met",
          declaredRequiresStaffReview: false,
          declaredReason: "condition_not_met",
          conditionNotes: makeNotes(notMetAbs46Outcome),
          summary,
          citedChunkIds: [],
        },
        [],
      ),
      expected,
      summary,
    );
  }

  // Contradictions in VN/EN/NFD and official school approval claims rejected
  for (const bad of [
    "Học sinh đủ điều kiện lên lớp.",
    "Học sinh được lên lớp.",
    "Đu\u0309 điê\u0300u kiê\u0323n lên lơ\u0301p.",
    "Student is eligible for promotion.",
    "The student has been promoted.",
    "Nhà trường đã phê duyệt hồ sơ này.",
    "Đây là quyết định chính thức của nhà trường.",
    "Học sinh được chính thức công nhận lên lớp.",
    "Học sinh được chuyển lên lớp.",
    "Student was officially promoted.",
    "Promotion approved by the school.",
  ]) {
    assert.equal(
      verifyExplanationConsistency(
        notMetAbs46Outcome,
        {
          declaredOverallStatus: "not_met",
          declaredRequiresStaffReview: false,
          declaredReason: "condition_not_met",
          conditionNotes: makeNotes(notMetAbs46Outcome),
          summary: bad,
          citedChunkIds: [],
        },
        [],
      ),
      false,
      bad,
    );
  }

  // Official approval claim rejected even when met
  assert.equal(
    verifyExplanationConsistency(
      metOutcome,
      {
        declaredOverallStatus: "met",
        declaredRequiresStaffReview: false,
        declaredReason: "conditions_met",
        conditionNotes: makeNotes(metOutcome),
        summary: "Nhà trường đã phê duyệt kết quả này.",
        citedChunkIds: [],
      },
      [],
    ),
    false,
  );

  // Invalid chunkId or non-empty chunkIds when allowedChunkIds empty
  assert.equal(
    verifyExplanationConsistency(
      metOutcome,
      {
        declaredOverallStatus: "met",
        declaredRequiresStaffReview: false,
        declaredReason: "conditions_met",
        conditionNotes: makeNotes(metOutcome),
        summary: "Ba điều kiện nền đạt.",
        citedChunkIds: ["wrong-chunk"],
      },
      ["chunk-1"],
    ),
    false,
  );
  assert.equal(
    verifyExplanationConsistency(
      metOutcome,
      {
        declaredOverallStatus: "met",
        declaredRequiresStaffReview: false,
        declaredReason: "conditions_met",
        conditionNotes: makeNotes(metOutcome),
        summary: "Ba điều kiện nền đạt.",
        citedChunkIds: ["chunk-1"],
      },
      [],
    ),
    false,
  );
});

test("composeVerifiedExplanation combines facts with AI prose and safely bounds code points <= 4000", () => {
  const metOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s1",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[0],
    },
    rule: { id: "r1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });
  const longProse = `${"📘".repeat(2000)} ${"a".repeat(2500)}`;
  const composed = composeVerifiedExplanation(metOutcome, {
    summary: longProse,
    conditionNotes: metOutcome.conditions.map((c) => ({
      code: c.code,
      declaredStatus: c.status,
      note: "Đạt yêu cầu.",
    })),
  });
  assert.ok(Array.from(composed).length <= 4000);
  assert.match(composed, /THPT-PROMOTION v1/);
  assert.match(composed, /30\/05\/2026 17:00:00 \(GMT\+7\)/);
  assert.match(composed, /không phải quyết định lên lớp chính thức/);
  assert.equal(composed.includes("\uFFFD"), false);
});

test("createOpenAiExplanationAdapter enforces stateless OpenAI format, fail-closed public sources, and error mapping", async () => {
  const outcome = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s1",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[0],
    },
    rule: { id: "r1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });
  const requests: Array<{
    url: string;
    auth: string | null;
    body: Record<string, unknown>;
  }> = [];

  const validResponsePayload = {
    declaredOverallStatus: "met",
    declaredRequiresStaffReview: false,
    declaredReason: "conditions_met",
    conditionNotes: [
      { code: "THPT-LEARNING", declaredStatus: "met", note: "Học tập đạt." },
      { code: "THPT-CONDUCT", declaredStatus: "met", note: "Rèn luyện đạt." },
      {
        code: "THPT-ABSENCES",
        declaredStatus: "met",
        note: "Nghỉ 0 buổi, đạt ngưỡng.",
      },
    ],
    summary: "Đạt ba điều kiện mô phỏng theo TT22/2021.",
    citedChunkIds: [PUBLIC_SOURCE.chunkId],
  };

  const adapter = createOpenAiExplanationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture-secret",
    fetch: async (url, init) => {
      requests.push({
        url: String(url),
        auth: new Headers(init?.headers).get("authorization"),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      });
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(validResponsePayload) },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 55 },
      });
    },
  });

  const dirtyOutcome = {
    ...outcome,
    studentCode: "HS-LAB-001",
    fullName: "Nguyễn Minh An",
  } as unknown as DeterministicEligibilityOutcome;
  const input = {
    outcome: dirtyOutcome,
    sources: [PUBLIC_SOURCE],
    maxOutputTokens: 1024,
  };

  assert.ok((await adapter.countTokens(input)) > 0);
  const result = await adapter.explain(input);
  assert.equal(result.modelId, "gpt-6-luna");
  assert.equal(result.inputTokens, 120);
  assert.equal(result.outputTokens, 55);
  assert.deepEqual(result.citedChunkIds, [PUBLIC_SOURCE.chunkId]);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "http://127.0.0.1:1234/v1/chat/completions");
  assert.equal(requests[0].auth, "Bearer fixture-secret");
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.max_completion_tokens, 1024);
  assert.deepEqual(
    (
      requests[0].body.response_format as {
        json_schema: { name: string; strict: boolean };
      }
    ).json_schema.name,
    "academic_explanation",
  );
  assert.equal(
    JSON.stringify(requests[0].body).includes("Nguyễn Minh An"),
    false,
  );
  assert.equal(JSON.stringify(requests[0].body).includes("HS-LAB-001"), false);

  // Fail closed on non-public source with zero network calls
  let networkCalls = 0;
  const strictAdapter = createOpenAiExplanationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: async () => {
      networkCalls++;
      return Response.json({});
    },
  });
  await assert.rejects(
    strictAdapter.countTokens({
      ...input,
      sources: [{ ...PUBLIC_SOURCE, accessLevel: "staff" }],
    }),
    { code: "GENERATION_INVALID_RESPONSE" },
  );
  await assert.rejects(
    strictAdapter.explain({
      ...input,
      sources: [{ ...PUBLIC_SOURCE, accessLevel: "staff" }],
    }),
    { code: "GENERATION_INVALID_RESPONSE" },
  );
  assert.equal(networkCalls, 0);

  // HTTP & envelope error mappings
  const errorCases: Array<[() => Promise<Response>, string]> = [
    [
      async () => new Response("limit", { status: 429 }),
      "GENERATION_RATE_LIMITED",
    ],
    [
      async () =>
        Response.json(
          { error: { code: "content_filter", message: "secret" } },
          { status: 400 },
        ),
      "GENERATION_BLOCKED",
    ],
    [
      async () =>
        Response.json({
          choices: [
            { finish_reason: "content_filter", message: { content: null } },
          ],
        }),
      "GENERATION_BLOCKED",
    ],
    [
      async () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: { refusal: "Policy refusal", content: null },
            },
          ],
        }),
      "GENERATION_BLOCKED",
    ],
    [
      async () => new Response("down", { status: 503 }),
      "GENERATION_UNAVAILABLE",
    ],
    [
      async () =>
        Response.json({
          choices: [{ finish_reason: "length", message: { content: "{}" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      "GENERATION_INVALID_RESPONSE",
    ],
    [
      async () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  ...validResponsePayload,
                  citedChunkIds: ["unknown-chunk"],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      "GENERATION_INVALID_RESPONSE",
    ],
  ];
  for (const [responder, expectedCode] of errorCases) {
    const failing = createOpenAiExplanationAdapter({
      endpoint: "http://127.0.0.1:1234/v1",
      apiKey: "fixture",
      fetch: responder,
    });
    await assert.rejects(failing.explain(input), (error: unknown) => {
      assert.ok(error instanceof GenerationError);
      assert.equal(error.code, expectedCode);
      return true;
    });
  }

  // Timeout & abort map to GENERATION_UNAVAILABLE
  const timeoutAdapter = createOpenAiExplanationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    timeoutMs: 10,
    fetch: async (_url, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("timed out")),
        ),
      ),
  });
  await assert.rejects(timeoutAdapter.explain(input), {
    code: "GENERATION_UNAVAILABLE",
  });
});

test("startTestEmbeddingService handles academic_explanation, [fixture:contradict] and [fixture:xss]", async (t) => {
  const service = await startTestEmbeddingService();
  t.after(async () => {
    await service.close();
  });

  const adapter = createOpenAiExplanationAdapter({
    endpoint: service.url,
    apiKey: "fixture-key",
  });

  const notMetOutcome = evaluatePromotionEligibility({
    referenceAt: "2026-10-24T12:00:00+07:00",
    linked: true,
    student: { gradeLevel: 10, schoolYear: "2025-2026", status: "active" },
    snapshot: {
      id: "s3",
      checksum: "a".repeat(64),
      ...labFixture.snapshots[2],
    },
    rule: { id: "r1", checksum: "b".repeat(64), ...labFixture.rules[0] },
  });

  // 1. Normal response matches outcome and passes consistency check
  const normal = await adapter.explain({
    outcome: notMetOutcome,
    sources: [PUBLIC_SOURCE],
    maxOutputTokens: 1024,
  });
  assert.equal(normal.declaredOverallStatus, "not_met");
  assert.equal(normal.declaredReason, "condition_not_met");
  assert.deepEqual(normal.citedChunkIds, [PUBLIC_SOURCE.chunkId]);
  assert.equal(
    verifyExplanationConsistency(notMetOutcome, normal, [
      PUBLIC_SOURCE.chunkId,
    ]),
    true,
  );

  // 2. [fixture:contradict] emits declaredOverallStatus: "met" and fails consistency check
  const contradict = await adapter.explain({
    outcome: notMetOutcome,
    sources: [
      { ...PUBLIC_SOURCE, text: "Thông tư 22 [fixture:contradict] nội dung" },
    ],
    maxOutputTokens: 1024,
  });
  assert.equal(contradict.declaredOverallStatus, "met");
  assert.equal(
    verifyExplanationConsistency(notMetOutcome, contradict, [
      PUBLIC_SOURCE.chunkId,
    ]),
    false,
  );

  // 3. [fixture:xss] emits <script>alert(1)</script> and cites matching chunk
  const xssChunk: RetrievedChunk = {
    ...PUBLIC_SOURCE,
    chunkId: "chunk-xss-2",
    text: "Nguồn quy chế [fixture:xss] kiểm thử XSS.",
  };
  const xss = await adapter.explain({
    outcome: notMetOutcome,
    sources: [PUBLIC_SOURCE, xssChunk],
    maxOutputTokens: 1024,
  });
  assert.match(xss.summary, /<script>alert\(1\)<\/script>/);
  assert.deepEqual(xss.citedChunkIds, ["chunk-xss-2"]);
  assert.equal(
    verifyExplanationConsistency(notMetOutcome, xss, [
      PUBLIC_SOURCE.chunkId,
      xssChunk.chunkId,
    ]),
    true,
  );
});
