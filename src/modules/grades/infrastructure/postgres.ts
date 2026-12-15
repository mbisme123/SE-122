import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  GRADEBOOK_CLASS_CODES,
  GRADEBOOK_SCHOOL_YEAR,
  GRADE_FORMULA_VERSION,
  GRADE_IMPORT_TTL_MINUTES,
  GRADE_SCORE_FIELDS,
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type GradeCellDto,
  type GradeCellStatus,
  type GradeImportConfirmResultDto,
  type GradeImportPreviewDto,
  type GradeImportPreviewRowAction,
  type GradeImportPreviewRowDto,
  type GradeScoreField,
  type GradeScores,
  type GradebookDto,
  type GradebookStudentRowDto,
  type SaveGradeResultDto,
  type StudentTranscriptDto,
  type StudentTranscriptSubjectRowDto,
  type SubjectCode,
  type TeacherGradebookClassDto,
  type TeacherGradebooksOverviewDto,
  type TeachingAssignmentClassDto,
  type TeachingAssignmentDto,
  type TeachingAssignmentLogDto,
  type TeachingAssignmentSlotDto,
  type TeachingAssignmentTeacherOptionDto,
  type TeachingAssignmentsOverviewDto,
  type Term,
  type TermGradeSnapshotDto,
  type TermGradeSnapshotSubjectStateDto,
  type VoidGradeResultDto,
} from "../../../contracts/grades.ts";
import {
  assertActiveStudentAdminInTx,
  lockAuthenticatedSessionForShare,
  lockUsersForShare,
  verifyReadActorSession,
} from "../../identity/infrastructure/public.ts";
import { syncTimetablesOnAssignmentChangeInTx } from "../../timetable/infrastructure/public.ts";
import { GradesError } from "../domain/errors.ts";
import {
  calculateTermTotalFromThousandths,
  canonicalJsonSha256,
  formatScoreTwoDecimals,
  hundredthsToScore,
  roundHalfUpThousandthsToHundredths,
} from "../domain/rules.ts";
import type { GradeImportPreviewRowInput, GradesStore } from "../ports/store.ts";

export type GradesStoreTestHooks = {
  beforeSnapshotInsert?: (ctx: {
    studentId: string;
    term: Term;
    subject: SubjectCode;
  }) => void | Promise<void>;
  afterBatchRowWrite?: (ctx: {
    studentId: string;
    index: number;
  }) => void | Promise<void>;
};

function resolvePool(poolOrGetter: Pool | (() => Pool)): Pool {
  return typeof poolOrGetter === "function" ? poolOrGetter() : poolOrGetter;
}

type DbAssignmentRow = {
  id: string;
  school_year: string;
  class_id: string;
  class_code: string;
  grade_level: number;
  subject_code: SubjectCode;
  teacher_id: string;
  teacher_code: string;
  teacher_name: string;
  teacher_declared_subject: string;
  teacher_qualification: string;
  teacher_user_id: string | null;
  revision: number;
  assigned_at: Date;
};

type DbGradebookClassRow = {
  id: string;
  class_code: string;
  grade_level: number;
  school_year: string;
  active_student_count: number;
};

type DbGradebookStudentRow = {
  student_id: string;
  student_code: string;
  full_name: string;
  grade_revision: number | null;
  oral_hundredths: number | null;
  oral_status: GradeCellStatus | null;
  quiz_15m_hundredths: number | null;
  quiz_15m_status: GradeCellStatus | null;
  midterm_hundredths: number | null;
  midterm_status: GradeCellStatus | null;
  final_hundredths: number | null;
  final_status: GradeCellStatus | null;
  subject_total_thousandths: number | null;
  updated_at: Date | null;
};

function mapAssignmentRow(row: DbAssignmentRow): TeachingAssignmentDto {
  return {
    id: row.id,
    schoolYear: row.school_year,
    classId: row.class_id,
    classCode: row.class_code,
    gradeLevel: Number(row.grade_level) as 10 | 11 | 12,
    subjectCode: row.subject_code,
    subjectLabel: SUBJECT_LABELS[row.subject_code],
    teacherId: row.teacher_id,
    teacherCode: row.teacher_code,
    teacherName: row.teacher_name,
    teacherDeclaredSubject: row.teacher_declared_subject,
    teacherQualification: row.teacher_qualification,
    teacherUserLinked: row.teacher_user_id !== null,
    revision: Number(row.revision),
    assignedAt: new Date(row.assigned_at).toISOString(),
  };
}

function mapCell(
  hundredths: number | null,
  status: GradeCellStatus | null,
): GradeCellDto {
  const effectiveStatus: GradeCellStatus = status ?? "empty";
  return {
    status: effectiveStatus,
    score:
      effectiveStatus === "scored" && hundredths !== null
        ? hundredthsToScore(Number(hundredths))
        : null,
  };
}

function mapGradebookStudentRow(
  row: DbGradebookStudentRow,
): GradebookStudentRowDto {
  const subjectTotal =
    row.subject_total_thousandths === null ||
    row.subject_total_thousandths === undefined
      ? null
      : roundHalfUpThousandthsToHundredths(Number(row.subject_total_thousandths)) /
        100;
  return {
    studentId: row.student_id,
    studentCode: row.student_code,
    fullName: row.full_name,
    revision: row.grade_revision === null ? 0 : Number(row.grade_revision),
    cells: {
      oral: mapCell(row.oral_hundredths, row.oral_status),
      quiz15m: mapCell(row.quiz_15m_hundredths, row.quiz_15m_status),
      midterm: mapCell(row.midterm_hundredths, row.midterm_status),
      final: mapCell(row.final_hundredths, row.final_status),
    },
    subjectTotal,
    subjectTotalFormatted: formatScoreTwoDecimals(subjectTotal),
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

async function assertAdminInTx(
  client: PoolClient,
  ctx: RequestContext,
): Promise<void> {
  const ok = await assertActiveStudentAdminInTx(
    client,
    ctx.actor.id,
    ctx.sessionBindingHash,
    ctx.now,
    "students:manage",
  );
  if (!ok) {
    throw new GradesError(
      "FORBIDDEN",
      "Phiên hoặc quyền quản trị phân công giảng dạy không còn hiệu lực.",
    );
  }
}

async function assertActiveTeacherActorInTx(
  client: PoolClient,
  ctx: RequestContext,
): Promise<{
  userId: string;
  teacherId: string;
  teacherCode: string;
  fullName: string;
  declaredSubject: string;
}> {
  const teacherRes = await client.query<{
    id: string;
    student_code: string;
    full_name: string;
    teacher_subject: string;
  }>(
    `SELECT id, student_code, full_name, teacher_subject
     FROM public.thpt_students
     WHERE user_id = $1
       AND status = 'active'
       AND teacher_qualification IS NOT NULL
       AND teacher_subject IS NOT NULL
     FOR SHARE`,
    [ctx.actor.id],
  );

  const users = await lockUsersForShare(client, [ctx.actor.id]);
  const session = await lockAuthenticatedSessionForShare(
    client,
    ctx.sessionBindingHash,
    ctx.actor.id,
  );
  if (
    !session ||
    session.createdAt > ctx.now ||
    session.expiresAt <= ctx.now ||
    session.lastSeenAt <= new Date(ctx.now.getTime() - 30 * 60_000)
  ) {
    throw new GradesError(
      "UNAUTHENTICATED",
      "Phiên đăng nhập không tồn tại hoặc đã hết hạn.",
    );
  }

  const user = users[0];
  if (!user || !user.active || user.role !== "teacher") {
    throw new GradesError(
      "FORBIDDEN",
      "Tài khoản không có vai trò giáo viên đang hoạt động.",
    );
  }

  const teacher = teacherRes.rows[0];
  if (!teacher) {
    throw new GradesError(
      "FORBIDDEN",
      "Tài khoản giáo viên chưa liên kết với hồ sơ giáo viên đang hoạt động.",
    );
  }

  return {
    userId: ctx.actor.id,
    teacherId: teacher.id,
    teacherCode: teacher.student_code,
    fullName: teacher.full_name,
    declaredSubject: teacher.teacher_subject,
  };
}

/**
 * Lock hierarchy for teacher reads/writes (matches archive_thpt_profile_with_account):
 * 1. teaching_assignments FOR SHARE (by school_year + class_id + teacher_id, is_legacy = false)
 * 2. teacher thpt_students FOR SHARE
 * 3. teacher users FOR SHARE -> auth_sessions FOR SHARE
 */
async function resolveAssignedTeacherContextInTx(
  client: PoolClient,
  ctx: RequestContext,
  schoolYear: string,
  classId: string,
): Promise<{
  teacherId: string;
  teacherCode: string;
  fullName: string;
  declaredSubject: string;
  assignment: TeachingAssignmentDto;
}> {
  const teacherProfileRes = await client.query<{ id: string }>(
    `SELECT id FROM public.thpt_students WHERE user_id = $1`,
    [ctx.actor.id],
  );
  const candidateTeacherId = teacherProfileRes.rows[0]?.id;
  if (!candidateTeacherId) {
    // Still verify session so expired session returns 401 consistently
    const session = await lockAuthenticatedSessionForShare(
      client,
      ctx.sessionBindingHash,
      ctx.actor.id,
    );
    if (
      !session ||
      session.createdAt > ctx.now ||
      session.expiresAt <= ctx.now ||
      session.lastSeenAt <= new Date(ctx.now.getTime() - 30 * 60_000)
    ) {
      throw new GradesError(
        "UNAUTHENTICATED",
        "Phiên đăng nhập không tồn tại hoặc đã hết hạn.",
      );
    }
    throw new GradesError(
      "FORBIDDEN",
      "Tài khoản giáo viên chưa liên kết hồ sơ giáo viên.",
    );
  }

  const assignmentRes = await client.query<DbAssignmentRow>(
    `SELECT ta.id,
            ta.school_year,
            ta.class_id,
            c.class_code,
            c.grade_level,
            ta.subject_code,
            ta.teacher_id,
            t.student_code AS teacher_code,
            t.full_name AS teacher_name,
            t.teacher_subject AS teacher_declared_subject,
            t.teacher_qualification,
            t.user_id AS teacher_user_id,
            ta.revision,
            ta.assigned_at
     FROM public.teaching_assignments ta
     JOIN public.thpt_classes c ON c.id = ta.class_id
     JOIN public.thpt_students t ON t.id = ta.teacher_id
     WHERE ta.school_year = $1
       AND ta.class_id = $2
       AND ta.teacher_id = $3
       AND ta.is_legacy = false
     FOR SHARE OF ta`,
    [schoolYear, classId, candidateTeacherId],
  );

  const teacher = await assertActiveTeacherActorInTx(client, ctx);
  const assignmentRow = assignmentRes.rows[0];
  if (!assignmentRow) {
    throw new GradesError(
      "FORBIDDEN",
      "Giáo viên chưa được phân công giảng dạy lớp học này trong năm học hiện hành.",
    );
  }

  return {
    teacherId: teacher.teacherId,
    teacherCode: teacher.teacherCode,
    fullName: teacher.fullName,
    declaredSubject: teacher.declaredSubject,
    assignment: mapAssignmentRow(assignmentRow),
  };
}

async function queryGradebookClasses(
  client: Pick<PoolClient, "query">,
  schoolYear: string,
): Promise<{
  classes: TeacherGradebookClassDto[];
  missingClassCodes: string[];
}> {
  const res = await client.query<DbGradebookClassRow>(
    `SELECT c.id,
            c.class_code,
            c.grade_level,
            c.school_year,
            (
              SELECT COUNT(*)::int
              FROM public.thpt_students s
              WHERE s.school_year = c.school_year
                AND s.class_name = c.class_code
                AND s.status = 'active'
                AND s.teacher_qualification IS NULL
            ) AS active_student_count
     FROM public.thpt_classes c
     WHERE c.school_year = $1
       AND c.roster_managed = true
       AND c.is_unassigned_pool = false
       AND c.active = true
       AND c.class_code = ANY($2::text[])
     ORDER BY c.grade_level ASC, c.class_code ASC`,
    [schoolYear, GRADEBOOK_CLASS_CODES],
  );
  const foundCodes = new Set(res.rows.map((r) => r.class_code));
  const missingClassCodes = GRADEBOOK_CLASS_CODES.filter(
    (code) => !foundCodes.has(code),
  );
  return {
    classes: res.rows.map((r) => ({
      id: r.id,
      classCode: r.class_code,
      gradeLevel: Number(r.grade_level) as 10 | 11 | 12,
      schoolYear: r.school_year,
      activeStudentCount: Number(r.active_student_count),
    })),
    missingClassCodes,
  };
}

async function queryManagedGradebookClass(
  client: Pick<PoolClient, "query">,
  classId: string,
): Promise<TeacherGradebookClassDto | null> {
  const res = await client.query<DbGradebookClassRow>(
    `SELECT c.id,
            c.class_code,
            c.grade_level,
            c.school_year,
            (
              SELECT COUNT(*)::int
              FROM public.thpt_students s
              WHERE s.school_year = c.school_year
                AND s.class_name = c.class_code
                AND s.status = 'active'
                AND s.teacher_qualification IS NULL
            ) AS active_student_count
     FROM public.thpt_classes c
     WHERE c.id = $1
       AND c.school_year = $2
       AND c.roster_managed = true
       AND c.is_unassigned_pool = false
       AND c.active = true
       AND c.class_code = ANY($3::text[])`,
    [classId, GRADEBOOK_SCHOOL_YEAR, GRADEBOOK_CLASS_CODES],
  );
  const r = res.rows[0];
  if (!r) return null;
  return {
    id: r.id,
    classCode: r.class_code,
    gradeLevel: Number(r.grade_level) as 10 | 11 | 12,
    schoolYear: r.school_year,
    activeStudentCount: Number(r.active_student_count),
  };
}

type DbSubjectGradeRow = {
  id: string;
  student_id: string;
  school_year: string;
  term: number;
  subject_code: SubjectCode;
  oral_hundredths: number | null;
  oral_status: GradeCellStatus;
  quiz_15m_hundredths: number | null;
  quiz_15m_status: GradeCellStatus;
  midterm_hundredths: number | null;
  midterm_status: GradeCellStatus;
  final_hundredths: number | null;
  final_status: GradeCellStatus;
  subject_total_thousandths: number | null;
  revision: number;
  updated_at: Date;
};

type CellSnapshotState = Record<
  GradeScoreField,
  { status: GradeCellStatus; hundredths: number | null }
>;

function extractCellState(row: DbSubjectGradeRow | null): CellSnapshotState {
  if (!row) {
    return {
      oral: { status: "empty", hundredths: null },
      quiz15m: { status: "empty", hundredths: null },
      midterm: { status: "empty", hundredths: null },
      final: { status: "empty", hundredths: null },
    };
  }
  return {
    oral: {
      status: row.oral_status,
      hundredths:
        row.oral_hundredths === null ? null : Number(row.oral_hundredths),
    },
    quiz15m: {
      status: row.quiz_15m_status,
      hundredths:
        row.quiz_15m_hundredths === null
          ? null
          : Number(row.quiz_15m_hundredths),
    },
    midterm: {
      status: row.midterm_status,
      hundredths:
        row.midterm_hundredths === null ? null : Number(row.midterm_hundredths),
    },
    final: {
      status: row.final_status,
      hundredths:
        row.final_hundredths === null ? null : Number(row.final_hundredths),
    },
  };
}

function computeSubjectTotalThousandthsFromCells(
  cells: CellSnapshotState,
): number | null {
  if (
    cells.oral.status !== "scored" ||
    cells.quiz15m.status !== "scored" ||
    cells.midterm.status !== "scored" ||
    cells.final.status !== "scored" ||
    cells.oral.hundredths === null ||
    cells.quiz15m.hundredths === null ||
    cells.midterm.hundredths === null ||
    cells.final.hundredths === null
  ) {
    return null;
  }
  return (
    cells.oral.hundredths +
    cells.quiz15m.hundredths +
    3 * cells.midterm.hundredths +
    5 * cells.final.hundredths
  );
}

function toStudentRowDto(
  studentId: string,
  studentCode: string,
  fullName: string,
  revision: number,
  cells: CellSnapshotState,
  subjectTotalThousandths: number | null,
  updatedAt: Date | null,
): GradebookStudentRowDto {
  const subjectTotal =
    subjectTotalThousandths === null
      ? null
      : roundHalfUpThousandthsToHundredths(subjectTotalThousandths) / 100;
  return {
    studentId,
    studentCode,
    fullName,
    revision,
    cells: {
      oral: mapCell(cells.oral.hundredths, cells.oral.status),
      quiz15m: mapCell(cells.quiz15m.hundredths, cells.quiz15m.status),
      midterm: mapCell(cells.midterm.hundredths, cells.midterm.status),
      final: mapCell(cells.final.hundredths, cells.final.status),
    },
    subjectTotal,
    subjectTotalFormatted: formatScoreTwoDecimals(subjectTotal),
    updatedAt: updatedAt ? new Date(updatedAt).toISOString() : null,
  };
}

async function applySubjectGradeMutationInTx(
  client: PoolClient,
  params: {
    student: { id: string; studentCode: string; fullName: string };
    classInfo: TeacherGradebookClassDto;
    term: Term;
    assignment: TeachingAssignmentDto;
    actorUserId: string;
    now: Date;
    existingGrade: DbSubjectGradeRow | null;
    mutation:
      | {
          kind: "save" | "csv_import";
          patchHundredths: Partial<Record<GradeScoreField, number>>;
          importId: string | null;
        }
      | {
          kind: "void";
          field: GradeScoreField;
          reason: string;
        };
    testHooks?: GradesStoreTestHooks;
  },
): Promise<{
  changed: boolean;
  row: GradebookStudentRowDto;
  snapshotRevision: number | null;
}> {
  const {
    student,
    classInfo,
    term,
    assignment,
    actorUserId,
    now,
    existingGrade,
    mutation,
    testHooks,
  } = params;

  const beforeCells = extractCellState(existingGrade);
  const beforeTotalThousandths =
    existingGrade?.subject_total_thousandths ?? null;
  const beforeRevision = existingGrade ? Number(existingGrade.revision) : 0;

  const nextCells: CellSnapshotState = {
    oral: { ...beforeCells.oral },
    quiz15m: { ...beforeCells.quiz15m },
    midterm: { ...beforeCells.midterm },
    final: { ...beforeCells.final },
  };

  if (mutation.kind === "void") {
    const currentCell = beforeCells[mutation.field];
    if (currentCell.status !== "scored" || currentCell.hundredths === null) {
      throw new GradesError(
        "GRADE_FIELD_NOT_SCORED",
        "Chỉ có thể hủy hiệu lực cột điểm đang có điểm.",
        { field: "Cột điểm này hiện chưa có điểm để hủy." },
      );
    }
    nextCells[mutation.field] = { status: "voided", hundredths: null };
  } else {
    for (const field of GRADE_SCORE_FIELDS) {
      const incoming = mutation.patchHundredths[field];
      if (incoming !== undefined) {
        nextCells[field] = { status: "scored", hundredths: incoming };
      }
    }
  }

  const changed = GRADE_SCORE_FIELDS.some(
    (field) =>
      beforeCells[field].status !== nextCells[field].status ||
      beforeCells[field].hundredths !== nextCells[field].hundredths,
  );

  if (!changed) {
    return {
      changed: false,
      row: toStudentRowDto(
        student.id,
        student.studentCode,
        student.fullName,
        beforeRevision,
        beforeCells,
        beforeTotalThousandths,
        existingGrade?.updated_at ?? null,
      ),
      snapshotRevision: null,
    };
  }

  const nextTotalThousandths = computeSubjectTotalThousandthsFromCells(nextCells);
  const nextRevision = beforeRevision + 1;

  let gradeId: string;
  let updatedAt: Date;
  if (!existingGrade) {
    const inserted = await client.query<{ id: string; updated_at: Date }>(
      `INSERT INTO public.thpt_subject_grades (
         student_id, school_year, term, subject_code,
         oral_hundredths, oral_status,
         quiz_15m_hundredths, quiz_15m_status,
         midterm_hundredths, midterm_status,
         final_hundredths, final_status,
         subject_total_thousandths, revision, updated_by, updated_at
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6,
         $7, $8,
         $9, $10,
         $11, $12,
         $13, $14, $15, $16
       )
       RETURNING id, updated_at`,
      [
        student.id,
        classInfo.schoolYear,
        term,
        assignment.subjectCode,
        nextCells.oral.hundredths,
        nextCells.oral.status,
        nextCells.quiz15m.hundredths,
        nextCells.quiz15m.status,
        nextCells.midterm.hundredths,
        nextCells.midterm.status,
        nextCells.final.hundredths,
        nextCells.final.status,
        nextTotalThousandths,
        nextRevision,
        actorUserId,
        now,
      ],
    );
    gradeId = inserted.rows[0]!.id;
    updatedAt = inserted.rows[0]!.updated_at;
  } else {
    const updated = await client.query<{ id: string; updated_at: Date }>(
      `UPDATE public.thpt_subject_grades
          SET oral_hundredths = $2,
              oral_status = $3,
              quiz_15m_hundredths = $4,
              quiz_15m_status = $5,
              midterm_hundredths = $6,
              midterm_status = $7,
              final_hundredths = $8,
              final_status = $9,
              subject_total_thousandths = $10,
              revision = $11,
              updated_by = $12,
              updated_at = $13
        WHERE id = $1
        RETURNING id, updated_at`,
      [
        existingGrade.id,
        nextCells.oral.hundredths,
        nextCells.oral.status,
        nextCells.quiz15m.hundredths,
        nextCells.quiz15m.status,
        nextCells.midterm.hundredths,
        nextCells.midterm.status,
        nextCells.final.hundredths,
        nextCells.final.status,
        nextTotalThousandths,
        nextRevision,
        actorUserId,
        now,
      ],
    );
    gradeId = updated.rows[0]!.id;
    updatedAt = updated.rows[0]!.updated_at;
  }

  const versionRes = await client.query<{ id: string }>(
    `INSERT INTO public.thpt_grade_versions (
       grade_id, student_id, school_year, term, subject_code, revision,
       action, class_id, class_code, teacher_id, assignment_id, assignment_revision,
       actor_user_id, voided_field, reason, before_state, after_state, import_id, created_at
     ) VALUES (
       $1, $2, $3, $4, $5, $6,
       $7, $8, $9, $10, $11, $12,
       $13, $14, $15, $16::jsonb, $17::jsonb, $18, $19
     )
     RETURNING id`,
    [
      gradeId,
      student.id,
      classInfo.schoolYear,
      term,
      assignment.subjectCode,
      nextRevision,
      mutation.kind,
      classInfo.id,
      classInfo.classCode,
      assignment.teacherId,
      assignment.id,
      assignment.revision,
      actorUserId,
      mutation.kind === "void" ? mutation.field : null,
      mutation.kind === "void" ? mutation.reason : null,
      JSON.stringify({
        revision: beforeRevision,
        cells: beforeCells,
        subjectTotalThousandths: beforeTotalThousandths,
      }),
      JSON.stringify({
        revision: nextRevision,
        cells: nextCells,
        subjectTotalThousandths: nextTotalThousandths,
      }),
      mutation.kind === "csv_import" ? mutation.importId : null,
      now,
    ],
  );
  const triggerVersionId = versionRes.rows[0]!.id;

  // Read all 6 subjects' latest subject_total_thousandths under the locked student row
  const termGradesRes = await client.query<{
    subject_code: SubjectCode;
    subject_total_thousandths: number | null;
    revision: number;
  }>(
    `SELECT subject_code, subject_total_thousandths, revision
     FROM public.thpt_subject_grades
     WHERE student_id = $1 AND school_year = $2 AND term = $3`,
    [student.id, classInfo.schoolYear, term],
  );
  const bySubject = new Map(
    termGradesRes.rows.map((r) => [r.subject_code, r]),
  );

  const subjectsState = {} as Record<
    SubjectCode,
    TermGradeSnapshotSubjectStateDto
  >;
  const thousandthsInput = {} as Record<SubjectCode, number | null>;
  let completedSubjectCount = 0;

  for (const subj of SUBJECT_CODES) {
    const row = bySubject.get(subj);
    const totalThousandths =
      row?.subject_total_thousandths === null ||
      row?.subject_total_thousandths === undefined
        ? null
        : Number(row.subject_total_thousandths);
    if (totalThousandths !== null) {
      completedSubjectCount += 1;
    }
    thousandthsInput[subj] = totalThousandths;
    subjectsState[subj] = {
      subjectCode: subj,
      subjectLabel: SUBJECT_LABELS[subj],
      subjectTotal:
        totalThousandths === null
          ? null
          : roundHalfUpThousandthsToHundredths(totalThousandths) / 100,
      subjectTotalThousandths: totalThousandths,
      revision: row ? Number(row.revision) : 0,
    };
  }

  const termCalc = calculateTermTotalFromThousandths(thousandthsInput);
  const snapRevRes = await client.query<{ max_rev: number }>(
    `SELECT COALESCE(MAX(revision), 0)::int AS max_rev
     FROM public.thpt_term_grade_snapshots
     WHERE student_id = $1 AND school_year = $2 AND term = $3`,
    [student.id, classInfo.schoolYear, term],
  );
  const nextSnapshotRevision = Number(snapRevRes.rows[0]!.max_rev) + 1;
  const checksum = canonicalJsonSha256({
    studentId: student.id,
    schoolYear: classInfo.schoolYear,
    term,
    revision: nextSnapshotRevision,
    formulaVersion: GRADE_FORMULA_VERSION,
    subjectsState,
    termTotalThousandthsSum: termCalc ? termCalc.sumThousandths : null,
    termTotalHundredths: termCalc ? termCalc.hundredths : null,
  });

  if (testHooks?.beforeSnapshotInsert) {
    await testHooks.beforeSnapshotInsert({
      studentId: student.id,
      term,
      subject: assignment.subjectCode,
    });
  }

  await client.query(
    `INSERT INTO public.thpt_term_grade_snapshots (
       student_id, school_year, term, revision, formula_version,
       subjects_state, completed_subject_count, is_complete,
       term_total_thousandths_sum, term_total_hundredths,
       checksum, trigger_grade_version_id, created_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6::jsonb, $7, $8,
       $9, $10,
       $11, $12, $13
     )`,
    [
      student.id,
      classInfo.schoolYear,
      term,
      nextSnapshotRevision,
      GRADE_FORMULA_VERSION,
      JSON.stringify(subjectsState),
      completedSubjectCount,
      termCalc !== null,
      termCalc ? termCalc.sumThousandths : null,
      termCalc ? termCalc.hundredths : null,
      checksum,
      triggerVersionId,
      now,
    ],
  );

  return {
    changed: true,
    row: toStudentRowDto(
      student.id,
      student.studentCode,
      student.fullName,
      nextRevision,
      nextCells,
      nextTotalThousandths,
      updatedAt,
    ),
    snapshotRevision: nextSnapshotRevision,
  };
}

export function createPostgresGradesStore(
  poolOrGetter: Pool | (() => Pool),
  testHooks?: GradesStoreTestHooks,
): GradesStore {
  return {
    async listTeachingAssignments(
      ctx: RequestContext,
      schoolYear: string,
    ): Promise<TeachingAssignmentsOverviewDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const { classes, missingClassCodes } = await queryGradebookClasses(
          client,
          schoolYear,
        );

        const assignmentsRes = await client.query<DbAssignmentRow>(
          `SELECT ta.id,
                  ta.school_year,
                  ta.class_id,
                  c.class_code,
                  c.grade_level,
                  ta.subject_code,
                  ta.teacher_id,
                  t.student_code AS teacher_code,
                  t.full_name AS teacher_name,
                  t.teacher_subject AS teacher_declared_subject,
                  t.teacher_qualification,
                  t.user_id AS teacher_user_id,
                  ta.revision,
                  ta.assigned_at
           FROM public.teaching_assignments ta
           JOIN public.thpt_classes c ON c.id = ta.class_id
           JOIN public.thpt_students t ON t.id = ta.teacher_id
           WHERE ta.school_year = $1
             AND ta.is_legacy = false
           ORDER BY c.grade_level ASC, c.class_code ASC, ta.subject_code ASC`,
          [schoolYear],
        );

        const assignmentByClassSubject = new Map<string, TeachingAssignmentDto>();
        for (const row of assignmentsRes.rows) {
          assignmentByClassSubject.set(
            `${row.class_id}:${row.subject_code}`,
            mapAssignmentRow(row),
          );
        }

        const teachersRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          email: string | null;
          teacher_subject: string;
          teacher_qualification: string;
          user_id: string | null;
          assigned_subject_code: SubjectCode | null;
          assigned_class_codes: string[] | null;
        }>(
          `SELECT s.id,
                  s.student_code,
                  s.full_name,
                  s.email,
                  s.teacher_subject,
                  s.teacher_qualification,
                  s.user_id,
                  MIN(ta.subject_code) AS assigned_subject_code,
                  ARRAY_AGG(c.class_code ORDER BY c.grade_level ASC, c.class_code ASC)
                    FILTER (WHERE c.class_code IS NOT NULL) AS assigned_class_codes
           FROM public.thpt_students s
           LEFT JOIN public.teaching_assignments ta
             ON ta.teacher_id = s.id
            AND ta.school_year = $1
            AND ta.is_legacy = false
           LEFT JOIN public.thpt_classes c
             ON c.id = ta.class_id
           WHERE s.status = 'active'
             AND s.teacher_qualification IS NOT NULL
             AND s.teacher_subject IS NOT NULL
           GROUP BY s.id, s.student_code, s.full_name, s.email, s.teacher_subject, s.teacher_qualification, s.user_id
           ORDER BY s.full_name ASC, s.student_code ASC`,
          [schoolYear],
        );

        const logsRes = await client.query<{
          id: string;
          school_year: string;
          class_id: string | null;
          class_code: string | null;
          subject_code: SubjectCode;
          previous_teacher_id: string | null;
          previous_teacher_code: string | null;
          previous_teacher_name: string | null;
          new_teacher_id: string;
          new_teacher_code: string;
          new_teacher_name: string;
          revision: number;
          actor_name: string;
          created_at: Date;
        }>(
          `SELECT l.id,
                  l.school_year,
                  l.class_id,
                  c.class_code,
                  l.subject_code,
                  l.previous_teacher_id,
                  prev_t.student_code AS previous_teacher_code,
                  prev_t.full_name AS previous_teacher_name,
                  l.new_teacher_id,
                  new_t.student_code AS new_teacher_code,
                  new_t.full_name AS new_teacher_name,
                  l.revision,
                  u.display_name AS actor_name,
                  l.created_at
           FROM public.teaching_assignment_logs l
           LEFT JOIN public.thpt_classes c ON c.id = l.class_id
           LEFT JOIN public.thpt_students prev_t ON prev_t.id = l.previous_teacher_id
           JOIN public.thpt_students new_t ON new_t.id = l.new_teacher_id
           JOIN public.users u ON u.id = l.actor_user_id
           WHERE l.school_year = $1
           ORDER BY l.created_at DESC
           LIMIT 100`,
          [schoolYear],
        );

        await client.query("COMMIT");
        inTx = false;

        const slots: TeachingAssignmentSlotDto[] = [];
        for (const cls of classes) {
          for (const code of SUBJECT_CODES) {
            slots.push({
              classId: cls.id,
              classCode: cls.classCode,
              gradeLevel: cls.gradeLevel,
              subjectCode: code,
              subjectLabel: SUBJECT_LABELS[code],
              scopeTerms: [1, 2],
              assignment:
                assignmentByClassSubject.get(`${cls.id}:${code}`) ?? null,
            });
          }
        }

        const classOptions: TeachingAssignmentClassDto[] = classes.map((c) => ({
          id: c.id,
          classCode: c.classCode,
          gradeLevel: c.gradeLevel,
        }));

        const teachers: TeachingAssignmentTeacherOptionDto[] =
          teachersRes.rows.map((r) => ({
            id: r.id,
            teacherCode: r.student_code,
            fullName: r.full_name,
            email: r.email ?? "",
            declaredSubject: r.teacher_subject,
            qualification: r.teacher_qualification,
            userLinked: r.user_id !== null,
            assignedSubjectCode: r.assigned_subject_code,
            assignedSubjectLabel: r.assigned_subject_code
              ? SUBJECT_LABELS[r.assigned_subject_code]
              : null,
            assignedClassCodes: r.assigned_class_codes ?? [],
          }));

        const logs: TeachingAssignmentLogDto[] = logsRes.rows.map((r) => ({
          id: r.id,
          schoolYear: r.school_year,
          classId: r.class_id,
          classCode: r.class_code,
          subjectCode: r.subject_code,
          subjectLabel: SUBJECT_LABELS[r.subject_code],
          previousTeacherId: r.previous_teacher_id,
          previousTeacherCode: r.previous_teacher_code,
          previousTeacherName: r.previous_teacher_name,
          newTeacherId: r.new_teacher_id,
          newTeacherCode: r.new_teacher_code,
          newTeacherName: r.new_teacher_name,
          revision: Number(r.revision),
          actorName: r.actor_name,
          createdAt: new Date(r.created_at).toISOString(),
        }));

        return {
          schoolYear,
          scopeClasses: GRADEBOOK_CLASS_CODES,
          classes: classOptions,
          missingClassCodes,
          slots,
          teachers,
          logs,
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async setTeachingAssignment(
      ctx: RequestContext,
      input: {
        schoolYear: string;
        classId: string;
        subject: SubjectCode;
        teacherId: string;
        expectedRevision?: number;
      },
    ): Promise<TeachingAssignmentDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        await assertAdminInTx(client, ctx);
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `teaching-assignment:${input.schoolYear}`,
        ]);

        const classRes = await client.query<{
          id: string;
          class_code: string;
          grade_level: number;
        }>(
          `SELECT id, class_code, grade_level
           FROM public.thpt_classes
           WHERE id = $1
             AND school_year = $2
             AND roster_managed = true
             AND is_unassigned_pool = false
             AND active = true
             AND class_code = ANY($3::text[])`,
          [input.classId, input.schoolYear, GRADEBOOK_CLASS_CODES],
        );
        const cls = classRes.rows[0];
        if (!cls) {
          throw new GradesError(
            "NOT_FOUND",
            "Không tìm thấy lớp học hợp lệ để phân công giảng dạy.",
          );
        }

        const currentRes = await client.query<{
          id: string;
          teacher_id: string;
          revision: number;
        }>(
          `SELECT id, teacher_id, revision
           FROM public.teaching_assignments
           WHERE school_year = $1
             AND class_id = $2
             AND subject_code = $3
             AND is_legacy = false
           FOR UPDATE`,
          [input.schoolYear, cls.id, input.subject],
        );
        const current = currentRes.rows[0] ?? null;

        const currentRevision = current ? Number(current.revision) : 0;
        if (
          input.expectedRevision !== undefined &&
          currentRevision !== input.expectedRevision
        ) {
          throw new GradesError(
            "REVISION_CONFLICT",
            "Phân công lớp học vừa thay đổi ở phiên khác. Vui lòng tải lại trước khi lưu.",
            undefined,
            { currentRevision },
          );
        }

        const teacherRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          teacher_subject: string | null;
          teacher_qualification: string | null;
          status: string;
          user_id: string | null;
        }>(
          `SELECT id, student_code, full_name, teacher_subject, teacher_qualification, status, user_id
           FROM public.thpt_students
           WHERE id = $1
           FOR SHARE`,
          [input.teacherId],
        );
        const teacher = teacherRes.rows[0];
        if (
          !teacher ||
          teacher.status !== "active" ||
          !teacher.teacher_qualification ||
          !teacher.teacher_subject
        ) {
          throw new GradesError(
            "INVALID_TEACHER",
            "Chỉ có thể phân công hồ sơ giáo viên đang hoạt động có đủ thông tin chuyên môn.",
            { teacherId: "Hồ sơ giáo viên không hợp lệ hoặc đã lưu trữ." },
          );
        }

        const conflictRes = await client.query<{
          subject_code: SubjectCode;
        }>(
          `SELECT subject_code
           FROM public.teaching_assignments
           WHERE school_year = $1
             AND teacher_id = $2
             AND subject_code <> $3
             AND is_legacy = false
           FOR SHARE`,
          [input.schoolYear, input.teacherId, input.subject],
        );
        if (conflictRes.rows[0]) {
          const otherSubject = conflictRes.rows[0].subject_code;
          throw new GradesError(
            "TEACHER_ALREADY_ASSIGNED",
            `Giáo viên ${teacher.full_name} (${teacher.student_code}) đã được phân công môn ${SUBJECT_LABELS[otherSubject]} trong năm học ${input.schoolYear}.`,
            {
              teacherId: `Giáo viên đang phụ trách môn ${SUBJECT_LABELS[otherSubject]}.`,
            },
          );
        }

        let assignmentId: string;
        let nextRevision: number;
        let assignedAt: Date;
        const previousTeacherId = current?.teacher_id ?? null;

        if (!current) {
          const inserted = await client.query<{
            id: string;
            revision: number;
            assigned_at: Date;
          }>(
            `INSERT INTO public.teaching_assignments
               (school_year, class_id, subject_code, teacher_id, revision, assigned_by, assigned_at, is_legacy)
             VALUES ($1, $2, $3, $4, 1, $5, $6, false)
             RETURNING id, revision, assigned_at`,
            [
              input.schoolYear,
              cls.id,
              input.subject,
              input.teacherId,
              ctx.actor.id,
              ctx.now,
            ],
          );
          assignmentId = inserted.rows[0]!.id;
          nextRevision = Number(inserted.rows[0]!.revision);
          assignedAt = inserted.rows[0]!.assigned_at;
        } else {
          const updated = await client.query<{
            id: string;
            revision: number;
            assigned_at: Date;
          }>(
            `UPDATE public.teaching_assignments
                SET teacher_id = $2,
                    revision = revision + 1,
                    assigned_by = $3,
                    assigned_at = $4
              WHERE id = $1
              RETURNING id, revision, assigned_at`,
            [current.id, input.teacherId, ctx.actor.id, ctx.now],
          );
          assignmentId = updated.rows[0]!.id;
          nextRevision = Number(updated.rows[0]!.revision);
          assignedAt = updated.rows[0]!.assigned_at;
        }

        if (previousTeacherId !== input.teacherId) {
          await client.query(
            `INSERT INTO public.teaching_assignment_logs
               (assignment_id, school_year, class_id, subject_code, previous_teacher_id, new_teacher_id, revision, actor_user_id, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              assignmentId,
              input.schoolYear,
              cls.id,
              input.subject,
              previousTeacherId,
              input.teacherId,
              nextRevision,
              ctx.actor.id,
              ctx.now,
            ],
          );

          await client.query(
            `UPDATE public.grade_csv_imports
                SET status = 'expired'
              WHERE status = 'preview'
                AND school_year = $1
                AND class_id = $2
                AND subject_code = $3`,
            [input.schoolYear, cls.id, input.subject],
          );

          const syncResult = await syncTimetablesOnAssignmentChangeInTx(client, {
            schoolYear: input.schoolYear,
            classId: cls.id,
            classCode: cls.class_code,
            subjectCode: input.subject,
            assignmentId,
            assignmentRevision: nextRevision,
            previousTeacherId,
            newTeacherId: input.teacherId,
            actorUserId: ctx.actor.id,
            now: ctx.now,
          });
          if (!syncResult.ok) {
            const first = syncResult.conflicts[0]!;
            const shiftCode = `${first.shift === "AM" ? "S" : "C"}${first.period}`;
            throw new GradesError(
              "TIMETABLE_CONFLICT",
              `Không thể đổi giáo viên ${teacher.full_name} cho lớp ${cls.class_code} môn ${SUBJECT_LABELS[input.subject]} vì trùng giờ trên thời khóa biểu đã công bố (HK${first.term}, ${first.dayLabel} ${shiftCode} với lớp ${first.conflictClassCode}). Vui lòng dời tiết trên thời khóa biểu trước.`,
              {
                teacherId: `Giáo viên đang có tiết dạy lớp ${first.conflictClassCode} ở ${first.dayLabel} ${shiftCode} (HK${first.term}).`,
              },
              { conflicts: syncResult.conflicts },
            );
          }
        }

        await client.query("COMMIT");
        inTx = false;

        return {
          id: assignmentId,
          schoolYear: input.schoolYear,
          classId: cls.id,
          classCode: cls.class_code,
          gradeLevel: Number(cls.grade_level) as 10 | 11 | 12,
          subjectCode: input.subject,
          subjectLabel: SUBJECT_LABELS[input.subject],
          teacherId: teacher.id,
          teacherCode: teacher.student_code,
          teacherName: teacher.full_name,
          teacherDeclaredSubject: teacher.teacher_subject,
          teacherQualification: teacher.teacher_qualification,
          teacherUserLinked: teacher.user_id !== null,
          revision: nextRevision,
          assignedAt: new Date(assignedAt).toISOString(),
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async listTeacherGradebooks(
      ctx: RequestContext,
      schoolYear: string,
    ): Promise<TeacherGradebooksOverviewDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const teacher = await assertActiveTeacherActorInTx(client, ctx);
        const assignmentsRes = await client.query<DbAssignmentRow>(
          `SELECT ta.id,
                  ta.school_year,
                  ta.class_id,
                  c.class_code,
                  c.grade_level,
                  ta.subject_code,
                  ta.teacher_id,
                  t.student_code AS teacher_code,
                  t.full_name AS teacher_name,
                  t.teacher_subject AS teacher_declared_subject,
                  t.teacher_qualification,
                  t.user_id AS teacher_user_id,
                  ta.revision,
                  ta.assigned_at
           FROM public.teaching_assignments ta
           JOIN public.thpt_classes c ON c.id = ta.class_id
           JOIN public.thpt_students t ON t.id = ta.teacher_id
           WHERE ta.school_year = $1
             AND ta.teacher_id = $2
             AND ta.is_legacy = false
             AND c.roster_managed = true
             AND c.is_unassigned_pool = false
             AND c.active = true
             AND c.class_code = ANY($3::text[])
           ORDER BY c.grade_level ASC, c.class_code ASC`,
          [schoolYear, teacher.teacherId, GRADEBOOK_CLASS_CODES],
        );

        const assignments = assignmentsRes.rows.map(mapAssignmentRow);
        const assignment = assignments[0] ?? null;
        const assignedClassIds = new Set(assignments.map((a) => a.classId));

        const { classes: allManagedClasses, missingClassCodes } =
          assignments.length > 0
            ? await queryGradebookClasses(client, schoolYear)
            : { classes: [], missingClassCodes: [] };
        const classes = allManagedClasses.filter((c) =>
          assignedClassIds.has(c.id),
        );

        await client.query("COMMIT");
        inTx = false;

        return {
          schoolYear,
          assigned: assignments.length > 0,
          teacher: {
            id: teacher.teacherId,
            teacherCode: teacher.teacherCode,
            fullName: teacher.fullName,
            declaredSubject: teacher.declaredSubject,
          },
          assignment,
          assignments,
          classes,
          terms: assignments.length > 0 ? [1, 2] : [],
          missingClassCodes,
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getTeacherGradebook(
      ctx: RequestContext,
      input: {
        classId: string;
        term: Term;
      },
    ): Promise<GradebookDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const classInfo = await queryManagedGradebookClass(
          client,
          input.classId,
        );
        if (!classInfo) {
          throw new GradesError(
            "NOT_FOUND",
            "Không tìm thấy lớp học trong phạm vi nhập điểm.",
          );
        }

        const { assignment } = await resolveAssignedTeacherContextInTx(
          client,
          ctx,
          classInfo.schoolYear,
          classInfo.id,
        );

        const studentsRes = await client.query<DbGradebookStudentRow>(
          `SELECT s.id AS student_id,
                  s.student_code,
                  s.full_name,
                  g.revision AS grade_revision,
                  g.oral_hundredths,
                  g.oral_status,
                  g.quiz_15m_hundredths,
                  g.quiz_15m_status,
                  g.midterm_hundredths,
                  g.midterm_status,
                  g.final_hundredths,
                  g.final_status,
                  g.subject_total_thousandths,
                  g.updated_at
           FROM public.thpt_students s
           LEFT JOIN public.thpt_subject_grades g
             ON g.student_id = s.id
            AND g.school_year = $1
            AND g.term = $2
            AND g.subject_code = $3
           WHERE s.school_year = $1
             AND s.class_name = $4
             AND s.status = 'active'
             AND s.teacher_qualification IS NULL
           ORDER BY s.student_code ASC`,
          [
            classInfo.schoolYear,
            input.term,
            assignment.subjectCode,
            classInfo.classCode,
          ],
        );

        await client.query("COMMIT");
        inTx = false;

        return {
          schoolYear: classInfo.schoolYear,
          classInfo,
          term: input.term,
          assignment,
          students: studentsRes.rows.map(mapGradebookStudentRow),
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async saveGrade(
      ctx: RequestContext,
      input: {
        classId: string;
        term: Term;
        studentId: string;
        expectedRevision: number;
        patchHundredths: Partial<Record<GradeScoreField, number>>;
        payloadSha256: string;
        idempotencyKey: string;
      },
    ): Promise<SaveGradeResultDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const classInfo = await queryManagedGradebookClass(
          client,
          input.classId,
        );
        if (!classInfo) {
          throw new GradesError(
            "NOT_FOUND",
            "Không tìm thấy lớp học trong phạm vi nhập điểm.",
          );
        }

        const { assignment } = await resolveAssignedTeacherContextInTx(
          client,
          ctx,
          classInfo.schoolYear,
          classInfo.id,
        );

        const studentRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          status: string;
          school_year: string;
          class_name: string;
          teacher_qualification: string | null;
        }>(
          `SELECT id, student_code, full_name, status, school_year, class_name, teacher_qualification
           FROM public.thpt_students
           WHERE id = $1
           FOR UPDATE`,
          [input.studentId],
        );
        const student = studentRes.rows[0];
        if (
          !student ||
          student.status !== "active" ||
          student.teacher_qualification !== null ||
          student.school_year !== classInfo.schoolYear ||
          student.class_name !== classInfo.classCode
        ) {
          throw new GradesError(
            "NOT_FOUND",
            "Học sinh không còn thuộc lớp đang mở hoặc đã bị lưu trữ.",
          );
        }

        const idemRes = await client.query<{
          class_id: string;
          term: number;
          student_id: string;
          subject_code: SubjectCode;
          payload_sha256: string;
          response_payload: SaveGradeResultDto;
        }>(
          `SELECT class_id, term, student_id, subject_code, payload_sha256, response_payload
           FROM public.grade_mutation_idempotency
           WHERE actor_user_id = $1 AND operation = 'save_grade' AND idempotency_key = $2`,
          [ctx.actor.id, input.idempotencyKey],
        );
        const idem = idemRes.rows[0];
        if (idem) {
          if (
            idem.class_id !== input.classId ||
            Number(idem.term) !== input.term ||
            idem.student_id !== input.studentId ||
            idem.subject_code !== assignment.subjectCode ||
            idem.payload_sha256 !== input.payloadSha256
          ) {
            throw new GradesError(
              "IDEMPOTENCY_CONFLICT",
              "Khóa Idempotency-Key đã được dùng cho dữ liệu khác.",
            );
          }
          await client.query("COMMIT");
          inTx = false;
          return idem.response_payload;
        }

        const existingRes = await client.query<DbSubjectGradeRow>(
          `SELECT id, student_id, school_year, term, subject_code,
                  oral_hundredths, oral_status,
                  quiz_15m_hundredths, quiz_15m_status,
                  midterm_hundredths, midterm_status,
                  final_hundredths, final_status,
                  subject_total_thousandths, revision, updated_at
           FROM public.thpt_subject_grades
           WHERE student_id = $1 AND school_year = $2 AND term = $3 AND subject_code = $4
           FOR UPDATE`,
          [student.id, classInfo.schoolYear, input.term, assignment.subjectCode],
        );
        const existingGrade = existingRes.rows[0] ?? null;
        const currentRevision = existingGrade ? Number(existingGrade.revision) : 0;
        if (currentRevision !== input.expectedRevision) {
          throw new GradesError(
            "REVISION_CONFLICT",
            "Điểm môn học vừa được cập nhật ở phiên khác. Vui lòng tải lại bảng điểm.",
            undefined,
            { currentRevision },
          );
        }

        const applied = await applySubjectGradeMutationInTx(client, {
          student: {
            id: student.id,
            studentCode: student.student_code,
            fullName: student.full_name,
          },
          classInfo,
          term: input.term,
          assignment,
          actorUserId: ctx.actor.id,
          now: ctx.now,
          existingGrade,
          mutation: {
            kind: "save",
            patchHundredths: input.patchHundredths,
            importId: null,
          },
          testHooks,
        });

        const result: SaveGradeResultDto = {
          classId: classInfo.id,
          term: input.term,
          subjectCode: assignment.subjectCode,
          subjectLabel: assignment.subjectLabel,
          changed: applied.changed,
          row: applied.row,
          snapshotRevision: applied.snapshotRevision,
        };

        const idemInsert = await client.query(
          `INSERT INTO public.grade_mutation_idempotency (
             actor_user_id, operation, idempotency_key,
             class_id, term, student_id, subject_code,
             payload_sha256, response_payload, created_at
           ) VALUES ($1, 'save_grade', $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
           ON CONFLICT (actor_user_id, operation, idempotency_key) DO NOTHING
           RETURNING idempotency_key`,
          [
            ctx.actor.id,
            input.idempotencyKey,
            classInfo.id,
            input.term,
            student.id,
            assignment.subjectCode,
            input.payloadSha256,
            JSON.stringify(result),
            ctx.now,
          ],
        );
        if (!idemInsert.rowCount) {
          throw new GradesError(
            "IDEMPOTENCY_CONFLICT",
            "Khóa Idempotency-Key vừa được sử dụng đồng thời cho một yêu cầu khác.",
          );
        }

        await client.query("COMMIT");
        inTx = false;
        return result;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async voidGrade(
      ctx: RequestContext,
      input: {
        classId: string;
        term: Term;
        studentId: string;
        expectedRevision: number;
        field: GradeScoreField;
        reason: string;
        payloadSha256: string;
        idempotencyKey: string;
      },
    ): Promise<VoidGradeResultDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const classInfo = await queryManagedGradebookClass(
          client,
          input.classId,
        );
        if (!classInfo) {
          throw new GradesError(
            "NOT_FOUND",
            "Không tìm thấy lớp học trong phạm vi nhập điểm.",
          );
        }

        const { assignment } = await resolveAssignedTeacherContextInTx(
          client,
          ctx,
          classInfo.schoolYear,
          classInfo.id,
        );

        const studentRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          status: string;
          school_year: string;
          class_name: string;
          teacher_qualification: string | null;
        }>(
          `SELECT id, student_code, full_name, status, school_year, class_name, teacher_qualification
           FROM public.thpt_students
           WHERE id = $1
           FOR UPDATE`,
          [input.studentId],
        );
        const student = studentRes.rows[0];
        if (
          !student ||
          student.status !== "active" ||
          student.teacher_qualification !== null ||
          student.school_year !== classInfo.schoolYear ||
          student.class_name !== classInfo.classCode
        ) {
          throw new GradesError(
            "NOT_FOUND",
            "Học sinh không còn thuộc lớp đang mở hoặc đã bị lưu trữ.",
          );
        }

        const idemRes = await client.query<{
          class_id: string;
          term: number;
          student_id: string;
          subject_code: SubjectCode;
          payload_sha256: string;
          response_payload: VoidGradeResultDto;
        }>(
          `SELECT class_id, term, student_id, subject_code, payload_sha256, response_payload
           FROM public.grade_mutation_idempotency
           WHERE actor_user_id = $1 AND operation = 'void_grade' AND idempotency_key = $2`,
          [ctx.actor.id, input.idempotencyKey],
        );
        const idem = idemRes.rows[0];
        if (idem) {
          if (
            idem.class_id !== input.classId ||
            Number(idem.term) !== input.term ||
            idem.student_id !== input.studentId ||
            idem.subject_code !== assignment.subjectCode ||
            idem.payload_sha256 !== input.payloadSha256
          ) {
            throw new GradesError(
              "IDEMPOTENCY_CONFLICT",
              "Khóa Idempotency-Key đã được dùng cho thao tác khác.",
            );
          }
          await client.query("COMMIT");
          inTx = false;
          return idem.response_payload;
        }

        const existingRes = await client.query<DbSubjectGradeRow>(
          `SELECT id, student_id, school_year, term, subject_code,
                  oral_hundredths, oral_status,
                  quiz_15m_hundredths, quiz_15m_status,
                  midterm_hundredths, midterm_status,
                  final_hundredths, final_status,
                  subject_total_thousandths, revision, updated_at
           FROM public.thpt_subject_grades
           WHERE student_id = $1 AND school_year = $2 AND term = $3 AND subject_code = $4
           FOR UPDATE`,
          [student.id, classInfo.schoolYear, input.term, assignment.subjectCode],
        );
        const existingGrade = existingRes.rows[0] ?? null;
        const currentRevision = existingGrade ? Number(existingGrade.revision) : 0;
        if (currentRevision !== input.expectedRevision) {
          throw new GradesError(
            "REVISION_CONFLICT",
            "Điểm môn học vừa được cập nhật ở phiên khác. Vui lòng tải lại bảng điểm.",
            undefined,
            { currentRevision },
          );
        }

        const applied = await applySubjectGradeMutationInTx(client, {
          student: {
            id: student.id,
            studentCode: student.student_code,
            fullName: student.full_name,
          },
          classInfo,
          term: input.term,
          assignment,
          actorUserId: ctx.actor.id,
          now: ctx.now,
          existingGrade,
          mutation: {
            kind: "void",
            field: input.field,
            reason: input.reason,
          },
          testHooks,
        });

        const result: VoidGradeResultDto = {
          classId: classInfo.id,
          term: input.term,
          subjectCode: assignment.subjectCode,
          subjectLabel: assignment.subjectLabel,
          voidedField: input.field,
          reason: input.reason,
          row: applied.row,
          snapshotRevision: applied.snapshotRevision!,
        };

        const idemInsert = await client.query(
          `INSERT INTO public.grade_mutation_idempotency (
             actor_user_id, operation, idempotency_key,
             class_id, term, student_id, subject_code,
             payload_sha256, response_payload, created_at
           ) VALUES ($1, 'void_grade', $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
           ON CONFLICT (actor_user_id, operation, idempotency_key) DO NOTHING
           RETURNING idempotency_key`,
          [
            ctx.actor.id,
            input.idempotencyKey,
            classInfo.id,
            input.term,
            student.id,
            assignment.subjectCode,
            input.payloadSha256,
            JSON.stringify(result),
            ctx.now,
          ],
        );
        if (!idemInsert.rowCount) {
          throw new GradesError(
            "IDEMPOTENCY_CONFLICT",
            "Khóa Idempotency-Key vừa được sử dụng đồng thời cho một yêu cầu khác.",
          );
        }

        await client.query("COMMIT");
        inTx = false;
        return result;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getLatestTermGradeSnapshot(
      ctx: RequestContext,
      input: {
        studentId: string;
        schoolYear: string;
        term: Term;
      },
    ): Promise<TermGradeSnapshotDto | null> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        if (ctx.actor.role === "staff") {
          await assertAdminInTx(client, ctx);
        } else {
          const authStatus = await verifyReadActorSession(client, ctx, ctx.now);
          if (authStatus === "unauthenticated") {
            throw new GradesError(
              "UNAUTHENTICATED",
              "Phiên đăng nhập không tồn tại hoặc đã hết hạn.",
            );
          }
          if (authStatus === "forbidden") {
            throw new GradesError("FORBIDDEN", "Không có quyền truy cập.");
          }
          const ownStuRes = await client.query<{ id: string }>(
            `SELECT id FROM public.thpt_students
             WHERE id = $1 AND user_id = $2 AND teacher_qualification IS NULL`,
            [input.studentId, ctx.actor.id],
          );
          if (!ownStuRes.rows[0]) {
            throw new GradesError(
              "FORBIDDEN",
              "Chỉ được xem snapshot học kỳ của chính học sinh đang đăng nhập.",
            );
          }
        }

        const res = await client.query<{
          id: string;
          student_id: string;
          school_year: string;
          term: number;
          revision: number;
          formula_version: string;
          subjects_state: Record<SubjectCode, TermGradeSnapshotSubjectStateDto>;
          completed_subject_count: number;
          is_complete: boolean;
          term_total_hundredths: number | null;
          checksum: string;
          created_at: Date;
        }>(
          `SELECT id, student_id, school_year, term, revision, formula_version,
                  subjects_state, completed_subject_count, is_complete,
                  term_total_hundredths, checksum, created_at
           FROM public.thpt_term_grade_snapshots
           WHERE student_id = $1 AND school_year = $2 AND term = $3
           ORDER BY revision DESC
           LIMIT 1`,
          [input.studentId, input.schoolYear, input.term],
        );

        await client.query("COMMIT");
        inTx = false;

        const row = res.rows[0];
        if (!row) return null;
        const termTotal =
          row.term_total_hundredths === null ||
          row.term_total_hundredths === undefined
            ? null
            : Number(row.term_total_hundredths) / 100;
        return {
          id: row.id,
          studentId: row.student_id,
          schoolYear: row.school_year,
          term: Number(row.term) as Term,
          revision: Number(row.revision),
          formulaVersion: row.formula_version,
          completedSubjectCount: Number(row.completed_subject_count),
          isComplete: Boolean(row.is_complete),
          termTotal,
          termTotalFormatted: formatScoreTwoDecimals(termTotal),
          checksum: row.checksum,
          subjects: row.subjects_state,
          createdAt: new Date(row.created_at).toISOString(),
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getOwnTranscript(
      ctx: RequestContext,
      input: {
        schoolYear: string;
        term: Term;
      },
    ): Promise<StudentTranscriptDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query(
          "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        inTx = true;

        const authStatus = await verifyReadActorSession(client, ctx, ctx.now);
        if (authStatus === "unauthenticated") {
          throw new GradesError(
            "UNAUTHENTICATED",
            "Phiên đăng nhập không tồn tại hoặc đã hết hạn.",
          );
        }
        if (authStatus === "forbidden" || ctx.actor.role !== "student") {
          throw new GradesError(
            "FORBIDDEN",
            "Chỉ tài khoản học sinh đang hoạt động mới được xem bảng điểm cá nhân.",
          );
        }

        const stuRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          grade_level: number;
          class_name: string;
          school_year: string;
        }>(
          `SELECT id, student_code, full_name, grade_level, class_name, school_year
           FROM public.thpt_students
           WHERE user_id = $1
             AND school_year = $2
             AND status = 'active'
             AND teacher_qualification IS NULL`,
          [ctx.actor.id, input.schoolYear],
        );

        const studentRow = stuRes.rows[0];
        if (!studentRow) {
          await client.query("COMMIT");
          inTx = false;
          return {
            schoolYear: input.schoolYear,
            term: input.term,
            linked: false,
            hasGrades: false,
            student: null,
            subjects: [],
            completedSubjectCount: 0,
            totalSubjectCount: SUBJECT_CODES.length,
            isComplete: false,
            termTotal: null,
            termTotalFormatted: null,
            updatedAt: null,
          };
        }

        const gradeRes = await client.query<{
          subject_code: SubjectCode;
          oral_hundredths: number | null;
          oral_status: GradeCellStatus;
          quiz_15m_hundredths: number | null;
          quiz_15m_status: GradeCellStatus;
          midterm_hundredths: number | null;
          midterm_status: GradeCellStatus;
          final_hundredths: number | null;
          final_status: GradeCellStatus;
          subject_total_thousandths: number | null;
          updated_at: Date;
        }>(
          `SELECT subject_code,
                  oral_hundredths, oral_status,
                  quiz_15m_hundredths, quiz_15m_status,
                  midterm_hundredths, midterm_status,
                  final_hundredths, final_status,
                  subject_total_thousandths,
                  updated_at
           FROM public.thpt_subject_grades
           WHERE student_id = $1
             AND school_year = $2
             AND term = $3`,
          [studentRow.id, input.schoolYear, input.term],
        );

        const snapRes = await client.query<{
          subjects_state: Record<SubjectCode, TermGradeSnapshotSubjectStateDto>;
          completed_subject_count: number;
          is_complete: boolean;
          term_total_hundredths: number | null;
          created_at: Date;
        }>(
          `SELECT subjects_state, completed_subject_count, is_complete,
                  term_total_hundredths, created_at
           FROM public.thpt_term_grade_snapshots
           WHERE student_id = $1
             AND school_year = $2
             AND term = $3
           ORDER BY revision DESC
           LIMIT 1`,
          [studentRow.id, input.schoolYear, input.term],
        );

        await client.query("COMMIT");
        inTx = false;

        const gradesBySubject = new Map(
          gradeRes.rows.map((row) => [row.subject_code, row]),
        );
        const snapshotRow = snapRes.rows[0] ?? null;

        let latestUpdatedMs: number | null = null;
        for (const row of gradeRes.rows) {
          const ts = new Date(row.updated_at).getTime();
          if (Number.isFinite(ts) && (latestUpdatedMs === null || ts > latestUpdatedMs)) {
            latestUpdatedMs = ts;
          }
        }
        if (snapshotRow) {
          const snapTs = new Date(snapshotRow.created_at).getTime();
          if (Number.isFinite(snapTs) && (latestUpdatedMs === null || snapTs > latestUpdatedMs)) {
            latestUpdatedMs = snapTs;
          }
        }

        const subjects: StudentTranscriptSubjectRowDto[] = SUBJECT_CODES.map(
          (subjectCode) => {
            const gradeRow = gradesBySubject.get(subjectCode) ?? null;
            const snapshotSubject = snapshotRow?.subjects_state?.[subjectCode];

            const rawThousandths =
              snapshotSubject !== undefined
                ? snapshotSubject.subjectTotalThousandths
                : gradeRow?.subject_total_thousandths ?? null;
            const totalThousandths =
              rawThousandths === null || rawThousandths === undefined
                ? null
                : Number(rawThousandths);

            const subjectTotal =
              totalThousandths === null
                ? null
                : roundHalfUpThousandthsToHundredths(totalThousandths) / 100;

            return {
              subjectCode,
              subjectLabel: SUBJECT_LABELS[subjectCode],
              cells: {
                oral: mapCell(
                  gradeRow?.oral_hundredths ?? null,
                  gradeRow?.oral_status ?? null,
                ),
                quiz15m: mapCell(
                  gradeRow?.quiz_15m_hundredths ?? null,
                  gradeRow?.quiz_15m_status ?? null,
                ),
                midterm: mapCell(
                  gradeRow?.midterm_hundredths ?? null,
                  gradeRow?.midterm_status ?? null,
                ),
                final: mapCell(
                  gradeRow?.final_hundredths ?? null,
                  gradeRow?.final_status ?? null,
                ),
              },
              subjectTotal,
              subjectTotalFormatted: formatScoreTwoDecimals(subjectTotal),
            };
          },
        );

        const hasGrades = gradeRes.rows.length > 0 || snapshotRow !== null;
        const completedSubjectCount = snapshotRow
          ? Number(snapshotRow.completed_subject_count)
          : subjects.filter((s) => s.subjectTotal !== null).length;
        const isComplete = snapshotRow
          ? Boolean(snapshotRow.is_complete)
          : completedSubjectCount === SUBJECT_CODES.length;
        const termTotal =
          snapshotRow &&
          snapshotRow.term_total_hundredths !== null &&
          snapshotRow.term_total_hundredths !== undefined
            ? Number(snapshotRow.term_total_hundredths) / 100
            : null;

        return {
          schoolYear: input.schoolYear,
          term: input.term,
          linked: true,
          hasGrades,
          student: {
            studentCode: studentRow.student_code,
            fullName: studentRow.full_name,
            gradeLevel: Number(studentRow.grade_level) as 10 | 11 | 12,
            className: studentRow.class_name,
            schoolYear: studentRow.school_year,
          },
          subjects,
          completedSubjectCount,
          totalSubjectCount: SUBJECT_CODES.length,
          isComplete,
          termTotal,
          termTotalFormatted: formatScoreTwoDecimals(termTotal),
          updatedAt:
            latestUpdatedMs === null
              ? null
              : new Date(latestUpdatedMs).toISOString(),
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async previewGradeImport(
      ctx: RequestContext,
      input: {
        classId: string;
        term: Term;
        filename: string;
        rows: GradeImportPreviewRowInput[];
      },
    ): Promise<GradeImportPreviewDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const classInfo = await queryManagedGradebookClass(
          client,
          input.classId,
        );
        if (!classInfo) {
          throw new GradesError(
            "NOT_FOUND",
            "Không tìm thấy lớp học trong phạm vi nhập điểm.",
          );
        }

        const { assignment } = await resolveAssignedTeacherContextInTx(
          client,
          ctx,
          classInfo.schoolYear,
          classInfo.id,
        );

        const codes = Array.from(
          new Set(
            input.rows
              .filter((r) => !r.errorCode)
              .map((r) => r.studentCode),
          ),
        );

        type StudentLookupRow = {
          id: string;
          student_code: string;
          full_name: string;
          status: string;
          school_year: string;
          class_name: string;
          revision: number;
          teacher_qualification: string | null;
          grade_id: string | null;
          grade_revision: number | null;
          oral_hundredths: number | null;
          oral_status: GradeCellStatus | null;
          quiz_15m_hundredths: number | null;
          quiz_15m_status: GradeCellStatus | null;
          midterm_hundredths: number | null;
          midterm_status: GradeCellStatus | null;
          final_hundredths: number | null;
          final_status: GradeCellStatus | null;
          subject_total_thousandths: number | null;
        };

        const byCode = new Map<string, StudentLookupRow>();
        if (codes.length > 0) {
          const lookupRes = await client.query<StudentLookupRow>(
            `SELECT s.id,
                    s.student_code,
                    s.full_name,
                    s.status,
                    s.school_year,
                    s.class_name,
                    s.revision,
                    s.teacher_qualification,
                    g.id AS grade_id,
                    g.revision AS grade_revision,
                    g.oral_hundredths,
                    g.oral_status,
                    g.quiz_15m_hundredths,
                    g.quiz_15m_status,
                    g.midterm_hundredths,
                    g.midterm_status,
                    g.final_hundredths,
                    g.final_status,
                    g.subject_total_thousandths
             FROM public.thpt_students s
             LEFT JOIN public.thpt_subject_grades g
               ON g.student_id = s.id
              AND g.school_year = $1
              AND g.term = $2
              AND g.subject_code = $3
             WHERE s.student_code = ANY($4::text[])`,
            [
              classInfo.schoolYear,
              input.term,
              assignment.subjectCode,
              codes,
            ],
          );
          for (const row of lookupRes.rows) {
            byCode.set(row.student_code, row);
          }
        }

        const previewRows: GradeImportPreviewRowDto[] = [];
        const dbRowPayloads: Array<{
          rowNumber: number;
          studentCode: string;
          resolvedStudentId: string | null;
          expectedStudentRevision: number | null;
          expectedGradeRevision: number | null;
          action: GradeImportPreviewRowAction;
          patchHundredths: Partial<Record<GradeScoreField, number>>;
          errorCode: string | null;
          errorMessage: string | null;
        }> = [];

        let updateCount = 0;
        let unchangedCount = 0;
        let invalidCount = 0;

        for (const item of input.rows) {
          const incomingScores: Partial<Record<GradeScoreField, number | null>> =
            {};
          for (const field of GRADE_SCORE_FIELDS) {
            const val = item.patchHundredths[field];
            if (val !== undefined) {
              incomingScores[field] = hundredthsToScore(val);
            }
          }

          if (item.errorCode) {
            invalidCount += 1;
            previewRows.push({
              rowNumber: item.rowNumber,
              studentCode: item.studentCode,
              resolvedStudentId: null,
              fullName: null,
              action: "invalid",
              incomingScores,
              resultingScores: null,
              resultingSubjectTotal: null,
              errorCode: item.errorCode,
              errorMessage: item.errorMessage,
            });
            dbRowPayloads.push({
              rowNumber: item.rowNumber,
              studentCode: item.studentCode,
              resolvedStudentId: null,
              expectedStudentRevision: null,
              expectedGradeRevision: null,
              action: "invalid",
              patchHundredths: item.patchHundredths,
              errorCode: item.errorCode,
              errorMessage: item.errorMessage,
            });
            continue;
          }

          const student = byCode.get(item.studentCode);
          if (!student) {
            invalidCount += 1;
            const errorMessage = "Không tìm thấy học sinh với mã này.";
            previewRows.push({
              rowNumber: item.rowNumber,
              studentCode: item.studentCode,
              resolvedStudentId: null,
              fullName: null,
              action: "invalid",
              incomingScores,
              resultingScores: null,
              resultingSubjectTotal: null,
              errorCode: "STUDENT_NOT_FOUND",
              errorMessage,
            });
            dbRowPayloads.push({
              rowNumber: item.rowNumber,
              studentCode: item.studentCode,
              resolvedStudentId: null,
              expectedStudentRevision: null,
              expectedGradeRevision: null,
              action: "invalid",
              patchHundredths: item.patchHundredths,
              errorCode: "STUDENT_NOT_FOUND",
              errorMessage,
            });
            continue;
          }

          if (
            student.status !== "active" ||
            student.teacher_qualification !== null ||
            student.school_year !== classInfo.schoolYear ||
            student.class_name !== classInfo.classCode
          ) {
            invalidCount += 1;
            const errorMessage =
              student.status !== "active"
                ? "Hồ sơ học sinh đã bị lưu trữ."
                : `Học sinh hiện không thuộc lớp ${classInfo.classCode}.`;
            previewRows.push({
              rowNumber: item.rowNumber,
              studentCode: item.studentCode,
              resolvedStudentId: student.id,
              fullName: student.full_name,
              action: "invalid",
              incomingScores,
              resultingScores: null,
              resultingSubjectTotal: null,
              errorCode: "STUDENT_NOT_IN_CLASS",
              errorMessage,
            });
            dbRowPayloads.push({
              rowNumber: item.rowNumber,
              studentCode: item.studentCode,
              resolvedStudentId: student.id,
              expectedStudentRevision: null,
              expectedGradeRevision: null,
              action: "invalid",
              patchHundredths: item.patchHundredths,
              errorCode: "STUDENT_NOT_IN_CLASS",
              errorMessage,
            });
            continue;
          }

          const currentCells: CellSnapshotState = {
            oral: {
              status: student.oral_status ?? "empty",
              hundredths:
                student.oral_hundredths === null
                  ? null
                  : Number(student.oral_hundredths),
            },
            quiz15m: {
              status: student.quiz_15m_status ?? "empty",
              hundredths:
                student.quiz_15m_hundredths === null
                  ? null
                  : Number(student.quiz_15m_hundredths),
            },
            midterm: {
              status: student.midterm_status ?? "empty",
              hundredths:
                student.midterm_hundredths === null
                  ? null
                  : Number(student.midterm_hundredths),
            },
            final: {
              status: student.final_status ?? "empty",
              hundredths:
                student.final_hundredths === null
                  ? null
                  : Number(student.final_hundredths),
            },
          };

          const resultingCells: CellSnapshotState = {
            oral: { ...currentCells.oral },
            quiz15m: { ...currentCells.quiz15m },
            midterm: { ...currentCells.midterm },
            final: { ...currentCells.final },
          };
          for (const field of GRADE_SCORE_FIELDS) {
            const incoming = item.patchHundredths[field];
            if (incoming !== undefined) {
              resultingCells[field] = { status: "scored", hundredths: incoming };
            }
          }

          const hasChange = GRADE_SCORE_FIELDS.some(
            (field) =>
              currentCells[field].status !== resultingCells[field].status ||
              currentCells[field].hundredths !==
                resultingCells[field].hundredths,
          );
          const action: GradeImportPreviewRowAction = hasChange
            ? "update"
            : "unchanged";
          if (action === "update") updateCount += 1;
          else unchangedCount += 1;

          const resultingScores: GradeScores = {
            oral:
              resultingCells.oral.status === "scored" &&
              resultingCells.oral.hundredths !== null
                ? hundredthsToScore(resultingCells.oral.hundredths)
                : null,
            quiz15m:
              resultingCells.quiz15m.status === "scored" &&
              resultingCells.quiz15m.hundredths !== null
                ? hundredthsToScore(resultingCells.quiz15m.hundredths)
                : null,
            midterm:
              resultingCells.midterm.status === "scored" &&
              resultingCells.midterm.hundredths !== null
                ? hundredthsToScore(resultingCells.midterm.hundredths)
                : null,
            final:
              resultingCells.final.status === "scored" &&
              resultingCells.final.hundredths !== null
                ? hundredthsToScore(resultingCells.final.hundredths)
                : null,
          };
          const resultingThousandths =
            computeSubjectTotalThousandthsFromCells(resultingCells);
          const resultingSubjectTotal =
            resultingThousandths === null
              ? null
              : roundHalfUpThousandthsToHundredths(resultingThousandths) / 100;

          previewRows.push({
            rowNumber: item.rowNumber,
            studentCode: item.studentCode,
            resolvedStudentId: student.id,
            fullName: student.full_name,
            action,
            incomingScores,
            resultingScores,
            resultingSubjectTotal,
            errorCode: null,
            errorMessage: null,
          });
          dbRowPayloads.push({
            rowNumber: item.rowNumber,
            studentCode: item.studentCode,
            resolvedStudentId: student.id,
            expectedStudentRevision: Number(student.revision),
            expectedGradeRevision:
              student.grade_revision === null
                ? 0
                : Number(student.grade_revision),
            action,
            patchHundredths: item.patchHundredths,
            errorCode: null,
            errorMessage: null,
          });
        }

        const canConfirm = invalidCount === 0;
        const expiresAt = new Date(
          ctx.now.getTime() + GRADE_IMPORT_TTL_MINUTES * 60_000,
        );
        const importRes = await client.query<{ id: string }>(
          `INSERT INTO public.grade_csv_imports (
             class_id, school_year, term, subject_code,
             assignment_id, assignment_revision, created_by,
             source_filename, status, can_confirm, expires_at, created_at
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7,
             $8, 'preview', $9, $10, $11
           )
           RETURNING id`,
          [
            classInfo.id,
            classInfo.schoolYear,
            input.term,
            assignment.subjectCode,
            assignment.id,
            assignment.revision,
            ctx.actor.id,
            input.filename,
            canConfirm,
            expiresAt,
            ctx.now,
          ],
        );
        const importId = importRes.rows[0]!.id;

        for (const r of dbRowPayloads) {
          await client.query(
            `INSERT INTO public.grade_csv_import_rows (
               import_id, row_number, student_code, resolved_student_id,
               expected_student_revision, expected_grade_revision,
               action, incoming_scores, error_code, error_message
             ) VALUES (
               $1, $2, $3, $4,
               $5, $6,
               $7, $8::jsonb, $9, $10
             )`,
            [
              importId,
              r.rowNumber,
              r.studentCode,
              r.resolvedStudentId,
              r.expectedStudentRevision,
              r.expectedGradeRevision,
              r.action,
              JSON.stringify(r.patchHundredths),
              r.errorCode,
              r.errorMessage,
            ],
          );
        }

        await client.query("COMMIT");
        inTx = false;

        return {
          id: importId,
          classId: classInfo.id,
          classCode: classInfo.classCode,
          schoolYear: classInfo.schoolYear,
          term: input.term,
          subjectCode: assignment.subjectCode,
          subjectLabel: assignment.subjectLabel,
          assignmentRevision: assignment.revision,
          status: "preview",
          sourceFilename: input.filename,
          expiresAt: expiresAt.toISOString(),
          confirmedAt: null,
          canConfirm,
          summary: {
            totalRows: previewRows.length,
            updateCount,
            unchangedCount,
            invalidCount,
          },
          rows: previewRows,
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async confirmGradeImport(
      ctx: RequestContext,
      input: {
        classId: string;
        term: Term;
        importId: string;
      },
    ): Promise<GradeImportConfirmResultDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const impRes = await client.query<{
          id: string;
          class_id: string;
          school_year: string;
          term: number;
          subject_code: SubjectCode;
          assignment_id: string;
          assignment_revision: number;
          created_by: string;
          status: "preview" | "confirmed" | "expired";
          can_confirm: boolean;
          receipt: GradeImportConfirmResultDto | null;
          expires_at: Date;
        }>(
          `SELECT id, class_id, school_year, term, subject_code,
                  assignment_id, assignment_revision, created_by,
                  status, can_confirm, receipt, expires_at
           FROM public.grade_csv_imports
           WHERE id = $1 AND class_id = $2 AND term = $3
           FOR UPDATE`,
          [input.importId, input.classId, input.term],
        );
        const imp = impRes.rows[0];
        if (!imp) {
          throw new GradesError(
            "NOT_FOUND",
            "Không tìm thấy bản xem trước nhập điểm.",
          );
        }

        const { assignment } = await resolveAssignedTeacherContextInTx(
          client,
          ctx,
          imp.school_year,
          imp.class_id,
        );

        if (imp.created_by !== ctx.actor.id) {
          throw new GradesError(
            "FORBIDDEN",
            "Bạn không có quyền xác nhận bản xem trước của người khác.",
          );
        }

        if (imp.subject_code !== assignment.subjectCode) {
          throw new GradesError(
            "STALE_IMPORT_PREVIEW",
            "Phân công môn học đã thay đổi. Vui lòng tải lại CSV để xem trước.",
          );
        }

        if (imp.status === "confirmed" && imp.receipt) {
          await client.query("COMMIT");
          inTx = false;
          return imp.receipt;
        }

        if (imp.status === "expired" || new Date(imp.expires_at) <= ctx.now) {
          throw new GradesError(
            "IMPORT_EXPIRED",
            "Bản xem trước CSV đã hết hạn (quá 30 phút). Vui lòng tải tệp CSV lên lại.",
          );
        }

        if (!imp.can_confirm) {
          throw new GradesError(
            "IMPORT_HAS_INVALID_ROWS",
            "Bản xem trước vẫn còn dòng lỗi nên chưa thể xác nhận.",
          );
        }

        if (
          imp.assignment_id !== assignment.id ||
          Number(imp.assignment_revision) !== assignment.revision
        ) {
          throw new GradesError(
            "STALE_IMPORT_PREVIEW",
            "Phân công môn học đã thay đổi sau khi xem trước. Vui lòng tải lại CSV.",
          );
        }

        const classInfo = await queryManagedGradebookClass(
          client,
          input.classId,
        );
        if (!classInfo) {
          throw new GradesError(
            "NOT_FOUND",
            "Không tìm thấy lớp học trong phạm vi nhập điểm.",
          );
        }

        const rowsRes = await client.query<{
          row_number: number;
          student_code: string;
          resolved_student_id: string | null;
          expected_student_revision: number | null;
          expected_grade_revision: number | null;
          action: GradeImportPreviewRowAction;
          incoming_scores: Partial<Record<GradeScoreField, number>>;
        }>(
          `SELECT row_number, student_code, resolved_student_id,
                  expected_student_revision, expected_grade_revision,
                  action, incoming_scores
           FROM public.grade_csv_import_rows
           WHERE import_id = $1
           ORDER BY row_number ASC`,
          [imp.id],
        );

        const rows = rowsRes.rows;
        const studentIds = Array.from(
          new Set(
            rows
              .map((r) => r.resolved_student_id)
              .filter((id): id is string => Boolean(id)),
          ),
        ).sort();

        const lockedStudentsById = new Map<
          string,
          {
            id: string;
            student_code: string;
            full_name: string;
            status: string;
            school_year: string;
            class_name: string;
            revision: number;
            teacher_qualification: string | null;
          }
        >();

        if (studentIds.length > 0) {
          const lockedStuRes = await client.query<{
            id: string;
            student_code: string;
            full_name: string;
            status: string;
            school_year: string;
            class_name: string;
            revision: number;
            teacher_qualification: string | null;
          }>(
            `SELECT id, student_code, full_name, status, school_year,
                    class_name, revision, teacher_qualification
             FROM public.thpt_students
             WHERE id = ANY($1::uuid[])
             ORDER BY id ASC
             FOR UPDATE`,
            [studentIds],
          );
          for (const s of lockedStuRes.rows) {
            lockedStudentsById.set(s.id, s);
          }
        }

        const lockedGradesByStudentId = new Map<string, DbSubjectGradeRow>();
        if (studentIds.length > 0) {
          const lockedGradesRes = await client.query<DbSubjectGradeRow>(
            `SELECT id, student_id, school_year, term, subject_code,
                    oral_hundredths, oral_status,
                    quiz_15m_hundredths, quiz_15m_status,
                    midterm_hundredths, midterm_status,
                    final_hundredths, final_status,
                    subject_total_thousandths, revision, updated_at
             FROM public.thpt_subject_grades
             WHERE student_id = ANY($1::uuid[])
               AND school_year = $2
               AND term = $3
               AND subject_code = $4
             ORDER BY student_id ASC
             FOR UPDATE`,
            [
              studentIds,
              classInfo.schoolYear,
              input.term,
              assignment.subjectCode,
            ],
          );
          for (const g of lockedGradesRes.rows) {
            lockedGradesByStudentId.set(g.student_id, g);
          }
        }

        // Verify all rows are still fresh before applying any mutation
        for (const r of rows) {
          if (!r.resolved_student_id) {
            throw new GradesError(
              "IMPORT_HAS_INVALID_ROWS",
              "Bản xem trước có dòng chưa hợp lệ.",
            );
          }
          const st = lockedStudentsById.get(r.resolved_student_id);
          if (
            !st ||
            st.status !== "active" ||
            st.teacher_qualification !== null ||
            st.school_year !== classInfo.schoolYear ||
            st.class_name !== classInfo.classCode ||
            Number(st.revision) !== Number(r.expected_student_revision)
          ) {
            throw new GradesError(
              "STALE_IMPORT_PREVIEW",
              `Danh sách lớp hoặc hồ sơ học sinh ${r.student_code} đã thay đổi. Vui lòng tải lại CSV để xem trước.`,
            );
          }
          const currentGrade = lockedGradesByStudentId.get(st.id) ?? null;
          const currentGradeRevision = currentGrade
            ? Number(currentGrade.revision)
            : 0;
          if (currentGradeRevision !== Number(r.expected_grade_revision)) {
            throw new GradesError(
              "STALE_IMPORT_PREVIEW",
              `Điểm của học sinh ${r.student_code} đã thay đổi sau khi xem trước. Vui lòng tải lại CSV để xem trước.`,
            );
          }
        }

        const updatedRows: GradebookStudentRowDto[] = [];
        let updatedCount = 0;
        let unchangedCount = 0;
        let updateIndex = 0;

        for (const r of rows) {
          if (r.action !== "update") {
            unchangedCount += 1;
            continue;
          }
          const st = lockedStudentsById.get(r.resolved_student_id!)!;
          const existingGrade = lockedGradesByStudentId.get(st.id) ?? null;
          const applied = await applySubjectGradeMutationInTx(client, {
            student: {
              id: st.id,
              studentCode: st.student_code,
              fullName: st.full_name,
            },
            classInfo,
            term: input.term,
            assignment,
            actorUserId: ctx.actor.id,
            now: ctx.now,
            existingGrade,
            mutation: {
              kind: "csv_import",
              patchHundredths: r.incoming_scores ?? {},
              importId: imp.id,
            },
            testHooks,
          });
          if (applied.changed) {
            updatedCount += 1;
            updatedRows.push(applied.row);
          } else {
            unchangedCount += 1;
          }
          if (testHooks?.afterBatchRowWrite) {
            await testHooks.afterBatchRowWrite({
              studentId: st.id,
              index: updateIndex,
            });
          }
          updateIndex += 1;
        }

        const receipt: GradeImportConfirmResultDto = {
          importId: imp.id,
          classId: classInfo.id,
          classCode: classInfo.classCode,
          schoolYear: classInfo.schoolYear,
          term: input.term,
          subjectCode: assignment.subjectCode,
          subjectLabel: assignment.subjectLabel,
          confirmedAt: ctx.now.toISOString(),
          updatedCount,
          unchangedCount,
          updatedRows,
        };

        await client.query(
          `UPDATE public.grade_csv_imports
              SET status = 'confirmed',
                  receipt = $2::jsonb,
                  confirmed_at = $3
            WHERE id = $1`,
          [imp.id, JSON.stringify(receipt), ctx.now],
        );

        await client.query("COMMIT");
        inTx = false;
        return receipt;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
