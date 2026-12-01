import {
  computeAcademicRecordChecksum,
  normalizeIsoTimestamp,
  type AcademicCheckReason,
  type AcademicConditionResultDto,
  type AcademicStaleReason,
  type ConditionStatus,
  type DeterministicEligibilityInput,
  type DeterministicEligibilityOutcome,
  type ThptConditionCode,
  type ThptGradeLevel,
  type ThptPromotableGradeLevel,
  type ThptRating,
  type ThptRuleVersionFixture,
  type ThptSnapshotFixture,
  type ThptSnapshotPhase,
} from "../contracts/academic.ts";

export const THPT_CONDITION_TITLES: Record<ThptConditionCode, string> = {
  "THPT-LEARNING": "Kết quả học tập cả năm",
  "THPT-CONDUCT": "Kết quả rèn luyện cả năm",
  "THPT-ABSENCES": "Số buổi nghỉ trong năm học",
};

const RATING_RANK: Record<ThptRating, number> = {
  chua_dat: 0,
  dat: 1,
  kha: 2,
  tot: 3,
};

const DEFAULT_FALLBACK_SOURCES = [
  "MOET-22-2021",
  "MOET-GUIDANCE-2025",
] as const;

const OUT_OF_SCOPE_SOURCES = [
  "MOET-22-2021",
  "MOET-24-2024",
  "MOET-13-2026",
] as const;

export type SnapshotDbRow = {
  student_code: string;
  school_year: string;
  grade_level: number;
  version: number;
  as_of: Date;
  phase: ThptSnapshotPhase;
  learning_rating: ThptRating | null;
  conduct_rating: ThptRating | null;
  absences: number | null;
  snapshot_complete: boolean;
};

export type RuleDbRow = {
  rule_set_code: string;
  version: number;
  applicable_grades: readonly number[];
  effective_from: Date;
  effective_to: Date | null;
  max_absences: number;
  min_learning_rating: "dat";
  min_conduct_rating: "dat";
  requires_staff_review: boolean;
  corpus_source_ids: readonly string[];
  verified_by: string;
  verified_at: Date;
};

export function aggregateEligibility(
  statuses: readonly ConditionStatus[],
): ConditionStatus {
  if (statuses.length === 0) return "insufficient_data";
  if (statuses.includes("not_met")) return "not_met";
  if (statuses.includes("insufficient_data")) return "insufficient_data";
  return "met";
}

export function selectApplicableSnapshot<
  T extends { schoolYear: string; asOf: Date; version: number },
>(snapshots: readonly T[], schoolYear: string, referenceAt: Date): T | null {
  if (!(referenceAt instanceof Date) || !Number.isFinite(referenceAt.getTime()))
    throw new Error("Invalid referenceAt");
  const refMs = referenceAt.getTime();
  let best: T | null = null;
  for (const snapshot of snapshots) {
    if (snapshot.schoolYear !== schoolYear) continue;
    if (
      !(snapshot.asOf instanceof Date) ||
      !Number.isFinite(snapshot.asOf.getTime())
    )
      throw new Error("Invalid snapshot asOf");
    if (snapshot.asOf.getTime() > refMs) continue;
    if (
      best === null ||
      snapshot.asOf.getTime() > best.asOf.getTime() ||
      (snapshot.asOf.getTime() === best.asOf.getTime() &&
        snapshot.version > best.version)
    ) {
      best = snapshot;
    }
  }
  return best;
}

export function selectApplicableRule<
  T extends {
    applicableGrades: readonly number[];
    effectiveFrom: Date;
    effectiveTo: Date | null;
  },
>(
  rules: readonly T[],
  gradeLevel: ThptGradeLevel,
  referenceAt: Date,
): { rule: T | null; ambiguous: boolean } {
  if (!(referenceAt instanceof Date) || !Number.isFinite(referenceAt.getTime()))
    throw new Error("Invalid referenceAt");
  if (gradeLevel !== 10 && gradeLevel !== 11) {
    return { rule: null, ambiguous: false };
  }
  const refMs = referenceAt.getTime();
  const matching: T[] = [];
  for (const rule of rules) {
    if (!rule.applicableGrades.includes(gradeLevel)) continue;
    if (
      !(rule.effectiveFrom instanceof Date) ||
      !Number.isFinite(rule.effectiveFrom.getTime())
    ) {
      throw new Error("Invalid rule effectiveFrom");
    }
    if (
      rule.effectiveTo !== null &&
      (!(rule.effectiveTo instanceof Date) ||
        !Number.isFinite(rule.effectiveTo.getTime()))
    ) {
      throw new Error("Invalid rule effectiveTo");
    }
    const fromMs = rule.effectiveFrom.getTime();
    const toMs =
      rule.effectiveTo === null ? Infinity : rule.effectiveTo.getTime();
    if (fromMs <= refMs && refMs < toMs) {
      matching.push(rule);
    }
  }
  if (matching.length > 1) return { rule: null, ambiguous: true };
  if (matching.length === 1) return { rule: matching[0], ambiguous: false };
  return { rule: null, ambiguous: false };
}

export function resolveAcademicReferenceAt(
  fallbackNow: Date,
  env: Record<string, string | undefined> = process.env,
): Date {
  if (!(fallbackNow instanceof Date) || !Number.isFinite(fallbackNow.getTime()))
    throw new Error("Invalid fallbackNow");
  const raw = env?.ACADEMIC_REFERENCE_AT?.trim();
  if (!raw) return fallbackNow;
  const iso = normalizeIsoTimestamp(raw, "ACADEMIC_REFERENCE_AT");
  return new Date(iso);
}

export function mapSnapshotRowToFixture(
  row: SnapshotDbRow,
): ThptSnapshotFixture {
  const grade = Number(row.grade_level);
  if (grade !== 10 && grade !== 11 && grade !== 12) {
    throw new Error("Invalid snapshot grade_level");
  }
  if (!(row.as_of instanceof Date) || !Number.isFinite(row.as_of.getTime())) {
    throw new Error("Invalid snapshot as_of");
  }
  return {
    studentCode: row.student_code,
    schoolYear: row.school_year,
    gradeLevel: grade,
    version: Number(row.version),
    asOf: row.as_of.toISOString(),
    phase: row.phase,
    learningRating: row.learning_rating,
    conductRating: row.conduct_rating,
    absences: row.absences === null ? null : Number(row.absences),
    snapshotComplete: Boolean(row.snapshot_complete),
  };
}

export function mapRuleRowToFixture(row: RuleDbRow): ThptRuleVersionFixture {
  if (
    !(row.effective_from instanceof Date) ||
    !Number.isFinite(row.effective_from.getTime())
  ) {
    throw new Error("Invalid rule effective_from");
  }
  if (
    row.effective_to !== null &&
    (!(row.effective_to instanceof Date) ||
      !Number.isFinite(row.effective_to.getTime()))
  ) {
    throw new Error("Invalid rule effective_to");
  }
  if (
    !(row.verified_at instanceof Date) ||
    !Number.isFinite(row.verified_at.getTime())
  ) {
    throw new Error("Invalid rule verified_at");
  }
  const applicableGrades = row.applicable_grades.map((g) => {
    const grade = Number(g);
    if (grade !== 10 && grade !== 11) {
      throw new Error("Invalid rule applicable_grades");
    }
    return grade as ThptPromotableGradeLevel;
  });
  return {
    ruleSetCode: row.rule_set_code,
    version: Number(row.version),
    applicableGrades,
    effectiveFrom: row.effective_from.toISOString(),
    effectiveTo: row.effective_to ? row.effective_to.toISOString() : null,
    maxAbsences: Number(row.max_absences),
    minLearningRating: row.min_learning_rating,
    minConductRating: row.min_conduct_rating,
    requiresStaffReview: Boolean(row.requires_staff_review),
    corpusSourceIds: [...row.corpus_source_ids],
    verifiedBy: row.verified_by,
    verifiedAt: row.verified_at.toISOString(),
  };
}

export function verifySnapshotRowChecksum(
  row: SnapshotDbRow & { checksum: string },
): boolean {
  if (typeof row.checksum !== "string" || !/^[0-9a-f]{64}$/.test(row.checksum))
    return false;
  try {
    return (
      computeAcademicRecordChecksum(mapSnapshotRowToFixture(row)) ===
      row.checksum
    );
  } catch {
    return false;
  }
}

export function verifyRuleRowChecksum(
  row: RuleDbRow & { checksum: string },
): boolean {
  if (typeof row.checksum !== "string" || !/^[0-9a-f]{64}$/.test(row.checksum))
    return false;
  try {
    return (
      computeAcademicRecordChecksum(mapRuleRowToFixture(row)) === row.checksum
    );
  } catch {
    return false;
  }
}

function buildInsufficientConditions(
  rule: DeterministicEligibilityInput["rule"],
): AcademicConditionResultDto[] {
  const sourceIds = rule ? [...rule.corpusSourceIds] : [];
  return [
    {
      code: "THPT-LEARNING",
      title: THPT_CONDITION_TITLES["THPT-LEARNING"],
      status: "insufficient_data",
      observedValue: null,
      requiredValue: rule ? rule.minLearningRating : null,
      sourceIds: [...sourceIds],
    },
    {
      code: "THPT-CONDUCT",
      title: THPT_CONDITION_TITLES["THPT-CONDUCT"],
      status: "insufficient_data",
      observedValue: null,
      requiredValue: rule ? rule.minConductRating : null,
      sourceIds: [...sourceIds],
    },
    {
      code: "THPT-ABSENCES",
      title: THPT_CONDITION_TITLES["THPT-ABSENCES"],
      status: "insufficient_data",
      observedValue: null,
      requiredValue: rule ? rule.maxAbsences : null,
      sourceIds: [...sourceIds],
    },
  ];
}

function evaluateRatingCondition(
  observed: ThptRating | null,
  minimum: "dat",
): ConditionStatus {
  if (observed === null) return "insufficient_data";
  return RATING_RANK[observed] >= RATING_RANK[minimum] ? "met" : "not_met";
}

export function evaluatePromotionEligibility(
  input: DeterministicEligibilityInput,
): DeterministicEligibilityOutcome {
  const referenceAt = normalizeIsoTimestamp(input.referenceAt, "referenceAt");

  if (!input.linked || !input.student) {
    return {
      referenceAt,
      schoolYear: null,
      profileVersionId: null,
      profileVersion: null,
      profileAsOf: null,
      profileChecksum: null,
      ruleVersionId: null,
      ruleSetCode: null,
      ruleVersion: null,
      ruleChecksum: null,
      maxAbsences: null,
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "no_profile",
      conditions: buildInsufficientConditions(null),
      corpusSourceIds: [],
      warnings: [],
    };
  }

  const snapshot = input.snapshot;
  const schoolYear = snapshot?.schoolYear ?? input.student.schoolYear;
  const profileVersionId = snapshot?.id ?? null;
  const profileVersion = snapshot?.version ?? null;
  const profileAsOf = snapshot
    ? normalizeIsoTimestamp(snapshot.asOf, "snapshot asOf")
    : null;
  const profileChecksum = snapshot?.checksum ?? null;
  const effectiveRule = input.ambiguousRule ? null : input.rule;

  if (input.student.status === "archived") {
    return {
      referenceAt,
      schoolYear,
      profileVersionId,
      profileVersion,
      profileAsOf,
      profileChecksum,
      ruleVersionId: effectiveRule?.id ?? null,
      ruleSetCode: effectiveRule?.ruleSetCode ?? null,
      ruleVersion: effectiveRule?.version ?? null,
      ruleChecksum: effectiveRule?.checksum ?? null,
      maxAbsences: effectiveRule?.maxAbsences ?? null,
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "student_archived",
      conditions: buildInsufficientConditions(effectiveRule),
      corpusSourceIds: effectiveRule
        ? [...effectiveRule.corpusSourceIds]
        : [...DEFAULT_FALLBACK_SOURCES],
      warnings: [],
    };
  }

  const gradeLevel = snapshot?.gradeLevel ?? input.student.gradeLevel;
  if (gradeLevel === 12) {
    return {
      referenceAt,
      schoolYear,
      profileVersionId,
      profileVersion,
      profileAsOf,
      profileChecksum,
      ruleVersionId: null,
      ruleSetCode: null,
      ruleVersion: null,
      ruleChecksum: null,
      maxAbsences: null,
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "out_of_scope",
      conditions: buildInsufficientConditions(null),
      corpusSourceIds: [...OUT_OF_SCOPE_SOURCES],
      warnings: [],
    };
  }

  if (!snapshot) {
    return {
      referenceAt,
      schoolYear,
      profileVersionId: null,
      profileVersion: null,
      profileAsOf: null,
      profileChecksum: null,
      ruleVersionId: effectiveRule?.id ?? null,
      ruleSetCode: effectiveRule?.ruleSetCode ?? null,
      ruleVersion: effectiveRule?.version ?? null,
      ruleChecksum: effectiveRule?.checksum ?? null,
      maxAbsences: effectiveRule?.maxAbsences ?? null,
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "no_snapshot",
      conditions: buildInsufficientConditions(effectiveRule),
      corpusSourceIds: effectiveRule
        ? [...effectiveRule.corpusSourceIds]
        : [...DEFAULT_FALLBACK_SOURCES],
      warnings: [],
    };
  }

  if (input.ambiguousRule) {
    return {
      referenceAt,
      schoolYear,
      profileVersionId,
      profileVersion,
      profileAsOf,
      profileChecksum,
      ruleVersionId: null,
      ruleSetCode: null,
      ruleVersion: null,
      ruleChecksum: null,
      maxAbsences: null,
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "ambiguous_rule",
      conditions: buildInsufficientConditions(null),
      corpusSourceIds: [],
      warnings: [],
    };
  }

  if (!input.rule) {
    return {
      referenceAt,
      schoolYear,
      profileVersionId,
      profileVersion,
      profileAsOf,
      profileChecksum,
      ruleVersionId: null,
      ruleSetCode: null,
      ruleVersion: null,
      ruleChecksum: null,
      maxAbsences: null,
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "no_rule",
      conditions: buildInsufficientConditions(null),
      corpusSourceIds: [],
      warnings: [],
    };
  }

  const rule = input.rule;
  if (!snapshot.snapshotComplete) {
    return {
      referenceAt,
      schoolYear,
      profileVersionId,
      profileVersion,
      profileAsOf,
      profileChecksum,
      ruleVersionId: rule.id ?? null,
      ruleSetCode: rule.ruleSetCode,
      ruleVersion: rule.version,
      ruleChecksum: rule.checksum ?? null,
      maxAbsences: rule.maxAbsences,
      overallStatus: "insufficient_data",
      requiresStaffReview: false,
      reason: "snapshot_incomplete",
      conditions: buildInsufficientConditions(rule),
      corpusSourceIds: [...rule.corpusSourceIds],
      warnings: [],
    };
  }

  const ruleSources = [...rule.corpusSourceIds];
  const learningStatus = evaluateRatingCondition(
    snapshot.learningRating,
    rule.minLearningRating,
  );
  const conductStatus = evaluateRatingCondition(
    snapshot.conductRating,
    rule.minConductRating,
  );
  const absencesStatus: ConditionStatus =
    snapshot.absences === null
      ? "insufficient_data"
      : snapshot.absences <= rule.maxAbsences
        ? "met"
        : "not_met";

  const conditions: AcademicConditionResultDto[] = [
    {
      code: "THPT-LEARNING",
      title: THPT_CONDITION_TITLES["THPT-LEARNING"],
      status: learningStatus,
      observedValue: snapshot.learningRating,
      requiredValue: rule.minLearningRating,
      sourceIds: [...ruleSources],
    },
    {
      code: "THPT-CONDUCT",
      title: THPT_CONDITION_TITLES["THPT-CONDUCT"],
      status: conductStatus,
      observedValue: snapshot.conductRating,
      requiredValue: rule.minConductRating,
      sourceIds: [...ruleSources],
    },
    {
      code: "THPT-ABSENCES",
      title: THPT_CONDITION_TITLES["THPT-ABSENCES"],
      status: absencesStatus,
      observedValue: snapshot.absences,
      requiredValue: rule.maxAbsences,
      sourceIds: [...ruleSources],
    },
  ];

  const baseOverall = aggregateEligibility(conditions.map((c) => c.status));
  if (rule.requiresStaffReview) {
    return {
      referenceAt,
      schoolYear,
      profileVersionId,
      profileVersion,
      profileAsOf,
      profileChecksum,
      ruleVersionId: rule.id ?? null,
      ruleSetCode: rule.ruleSetCode,
      ruleVersion: rule.version,
      ruleChecksum: rule.checksum ?? null,
      maxAbsences: rule.maxAbsences,
      overallStatus: "insufficient_data",
      requiresStaffReview: true,
      reason: "staff_review_required",
      conditions,
      corpusSourceIds: ruleSources,
      warnings: ["STAFF_REVIEW_REQUIRED"],
    };
  }

  return {
    referenceAt,
    schoolYear,
    profileVersionId,
    profileVersion,
    profileAsOf,
    profileChecksum,
    ruleVersionId: rule.id ?? null,
    ruleSetCode: rule.ruleSetCode,
    ruleVersion: rule.version,
    ruleChecksum: rule.checksum ?? null,
    maxAbsences: rule.maxAbsences,
    overallStatus: baseOverall,
    requiresStaffReview: false,
    reason:
      baseOverall === "met"
        ? "conditions_met"
        : baseOverall === "not_met"
          ? "condition_not_met"
          : "missing_input",
    conditions,
    corpusSourceIds: ruleSources,
    warnings: [],
  };
}

export function buildAcademicRetrievalQuery(
  outcome: DeterministicEligibilityOutcome,
): string {
  if (outcome.reason === "out_of_scope") {
    return "Quy chế thi tốt nghiệp THPT Thông tư 24/2024 và Thông tư 13/2026 phạm vi lớp 12";
  }
  if (
    outcome.requiresStaffReview ||
    outcome.reason === "staff_review_required" ||
    outcome.corpusSourceIds.includes("MOET-89-2026")
  ) {
    return "Điều kiện lên lớp THPT Thông tư 22/2021 Điều 12 và sửa đổi Thông tư 89/2026 rà soát cán bộ";
  }
  return "Điều kiện được lên lớp học sinh THPT lớp 10 lớp 11 kết quả học tập rèn luyện số buổi nghỉ 45 buổi Thông tư 22/2021 Điều 12";
}

export function evaluateLatestCheckStaleness(params: {
  latestCheck: {
    studentId: string | null;
    profileVersionId: string | null;
    profileChecksum: string | null;
    ruleVersionId: string | null;
    ruleChecksum: string | null;
    overallStatus: ConditionStatus;
    requiresStaffReview: boolean;
    reason: AcademicCheckReason;
  } | null;
  currentOutcome: DeterministicEligibilityOutcome;
  currentStudentId: string | null;
}): {
  latestCheckStale: boolean;
  latestCheckStaleReason: AcademicStaleReason | null;
} {
  const { latestCheck, currentOutcome, currentStudentId } = params;
  if (!latestCheck) {
    return { latestCheckStale: false, latestCheckStaleReason: null };
  }
  if (latestCheck.studentId !== currentStudentId) {
    return {
      latestCheckStale: true,
      latestCheckStaleReason: "profile_link_changed",
    };
  }
  const wasArchived = latestCheck.reason === "student_archived";
  const isArchived = currentOutcome.reason === "student_archived";
  if (wasArchived !== isArchived) {
    return {
      latestCheckStale: true,
      latestCheckStaleReason: "student_status_changed",
    };
  }
  if (
    latestCheck.profileVersionId !== currentOutcome.profileVersionId ||
    latestCheck.profileChecksum !== currentOutcome.profileChecksum
  ) {
    return {
      latestCheckStale: true,
      latestCheckStaleReason: "snapshot_changed",
    };
  }
  if (
    latestCheck.ruleVersionId !== currentOutcome.ruleVersionId ||
    latestCheck.ruleChecksum !== currentOutcome.ruleChecksum
  ) {
    return {
      latestCheckStale: true,
      latestCheckStaleReason: "rule_changed",
    };
  }
  if (
    latestCheck.overallStatus !== currentOutcome.overallStatus ||
    latestCheck.requiresStaffReview !== currentOutcome.requiresStaffReview ||
    latestCheck.reason !== currentOutcome.reason
  ) {
    return {
      latestCheckStale: true,
      latestCheckStaleReason: "record_changed",
    };
  }
  return { latestCheckStale: false, latestCheckStaleReason: null };
}
