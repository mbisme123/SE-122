import type { Pool, PoolClient } from "pg";
import {
  computeAcademicRecordChecksum,
  type AcademicAiWarningCode,
  type AcademicCheckReason,
  type AcademicConditionResultDto,
  type ConditionStatus,
  type OwnAcademicSnapshotDto,
  type OwnStudentSummaryDto,
  type ThptGradeLevel,
  type ThptPromotableGradeLevel,
  type ThptRating,
  type ThptRuleVersionFixture,
  type ThptSnapshotFixture,
  type ThptSnapshotPhase,
  type ThptStudentStatus,
} from "../../../contracts/academic.ts";
import { AcademicError } from "../domain/errors.ts";
import { readCitationMetadataByChunkIds } from "../../knowledge/infrastructure/public.ts";
import type {
  AcademicAiUpdate,
  AcademicCheckInsertInput,
  AcademicLoadedRecords,
  AcademicStore,
  AcademicStoredCheckRecord,
  AcademicStoredCitationRecord,
} from "../ports/store.ts";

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

type StudentDbRow = {
  id: string;
  student_code: string;
  full_name: string;
  grade_level: number;
  class_name: string;
  school_year: string;
  status: ThptStudentStatus;
};

type SnapshotRowWithId = Omit<SnapshotDbRow, "student_code"> & {
  id: string;
  checksum: string;
};

type RuleRowWithId = RuleDbRow & {
  id: string;
  checksum: string;
};

type AcademicCheckDbRow = {
  id: string;
  user_id: string;
  student_id: string | null;
  profile_version_id: string | null;
  profile_version: number | null;
  profile_as_of: Date | null;
  profile_checksum: string | null;
  rule_version_id: string | null;
  rule_set_code: string | null;
  rule_version: number | null;
  rule_checksum: string | null;
  school_year: string | null;
  config_key: string;
  reference_at: Date;
  checked_at: Date;
  overall_status: ConditionStatus;
  requires_staff_review: boolean;
  reason: AcademicCheckReason;
  conditions: AcademicConditionResultDto[];
  corpus_source_ids: string[];
  explanation: string;
  explanation_mode: "ai" | "template_fallback";
  explanation_model_id: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  ai_warning: AcademicAiWarningCode | null;
};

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

function parseStudentGrade(grade: number): ThptGradeLevel {
  const num = Number(grade);
  if (num !== 10 && num !== 11 && num !== 12) {
    throw new AcademicError("DEPENDENCY_UNAVAILABLE");
  }
  return num;
}

async function loadRecordsOnClient(
  client: PoolClient,
  actorId: string,
  referenceAt: Date,
): Promise<AcademicLoadedRecords> {
  const studentRes = await client.query<StudentDbRow>(
    `SELECT id, student_code, full_name, grade_level, class_name, school_year, status
     FROM public.thpt_students
     WHERE user_id = $1 AND teacher_qualification IS NULL`,
    [actorId],
  );
  const studentRow = studentRes.rows[0] ?? null;

  if (!studentRow) {
    return {
      student: null,
      snapshot: null,
      snapshotDto: null,
      rule: null,
      ambiguousRule: false,
    };
  }

  const studentGrade = parseStudentGrade(studentRow.grade_level);
  const studentSummary: OwnStudentSummaryDto = {
    studentCode: studentRow.student_code,
    fullName: studentRow.full_name,
    gradeLevel: studentGrade,
    className: studentRow.class_name,
    schoolYear: studentRow.school_year,
    status: studentRow.status,
  };

  const snapRes = await client.query<SnapshotRowWithId>(
    `SELECT id, school_year, grade_level, version, as_of, phase,
            learning_rating, conduct_rating, absences, snapshot_complete, checksum
     FROM public.thpt_academic_snapshots
     WHERE student_id = $1
       AND school_year = $2
       AND as_of <= $3::timestamptz
     ORDER BY as_of DESC, version DESC
     LIMIT 1`,
    [studentRow.id, studentRow.school_year, referenceAt],
  );
  const snapRow = snapRes.rows[0] ?? null;

  let snapshotDto: OwnAcademicSnapshotDto | null = null;
  let engineSnapshot:
    (ThptSnapshotFixture & { id: string; checksum: string }) | null = null;

  if (snapRow) {
    const fullRow: SnapshotDbRow & { checksum: string } = {
      ...snapRow,
      student_code: studentRow.student_code,
    };
    if (!verifySnapshotRowChecksum(fullRow)) {
      throw new AcademicError("DEPENDENCY_UNAVAILABLE");
    }
    const mapped = mapSnapshotRowToFixture(fullRow);
    snapshotDto = {
      id: snapRow.id,
      schoolYear: mapped.schoolYear,
      gradeLevel: mapped.gradeLevel,
      version: mapped.version,
      asOf: mapped.asOf,
      phase: mapped.phase,
      learningRating: mapped.learningRating,
      conductRating: mapped.conductRating,
      absences: mapped.absences,
      snapshotComplete: mapped.snapshotComplete,
    };
    engineSnapshot = {
      id: snapRow.id,
      checksum: snapRow.checksum,
      ...mapped,
    };
  }

  const targetGrade: ThptGradeLevel = snapshotDto
    ? snapshotDto.gradeLevel
    : studentGrade;

  const ruleRes = await client.query<RuleRowWithId>(
    `SELECT id, rule_set_code, version, applicable_grades, effective_from, effective_to,
            max_absences, min_learning_rating, min_conduct_rating, requires_staff_review,
            corpus_source_ids, verified_by, verified_at, checksum
     FROM public.thpt_rule_versions
     WHERE $1::smallint = ANY(applicable_grades)
       AND effective_from <= $2::timestamptz
       AND (effective_to IS NULL OR $2::timestamptz < effective_to)
     ORDER BY rule_set_code, version`,
    [targetGrade, referenceAt],
  );

  for (const row of ruleRes.rows) {
    if (!verifyRuleRowChecksum(row)) {
      throw new AcademicError("DEPENDENCY_UNAVAILABLE");
    }
  }

  const ambiguousRule = ruleRes.rows.length > 1;
  const selectedRuleRow = ruleRes.rows.length === 1 ? ruleRes.rows[0] : null;
  const engineRule = selectedRuleRow
    ? {
        id: selectedRuleRow.id,
        checksum: selectedRuleRow.checksum,
        ...mapRuleRowToFixture(selectedRuleRow),
      }
    : null;

  return {
    student: {
      id: studentRow.id,
      summary: studentSummary,
      gradeLevel: studentGrade,
      schoolYear: studentRow.school_year,
      status: studentRow.status,
    },
    snapshot: engineSnapshot,
    snapshotDto,
    rule: engineRule,
    ambiguousRule,
  };
}

function mapStoredCheckRow(row: AcademicCheckDbRow): AcademicStoredCheckRecord {
  return {
    id: row.id,
    userId: row.user_id,
    studentId: row.student_id,
    profileVersionId: row.profile_version_id,
    profileVersion:
      row.profile_version === null ? null : Number(row.profile_version),
    profileAsOf: row.profile_as_of,
    profileChecksum: row.profile_checksum,
    ruleVersionId: row.rule_version_id,
    ruleSetCode: row.rule_set_code,
    ruleVersion: row.rule_version === null ? null : Number(row.rule_version),
    ruleChecksum: row.rule_checksum,
    schoolYear: row.school_year,
    configKey: row.config_key,
    referenceAt: row.reference_at,
    checkedAt: row.checked_at,
    overallStatus: row.overall_status,
    requiresStaffReview: row.requires_staff_review,
    reason: row.reason,
    conditions: row.conditions,
    corpusSourceIds: [...row.corpus_source_ids],
    explanation: row.explanation,
    explanationMode: row.explanation_mode,
    explanationModelId: row.explanation_model_id,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    latencyMs: row.latency_ms,
    aiWarning: row.ai_warning,
  };
}

export function createPostgresAcademicStore(pool: Pool): AcademicStore {
  return {
    async readOwnProfileData(actorId, referenceAt) {
      let client: PoolClient | undefined;
      let inTx = false;
      let destroyClient = false;
      try {
        client = await pool.connect();
        await client.query(
          "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        inTx = true;

        const loaded = await loadRecordsOnClient(client, actorId, referenceAt);

        const latestRes = await client.query<AcademicCheckDbRow>(
          `SELECT id, user_id, student_id,
                  profile_version_id, profile_version, profile_as_of, profile_checksum,
                  rule_version_id, rule_set_code, rule_version, rule_checksum,
                  school_year, config_key, reference_at, checked_at,
                  overall_status, requires_staff_review, reason,
                  conditions, corpus_source_ids,
                  explanation, explanation_mode, explanation_model_id,
                  input_tokens, output_tokens, latency_ms, ai_warning
           FROM public.thpt_academic_checks
           WHERE user_id = $1
           ORDER BY checked_at DESC, id DESC
           LIMIT 1`,
          [actorId],
        );
        const latestRow = latestRes.rows[0] ?? null;

        let citations: AcademicStoredCitationRecord[] = [];
        if (latestRow) {
          const orderedIdsRes = await client.query<{ chunkId: string }>(
            `SELECT acc.chunk_id AS "chunkId"
             FROM public.thpt_academic_check_citations acc
             WHERE acc.check_id = $1
             ORDER BY acc.ordinal`,
            [latestRow.id],
          );
          const orderedIds = orderedIdsRes.rows.map((r) => r.chunkId);
          const metaById = await readCitationMetadataByChunkIds(
            client,
            orderedIds,
            referenceAt,
          );
          citations = orderedIds.flatMap((chunkId) => {
            const meta = metaById.get(chunkId);
            return meta ? [meta] : [];
          });
        }

        await client.query("COMMIT");
        inTx = false;

        return {
          loaded,
          latestCheck: latestRow
            ? { record: mapStoredCheckRow(latestRow), citations }
            : null,
        };
      } catch (error) {
        if (client && inTx) {
          await client.query("ROLLBACK").catch(() => {
            destroyClient = true;
          });
        }
        throw error;
      } finally {
        client?.release(destroyClient);
      }
    },

    async runDeterministicCheckTx(work) {
      let client: PoolClient | undefined;
      let inTx = false;
      let destroyClient = false;
      try {
        client = await pool.connect();
        await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        inTx = true;

        const result = await work({
          loadRecords(actorId, referenceAt) {
            return loadRecordsOnClient(client!, actorId, referenceAt);
          },
          async insertDeterministicCheck(input: AcademicCheckInsertInput) {
            const inserted = await client!.query<{ id: string }>(
              `INSERT INTO public.thpt_academic_checks (
                 user_id, student_id,
                 profile_version_id, profile_version, profile_as_of, profile_checksum,
                 rule_version_id, rule_set_code, rule_version, rule_checksum,
                 school_year, config_key, reference_at, checked_at,
                 overall_status, requires_staff_review, reason,
                 conditions, corpus_source_ids,
                 explanation, explanation_mode, explanation_model_id,
                 input_tokens, output_tokens, latency_ms, ai_warning
               ) VALUES (
                 $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                 $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19::text[],
                 $20, 'template_fallback', NULL, NULL, NULL, NULL, NULL
               )
               RETURNING id`,
              [
                input.userId,
                input.studentId,
                input.profileVersionId,
                input.profileVersion,
                input.profileAsOf,
                input.profileChecksum,
                input.ruleVersionId,
                input.ruleSetCode,
                input.ruleVersion,
                input.ruleChecksum,
                input.schoolYear,
                input.configKey,
                input.referenceAt,
                input.checkedAt,
                input.overallStatus,
                input.requiresStaffReview,
                input.reason,
                JSON.stringify(input.conditions),
                input.corpusSourceIds,
                input.templateExplanation,
              ],
            );
            const checkId = inserted.rows[0]?.id;
            if (!checkId) {
              throw new Error("Academic check insert failed");
            }
            return checkId;
          },
        });

        await client.query("COMMIT");
        inTx = false;
        return result;
      } catch (error) {
        if (client && inTx) {
          await client.query("ROLLBACK").catch(() => {
            destroyClient = true;
          });
        }
        throw error;
      } finally {
        client?.release(destroyClient);
      }
    },

    async saveAiExplanation(checkId: string, update: AcademicAiUpdate) {
      let tx2Client: PoolClient | undefined;
      let tx2In = false;
      let tx2Destroy = false;
      try {
        tx2Client = await pool.connect();
        await tx2Client.query("BEGIN");
        tx2In = true;

        const updated = await tx2Client.query(
          `UPDATE public.thpt_academic_checks
           SET explanation = $2,
               explanation_mode = 'ai',
               explanation_model_id = $3,
               input_tokens = $4,
               output_tokens = $5,
               latency_ms = $6,
               ai_warning = NULL
           WHERE id = $1`,
          [
            checkId,
            update.explanation,
            update.modelId,
            update.inputTokens,
            update.outputTokens,
            update.latencyMs,
          ],
        );
        if (updated.rowCount !== 1) {
          throw new Error("Academic check update failed");
        }

        for (const [index, citation] of update.citations.entries()) {
          await tx2Client.query(
            `INSERT INTO public.thpt_academic_check_citations (check_id, ordinal, chunk_id)
             VALUES ($1, $2, $3)`,
            [checkId, index + 1, citation.chunkId],
          );
        }

        await tx2Client.query("COMMIT");
        tx2In = false;
        return true;
      } catch {
        if (tx2Client && tx2In) {
          await tx2Client.query("ROLLBACK").catch(() => {
            tx2Destroy = true;
          });
        }
        return false;
      } finally {
        tx2Client?.release(tx2Destroy);
      }
    },

    async saveAiWarningFallback(
      checkId: string,
      warning: AcademicAiWarningCode,
      latencyMs: number,
    ) {
      try {
        const updated = await pool.query(
          `UPDATE public.thpt_academic_checks
           SET ai_warning = $2,
               latency_ms = $3
           WHERE id = $1`,
          [checkId, warning, latencyMs],
        );
        return updated.rowCount === 1;
      } catch {
        return false;
      }
    },
  };
}
