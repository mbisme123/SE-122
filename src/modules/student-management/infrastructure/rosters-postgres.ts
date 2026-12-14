import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  ROSTER_MANAGED_SCHOOL_YEAR,
  ROSTER_MAX_CLASS_CAPACITY,
  type ClassRosterResponseDto,
  type ClassSummaryDto,
  type ClassesOverviewResponseDto,
  type HomeroomAssignmentDto,
  type OutOfScopeClassPopulationDto,
  type RemoveStudentFromClassResultDto,
  type RosterImportPreviewAction,
  type RosterImportPreviewRowDto,
  type RosterImportRowOutcome,
  type RosterStudentDto,
  type StudentTransferLogDto,
  type TeacherSummaryDto,
} from "../../../contracts/rosters.ts";
import { normalizeStudentCode } from "../../../contracts/students.ts";
import { StudentManagementError } from "../domain/errors.ts";
import type { ClassRosterStore } from "../ports/store.ts";
import { assertAdminInTx, insertAuditLog } from "./postgres.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolvePool(poolOrGetter: Pool | (() => Pool)): Pool {
  return typeof poolOrGetter === "function" ? poolOrGetter() : poolOrGetter;
}

function normalizeCodeString(raw: string): string {
  return raw.normalize("NFC").trim();
}

async function loadActorDisplayName(
  client: Pick<PoolClient, "query">,
  actorId: string,
): Promise<string> {
  const res = await client.query<{ display_name: string }>(
    "SELECT display_name FROM public.users WHERE id = $1",
    [actorId],
  );
  return res.rows[0]?.display_name ?? "";
}

function assertUuid(
  value: string,
  code: "NOT_FOUND" | "INVALID_TEACHER" = "NOT_FOUND",
): void {
  if (!UUID_RE.test(value)) {
    throw new StudentManagementError(
      code,
      code === "INVALID_TEACHER"
        ? "Mã giáo viên không hợp lệ."
        : "Không tìm thấy tài nguyên yêu cầu.",
    );
  }
}

type DbClassSummaryRow = {
  id: string;
  class_code: string;
  school_year: string;
  grade_level: number;
  max_capacity: number | null;
  active_student_count: number;
  teacher_id: string | null;
  teacher_code: string | null;
  teacher_full_name: string | null;
  teacher_email: string | null;
  teacher_subject: string | null;
  teacher_qualification: string | null;
  homeroom_revision: number | null;
  assigned_at: Date | null;
};

type DbRosterStudentRow = {
  id: string;
  student_code: string;
  full_name: string;
  email: string | null;
  birth_year: number | null;
  gender: string | null;
  class_name: string;
  school_year: string;
  grade_level: number;
  account_provisioning_status: string;
  revision: number;
};

type DbTransferLogRow = {
  id: string;
  student_id: string;
  student_code: string;
  full_name: string;
  school_year: string;
  from_class_code: string;
  to_class_code: string;
  source: "single" | "csv_import" | "removal";
  reason?: string | null;
  actor_name: string;
  created_at: Date;
};

type DbRosterImportRow = {
  id: string;
  class_id: string;
  class_code: string;
  school_year: string;
  created_by: string;
  source_filename: string;
  status: "preview" | "confirmed" | "expired";
  homeroom_revision: number | null;
  expires_at: Date;
  confirmed_at: Date | null;
};

type DbRosterImportItemRow = {
  id: string;
  row_number: number;
  student_code: string;
  resolved_student_id: string | null;
  full_name: string | null;
  current_class_code: string | null;
  action: RosterImportPreviewAction;
  from_class_code: string | null;
  error_code: string | null;
  error_message: string | null;
  outcome: RosterImportRowOutcome;
  outcome_code: string | null;
};

function mapClassSummary(row: DbClassSummaryRow): ClassSummaryDto {
  const homeroomTeacher: HomeroomAssignmentDto | null = row.teacher_id
    ? {
        teacherId: row.teacher_id,
        teacherCode: row.teacher_code ?? "",
        fullName: row.teacher_full_name ?? "",
        email: row.teacher_email ?? "",
        subject: row.teacher_subject ?? "",
        qualification: row.teacher_qualification ?? "",
        revision: Number(row.homeroom_revision ?? 1),
        assignedAt: row.assigned_at
          ? new Date(row.assigned_at).toISOString()
          : new Date(0).toISOString(),
      }
    : null;

  return {
    id: row.id,
    classCode: row.class_code,
    schoolYear: row.school_year,
    gradeLevel: Number(row.grade_level) as 10 | 11 | 12,
    maxCapacity: Number(row.max_capacity ?? ROSTER_MAX_CLASS_CAPACITY),
    activeStudentCount: Number(row.active_student_count),
    homeroomTeacher,
    enrollmentEnabled: homeroomTeacher !== null,
  };
}

function mapRosterStudent(row: DbRosterStudentRow): RosterStudentDto {
  return {
    id: row.id,
    studentCode: row.student_code,
    fullName: row.full_name,
    email: row.email ?? "",
    birthYear: row.birth_year === null ? null : Number(row.birth_year),
    gender: row.gender,
    classCode: row.class_name,
    schoolYear: row.school_year,
    gradeLevel: Number(row.grade_level) as 10 | 11 | 12,
    accountProvisioningStatus: row.account_provisioning_status,
    revision: Number(row.revision),
  };
}

function mapTransferLog(row: DbTransferLogRow): StudentTransferLogDto {
  return {
    id: row.id,
    studentId: row.student_id,
    studentCode: row.student_code,
    fullName: row.full_name,
    schoolYear: row.school_year,
    fromClassCode: row.from_class_code,
    toClassCode: row.to_class_code,
    source: row.source,
    reason: row.reason ?? null,
    actorName: row.actor_name,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function buildImportSummary(
  rows: RosterImportPreviewRowDto[],
  availableSlots: number,
) {
  let readyEnrollCount = 0;
  let transferCount = 0;
  let alreadyInClassCount = 0;
  let invalidCount = 0;

  for (const row of rows) {
    if (row.action === "enroll") readyEnrollCount += 1;
    else if (row.action === "transfer") transferCount += 1;
    else if (row.action === "already_in_class") alreadyInClassCount += 1;
    else invalidCount += 1;
  }

  return {
    totalRows: rows.length,
    readyEnrollCount,
    transferCount,
    alreadyInClassCount,
    invalidCount,
    availableSlots,
    willExceedCapacity: readyEnrollCount + transferCount > availableSlots,
  };
}

function mapRosterImportItem(
  row: DbRosterImportItemRow,
): RosterImportPreviewRowDto {
  return {
    rowNumber: Number(row.row_number),
    studentCode: row.student_code,
    resolvedStudentId: row.resolved_student_id,
    fullName: row.full_name,
    currentClassCode: row.current_class_code,
    action: row.action,
    fromClassCode: row.from_class_code,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    outcome: row.outcome,
    outcomeCode: row.outcome_code,
  };
}

async function queryClassSummary(
  client: Pick<PoolClient, "query">,
  classId: string,
): Promise<ClassSummaryDto | null> {
  const { rows } = await client.query<DbClassSummaryRow>(
    `SELECT c.id,
            c.class_code,
            c.school_year,
            c.grade_level,
            c.max_capacity,
            (
              SELECT COUNT(*)::int
              FROM public.thpt_students s
              WHERE s.school_year = c.school_year
                AND s.class_name = c.class_code
                AND s.status = 'active'
                AND s.teacher_qualification IS NULL
            ) AS active_student_count,
            t.id AS teacher_id,
            t.student_code AS teacher_code,
            t.full_name AS teacher_full_name,
            t.email AS teacher_email,
            t.teacher_subject,
            t.teacher_qualification,
            ha.revision AS homeroom_revision,
            ha.assigned_at
     FROM public.thpt_classes c
     LEFT JOIN public.class_homeroom_assignments ha ON ha.class_id = c.id
     LEFT JOIN public.thpt_students t
       ON t.id = ha.teacher_id
      AND t.status = 'active'
      AND t.teacher_qualification IS NOT NULL
      AND t.teacher_subject IS NOT NULL
     WHERE c.id = $1 AND c.roster_managed = true AND c.active = true`,
    [classId],
  );
  return rows[0] ? mapClassSummary(rows[0]) : null;
}

async function lockManagedClassAndRequireHomeroomInTx(
  client: Pick<PoolClient, "query">,
  classId: string,
): Promise<ClassSummaryDto> {
  assertUuid(classId, "NOT_FOUND");
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `roster-class:${classId}`,
  ]);
  const lockRes = await client.query<{ id: string }>(
    `SELECT id
     FROM public.thpt_classes
     WHERE id = $1 AND roster_managed = true AND active = true`,
    [classId],
  );
  if (!lockRes.rows[0]) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy lớp thuộc phạm vi xếp lớp.",
    );
  }
  const summary = await queryClassSummary(client, classId);
  if (!summary) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy lớp thuộc phạm vi xếp lớp.",
    );
  }
  if (!summary.homeroomTeacher) {
    throw new StudentManagementError(
      "HOMEROOM_TEACHER_REQUIRED",
      `Lớp ${summary.classCode} chưa có giáo viên chủ nhiệm. Vui lòng lưu giáo viên chủ nhiệm trước khi xếp học sinh.`,
      {
        homeroomTeacher: "Cần lưu giáo viên chủ nhiệm trước khi xếp học sinh.",
      },
      { classId: summary.id, classCode: summary.classCode },
    );
  }
  return summary;
}

export function createPostgresClassRosterStore(
  poolOrGetter: Pool | (() => Pool),
): ClassRosterStore {
  return {
    async listClassesOverview(
      ctx: RequestContext,
      schoolYear: string = ROSTER_MANAGED_SCHOOL_YEAR,
    ): Promise<ClassesOverviewResponseDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const classesRes = await client.query<DbClassSummaryRow>(
          `SELECT c.id,
                  c.class_code,
                  c.school_year,
                  c.grade_level,
                  c.max_capacity,
                  (
                    SELECT COUNT(*)::int
                    FROM public.thpt_students s
                    WHERE s.school_year = c.school_year
                      AND s.class_name = c.class_code
                      AND s.status = 'active'
                      AND s.teacher_qualification IS NULL
                  ) AS active_student_count,
                  t.id AS teacher_id,
                  t.student_code AS teacher_code,
                  t.full_name AS teacher_full_name,
                  t.email AS teacher_email,
                  t.teacher_subject,
                  t.teacher_qualification,
                  ha.revision AS homeroom_revision,
                  ha.assigned_at
           FROM public.thpt_classes c
           LEFT JOIN public.class_homeroom_assignments ha ON ha.class_id = c.id
           LEFT JOIN public.thpt_students t
             ON t.id = ha.teacher_id
            AND t.status = 'active'
            AND t.teacher_qualification IS NOT NULL
            AND t.teacher_subject IS NOT NULL
           WHERE c.school_year = $1
             AND c.roster_managed = true
             AND c.active = true
           ORDER BY c.grade_level ASC, c.class_code ASC`,
          [schoolYear],
        );

        const teachersRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          email: string | null;
          teacher_subject: string;
          teacher_qualification: string;
          assigned_class_id: string | null;
          assigned_class_code: string | null;
        }>(
          `SELECT s.id,
                  s.student_code,
                  s.full_name,
                  s.email,
                  s.teacher_subject,
                  s.teacher_qualification,
                  ha.class_id AS assigned_class_id,
                  c.class_code AS assigned_class_code
           FROM public.thpt_students s
           LEFT JOIN public.class_homeroom_assignments ha
             ON ha.teacher_id = s.id AND ha.school_year = $1
           LEFT JOIN public.thpt_classes c
             ON c.id = ha.class_id
           WHERE s.status = 'active'
             AND s.teacher_qualification IS NOT NULL
             AND s.teacher_subject IS NOT NULL
           ORDER BY s.full_name ASC, s.student_code ASC`,
          [schoolYear],
        );

        const outOfScopeRes = await client.query<{
          class_name: string;
          school_year: string;
          grade_level: number;
          is_unassigned_pool: boolean;
          active_student_count: number;
        }>(
          `SELECT s.class_name,
                  s.school_year,
                  s.grade_level,
                  COALESCE(c.is_unassigned_pool, false) AS is_unassigned_pool,
                  COUNT(*)::int AS active_student_count
           FROM public.thpt_students s
           LEFT JOIN public.thpt_classes c
             ON c.class_code = s.class_name AND c.school_year = s.school_year
           WHERE s.school_year = $1
             AND s.status = 'active'
             AND s.teacher_qualification IS NULL
             AND (c.id IS NULL OR c.roster_managed = false)
           GROUP BY s.class_name, s.school_year, s.grade_level, COALESCE(c.is_unassigned_pool, false)
           HAVING COUNT(*) > 0
           ORDER BY is_unassigned_pool DESC, s.grade_level ASC, s.class_name ASC`,
          [schoolYear],
        );

        await client.query("COMMIT");
        inTx = false;

        const classes = classesRes.rows.map(mapClassSummary);
        const teachers: TeacherSummaryDto[] = teachersRes.rows.map((r) => ({
          id: r.id,
          teacherCode: r.student_code,
          fullName: r.full_name,
          email: r.email ?? "",
          subject: r.teacher_subject,
          qualification: r.teacher_qualification,
          assignedClassId: r.assigned_class_id,
          assignedClassCode: r.assigned_class_code,
        }));
        const outOfScopeClasses: OutOfScopeClassPopulationDto[] =
          outOfScopeRes.rows.map((r) => ({
            classCode: r.class_name,
            schoolYear: r.school_year,
            gradeLevel: Number(r.grade_level) as 10 | 11 | 12,
            activeStudentCount: Number(r.active_student_count),
            isUnassignedPool: Boolean(r.is_unassigned_pool),
          }));

        return {
          schoolYear,
          classes,
          teachers,
          outOfScopeClasses,
        };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async getClassRoster(
      ctx: RequestContext,
      classId: string,
    ): Promise<ClassRosterResponseDto> {
      assertUuid(classId, "NOT_FOUND");
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const classInfo = await queryClassSummary(client, classId);
        if (!classInfo) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy lớp thuộc phạm vi xếp lớp.",
          );
        }

        const studentsRes = await client.query<DbRosterStudentRow>(
          `SELECT id, student_code, full_name, email, birth_year, gender,
                  class_name, school_year, grade_level, account_provisioning_status, revision
           FROM public.thpt_students
           WHERE school_year = $1
             AND class_name = $2
             AND status = 'active'
             AND teacher_qualification IS NULL
           ORDER BY full_name ASC, student_code ASC`,
          [classInfo.schoolYear, classInfo.classCode],
        );
        const eligibleRes = await client.query<DbRosterStudentRow>(
          `SELECT s.id, s.student_code, s.full_name, s.email, s.birth_year, s.gender,
                  s.class_name, s.school_year, s.grade_level, s.account_provisioning_status, s.revision
           FROM public.thpt_students s
           LEFT JOIN public.thpt_classes c
             ON c.class_code = s.class_name AND c.school_year = s.school_year
           WHERE s.school_year = $1
             AND s.grade_level = $2
             AND s.class_name <> $3
             AND s.status = 'active'
             AND s.teacher_qualification IS NULL
           ORDER BY COALESCE(c.is_unassigned_pool, false) DESC, s.full_name ASC, s.student_code ASC`,
          [classInfo.schoolYear, classInfo.gradeLevel, classInfo.classCode],
        );
        const logsRes = await client.query<DbTransferLogRow>(
          `SELECT l.id, l.student_id, s.student_code, s.full_name,
                  l.school_year, l.from_class_code, l.to_class_code, l.source,
                  l.reason, u.display_name AS actor_name, l.created_at
           FROM public.student_class_transfer_logs l
           JOIN public.thpt_students s ON s.id = l.student_id
           JOIN public.users u ON u.id = l.actor_user_id
           WHERE l.school_year = $1
             AND (l.to_class_code = $2 OR l.from_class_code = $2)
           ORDER BY l.created_at DESC
           LIMIT 50`,
          [classInfo.schoolYear, classInfo.classCode],
        );

        await client.query("COMMIT");
        inTx = false;

        return {
          classInfo,
          students: studentsRes.rows.map(mapRosterStudent),
          eligibleStudents: eligibleRes.rows.map(mapRosterStudent),
          transferLogs: logsRes.rows.map(mapTransferLog),
        };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async assignHomeroomTeacherTx(ctx, params) {
      assertUuid(params.classId, "NOT_FOUND");
      assertUuid(params.teacherId, "INVALID_TEACHER");
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `roster-class:${params.classId}`,
        ]);

        const classRes = await client.query<{
          id: string;
          class_code: string;
          school_year: string;
          roster_managed: boolean;
          active: boolean;
        }>(
          `SELECT id, class_code, school_year, roster_managed, active
           FROM public.thpt_classes
           WHERE id = $1`,
          [params.classId],
        );
        const cls = classRes.rows[0];
        if (!cls || !cls.roster_managed || !cls.active) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy lớp thuộc phạm vi xếp lớp.",
          );
        }

        const teacherRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          status: string;
          teacher_qualification: string | null;
          teacher_subject: string | null;
        }>(
          `SELECT id, student_code, full_name, status, teacher_qualification, teacher_subject
           FROM public.thpt_students
           WHERE id = $1
           FOR UPDATE`,
          [params.teacherId],
        );
        const teacher = teacherRes.rows[0];
        if (!teacher) {
          throw new StudentManagementError(
            "INVALID_TEACHER",
            "Không tìm thấy giáo viên được chọn.",
          );
        }
        if (
          teacher.status !== "active" ||
          !teacher.teacher_qualification ||
          !teacher.teacher_subject
        ) {
          throw new StudentManagementError(
            "INVALID_TEACHER",
            "Hồ sơ được chọn không phải giáo viên đang hoạt động có đủ trình độ và môn dạy.",
          );
        }

        const existingForClassRes = await client.query<{
          revision: number;
          teacher_id: string;
        }>(
          `SELECT revision, teacher_id
           FROM public.class_homeroom_assignments
           WHERE class_id = $1
           FOR UPDATE`,
          [cls.id],
        );
        const existingForClass = existingForClassRes.rows[0];
        if (existingForClass?.teacher_id === teacher.id) {
          const classInfo = await queryClassSummary(client, cls.id);
          if (!classInfo) throw new StudentManagementError("NOT_FOUND");
          await client.query("COMMIT");
          inTx = false;
          return classInfo;
        }
        const currentRevision = existingForClass
          ? Number(existingForClass.revision)
          : 0;
        if (
          params.expectedRevision !== undefined &&
          params.expectedRevision !== currentRevision
        ) {
          throw new StudentManagementError(
            "CONFLICT",
            "Giáo viên chủ nhiệm của lớp này vừa được thay đổi ở phiên khác. Vui lòng tải lại.",
            undefined,
            { currentRevision },
          );
        }

        const conflictRes = await client.query<{
          class_id: string;
          class_code: string;
        }>(
          `SELECT ha.class_id, c.class_code
           FROM public.class_homeroom_assignments ha
           JOIN public.thpt_classes c ON c.id = ha.class_id
           WHERE ha.teacher_id = $1
             AND ha.school_year = $2
             AND ha.class_id <> $3
           FOR UPDATE OF ha`,
          [teacher.id, cls.school_year, cls.id],
        );
        if (conflictRes.rows[0]) {
          throw new StudentManagementError(
            "HOMEROOM_TEACHER_CONFLICT",
            `Giáo viên ${teacher.full_name} đang chủ nhiệm lớp ${conflictRes.rows[0].class_code} trong năm học ${cls.school_year}.`,
            {
              teacherId: `Giáo viên này đang chủ nhiệm lớp ${conflictRes.rows[0].class_code}.`,
            },
            {
              teacherId: teacher.id,
              conflictClassId: conflictRes.rows[0].class_id,
              conflictClassCode: conflictRes.rows[0].class_code,
            },
          );
        }

        if (existingForClass) {
          await client.query(
            `UPDATE public.class_homeroom_assignments
             SET teacher_id = $2,
                 revision = revision + 1,
                 assigned_by = $3,
                 assigned_at = $4
             WHERE class_id = $1`,
            [cls.id, teacher.id, ctx.actor.id, params.now],
          );
        } else {
          await client.query(
            `INSERT INTO public.class_homeroom_assignments
               (class_id, school_year, teacher_id, revision, assigned_by, assigned_at)
             VALUES ($1, $2, $3, 1, $4, $5)`,
            [cls.id, cls.school_year, teacher.id, ctx.actor.id, params.now],
          );
        }

        await insertAuditLog(client, {
          action: "homeroom_teacher_assigned",
          actorUserId: ctx.actor.id,
          studentId: teacher.id,
          status: "assigned",
          metadata: {
            classId: cls.id,
            classCode: cls.class_code,
            schoolYear: cls.school_year,
            teacherCode: teacher.student_code,
            teacherName: teacher.full_name,
          },
          now: params.now,
        });

        const updated = await queryClassSummary(client, cls.id);
        await client.query("COMMIT");
        inTx = false;
        return updated!;
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          String(error.code) === "23505"
        ) {
          throw new StudentManagementError(
            "HOMEROOM_TEACHER_CONFLICT",
            "Giáo viên này đã được phân công chủ nhiệm một lớp khác trong cùng năm học.",
          );
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async enrollSingleStudentTx(ctx, params) {
      assertUuid(params.classId, "NOT_FOUND");
      if (params.studentId) {
        assertUuid(params.studentId, "NOT_FOUND");
      }

      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const targetClass = await lockManagedClassAndRequireHomeroomInTx(
          client,
          params.classId,
        );

        let normalizedCode = "";
        if (params.studentCode !== undefined) {
          const parsedCode = normalizeStudentCode(params.studentCode);
          if (!parsedCode.ok) {
            throw new StudentManagementError(
              "INVALID_STUDENT",
              parsedCode.error,
            );
          }
          normalizedCode = parsedCode.value;
        }
        if (!params.studentId && !normalizedCode) {
          throw new StudentManagementError(
            "INVALID_STUDENT",
            "Cần chọn học sinh hoặc nhập mã học sinh.",
          );
        }

        const studentRes = await client.query<
          DbRosterStudentRow & {
            status: string;
            teacher_qualification: string | null;
            teacher_subject: string | null;
          }
        >(
          params.studentId
            ? `SELECT id, student_code, full_name, email, birth_year, gender,
                      class_name, school_year, grade_level, account_provisioning_status, revision,
                      status, teacher_qualification, teacher_subject
               FROM public.thpt_students
               WHERE id = $1
               FOR UPDATE`
            : `SELECT id, student_code, full_name, email, birth_year, gender,
                      class_name, school_year, grade_level, account_provisioning_status, revision,
                      status, teacher_qualification, teacher_subject
               FROM public.thpt_students
               WHERE student_code = $1
               FOR UPDATE`,
          [params.studentId ?? normalizedCode],
        );

        const student = studentRes.rows[0];
        if (!student) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy học sinh phù hợp.",
          );
        }
        if (
          student.teacher_qualification !== null ||
          student.teacher_subject !== null
        ) {
          throw new StudentManagementError(
            "INVALID_STUDENT",
            "Không thể xếp hồ sơ giáo viên vào danh sách học sinh của lớp.",
          );
        }
        if (student.status !== "active") {
          throw new StudentManagementError(
            "INVALID_STUDENT",
            "Chỉ có thể xếp lớp cho học sinh đang hoạt động.",
          );
        }
        if (student.school_year !== targetClass.schoolYear) {
          throw new StudentManagementError(
            "CLASS_YEAR_MISMATCH",
            `Học sinh thuộc năm học ${student.school_year}, không khớp với năm học ${targetClass.schoolYear} của lớp ${targetClass.classCode}.`,
            undefined,
            {
              studentYear: student.school_year,
              targetYear: targetClass.schoolYear,
            },
          );
        }
        if (Number(student.grade_level) !== targetClass.gradeLevel) {
          throw new StudentManagementError(
            "CLASS_GRADE_MISMATCH",
            `Học sinh thuộc khối ${student.grade_level}, không thể xếp vào lớp khối ${targetClass.gradeLevel} (${targetClass.classCode}).`,
            undefined,
            {
              studentGrade: Number(student.grade_level),
              targetGrade: targetClass.gradeLevel,
            },
          );
        }

        if (student.class_name === targetClass.classCode) {
          await client.query("COMMIT");
          inTx = false;
          return {
            student: mapRosterStudent(student),
            classInfo: targetClass,
            transferredFromClassCode: null,
            transferLog: null,
          };
        }

        const currentClassRes = await client.query<{
          is_unassigned_pool: boolean;
        }>(
          `SELECT is_unassigned_pool
           FROM public.thpt_classes
           WHERE class_code = $1 AND school_year = $2`,
          [student.class_name, student.school_year],
        );
        const isTransfer = !(
          currentClassRes.rows[0]?.is_unassigned_pool ?? false
        );

        const studentRevision = Number(student.revision);
        if (
          (isTransfer || params.expectedStudentRevision !== undefined) &&
          params.expectedStudentRevision !== studentRevision
        ) {
          throw new StudentManagementError(
            "CLASS_TRANSFER_CONFIRMATION_REQUIRED",
            `Học sinh ${student.full_name} (${student.student_code}) đang thuộc lớp ${student.class_name}. Vui lòng xác nhận chuyển sang lớp ${targetClass.classCode}.`,
            undefined,
            {
              studentId: student.id,
              studentCode: student.student_code,
              fullName: student.full_name,
              fromClassCode: student.class_name,
              toClassCode: targetClass.classCode,
              studentRevision,
            },
          );
        }

        if (targetClass.activeStudentCount >= targetClass.maxCapacity) {
          throw new StudentManagementError(
            "CLASS_CAPACITY_EXCEEDED",
            `Lớp ${targetClass.classCode} đã đủ sĩ số tối đa ${targetClass.maxCapacity} học sinh.`,
            undefined,
            {
              classCode: targetClass.classCode,
              activeStudentCount: targetClass.activeStudentCount,
              maxCapacity: targetClass.maxCapacity,
            },
          );
        }

        const previousClassCode = student.class_name;
        const updatedStudentRes = await client.query<DbRosterStudentRow>(
          `UPDATE public.thpt_students
           SET class_name = $2,
               revision = revision + 1
           WHERE id = $1
           RETURNING id, student_code, full_name, email, birth_year, gender,
                     class_name, school_year, grade_level, account_provisioning_status, revision`,
          [student.id, targetClass.classCode],
        );

        let transferLog: StudentTransferLogDto | null = null;
        if (isTransfer) {
          const actorName = await loadActorDisplayName(client, ctx.actor.id);
          const logInsertRes = await client.query<{
            id: string;
            created_at: Date;
          }>(
            `INSERT INTO public.student_class_transfer_logs (
               student_id, school_year, from_class_code, to_class_code, source, actor_user_id, created_at
             ) VALUES ($1, $2, $3, $4, 'single', $5, $6)
             RETURNING id, created_at`,
            [
              student.id,
              targetClass.schoolYear,
              previousClassCode,
              targetClass.classCode,
              ctx.actor.id,
              params.now,
            ],
          );
          transferLog = {
            id: logInsertRes.rows[0]!.id,
            studentId: student.id,
            studentCode: student.student_code,
            fullName: student.full_name,
            schoolYear: targetClass.schoolYear,
            fromClassCode: previousClassCode,
            toClassCode: targetClass.classCode,
            source: "single",
            actorName,
            createdAt: new Date(logInsertRes.rows[0]!.created_at).toISOString(),
          };
          await insertAuditLog(client, {
            action: "student_class_transferred",
            actorUserId: ctx.actor.id,
            studentId: student.id,
            status: "transferred",
            metadata: {
              fromClassCode: previousClassCode,
              toClassCode: targetClass.classCode,
              schoolYear: targetClass.schoolYear,
              source: "single",
            },
            now: params.now,
          });
        } else {
          await insertAuditLog(client, {
            action: "student_class_assigned",
            actorUserId: ctx.actor.id,
            studentId: student.id,
            status: "assigned",
            metadata: {
              fromClassCode: previousClassCode,
              toClassCode: targetClass.classCode,
              schoolYear: targetClass.schoolYear,
              source: "single",
            },
            now: params.now,
          });
        }

        const refreshedClass = await queryClassSummary(client, targetClass.id);
        await client.query("COMMIT");
        inTx = false;

        return {
          student: mapRosterStudent(updatedStudentRes.rows[0]!),
          classInfo: refreshedClass!,
          transferredFromClassCode: isTransfer ? previousClassCode : null,
          transferLog,
        };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async createRosterImportPreviewTx(ctx, params) {
      assertUuid(params.classId, "NOT_FOUND");
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const targetClass = await lockManagedClassAndRequireHomeroomInTx(
          client,
          params.classId,
        );

        const codes = Array.from(
          new Set(params.rows.map((r) => normalizeCodeString(r.studentCode))),
        );
        const studentsRes = codes.length
          ? await client.query<{
              id: string;
              student_code: string;
              full_name: string;
              class_name: string;
              school_year: string;
              grade_level: number;
              status: string;
              teacher_qualification: string | null;
              teacher_subject: string | null;
              is_unassigned_pool: boolean | null;
            }>(
              `SELECT s.id,
                      s.student_code,
                      s.full_name,
                      s.class_name,
                      s.school_year,
                      s.grade_level,
                      s.status,
                      s.teacher_qualification,
                      s.teacher_subject,
                      c.is_unassigned_pool
               FROM public.thpt_students s
               LEFT JOIN public.thpt_classes c
                 ON c.class_code = s.class_name AND c.school_year = s.school_year
               WHERE s.student_code = ANY($1::text[])`,
              [codes],
            )
          : { rows: [] };

        const byCode = new Map(
          studentsRes.rows.map((s) => [s.student_code, s]),
        );

        const importInsert = await client.query<{
          id: string;
          expires_at: Date;
        }>(
          `INSERT INTO public.class_roster_imports (
             class_id, created_by, source_filename, status, expires_at, created_at,
             homeroom_revision
           ) VALUES ($1, $2, $3, 'preview', $4, $5, $6)
           RETURNING id, expires_at`,
          [
            targetClass.id,
            ctx.actor.id,
            params.sourceFilename.trim().slice(0, 255) || "roster.csv",
            params.expiresAt,
            params.now,
            targetClass.homeroomTeacher?.revision,
          ],
        );
        const importId = importInsert.rows[0]!.id;

        const seenCodes = new Set<string>();
        const previewRows: RosterImportPreviewRowDto[] = [];

        for (const row of params.rows) {
          const code = normalizeCodeString(row.studentCode);
          let resolvedStudentId: string | null = null;
          let fullName: string | null = null;
          let currentClassCode: string | null = null;
          let action: RosterImportPreviewAction = "invalid";
          let fromClassCode: string | null = null;
          let errorCode: string | null = null;
          let errorMessage: string | null = null;
          let outcome: RosterImportRowOutcome = "pending";
          let outcomeCode: string | null = null;

          if (seenCodes.has(code)) {
            errorCode = "DUPLICATE_IN_CSV";
            errorMessage = "Mã học sinh bị lặp lại trong tệp CSV.";
          } else {
            seenCodes.add(code);
            const found = byCode.get(code);
            if (!found) {
              errorCode = "STUDENT_NOT_FOUND";
              errorMessage = "Không tìm thấy học sinh với mã này.";
            } else {
              resolvedStudentId = found.id;
              fullName = found.full_name;
              currentClassCode = found.class_name;

              if (
                found.teacher_qualification !== null ||
                found.teacher_subject !== null
              ) {
                errorCode = "INVALID_STUDENT";
                errorMessage =
                  "Mã này thuộc hồ sơ giáo viên, không thể xếp vào lớp học sinh.";
              } else if (found.status !== "active") {
                errorCode = "INVALID_STUDENT";
                errorMessage = "Học sinh không ở trạng thái đang hoạt động.";
              } else if (found.school_year !== targetClass.schoolYear) {
                errorCode = "CLASS_YEAR_MISMATCH";
                errorMessage = `Học sinh thuộc năm học ${found.school_year}, không khớp ${targetClass.schoolYear}.`;
              } else if (Number(found.grade_level) !== targetClass.gradeLevel) {
                errorCode = "CLASS_GRADE_MISMATCH";
                errorMessage = `Học sinh thuộc khối ${found.grade_level}, không khớp khối ${targetClass.gradeLevel}.`;
              } else if (found.class_name === targetClass.classCode) {
                action = "already_in_class";
                fromClassCode = found.class_name;
                outcome = "already_in_class";
                outcomeCode = "ALREADY_IN_CLASS";
              } else if (found.is_unassigned_pool) {
                action = "enroll";
                fromClassCode = found.class_name;
              } else {
                action = "transfer";
                fromClassCode = found.class_name;
              }
            }
          }

          await client.query(
            `INSERT INTO public.class_roster_import_rows (
               import_id, row_number, student_code, resolved_student_id,
               action, from_class_code, error_code, error_message, outcome, outcome_code
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              importId,
              row.rowNumber,
              code,
              resolvedStudentId,
              action,
              fromClassCode,
              errorCode,
              errorMessage,
              outcome,
              outcomeCode,
            ],
          );

          previewRows.push({
            rowNumber: row.rowNumber,
            studentCode: code,
            resolvedStudentId,
            fullName,
            currentClassCode,
            action,
            fromClassCode,
            errorCode,
            errorMessage,
            outcome,
            outcomeCode,
          });
        }

        const availableSlots = Math.max(
          0,
          targetClass.maxCapacity - targetClass.activeStudentCount,
        );
        const summary = buildImportSummary(previewRows, availableSlots);

        await insertAuditLog(client, {
          action: "roster_import_previewed",
          actorUserId: ctx.actor.id,
          status: "previewed",
          metadata: {
            importId,
            classId: targetClass.id,
            classCode: targetClass.classCode,
            schoolYear: targetClass.schoolYear,
            totalRows: summary.totalRows,
            readyEnrollCount: summary.readyEnrollCount,
            transferCount: summary.transferCount,
            invalidCount: summary.invalidCount,
          },
          now: params.now,
        });

        await client.query("COMMIT");
        inTx = false;

        return {
          id: importId,
          classId: targetClass.id,
          classCode: targetClass.classCode,
          schoolYear: targetClass.schoolYear,
          status: "preview",
          sourceFilename: params.sourceFilename,
          expiresAt: new Date(importInsert.rows[0]!.expires_at).toISOString(),
          confirmedAt: null,
          summary,
          rows: previewRows,
        };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async confirmRosterImportTx(ctx, params) {
      assertUuid(params.classId, "NOT_FOUND");
      assertUuid(params.importId, "NOT_FOUND");
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const targetClass = await lockManagedClassAndRequireHomeroomInTx(
          client,
          params.classId,
        );

        const importRes = await client.query<DbRosterImportRow>(
          `SELECT i.id, i.class_id, c.class_code, c.school_year, i.created_by,
                  i.source_filename, i.status, i.expires_at, i.confirmed_at,
                  i.homeroom_revision
           FROM public.class_roster_imports i
           JOIN public.thpt_classes c ON c.id = i.class_id
           WHERE i.id = $1 AND i.class_id = $2
           FOR UPDATE OF i`,
          [params.importId, targetClass.id],
        );
        const importBatch = importRes.rows[0];
        if (!importBatch || importBatch.created_by !== ctx.actor.id) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy phiên nhập CSV xếp lớp.",
          );
        }
        if (importBatch.status === "expired") {
          throw new StudentManagementError(
            "ROSTER_IMPORT_EXPIRED",
            "Phiên xem trước CSV đã hết hạn. Vui lòng tải tệp CSV lại.",
          );
        }
        if (importBatch.status === "confirmed") {
          const confirmedItemsRes = await client.query<DbRosterImportItemRow>(
            `SELECT r.id, r.row_number, r.student_code, r.resolved_student_id,
                    s.full_name, s.class_name AS current_class_code,
                    r.action, r.from_class_code, r.error_code, r.error_message,
                    r.outcome, r.outcome_code
             FROM public.class_roster_import_rows r
             LEFT JOIN public.thpt_students s ON s.id = r.resolved_student_id
             WHERE r.import_id = $1
             ORDER BY r.row_number ASC`,
            [importBatch.id],
          );
          const replayLogsRes = await client.query<DbTransferLogRow>(
            `SELECT l.id, l.student_id, s.student_code, s.full_name,
                    l.school_year, l.from_class_code, l.to_class_code, l.source,
                    u.display_name AS actor_name, l.created_at
             FROM public.student_class_transfer_logs l
             JOIN public.thpt_students s ON s.id = l.student_id
             JOIN public.users u ON u.id = l.actor_user_id
             WHERE l.import_id = $1
             ORDER BY l.created_at ASC`,
            [importBatch.id],
          );
          const mappedRows = confirmedItemsRes.rows.map(mapRosterImportItem);
          let enrolledCount = 0;
          let transferredCount = 0;
          let alreadyInClassCount = 0;
          let skippedCount = 0;
          for (const row of mappedRows) {
            if (row.outcome === "enrolled") enrolledCount += 1;
            else if (row.outcome === "transferred") transferredCount += 1;
            else if (row.outcome === "already_in_class")
              alreadyInClassCount += 1;
            else skippedCount += 1;
          }
          const postAvailableSlots = Math.max(
            0,
            targetClass.maxCapacity - targetClass.activeStudentCount,
          );
          await client.query("COMMIT");
          inTx = false;
          return {
            importBatch: {
              id: importBatch.id,
              classId: targetClass.id,
              classCode: targetClass.classCode,
              schoolYear: targetClass.schoolYear,
              status: "confirmed",
              sourceFilename: importBatch.source_filename,
              expiresAt: new Date(importBatch.expires_at).toISOString(),
              confirmedAt: importBatch.confirmed_at
                ? new Date(importBatch.confirmed_at).toISOString()
                : null,
              summary: buildImportSummary(mappedRows, postAvailableSlots),
              rows: mappedRows,
            },
            classInfo: targetClass,
            enrolledCount,
            transferredCount,
            alreadyInClassCount,
            skippedCount,
            transferLogs: replayLogsRes.rows.map(mapTransferLog),
          };
        }
        if (importBatch.status !== "preview") {
          throw new StudentManagementError(
            "ROSTER_IMPORT_INVALID_STATE",
            "Phiên nhập CSV này không ở trạng thái hợp lệ để xác nhận.",
          );
        }
        if (
          new Date(importBatch.expires_at).getTime() <= params.now.getTime()
        ) {
          throw new StudentManagementError(
            "ROSTER_IMPORT_EXPIRED",
            "Phiên xem trước CSV đã hết hạn. Vui lòng tải tệp CSV lại.",
          );
        }
        if (
          importBatch.homeroom_revision !==
          targetClass.homeroomTeacher?.revision
        ) {
          throw new StudentManagementError(
            "ROSTER_IMPORT_INVALID_STATE",
            "Phân công giáo viên chủ nhiệm đã thay đổi hoặc bản xem trước đã cũ. Vui lòng xem trước lại tệp CSV.",
          );
        }

        const itemRes = await client.query<DbRosterImportItemRow>(
          `SELECT r.id, r.row_number, r.student_code, r.resolved_student_id,
                  s.full_name, s.class_name AS current_class_code,
                  r.action, r.from_class_code, r.error_code, r.error_message,
                  r.outcome, r.outcome_code
           FROM public.class_roster_import_rows r
           LEFT JOIN public.thpt_students s ON s.id = r.resolved_student_id
           WHERE r.import_id = $1
           ORDER BY r.row_number ASC
           FOR UPDATE OF r`,
          [importBatch.id],
        );

        const confirmedTransferSet = new Set(
          (params.confirmedTransferStudentCodes ?? []).map((c) =>
            normalizeCodeString(c),
          ),
        );

        const rowsToLockIds = itemRes.rows
          .filter(
            (r) =>
              r.resolved_student_id &&
              (r.action === "enroll" ||
                r.action === "already_in_class" ||
                (r.action === "transfer" &&
                  confirmedTransferSet.has(r.student_code))),
          )
          .map((r) => r.resolved_student_id!)
          .sort();

        const lockedStudentsById = new Map<
          string,
          {
            id: string;
            student_code: string;
            full_name: string;
            class_name: string;
            school_year: string;
            grade_level: number;
            status: string;
            teacher_qualification: string | null;
            teacher_subject: string | null;
          }
        >();

        if (rowsToLockIds.length > 0) {
          const lockedRes = await client.query<{
            id: string;
            student_code: string;
            full_name: string;
            class_name: string;
            school_year: string;
            grade_level: number;
            status: string;
            teacher_qualification: string | null;
            teacher_subject: string | null;
          }>(
            `SELECT id, student_code, full_name, class_name, school_year, grade_level,
                    status, teacher_qualification, teacher_subject
             FROM public.thpt_students
             WHERE id = ANY($1::uuid[])
             ORDER BY id ASC
             FOR UPDATE`,
            [rowsToLockIds],
          );

          for (const st of lockedRes.rows) {
            lockedStudentsById.set(st.id, st);
          }
        }

        const placements: Array<{
          rowItem: DbRosterImportItemRow;
          studentId: string;
          studentCode: string;
          fullName: string;
          fromClassCode: string;
          isTransfer: boolean;
        }> = [];
        const skippedRows: Array<{ id: string; code: string }> = [];
        const alreadyInClassRows: Array<{ id: string }> = [];

        for (const row of itemRes.rows) {
          if (row.action === "invalid") {
            skippedRows.push({
              id: row.id,
              code: row.error_code ?? "INVALID_ROW",
            });
            continue;
          }
          if (
            row.action === "transfer" &&
            !confirmedTransferSet.has(row.student_code)
          ) {
            skippedRows.push({
              id: row.id,
              code: "TRANSFER_NOT_CONFIRMED",
            });
            continue;
          }

          const liveStudent = row.resolved_student_id
            ? lockedStudentsById.get(row.resolved_student_id)
            : undefined;
          if (
            !liveStudent ||
            liveStudent.status !== "active" ||
            liveStudent.teacher_qualification !== null ||
            liveStudent.teacher_subject !== null ||
            liveStudent.school_year !== targetClass.schoolYear ||
            Number(liveStudent.grade_level) !== targetClass.gradeLevel ||
            liveStudent.class_name !== row.from_class_code
          ) {
            throw new StudentManagementError(
              "ROSTER_IMPORT_INVALID_STATE",
              `Hồ sơ hoặc lớp hiện tại của học sinh ${row.student_code} đã thay đổi. Vui lòng xem trước lại tệp CSV.`,
              undefined,
              { studentCode: row.student_code },
            );
          }
          if (liveStudent.class_name === targetClass.classCode) {
            alreadyInClassRows.push({ id: row.id });
            continue;
          }

          placements.push({
            rowItem: row,
            studentId: liveStudent.id,
            studentCode: liveStudent.student_code,
            fullName: liveStudent.full_name,
            fromClassCode: liveStudent.class_name,
            isTransfer: row.action === "transfer",
          });
        }

        const availableSlots = Math.max(
          0,
          targetClass.maxCapacity - targetClass.activeStudentCount,
        );
        if (placements.length > availableSlots) {
          throw new StudentManagementError(
            "CLASS_CAPACITY_EXCEEDED",
            `Lớp ${targetClass.classCode} chỉ còn ${availableSlots} chỗ trống (sĩ số hiện tại ${targetClass.activeStudentCount}/${targetClass.maxCapacity}), không thể thêm ${placements.length} học sinh. Toàn bộ lô đã được hoàn tác.`,
            undefined,
            {
              classCode: targetClass.classCode,
              availableSlots,
              requiredCount: placements.length,
              activeStudentCount: targetClass.activeStudentCount,
              maxCapacity: targetClass.maxCapacity,
            },
          );
        }

        const transferLogs: StudentTransferLogDto[] = [];
        const actorName = placements.some((p) => p.isTransfer)
          ? await loadActorDisplayName(client, ctx.actor.id)
          : "";
        let enrolledCount = 0;
        let transferredCount = 0;

        for (const p of placements) {
          await client.query(
            `UPDATE public.thpt_students
             SET class_name = $2,
                 revision = revision + 1
             WHERE id = $1`,
            [p.studentId, targetClass.classCode],
          );

          const outcome: RosterImportRowOutcome = p.isTransfer
            ? "transferred"
            : "enrolled";
          await client.query(
            `UPDATE public.class_roster_import_rows
             SET outcome = $2,
                 outcome_code = NULL,
                 from_class_code = $3
             WHERE id = $1`,
            [p.rowItem.id, outcome, p.fromClassCode],
          );

          if (p.isTransfer) {
            transferredCount += 1;
            const logRes = await client.query<{ id: string; created_at: Date }>(
              `INSERT INTO public.student_class_transfer_logs (
                 student_id, school_year, from_class_code, to_class_code,
                 source, actor_user_id, import_id, created_at
               ) VALUES ($1, $2, $3, $4, 'csv_import', $5, $6, $7)
               RETURNING id, created_at`,
              [
                p.studentId,
                targetClass.schoolYear,
                p.fromClassCode,
                targetClass.classCode,
                ctx.actor.id,
                importBatch.id,
                params.now,
              ],
            );
            transferLogs.push({
              id: logRes.rows[0]!.id,
              studentId: p.studentId,
              studentCode: p.studentCode,
              fullName: p.fullName,
              schoolYear: targetClass.schoolYear,
              fromClassCode: p.fromClassCode,
              toClassCode: targetClass.classCode,
              source: "csv_import",
              actorName,
              createdAt: new Date(logRes.rows[0]!.created_at).toISOString(),
            });
            await insertAuditLog(client, {
              action: "student_class_transferred",
              actorUserId: ctx.actor.id,
              studentId: p.studentId,
              status: "transferred",
              metadata: {
                importId: importBatch.id,
                fromClassCode: p.fromClassCode,
                toClassCode: targetClass.classCode,
                schoolYear: targetClass.schoolYear,
                source: "csv_import",
              },
              now: params.now,
            });
          } else {
            enrolledCount += 1;
            await insertAuditLog(client, {
              action: "student_class_assigned",
              actorUserId: ctx.actor.id,
              studentId: p.studentId,
              status: "assigned",
              metadata: {
                importId: importBatch.id,
                fromClassCode: p.fromClassCode,
                toClassCode: targetClass.classCode,
                schoolYear: targetClass.schoolYear,
                source: "csv_import",
              },
              now: params.now,
            });
          }
        }

        for (const s of skippedRows) {
          await client.query(
            `UPDATE public.class_roster_import_rows
             SET outcome = 'skipped', outcome_code = $2
             WHERE id = $1`,
            [s.id, s.code],
          );
        }
        for (const a of alreadyInClassRows) {
          await client.query(
            `UPDATE public.class_roster_import_rows
             SET outcome = 'already_in_class', outcome_code = 'ALREADY_IN_CLASS'
             WHERE id = $1`,
            [a.id],
          );
        }

        await client.query(
          `UPDATE public.class_roster_imports
           SET status = 'confirmed', confirmed_at = $2
           WHERE id = $1`,
          [importBatch.id, params.now],
        );

        await insertAuditLog(client, {
          action: "roster_import_confirmed",
          actorUserId: ctx.actor.id,
          status: "confirmed",
          metadata: {
            importId: importBatch.id,
            classId: targetClass.id,
            classCode: targetClass.classCode,
            enrolledCount,
            transferredCount,
            alreadyInClassCount: alreadyInClassRows.length,
            skippedCount: skippedRows.length,
          },
          now: params.now,
        });

        const updatedItemRes = await client.query<DbRosterImportItemRow>(
          `SELECT r.id, r.row_number, r.student_code, r.resolved_student_id,
                  s.full_name, s.class_name AS current_class_code,
                  r.action, r.from_class_code, r.error_code, r.error_message,
                  r.outcome, r.outcome_code
           FROM public.class_roster_import_rows r
           LEFT JOIN public.thpt_students s ON s.id = r.resolved_student_id
           WHERE r.import_id = $1
           ORDER BY r.row_number ASC`,
          [importBatch.id],
        );

        const refreshedClass = await queryClassSummary(client, targetClass.id);
        await client.query("COMMIT");
        inTx = false;

        const mappedRows = updatedItemRes.rows.map(mapRosterImportItem);
        const postAvailableSlots = Math.max(
          0,
          refreshedClass!.maxCapacity - refreshedClass!.activeStudentCount,
        );

        return {
          importBatch: {
            id: importBatch.id,
            classId: targetClass.id,
            classCode: targetClass.classCode,
            schoolYear: targetClass.schoolYear,
            status: "confirmed",
            sourceFilename: importBatch.source_filename,
            expiresAt: new Date(importBatch.expires_at).toISOString(),
            confirmedAt: params.now.toISOString(),
            summary: buildImportSummary(mappedRows, postAvailableSlots),
            rows: mappedRows,
          },
          classInfo: refreshedClass!,
          enrolledCount,
          transferredCount,
          alreadyInClassCount: alreadyInClassRows.length,
          skippedCount: skippedRows.length,
          transferLogs,
        };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async removeStudentFromClassTx(
      ctx,
      params,
    ): Promise<RemoveStudentFromClassResultDto> {
      assertUuid(params.classId, "NOT_FOUND");
      assertUuid(params.studentId, "NOT_FOUND");

      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `roster-class:${params.classId}`,
        ]);
        const sourceClass = await queryClassSummary(client, params.classId);
        if (!sourceClass) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy lớp thuộc phạm vi xếp lớp.",
          );
        }

        const studentRes = await client.query<
          DbRosterStudentRow & {
            status: string;
            teacher_qualification: string | null;
            teacher_subject: string | null;
          }
        >(
          `SELECT id, student_code, full_name, email, birth_year, gender,
                  class_name, school_year, grade_level, account_provisioning_status, revision,
                  status, teacher_qualification, teacher_subject
           FROM public.thpt_students
           WHERE id = $1
           FOR UPDATE`,
          [params.studentId],
        );
        const student = studentRes.rows[0];
        if (!student) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy học sinh.",
          );
        }
        if (
          student.teacher_qualification !== null ||
          student.teacher_subject !== null
        ) {
          throw new StudentManagementError(
            "INVALID_STUDENT",
            "Thao tác đưa ra khỏi lớp chỉ áp dụng cho hồ sơ học sinh.",
          );
        }
        if (student.status !== "active") {
          throw new StudentManagementError(
            "PROFILE_ARCHIVED",
            "Hồ sơ học sinh đã lưu trữ, không thể thực hiện thao tác đưa khỏi lớp.",
          );
        }
        if (
          student.school_year !== sourceClass.schoolYear ||
          student.class_name !== sourceClass.classCode
        ) {
          throw new StudentManagementError(
            "STUDENT_NOT_IN_CLASS",
            `Học sinh ${student.full_name} hiện không thuộc lớp ${sourceClass.classCode}.`,
            undefined,
            {
              currentClassCode: student.class_name,
              targetClassCode: sourceClass.classCode,
            },
          );
        }
        if (Number(student.revision) !== params.expectedStudentRevision) {
          throw new StudentManagementError(
            "CONFLICT",
            "Thông tin học sinh vừa thay đổi ở phiên khác. Vui lòng tải lại lớp.",
            undefined,
            { currentRevision: Number(student.revision) },
          );
        }

        const poolRes = await client.query<{ class_code: string }>(
          `SELECT class_code
           FROM public.thpt_classes
           WHERE school_year = $1
             AND grade_level = $2
             AND is_unassigned_pool = true
             AND active = true
           ORDER BY class_code ASC
           LIMIT 1`,
          [sourceClass.schoolYear, Number(student.grade_level)],
        );
        const unassignedPool = poolRes.rows[0]?.class_code;
        if (!unassignedPool) {
          throw new StudentManagementError(
            "UNASSIGNED_CLASS_POOL_NOT_FOUND",
            `Không tìm thấy nhóm chờ xếp lớp đang hoạt động cho khối ${student.grade_level} (${sourceClass.schoolYear}).`,
          );
        }

        const updatedRes = await client.query<DbRosterStudentRow>(
          `UPDATE public.thpt_students
           SET class_name = $2,
               revision = revision + 1
           WHERE id = $1
           RETURNING id, student_code, full_name, email, birth_year, gender,
                     class_name, school_year, grade_level, account_provisioning_status, revision`,
          [student.id, unassignedPool],
        );

        const actorName = await loadActorDisplayName(client, ctx.actor.id);
        const logRes = await client.query<{ id: string; created_at: Date }>(
          `INSERT INTO public.student_class_transfer_logs (
             student_id, school_year, from_class_code, to_class_code,
             source, reason, actor_user_id, created_at
           ) VALUES ($1, $2, $3, $4, 'removal', $5, $6, $7)
           RETURNING id, created_at`,
          [
            student.id,
            sourceClass.schoolYear,
            sourceClass.classCode,
            unassignedPool,
            params.reason,
            ctx.actor.id,
            params.now,
          ],
        );

        const transferLog: StudentTransferLogDto = {
          id: logRes.rows[0]!.id,
          studentId: student.id,
          studentCode: student.student_code,
          fullName: student.full_name,
          schoolYear: sourceClass.schoolYear,
          fromClassCode: sourceClass.classCode,
          toClassCode: unassignedPool,
          source: "removal",
          reason: params.reason,
          actorName,
          createdAt: new Date(logRes.rows[0]!.created_at).toISOString(),
        };

        await insertAuditLog(client, {
          action: "student_class_removed",
          actorUserId: ctx.actor.id,
          studentId: student.id,
          status: "removed",
          metadata: {
            fromClassCode: sourceClass.classCode,
            toClassCode: unassignedPool,
            schoolYear: sourceClass.schoolYear,
            reason: params.reason,
          },
          now: params.now,
        });

        const refreshedClass = await queryClassSummary(client, sourceClass.id);
        await client.query("COMMIT");
        inTx = false;

        return {
          student: mapRosterStudent(updatedRes.rows[0]!),
          classInfo: refreshedClass!,
          unassignedPoolClassCode: unassignedPool,
          transferLog,
        };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
