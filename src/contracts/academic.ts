import { createHash } from "node:crypto";

export type ThptGradeLevel = 10 | 11 | 12;
export type ThptPromotableGradeLevel = 10 | 11;
export type ThptRating = "tot" | "kha" | "dat" | "chua_dat";
export type ConditionStatus = "met" | "not_met" | "insufficient_data";
export type ThptStudentStatus = "active" | "archived";
export type ThptSnapshotPhase = "end_of_year" | "after_reassessment_and_summer";

export type AcademicOracleReason =
  | "conditions_met"
  | "condition_not_met"
  | "missing_input"
  | "snapshot_incomplete"
  | "student_archived"
  | "out_of_scope"
  | "no_snapshot"
  | "no_rule"
  | "ambiguous_rule"
  | "staff_review_required";

export interface ThptStudentIdentity {
  issuer: string;
  subject: string;
}

export interface ThptStudentFixture {
  studentCode: string;
  fullName: string;
  gradeLevel: ThptGradeLevel;
  className: string;
  schoolYear: string;
  status: ThptStudentStatus;
  identity: ThptStudentIdentity | null;
}

export interface ThptSnapshotFixture {
  studentCode: string;
  schoolYear: string;
  gradeLevel: ThptGradeLevel;
  version: number;
  asOf: string;
  phase: ThptSnapshotPhase;
  learningRating: ThptRating | null;
  conductRating: ThptRating | null;
  absences: number | null;
  snapshotComplete: boolean;
}

export interface ThptRuleVersionFixture {
  ruleSetCode: string;
  version: number;
  applicableGrades: ThptPromotableGradeLevel[];
  effectiveFrom: string;
  effectiveTo: string | null;
  maxAbsences: number;
  minLearningRating: "dat";
  minConductRating: "dat";
  requiresStaffReview: boolean;
  corpusSourceIds: string[];
  verifiedBy: string;
  verifiedAt: string;
}

export interface AcademicOracleCase {
  caseId: string;
  studentCode: string;
  schoolYear: string;
  referenceAt: string;
  expectedSnapshot: {
    schoolYear: string;
    version: number;
    asOf: string;
  } | null;
  expectedRule: {
    ruleSetCode: string;
    version: number;
  } | null;
  expectedConditions: Record<
    "THPT-LEARNING" | "THPT-CONDUCT" | "THPT-ABSENCES",
    ConditionStatus
  >;
  expectedOverall: ConditionStatus;
  requiresStaffReview: boolean;
  reason: AcademicOracleReason;
  rationale: string;
  corpusSourceIds: string[];
}

export interface AcademicLabFixture {
  schemaVersion: "thpt-v1";
  school: string;
  schoolYear: string;
  referenceDate: string;
  rules: ThptRuleVersionFixture[];
  students: ThptStudentFixture[];
  snapshots: ThptSnapshotFixture[];
  oracleCases: AcademicOracleCase[];
}

const RATINGS: readonly ThptRating[] = ["tot", "kha", "dat", "chua_dat"];
const CONDITION_STATUSES: readonly ConditionStatus[] = [
  "met",
  "not_met",
  "insufficient_data",
];
const ORACLE_REASONS: readonly AcademicOracleReason[] = [
  "conditions_met",
  "condition_not_met",
  "missing_input",
  "snapshot_incomplete",
  "student_archived",
  "out_of_scope",
  "no_snapshot",
  "no_rule",
  "ambiguous_rule",
  "staff_review_required",
];
const PHASES: readonly ThptSnapshotPhase[] = [
  "end_of_year",
  "after_reassessment_and_summer",
];

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`Invalid ${label}`);
  return value as Record<string, unknown>;
}

function normalizeDisplayText(
  value: unknown,
  label: string,
  maxLength: number,
): string {
  if (typeof value !== "string" || value.includes("\0"))
    throw new Error(`Invalid ${label}`);
  const normalized = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  if (!normalized || Array.from(normalized).length > maxLength)
    throw new Error(`Invalid ${label}`);
  return normalized;
}

function opaqueId(value: unknown, label: string, maxLength: number): string {
  if (
    typeof value !== "string" ||
    value.includes("\0") ||
    value.trim().length === 0 ||
    value.length > maxLength
  )
    throw new Error(`Invalid ${label}`);
  return value;
}

function parseSchoolYear(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{4}$/.test(value))
    throw new Error(`Invalid ${label}`);
  const start = Number(value.slice(0, 4));
  const end = Number(value.slice(5, 9));
  if (end !== start + 1) throw new Error(`Invalid ${label}`);
  return value;
}

function parseDateOnly(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new Error(`Invalid ${label}`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    throw new Error(`Invalid ${label}`);
  return value;
}

const MAX_INT4 = 2_147_483_647;

function parsePositiveInt4(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_INT4
  )
    throw new Error(`Invalid ${label}`);
  return value;
}

export function normalizeIsoTimestamp(value: unknown, label: string): string {
  if (typeof value !== "string") throw new Error(`Invalid ${label}`);
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match) throw new Error(`Invalid ${label}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    throw new Error(`Invalid ${label}`);
  const utcCheck = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second),
  );
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  )
    throw new Error(`Invalid ${label}`);
  if (match[7]) {
    const offHour = Number(match[8]);
    const offMinute = Number(match[9]);
    if (offHour > 23 || offMinute > 59) throw new Error(`Invalid ${label}`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error(`Invalid ${label}`);
  return new Date(ms).toISOString();
}

function parseGradeLevel(value: unknown, label: string): ThptGradeLevel {
  if (value !== 10 && value !== 11 && value !== 12)
    throw new Error(`Invalid ${label}`);
  return value;
}

function parseRating(value: unknown, label: string): ThptRating | null {
  if (value === null) return null;
  if (typeof value !== "string" || !RATINGS.includes(value as ThptRating))
    throw new Error(`Invalid ${label}`);
  return value as ThptRating;
}

function parseAbsences(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > 365
  )
    throw new Error(`Invalid ${label}`);
  return value;
}

function parseCorpusIds(
  value: unknown,
  allowedCorpusIds: ReadonlySet<string>,
  label: string,
): string[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new Error(`Invalid ${label}`);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.includes("\0") || !entry.trim())
      throw new Error(`Invalid ${label}`);
    if (!allowedCorpusIds.has(entry))
      throw new Error(`Unknown corpus source ${entry} in ${label}`);
    if (seen.has(entry))
      throw new Error(`Duplicate corpus source ${entry} in ${label}`);
    seen.add(entry);
    result.push(entry);
  }
  return result;
}

export function parseAcademicLabFixture(
  raw: unknown,
  allowedCorpusIds: ReadonlySet<string>,
): AcademicLabFixture {
  const root = asObject(raw, "fixture");
  if (root.schemaVersion !== "thpt-v1")
    throw new Error("Unsupported schemaVersion");
  const school = normalizeDisplayText(root.school, "school", 200);
  const schoolYear = parseSchoolYear(root.schoolYear, "schoolYear");
  const referenceDate = parseDateOnly(root.referenceDate, "referenceDate");

  if (!Array.isArray(root.rules) || root.rules.length === 0)
    throw new Error("Fixture rules must be a non-empty array");
  const rules: ThptRuleVersionFixture[] = [];
  const ruleKeys = new Set<string>();
  for (const item of root.rules) {
    const obj = asObject(item, "rule");
    const ruleSetCode = normalizeDisplayText(
      obj.ruleSetCode,
      "ruleSetCode",
      64,
    );
    const version = parsePositiveInt4(obj.version, "rule version");
    const key = `${ruleSetCode}:${version}`;
    if (ruleKeys.has(key)) throw new Error(`Duplicate rule version ${key}`);
    ruleKeys.add(key);

    if (
      !Array.isArray(obj.applicableGrades) ||
      obj.applicableGrades.length === 0
    )
      throw new Error("Invalid applicableGrades");
    const grades: ThptPromotableGradeLevel[] = [];
    const seenGrades = new Set<number>();
    for (const g of obj.applicableGrades) {
      if (g !== 10 && g !== 11)
        throw new Error("Rule applicableGrades only supports 10 and 11");
      if (seenGrades.has(g)) throw new Error("Duplicate grade in rule");
      seenGrades.add(g);
      grades.push(g);
    }

    const effectiveFrom = normalizeIsoTimestamp(
      obj.effectiveFrom,
      "rule effectiveFrom",
    );
    const effectiveTo =
      obj.effectiveTo === null
        ? null
        : normalizeIsoTimestamp(obj.effectiveTo, "rule effectiveTo");
    if (
      effectiveTo !== null &&
      Date.parse(effectiveTo) <= Date.parse(effectiveFrom)
    )
      throw new Error("Rule effectiveTo must be after effectiveFrom");

    const maxAbsences = parsePositiveInt4(obj.maxAbsences, "rule maxAbsences");
    if (obj.minLearningRating !== "dat" || obj.minConductRating !== "dat")
      throw new Error("Invalid rule minimum ratings");
    if (typeof obj.requiresStaffReview !== "boolean")
      throw new Error("Invalid rule requiresStaffReview");
    if (
      ruleSetCode === "THPT-PROMOTION" &&
      version === 2 &&
      obj.requiresStaffReview !== true
    )
      throw new Error(
        "Rule THPT-PROMOTION v2 requires requiresStaffReview=true",
      );

    const corpusSourceIds = parseCorpusIds(
      obj.corpusSourceIds,
      allowedCorpusIds,
      `rule ${key} corpusSourceIds`,
    );
    if (version === 1 && !corpusSourceIds.includes("MOET-22-2021"))
      throw new Error("Rule v1 must reference MOET-22-2021");
    if (version >= 2 && !corpusSourceIds.includes("MOET-89-2026"))
      throw new Error("Rule v2 must reference MOET-89-2026");

    rules.push({
      ruleSetCode,
      version,
      applicableGrades: grades,
      effectiveFrom,
      effectiveTo,
      maxAbsences,
      minLearningRating: "dat",
      minConductRating: "dat",
      requiresStaffReview: obj.requiresStaffReview,
      corpusSourceIds,
      verifiedBy: normalizeDisplayText(obj.verifiedBy, "verifiedBy", 120),
      verifiedAt: normalizeIsoTimestamp(obj.verifiedAt, "verifiedAt"),
    });
  }

  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      const a = rules[i];
      const b = rules[j];
      const sharesGrade = a.applicableGrades.some((g) =>
        b.applicableGrades.includes(g),
      );
      if (!sharesGrade) continue;
      const aStart = Date.parse(a.effectiveFrom);
      const aEnd =
        a.effectiveTo === null ? Infinity : Date.parse(a.effectiveTo);
      const bStart = Date.parse(b.effectiveFrom);
      const bEnd =
        b.effectiveTo === null ? Infinity : Date.parse(b.effectiveTo);
      if (aStart < bEnd && bStart < aEnd)
        throw new Error(
          `Overlapping rule windows between ${a.ruleSetCode}:v${a.version} and ${b.ruleSetCode}:v${b.version}`,
        );
    }
  }

  if (!Array.isArray(root.students) || root.students.length === 0)
    throw new Error("Fixture students must be a non-empty array");
  const students: ThptStudentFixture[] = [];
  const studentMap = new Map<string, ThptStudentFixture>();
  const identityKeys = new Set<string>();
  for (const item of root.students) {
    const obj = asObject(item, "student");
    const studentCode = normalizeDisplayText(
      obj.studentCode,
      "studentCode",
      32,
    );
    if (studentMap.has(studentCode))
      throw new Error(`Duplicate student code ${studentCode}`);
    const fullName = normalizeDisplayText(obj.fullName, "fullName", 200);
    const gradeLevel = parseGradeLevel(obj.gradeLevel, "student gradeLevel");
    const className = normalizeDisplayText(obj.className, "className", 32);
    const studentYear = parseSchoolYear(obj.schoolYear, "student schoolYear");
    if (studentYear !== schoolYear)
      throw new Error(
        `Student ${studentCode} schoolYear must match fixture schoolYear`,
      );
    if (obj.status !== "active" && obj.status !== "archived")
      throw new Error("Invalid student status");
    let identity: ThptStudentIdentity | null = null;
    if (obj.identity !== null) {
      const idObj = asObject(obj.identity, "student identity");
      const issuer = opaqueId(idObj.issuer, "identity issuer", 2048);
      const subject = opaqueId(idObj.subject, "identity subject", 255);
      const idKey = `${issuer}\0${subject}`;
      if (identityKeys.has(idKey))
        throw new Error(`Duplicate identity link for ${studentCode}`);
      identityKeys.add(idKey);
      identity = { issuer, subject };
    }
    const student: ThptStudentFixture = {
      studentCode,
      fullName,
      gradeLevel,
      className,
      schoolYear: studentYear,
      status: obj.status,
      identity,
    };
    studentMap.set(studentCode, student);
    students.push(student);
  }

  if (!Array.isArray(root.snapshots) || root.snapshots.length === 0)
    throw new Error("Fixture snapshots must be a non-empty array");
  const snapshots: ThptSnapshotFixture[] = [];
  const snapshotKeys = new Set<string>();
  for (const item of root.snapshots) {
    const obj = asObject(item, "snapshot");
    const studentCode = normalizeDisplayText(
      obj.studentCode,
      "snapshot studentCode",
      32,
    );
    const student = studentMap.get(studentCode);
    if (!student)
      throw new Error(`Snapshot references unknown student ${studentCode}`);
    const snapYear = parseSchoolYear(obj.schoolYear, "snapshot schoolYear");
    if (snapYear !== student.schoolYear)
      throw new Error(
        `Snapshot schoolYear mismatch for student ${studentCode}`,
      );
    const gradeLevel = parseGradeLevel(obj.gradeLevel, "snapshot gradeLevel");
    if (gradeLevel !== student.gradeLevel)
      throw new Error(
        `Snapshot gradeLevel mismatch for student ${studentCode}`,
      );
    const version = parsePositiveInt4(obj.version, "snapshot version");
    const snapKey = `${studentCode}\0${snapYear}\0${version}`;
    if (snapshotKeys.has(snapKey))
      throw new Error(`Duplicate snapshot version ${snapKey}`);
    snapshotKeys.add(snapKey);

    const asOf = normalizeIsoTimestamp(obj.asOf, "snapshot asOf");
    if (
      typeof obj.phase !== "string" ||
      !PHASES.includes(obj.phase as ThptSnapshotPhase)
    )
      throw new Error("Invalid snapshot phase");
    if (typeof obj.snapshotComplete !== "boolean")
      throw new Error("Invalid snapshotComplete");

    snapshots.push({
      studentCode,
      schoolYear: snapYear,
      gradeLevel,
      version,
      asOf,
      phase: obj.phase as ThptSnapshotPhase,
      learningRating: parseRating(obj.learningRating, "learningRating"),
      conductRating: parseRating(obj.conductRating, "conductRating"),
      absences: parseAbsences(obj.absences, "absences"),
      snapshotComplete: obj.snapshotComplete,
    });
  }

  if (!Array.isArray(root.oracleCases) || root.oracleCases.length === 0)
    throw new Error("Fixture oracleCases must be a non-empty array");
  const oracleCases: AcademicOracleCase[] = [];
  const caseIds = new Set<string>();
  for (const item of root.oracleCases) {
    const obj = asObject(item, "oracleCase");
    const caseId = normalizeDisplayText(obj.caseId, "oracle caseId", 64);
    if (caseIds.has(caseId)) throw new Error(`Duplicate oracle case ${caseId}`);
    caseIds.add(caseId);
    const studentCode = normalizeDisplayText(
      obj.studentCode,
      "oracle studentCode",
      32,
    );
    if (!studentMap.has(studentCode))
      throw new Error(`Oracle case ${caseId} references unknown student`);
    const caseYear = parseSchoolYear(obj.schoolYear, "oracle schoolYear");
    const referenceAt = normalizeIsoTimestamp(
      obj.referenceAt,
      "oracle referenceAt",
    );

    let expectedSnapshot: AcademicOracleCase["expectedSnapshot"] = null;
    if (obj.expectedSnapshot !== null) {
      const snapRef = asObject(obj.expectedSnapshot, "expectedSnapshot");
      const snapYear = parseSchoolYear(
        snapRef.schoolYear,
        "expectedSnapshot schoolYear",
      );
      if (snapYear !== caseYear)
        throw new Error(
          `Oracle case ${caseId} expectedSnapshot schoolYear mismatch`,
        );
      const snapVersion = parsePositiveInt4(
        snapRef.version,
        "expectedSnapshot version",
      );
      const asOf = normalizeIsoTimestamp(snapRef.asOf, "expectedSnapshot asOf");
      const match = snapshots.find(
        (s) =>
          s.studentCode === studentCode &&
          s.schoolYear === snapYear &&
          s.version === snapVersion &&
          s.asOf === asOf,
      );
      if (!match)
        throw new Error(
          `Oracle case ${caseId} references nonexistent snapshot`,
        );
      expectedSnapshot = {
        schoolYear: snapYear,
        version: snapVersion,
        asOf,
      };
    }

    let expectedRule: AcademicOracleCase["expectedRule"] = null;
    if (obj.expectedRule !== null) {
      const ruleRef = asObject(obj.expectedRule, "expectedRule");
      const code = normalizeDisplayText(
        ruleRef.ruleSetCode,
        "expectedRule ruleSetCode",
        64,
      );
      const ruleVersion = parsePositiveInt4(
        ruleRef.version,
        "expectedRule version",
      );
      const match = rules.find(
        (r) => r.ruleSetCode === code && r.version === ruleVersion,
      );
      if (!match)
        throw new Error(`Oracle case ${caseId} references nonexistent rule`);
      expectedRule = { ruleSetCode: code, version: ruleVersion };
    }

    const condObj = asObject(obj.expectedConditions, "expectedConditions");
    for (const condKey of [
      "THPT-LEARNING",
      "THPT-CONDUCT",
      "THPT-ABSENCES",
    ] as const) {
      if (
        typeof condObj[condKey] !== "string" ||
        !CONDITION_STATUSES.includes(condObj[condKey] as ConditionStatus)
      )
        throw new Error(`Invalid condition status for ${condKey}`);
    }
    if (
      typeof obj.expectedOverall !== "string" ||
      !CONDITION_STATUSES.includes(obj.expectedOverall as ConditionStatus)
    )
      throw new Error("Invalid expectedOverall");
    if (typeof obj.requiresStaffReview !== "boolean")
      throw new Error("Invalid oracle requiresStaffReview");
    if (
      typeof obj.reason !== "string" ||
      !ORACLE_REASONS.includes(obj.reason as AcademicOracleReason)
    )
      throw new Error("Invalid oracle reason");

    oracleCases.push({
      caseId,
      studentCode,
      schoolYear: caseYear,
      referenceAt,
      expectedSnapshot,
      expectedRule,
      expectedConditions: {
        "THPT-LEARNING": condObj["THPT-LEARNING"] as ConditionStatus,
        "THPT-CONDUCT": condObj["THPT-CONDUCT"] as ConditionStatus,
        "THPT-ABSENCES": condObj["THPT-ABSENCES"] as ConditionStatus,
      },
      expectedOverall: obj.expectedOverall as ConditionStatus,
      requiresStaffReview: obj.requiresStaffReview,
      reason: obj.reason as AcademicOracleReason,
      rationale: normalizeDisplayText(obj.rationale, "oracle rationale", 500),
      corpusSourceIds: parseCorpusIds(
        obj.corpusSourceIds,
        allowedCorpusIds,
        `oracle ${caseId} corpusSourceIds`,
      ),
    });
  }

  return {
    schemaVersion: "thpt-v1",
    school,
    schoolYear,
    referenceDate,
    rules,
    students,
    snapshots,
    oracleCases,
  };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) sorted[key] = canonicalize(record[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export function computeAcademicRecordChecksum(
  record: ThptSnapshotFixture | ThptRuleVersionFixture,
): string {
  return createHash("sha256")
    .update(canonicalJson(record), "utf8")
    .digest("hex");
}

export function computeFixtureChecksum(fixture: AcademicLabFixture): string {
  return createHash("sha256")
    .update(canonicalJson(fixture), "utf8")
    .digest("hex");
}

export type ThptConditionCode =
  "THPT-LEARNING" | "THPT-CONDUCT" | "THPT-ABSENCES";

export type AcademicCheckReason = AcademicOracleReason | "no_profile";

export type ExplanationMode = "ai" | "template_fallback";

export type AcademicAiWarningCode =
  | "AI_EXPLANATION_UNAVAILABLE"
  | "AI_EXPLANATION_BLOCKED"
  | "AI_EXPLANATION_INCONSISTENT";

export type AcademicWarningCode =
  AcademicAiWarningCode | "STAFF_REVIEW_REQUIRED";

export type AcademicStaleReason =
  | "rule_changed"
  | "snapshot_changed"
  | "student_status_changed"
  | "profile_link_changed"
  | "record_changed";

export interface AcademicConditionResultDto {
  code: ThptConditionCode;
  title: string;
  status: ConditionStatus;
  observedValue: ThptRating | number | null;
  requiredValue: "dat" | number | null;
  sourceIds: string[];
}

export interface AcademicExplanationCitationDto {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  page: number | null;
}

export interface AcademicCheckDto {
  id: string;
  referenceAt: string;
  checkedAt: string;
  schoolYear: string | null;
  profileVersionId: string | null;
  profileVersion: number | null;
  profileAsOf: string | null;
  ruleSetCode: string | null;
  ruleVersion: number | null;
  ruleVersionId: string | null;
  overallStatus: ConditionStatus;
  requiresStaffReview: boolean;
  reason: AcademicCheckReason;
  conditions: AcademicConditionResultDto[];
  corpusSourceIds: string[];
  explanation: string;
  explanationMode: ExplanationMode;
  explanationCitations: AcademicExplanationCitationDto[];
  warnings: AcademicWarningCode[];
}

export interface OwnStudentSummaryDto {
  studentCode: string;
  fullName: string;
  gradeLevel: ThptGradeLevel;
  className: string;
  schoolYear: string;
  status: ThptStudentStatus;
}

export interface OwnAcademicSnapshotDto {
  id: string;
  schoolYear: string;
  gradeLevel: ThptGradeLevel;
  version: number;
  asOf: string;
  phase: ThptSnapshotPhase;
  learningRating: ThptRating | null;
  conductRating: ThptRating | null;
  absences: number | null;
  snapshotComplete: boolean;
}

export interface AcademicProfileDto {
  linked: boolean;
  referenceAt: string;
  student: OwnStudentSummaryDto | null;
  snapshot: OwnAcademicSnapshotDto | null;
  latestCheck: AcademicCheckDto | null;
  latestCheckStale: boolean;
  latestCheckStaleReason: AcademicStaleReason | null;
}

export interface DeterministicEligibilityInput {
  referenceAt: string;
  linked: boolean;
  student: {
    gradeLevel: ThptGradeLevel;
    schoolYear: string;
    status: ThptStudentStatus;
  } | null;
  snapshot:
    | (Omit<ThptSnapshotFixture, "studentCode"> & {
        id?: string | null;
        checksum?: string | null;
      })
    | null;
  rule:
    | (Omit<
        ThptRuleVersionFixture,
        | "applicableGrades"
        | "effectiveFrom"
        | "effectiveTo"
        | "verifiedBy"
        | "verifiedAt"
        | "corpusSourceIds"
      > & {
        id?: string | null;
        checksum?: string | null;
        corpusSourceIds: readonly string[];
      })
    | null;
  ambiguousRule?: boolean;
}

export interface DeterministicEligibilityOutcome {
  referenceAt: string;
  schoolYear: string | null;
  profileVersionId: string | null;
  profileVersion: number | null;
  profileAsOf: string | null;
  profileChecksum: string | null;
  ruleVersionId: string | null;
  ruleSetCode: string | null;
  ruleVersion: number | null;
  ruleChecksum: string | null;
  maxAbsences: number | null;
  overallStatus: ConditionStatus;
  requiresStaffReview: boolean;
  reason: AcademicCheckReason;
  conditions: AcademicConditionResultDto[];
  corpusSourceIds: string[];
  warnings: AcademicWarningCode[];
}
