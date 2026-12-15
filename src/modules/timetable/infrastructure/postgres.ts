import type { Pool, PoolClient } from "pg";
import {
  GRADEBOOK_CLASS_CODES,
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type SubjectCode,
  type Term,
} from "../../../contracts/grades.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  AM_PERIODS,
  DEFAULT_ACTIVE_DAYS,
  DEFAULT_PERIOD_BELLS,
  GRADE_LEVELS,
  PERIOD_DURATION_MINUTES,
  PM_PERIODS,
  TIMETABLE_DAY_LABELS,
  type GradeLevel,
  type Lesson,
  type PeriodBell,
  type PlanAssignment,
  type PlanClass,
  type PlanGradeSlot,
  type PlanInput,
  type PlanLesson,
  type PlanQuota,
  type TimetableEventDto,
  type TimetableIssue,
  type TimetablePlanDto,
  type TimetableShift,
  type TimetableVersionStatus,
  type TimetableVersionSummaryDto,
  type TimetableViewDto,
  type TimetableViewEntryDto,
  type TimetableViewPeriodDto,
} from "../../../contracts/timetable.ts";
import {
  assertActiveStudentAdminInTx,
  verifyReadActorSession,
} from "../../identity/infrastructure/public.ts";
import { TimetableError } from "../domain/errors.ts";
import {
  formatMinutesToTime,
  slotDisplayLabel,
  slotKey,
  summarizePlanProgress,
  validatePlan,
} from "../domain/rules.ts";
import type {
  SaveTimetableDraftPayload,
  TimetableStore,
} from "../ports/store.ts";

export type TimetableStoreTestHooks = {
  beforeSaveDraftLessons?: (ctx: { versionId: string }) => void | Promise<void>;
  beforeGenerationCommit?: (ctx: {
    versionId: string;
    expectedRevision: number;
  }) => void | Promise<void>;
};

function resolvePool(poolOrGetter: Pool | (() => Pool)): Pool {
  return typeof poolOrGetter === "function" ? poolOrGetter() : poolOrGetter;
}

type DbVersionRow = {
  id: string;
  school_year: string;
  term: number;
  revision: number;
  status: TimetableVersionStatus;
  active_days: number[];
  stale_assignments: boolean;
  is_building: boolean;
  source_version_id: string | null;
  published_at: Date | null;
  updated_at: Date;
};

type DbLessonRow = {
  class_id: string;
  grade_level: number;
  day: number;
  shift: TimetableShift;
  period: number;
  subject_code: SubjectCode;
  assignment_id: string;
  assignment_revision: number;
  teacher_id: string;
  locked: boolean;
  teacher_code: string;
  teacher_name: string;
  teacher_active: boolean;
};

async function acquireTimetableLocksInOrder(
  client: PoolClient,
  schoolYear: string,
  terms: readonly Term[],
): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
    `teaching-assignment:${schoolYear}`,
  ]);
  const sortedTerms = Array.from(new Set(terms)).sort((a, b) => a - b);
  for (const term of sortedTerms) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `timetable:${schoolYear}:${term}`,
    ]);
  }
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
    throw new TimetableError(
      "FORBIDDEN",
      "Phiên hoặc quyền quản trị thời khóa biểu không còn hiệu lực.",
    );
  }
}

async function queryManagedClasses(
  client: Pick<PoolClient, "query">,
  schoolYear: string,
): Promise<PlanClass[]> {
  const res = await client.query<{
    id: string;
    class_code: string;
    grade_level: number;
  }>(
    `SELECT id, class_code, grade_level
     FROM public.thpt_classes
     WHERE school_year = $1
       AND roster_managed = true
       AND is_unassigned_pool = false
       AND active = true
       AND class_code = ANY($2::text[])
     ORDER BY grade_level ASC, class_code ASC`,
    [schoolYear, GRADEBOOK_CLASS_CODES],
  );
  return res.rows.map((r) => ({
    id: r.id,
    classCode: r.class_code,
    gradeLevel: Number(r.grade_level) as GradeLevel,
  }));
}

async function queryActiveAssignments(
  client: Pick<PoolClient, "query">,
  schoolYear: string,
  forShare = false,
): Promise<PlanAssignment[]> {
  const res = await client.query<{
    id: string;
    class_id: string;
    subject_code: SubjectCode;
    teacher_id: string;
    teacher_code: string;
    teacher_name: string;
    teacher_status: string;
    teacher_qualification: string | null;
    teacher_subject: string | null;
    revision: number;
  }>(
    `SELECT ta.id,
            ta.class_id,
            ta.subject_code,
            ta.teacher_id,
            t.student_code AS teacher_code,
            t.full_name AS teacher_name,
            t.status AS teacher_status,
            t.teacher_qualification,
            t.teacher_subject,
            ta.revision
     FROM public.teaching_assignments ta
     JOIN public.thpt_students t ON t.id = ta.teacher_id
     WHERE ta.school_year = $1
       AND ta.is_legacy = false
     ORDER BY ta.class_id ASC, ta.subject_code ASC${forShare ? "\n     FOR SHARE OF ta" : ""}`,
    [schoolYear],
  );
  return res.rows.map((r) => ({
    id: r.id,
    classId: r.class_id,
    subjectCode: r.subject_code,
    teacherId: r.teacher_id,
    teacherCode: r.teacher_code,
    teacherName: r.teacher_name,
    teacherActive:
      r.teacher_status === "active" &&
      r.teacher_qualification !== null &&
      r.teacher_subject !== null,
    revision: Number(r.revision),
  }));
}

async function loadVersionStructureInTx(
  client: Pick<PoolClient, "query">,
  versionId: string,
): Promise<{
  version: DbVersionRow;
  periods: PeriodBell[];
  gradeSlots: PlanGradeSlot[];
  quotas: PlanQuota[];
  lessons: DbLessonRow[];
}> {
  const verRes = await client.query<DbVersionRow>(
    `SELECT id, school_year, term, revision, status, active_days,
            stale_assignments, is_building, source_version_id,
            published_at, updated_at
     FROM public.timetable_versions
     WHERE id = $1`,
    [versionId],
  );
  const version = verRes.rows[0];
  if (!version) {
    throw new TimetableError(
      "NOT_FOUND",
      "Không tìm thấy phiên bản thời khóa biểu.",
    );
  }

  const periodsRes = await client.query<{
    shift: TimetableShift;
    period: number;
    start_minutes: number;
  }>(
    `SELECT shift, period, start_minutes
     FROM public.timetable_periods
     WHERE version_id = $1
     ORDER BY CASE WHEN shift = 'AM' THEN 0 ELSE 1 END, period ASC`,
    [versionId],
  );

  const slotsRes = await client.query<{
    grade_level: number;
    day: number;
    shift: TimetableShift;
    period: number;
  }>(
    `SELECT grade_level, day, shift, period
     FROM public.timetable_grade_slots
     WHERE version_id = $1
     ORDER BY grade_level ASC, day ASC, CASE WHEN shift = 'AM' THEN 0 ELSE 1 END, period ASC`,
    [versionId],
  );

  const quotasRes = await client.query<{
    grade_level: number;
    subject_code: SubjectCode;
    weekly_periods: number;
  }>(
    `SELECT grade_level, subject_code, weekly_periods
     FROM public.timetable_quotas
     WHERE version_id = $1
     ORDER BY grade_level ASC, subject_code ASC`,
    [versionId],
  );

  const lessonsRes = await client.query<DbLessonRow>(
    `SELECT l.class_id,
            l.grade_level,
            l.day,
            l.shift,
            l.period,
            l.subject_code,
            l.assignment_id,
            l.assignment_revision,
            l.teacher_id,
            l.locked,
            t.student_code AS teacher_code,
            t.full_name AS teacher_name,
            (t.status = 'active' AND t.teacher_qualification IS NOT NULL AND t.teacher_subject IS NOT NULL) AS teacher_active
     FROM public.timetable_lessons l
     JOIN public.thpt_students t ON t.id = l.teacher_id
     WHERE l.version_id = $1
     ORDER BY l.grade_level ASC, l.class_id ASC, l.day ASC,
              CASE WHEN l.shift = 'AM' THEN 0 ELSE 1 END, l.period ASC`,
    [versionId],
  );

  return {
    version: {
      ...version,
      term: Number(version.term) as Term,
      revision: Number(version.revision),
      active_days: (version.active_days ?? []).map(Number),
    },
    periods: periodsRes.rows.map((p) => ({
      shift: p.shift,
      period: Number(p.period),
      startMinutes: Number(p.start_minutes),
      endMinutes: Number(p.start_minutes) + PERIOD_DURATION_MINUTES,
    })),
    gradeSlots: slotsRes.rows.map((s) => ({
      gradeLevel: Number(s.grade_level) as GradeLevel,
      day: Number(s.day),
      shift: s.shift,
      period: Number(s.period),
    })),
    quotas: quotasRes.rows.map((q) => ({
      gradeLevel: Number(q.grade_level) as GradeLevel,
      subjectCode: q.subject_code,
      weeklyPeriods: Number(q.weekly_periods),
    })),
    lessons: lessonsRes.rows.map((l) => ({
      ...l,
      grade_level: Number(l.grade_level),
      day: Number(l.day),
      period: Number(l.period),
      assignment_revision: Number(l.assignment_revision),
      locked: Boolean(l.locked),
      teacher_active: Boolean(l.teacher_active),
    })),
  };
}

function buildPlanInputFromLoaded(
  version: DbVersionRow,
  periods: PeriodBell[],
  classes: PlanClass[],
  gradeSlots: PlanGradeSlot[],
  quotas: PlanQuota[],
  assignments: PlanAssignment[],
  lessons: DbLessonRow[],
): PlanInput {
  return {
    schoolYear: version.school_year,
    term: Number(version.term) as Term,
    activeDays: version.active_days,
    periods,
    classes,
    gradeSlots,
    quotas,
    assignments,
    lessons: lessons.map((l) => ({
      classId: l.class_id,
      day: l.day,
      shift: l.shift,
      period: l.period,
      subjectCode: l.subject_code,
      locked: l.locked,
      teacherId: l.teacher_id,
      assignmentId: l.assignment_id,
      assignmentRevision: l.assignment_revision,
    })),
  };
}

async function insertVersionChildrenInTx(
  client: PoolClient,
  params: {
    versionId: string;
    classes: readonly PlanClass[];
    periods: readonly PeriodBell[];
    gradeSlots: readonly PlanGradeSlot[];
    quotas: readonly PlanQuota[];
    lessons: readonly PlanLesson[];
    assignments: readonly PlanAssignment[];
    beforeLessonsWrite?: (ctx: { versionId: string }) => void | Promise<void>;
  },
): Promise<void> {
  const {
    versionId,
    classes,
    periods,
    gradeSlots,
    quotas,
    lessons,
    assignments,
    beforeLessonsWrite,
  } = params;

  for (const bell of periods) {
    await client.query(
      `INSERT INTO public.timetable_periods (version_id, shift, period, start_minutes)
       VALUES ($1, $2, $3, $4)`,
      [versionId, bell.shift, bell.period, bell.startMinutes],
    );
  }

  for (const gs of gradeSlots) {
    await client.query(
      `INSERT INTO public.timetable_grade_slots (version_id, grade_level, day, shift, period)
       VALUES ($1, $2, $3, $4, $5)`,
      [versionId, gs.gradeLevel, gs.day, gs.shift, gs.period],
    );
  }

  for (const q of quotas) {
    await client.query(
      `INSERT INTO public.timetable_quotas (version_id, grade_level, subject_code, weekly_periods)
       VALUES ($1, $2, $3, $4)`,
      [versionId, q.gradeLevel, q.subjectCode, q.weeklyPeriods],
    );
  }

  if (beforeLessonsWrite) {
    await beforeLessonsWrite({ versionId });
  }

  const classById = new Map(classes.map((c) => [c.id, c]));
  const asgByKey = new Map(
    assignments.map((a) => [`${a.classId}:${a.subjectCode}`, a]),
  );

  for (const lesson of lessons) {
    const cls = classById.get(lesson.classId);
    if (!cls) {
      throw new TimetableError(
        "VALIDATION_FAILED",
        `Lớp ${lesson.classId} không thuộc phạm vi quản lý.`,
      );
    }
    const asg = asgByKey.get(`${cls.id}:${lesson.subjectCode}`);
    if (!asg) {
      throw new TimetableError(
        "VALIDATION_FAILED",
        `Thiếu phân công giảng dạy cho lớp ${cls.classCode} môn ${SUBJECT_LABELS[lesson.subjectCode]}.`,
      );
    }
    await client.query(
      `INSERT INTO public.timetable_lessons (
         version_id, class_id, grade_level, day, shift, period,
         subject_code, assignment_id, assignment_revision, teacher_id, locked
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        versionId,
        cls.id,
        cls.gradeLevel,
        lesson.day,
        lesson.shift,
        lesson.period,
        lesson.subjectCode,
        asg.id,
        asg.revision,
        asg.teacherId,
        Boolean(lesson.locked),
      ],
    );
  }
}

async function appendTimetableEventInTx(
  client: PoolClient,
  params: {
    versionId: string;
    schoolYear: string;
    term: Term;
    actorUserId: string;
    action:
      | "draft_created"
      | "draft_saved"
      | "draft_generated"
      | "draft_cloned"
      | "draft_marked_stale"
      | "published"
      | "archived"
      | "assignment_synced";
    previousRevision: number | null;
    newRevision: number;
    details?: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO public.timetable_events (
       version_id, school_year, term, actor_user_id, action,
       previous_revision, new_revision, details, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    [
      params.versionId,
      params.schoolYear,
      params.term,
      params.actorUserId,
      params.action,
      params.previousRevision,
      params.newRevision,
      params.details ? JSON.stringify(params.details) : null,
      params.now,
    ],
  );
}

async function createEmptyDraftInTx(
  client: PoolClient,
  params: {
    schoolYear: string;
    term: Term;
    actorUserId: string;
    now: Date;
    classes: readonly PlanClass[];
    assignments: readonly PlanAssignment[];
  },
): Promise<string> {
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.timetable_versions (
       school_year, term, revision, status, active_days,
       stale_assignments, is_building, created_by, created_at, updated_by, updated_at
     ) VALUES ($1, $2, 1, 'draft', $3::smallint[], false, false, $4, $5, $4, $5)
     RETURNING id`,
    [
      params.schoolYear,
      params.term,
      Array.from(DEFAULT_ACTIVE_DAYS),
      params.actorUserId,
      params.now,
    ],
  );
  const versionId = inserted.rows[0]!.id;

  const zeroQuotas: PlanQuota[] = [];
  for (const gradeLevel of GRADE_LEVELS) {
    for (const subjectCode of SUBJECT_CODES) {
      zeroQuotas.push({ gradeLevel, subjectCode, weeklyPeriods: 0 });
    }
  }

  await insertVersionChildrenInTx(client, {
    versionId,
    classes: params.classes,
    periods: DEFAULT_PERIOD_BELLS,
    gradeSlots: [],
    quotas: zeroQuotas,
    lessons: [],
    assignments: params.assignments,
  });

  await appendTimetableEventInTx(client, {
    versionId,
    schoolYear: params.schoolYear,
    term: params.term,
    actorUserId: params.actorUserId,
    action: "draft_created",
    previousRevision: null,
    newRevision: 1,
    now: params.now,
  });

  return versionId;
}

async function cloneSourceIntoDraftInTx(
  client: PoolClient,
  params: {
    sourceVersionId: string;
    targetDraftId: string | null;
    schoolYear: string;
    term: Term;
    actorUserId: string;
    now: Date;
    classes: readonly PlanClass[];
    assignments: readonly PlanAssignment[];
  },
): Promise<string> {
  const source = await loadVersionStructureInTx(client, params.sourceVersionId);
  if (
    source.version.status !== "published" &&
    source.version.status !== "archived"
  ) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "Chỉ được sao chép lịch đã công bố hoặc lưu trữ.",
    );
  }
  if (source.version.school_year !== params.schoolYear) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "Chỉ có thể sao chép phiên bản thời khóa biểu trong cùng năm học.",
    );
  }

  const activeAsgMap = new Map(
    params.assignments.map((a) => [`${a.classId}:${a.subjectCode}`, a]),
  );
  const activeClassIds = new Set(params.classes.map((c) => c.id));
  const copiedLessons: PlanLesson[] = [];
  let droppedLessons = 0;

  for (const l of source.lessons) {
    if (
      !activeClassIds.has(l.class_id) ||
      !activeAsgMap.has(`${l.class_id}:${l.subject_code}`)
    ) {
      droppedLessons += 1;
      continue;
    }
    copiedLessons.push({
      classId: l.class_id,
      day: l.day,
      shift: l.shift,
      period: l.period,
      subjectCode: l.subject_code,
      locked: l.locked,
    });
  }

  let draftId = params.targetDraftId;
  let prevRev: number | null = null;
  let nextRev = 1;

  if (!draftId) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO public.timetable_versions (
         school_year, term, revision, status, active_days,
         stale_assignments, is_building, source_version_id,
         created_by, created_at, updated_by, updated_at
       ) VALUES ($1, $2, 1, 'draft', $3::smallint[], false, false, $4, $5, $6, $5, $6)
       RETURNING id`,
      [
        params.schoolYear,
        params.term,
        source.version.active_days,
        params.sourceVersionId,
        params.actorUserId,
        params.now,
      ],
    );
    draftId = ins.rows[0]!.id;
  } else {
    await client.query(
      "DELETE FROM public.timetable_lessons WHERE version_id = $1",
      [draftId],
    );
    await client.query(
      "DELETE FROM public.timetable_grade_slots WHERE version_id = $1",
      [draftId],
    );
    await client.query(
      "DELETE FROM public.timetable_quotas WHERE version_id = $1",
      [draftId],
    );
    await client.query(
      "DELETE FROM public.timetable_periods WHERE version_id = $1",
      [draftId],
    );
    const upd = await client.query<{ revision: number }>(
      `UPDATE public.timetable_versions
          SET revision = revision + 1,
              active_days = $2::smallint[],
              stale_assignments = false,
              source_version_id = $3,
              updated_by = $4,
              updated_at = $5
        WHERE id = $1
        RETURNING revision`,
      [
        draftId,
        source.version.active_days,
        params.sourceVersionId,
        params.actorUserId,
        params.now,
      ],
    );
    nextRev = Number(upd.rows[0]!.revision);
    prevRev = nextRev - 1;
  }

  await insertVersionChildrenInTx(client, {
    versionId: draftId,
    classes: params.classes,
    periods: source.periods,
    gradeSlots: source.gradeSlots,
    quotas: source.quotas,
    lessons: copiedLessons,
    assignments: params.assignments,
  });

  await appendTimetableEventInTx(client, {
    versionId: draftId,
    schoolYear: params.schoolYear,
    term: params.term,
    actorUserId: params.actorUserId,
    action: "draft_cloned",
    previousRevision: prevRev,
    newRevision: nextRev,
    details: {
      sourceVersionId: params.sourceVersionId,
      droppedLessons,
    },
    now: params.now,
  });

  return draftId;
}

async function buildPlanDtoInTx(
  client: PoolClient,
  versionId: string,
): Promise<TimetablePlanDto> {
  const loaded = await loadVersionStructureInTx(client, versionId);
  const classes = await queryManagedClasses(client, loaded.version.school_year);
  const assignments = await queryActiveAssignments(
    client,
    loaded.version.school_year,
  );
  const asgByKey = new Map(
    assignments.map((a) => [`${a.classId}:${a.subjectCode}`, a]),
  );

  // Build PlanInput using current assignment teacherIds where available, or lesson's stored teacherId if assignment missing
  const planInput: PlanInput = {
    schoolYear: loaded.version.school_year,
    term: Number(loaded.version.term) as Term,
    activeDays: loaded.version.active_days,
    periods: loaded.periods,
    classes,
    gradeSlots: loaded.gradeSlots,
    quotas: loaded.quotas,
    assignments,
    lessons: loaded.lessons.map((l) => {
      const liveAsg = asgByKey.get(`${l.class_id}:${l.subject_code}`);
      return {
        classId: l.class_id,
        day: l.day,
        shift: l.shift,
        period: l.period,
        subjectCode: l.subject_code,
        locked: l.locked,
        teacherId: liveAsg ? liveAsg.teacherId : l.teacher_id,
        assignmentId: liveAsg ? liveAsg.id : l.assignment_id,
        assignmentRevision: liveAsg ? liveAsg.revision : l.assignment_revision,
      };
    }),
  };

  const draftIssues = validatePlan(planInput, "draft");
  const publishIssues = validatePlan(planInput, "publish");
  const progress = summarizePlanProgress(planInput);

  const warnings: string[] = [];
  if (loaded.version.stale_assignments) {
    warnings.push(
      "Phân công giảng dạy đã thay đổi sau khi lập nháp này. Vui lòng kiểm tra và lưu hoặc sinh lại lịch nháp.",
    );
  }
  const inactiveTeachers = new Set<string>();
  const resolvedLessons = loaded.lessons.map((l) => {
    const liveAsg = asgByKey.get(`${l.class_id}:${l.subject_code}`);
    const effectiveActive = liveAsg
      ? liveAsg.teacherActive !== false
      : l.teacher_active;
    const effectiveTeacherName = liveAsg?.teacherName ?? l.teacher_name;
    const effectiveTeacherCode = liveAsg?.teacherCode ?? l.teacher_code;
    const effectiveTeacherId = liveAsg?.teacherId ?? l.teacher_id;
    const effectiveAssignmentId = liveAsg?.id ?? l.assignment_id;
    const effectiveAssignmentRevision =
      liveAsg?.revision ?? l.assignment_revision;

    if (!effectiveActive) {
      inactiveTeachers.add(`${effectiveTeacherName} (${effectiveTeacherCode})`);
    }

    return {
      classId: l.class_id,
      day: l.day,
      shift: l.shift,
      period: l.period,
      subjectCode: l.subject_code,
      subjectLabel: SUBJECT_LABELS[l.subject_code],
      assignmentId: effectiveAssignmentId,
      assignmentRevision: effectiveAssignmentRevision,
      teacherId: effectiveTeacherId,
      teacherCode: effectiveTeacherCode,
      teacherName: effectiveActive ? effectiveTeacherName : "Chờ phân công lại",
      teacherActive: effectiveActive,
      locked: l.locked,
    };
  });

  const pubInactiveRes = await client.query<{
    full_name: string;
    student_code: string;
  }>(
    `SELECT DISTINCT t.full_name, t.student_code
     FROM public.timetable_versions v
     JOIN public.timetable_lessons l ON l.version_id = v.id
     JOIN public.thpt_students t ON t.id = l.teacher_id
     WHERE v.school_year = $1
       AND v.term = $2
       AND v.status = 'published'
       AND (
         t.status <> 'active'
         OR t.teacher_qualification IS NULL
         OR t.teacher_subject IS NULL
       )`,
    [loaded.version.school_year, loaded.version.term],
  );
  for (const row of pubInactiveRes.rows) {
    inactiveTeachers.add(`${row.full_name} (${row.student_code})`);
  }

  if (inactiveTeachers.size > 0) {
    warnings.push(
      `Có hồ sơ giáo viên đã ngừng hoạt động (${Array.from(inactiveTeachers).join(", ")}). Các ô liên quan đang ở trạng thái Chờ phân công lại.`,
    );
  }

  const summariesRes = await client.query<{
    id: string;
    school_year: string;
    term: number;
    revision: number;
    status: TimetableVersionStatus;
    stale_assignments: boolean;
    published_at: Date | null;
    updated_at: Date;
  }>(
    `SELECT id, school_year, term, revision, status, stale_assignments, published_at, updated_at
     FROM public.timetable_versions
     WHERE school_year = $1
       AND term = $2
       AND status IN ('published', 'archived')
     ORDER BY CASE WHEN status = 'published' THEN 0 ELSE 1 END, updated_at DESC
     LIMIT 12`,
    [loaded.version.school_year, loaded.version.term],
  );

  let publishedVersion: TimetableVersionSummaryDto | null = null;
  const archivedVersions: TimetableVersionSummaryDto[] = [];
  for (const r of summariesRes.rows) {
    const summary: TimetableVersionSummaryDto = {
      id: r.id,
      schoolYear: r.school_year,
      term: Number(r.term) as Term,
      revision: Number(r.revision),
      status: r.status,
      staleAssignments: Boolean(r.stale_assignments),
      publishedAt: r.published_at
        ? new Date(r.published_at).toISOString()
        : null,
      updatedAt: new Date(r.updated_at).toISOString(),
    };
    if (r.status === "published") publishedVersion = summary;
    else archivedVersions.push(summary);
  }

  const eventsRes = await client.query<{
    id: string;
    action: string;
    previous_revision: number | null;
    new_revision: number;
    actor_name: string;
    details: Record<string, unknown> | null;
    created_at: Date;
  }>(
    `SELECT e.id, e.action, e.previous_revision, e.new_revision,
            u.display_name AS actor_name, e.details, e.created_at
     FROM public.timetable_events e
     JOIN public.users u ON u.id = e.actor_user_id
     WHERE e.school_year = $1 AND e.term = $2
     ORDER BY e.created_at DESC
     LIMIT 30`,
    [loaded.version.school_year, loaded.version.term],
  );

  const events: TimetableEventDto[] = eventsRes.rows.map((e) => ({
    id: e.id,
    action: e.action,
    previousRevision:
      e.previous_revision === null ? null : Number(e.previous_revision),
    newRevision: Number(e.new_revision),
    actorName: e.actor_name,
    details: e.details,
    createdAt: new Date(e.created_at).toISOString(),
  }));

  return {
    versionId: loaded.version.id,
    schoolYear: loaded.version.school_year,
    term: Number(loaded.version.term) as Term,
    revision: Number(loaded.version.revision),
    status: loaded.version.status,
    staleAssignments: Boolean(loaded.version.stale_assignments),
    activeDays: loaded.version.active_days,
    periods: loaded.periods.map((p) => ({
      shift: p.shift,
      period: p.period,
      startMinutes: p.startMinutes,
      endMinutes: p.startMinutes + PERIOD_DURATION_MINUTES,
    })),
    classes,
    gradeSlots: loaded.gradeSlots,
    quotas: loaded.quotas,
    assignments,
    lessons: resolvedLessons,
    progress,
    draftIssues,
    publishIssues,
    warnings,
    publishedVersion,
    archivedVersions,
    events,
  };
}

function checkLockedSlotConflicts(
  existingLessons: readonly DbLessonRow[],
  classes: readonly PlanClass[],
  incoming: {
    activeDays: readonly number[];
    gradeSlots: readonly PlanGradeSlot[];
    quotas: readonly PlanQuota[];
    lessons: readonly PlanLesson[];
  },
): TimetableIssue[] {
  const lockedExisting = existingLessons.filter((l) => l.locked);
  if (lockedExisting.length === 0) return [];

  const classById = new Map(classes.map((c) => [c.id, c]));
  const incomingByClassSlot = new Map<string, PlanLesson>();
  for (const l of incoming.lessons) {
    incomingByClassSlot.set(`${l.classId}:${slotKey(l)}`, l);
  }
  const activeDaySet = new Set(incoming.activeDays);
  const gradeSlotSet = new Set(
    incoming.gradeSlots.map((gs) => `${gs.gradeLevel}:${slotKey(gs)}`),
  );
  const quotaMap = new Map(
    incoming.quotas.map((q) => [
      `${q.gradeLevel}:${q.subjectCode}`,
      q.weeklyPeriods,
    ]),
  );

  const conflicts: TimetableIssue[] = [];
  const stillLockedSubjectCounts = new Map<string, number>();

  for (const locked of lockedExisting) {
    const cls = classById.get(locked.class_id);
    if (!cls) continue;
    const csk = `${locked.class_id}:${slotKey(locked)}`;
    const nextLesson = incomingByClassSlot.get(csk);
    // If explicitly unlocked in incoming payload (`locked: false`), allow change
    if (nextLesson && nextLesson.locked === false) {
      continue;
    }
    const gsk = `${cls.gradeLevel}:${slotKey(locked)}`;
    if (!activeDaySet.has(locked.day) || !gradeSlotSet.has(gsk)) {
      conflicts.push({
        code: "GRADE_SLOT_MISMATCH",
        classId: cls.id,
        classCode: cls.classCode,
        gradeLevel: cls.gradeLevel,
        subjectCode: locked.subject_code,
        slot: { day: locked.day, shift: locked.shift, period: locked.period },
        message: `Ô đã khóa ${slotDisplayLabel(locked)} (${cls.classCode} · ${SUBJECT_LABELS[locked.subject_code]}) bị ảnh hưởng bởi thay đổi khung giờ; cần mở khóa ô này trước.`,
      });
      continue;
    }

    if (!nextLesson || nextLesson.subjectCode !== locked.subject_code) {
      conflicts.push({
        code: "GRADE_SLOT_MISMATCH",
        classId: cls.id,
        classCode: cls.classCode,
        gradeLevel: cls.gradeLevel,
        subjectCode: locked.subject_code,
        slot: { day: locked.day, shift: locked.shift, period: locked.period },
        message: `Ô ${slotDisplayLabel(locked)} của lớp ${cls.classCode} đang khóa môn ${SUBJECT_LABELS[locked.subject_code]}; cần mở khóa trước khi thay đổi.`,
      });
      continue;
    }

    const csKey = `${cls.id}:${locked.subject_code}`;
    stillLockedSubjectCounts.set(
      csKey,
      (stillLockedSubjectCounts.get(csKey) ?? 0) + 1,
    );
  }

  for (const [csKey, lockedCount] of stillLockedSubjectCounts) {
    const [classId, subjectCode] = csKey.split(":") as [string, SubjectCode];
    const cls = classById.get(classId)!;
    const expected = quotaMap.get(`${cls.gradeLevel}:${subjectCode}`) ?? 0;
    if (lockedCount > expected) {
      conflicts.push({
        code: "WEEKLY_QUOTA_MISMATCH",
        classId: cls.id,
        classCode: cls.classCode,
        gradeLevel: cls.gradeLevel,
        subjectCode,
        expected,
        actual: lockedCount,
        message: `Lớp ${cls.classCode} đang khóa ${lockedCount} tiết môn ${SUBJECT_LABELS[subjectCode]}, vượt định mức mới (${expected} tiết). Vui lòng mở khóa trước.`,
      });
    }
  }

  return conflicts;
}

async function applyDraftUpdateInTx(
  client: PoolClient,
  params: {
    ctx: RequestContext;
    versionId: string;
    expectedRevision: number;
    activeDays: readonly number[];
    periods: readonly PeriodBell[];
    gradeSlots: readonly PlanGradeSlot[];
    quotas: readonly PlanQuota[];
    lessons: readonly PlanLesson[];
    action: "draft_saved" | "draft_generated";
    checkLockedSlots: boolean;
    testHooks?: TimetableStoreTestHooks;
  },
): Promise<number> {
  const {
    ctx,
    versionId,
    expectedRevision,
    activeDays,
    periods,
    gradeSlots,
    quotas,
    lessons,
    action,
    checkLockedSlots,
    testHooks,
  } = params;

  const verRes = await client.query<{
    id: string;
    school_year: string;
    term: number;
    revision: number;
    status: TimetableVersionStatus;
  }>(
    `SELECT id, school_year, term, revision, status
     FROM public.timetable_versions
     WHERE id = $1
     FOR UPDATE`,
    [versionId],
  );
  const version = verRes.rows[0];
  if (!version) {
    throw new TimetableError(
      "NOT_FOUND",
      "Không tìm thấy phiên bản thời khóa biểu.",
    );
  }
  if (version.status !== "draft") {
    throw new TimetableError(
      "REVISION_CONFLICT",
      "Không thể chỉnh sửa phiên bản đã công bố hoặc đã lưu trữ.",
    );
  }
  const currentRevision = Number(version.revision);
  if (currentRevision !== expectedRevision) {
    throw new TimetableError(
      "REVISION_CONFLICT",
      "Bản nháp thời khóa biểu vừa được cập nhật ở phiên khác. Vui lòng tải lại.",
      undefined,
      { currentRevision },
    );
  }

  const classes = await queryManagedClasses(client, version.school_year);
  const assignments = await queryActiveAssignments(
    client,
    version.school_year,
    true,
  );

  if (checkLockedSlots) {
    const existing = await loadVersionStructureInTx(client, versionId);
    const lockedConflicts = checkLockedSlotConflicts(
      existing.lessons,
      classes,
      {
        activeDays,
        gradeSlots,
        quotas,
        lessons,
      },
    );
    if (lockedConflicts.length > 0) {
      throw new TimetableError(
        "LOCKED_SLOT_CONFLICT",
        lockedConflicts[0]!.message,
        undefined,
        { issues: lockedConflicts },
      );
    }
  }

  const candidatePlan: PlanInput = {
    schoolYear: version.school_year,
    term: Number(version.term) as Term,
    activeDays,
    periods,
    classes,
    gradeSlots,
    quotas,
    assignments,
    lessons: lessons.map((l) => ({
      classId: l.classId,
      day: l.day,
      shift: l.shift,
      period: l.period,
      subjectCode: l.subjectCode,
      locked: l.locked,
    })),
  };

  const issues = validatePlan(candidatePlan, "draft");
  if (issues.length > 0) {
    throw new TimetableError(
      "VALIDATION_FAILED",
      issues[0]!.message,
      undefined,
      { issues },
    );
  }

  // Delete child rows in dependency order before inserting new snapshot
  await client.query(
    "DELETE FROM public.timetable_lessons WHERE version_id = $1",
    [versionId],
  );
  await client.query(
    "DELETE FROM public.timetable_grade_slots WHERE version_id = $1",
    [versionId],
  );
  await client.query(
    "DELETE FROM public.timetable_quotas WHERE version_id = $1",
    [versionId],
  );
  await client.query(
    "DELETE FROM public.timetable_periods WHERE version_id = $1",
    [versionId],
  );

  const updRes = await client.query<{ revision: number }>(
    `UPDATE public.timetable_versions
        SET revision = revision + 1,
            active_days = $2::smallint[],
            stale_assignments = false,
            updated_by = $3,
            updated_at = $4
      WHERE id = $1
      RETURNING revision`,
    [versionId, Array.from(activeDays), ctx.actor.id, ctx.now],
  );
  const nextRevision = Number(updRes.rows[0]!.revision);

  await insertVersionChildrenInTx(client, {
    versionId,
    classes,
    periods,
    gradeSlots,
    quotas,
    lessons,
    assignments,
    beforeLessonsWrite: testHooks?.beforeSaveDraftLessons,
  });

  await appendTimetableEventInTx(client, {
    versionId,
    schoolYear: version.school_year,
    term: Number(version.term) as Term,
    actorUserId: ctx.actor.id,
    action,
    previousRevision: currentRevision,
    newRevision: nextRevision,
    now: ctx.now,
  });

  return nextRevision;
}

function buildViewPeriods(
  periods: readonly PeriodBell[],
): TimetableViewPeriodDto[] {
  const byKey = new Map(periods.map((p) => [`${p.shift}:${p.period}`, p]));
  const result: TimetableViewPeriodDto[] = [];
  for (const p of AM_PERIODS) {
    const bell = byKey.get(`AM:${p}`);
    const start = bell?.startMinutes ?? 7 * 60 + (p - 1) * 50;
    result.push({
      shift: "AM",
      period: p,
      label: `S${p}`,
      startTime: formatMinutesToTime(start),
      endTime: formatMinutesToTime(start + PERIOD_DURATION_MINUTES),
    });
  }
  for (const p of PM_PERIODS) {
    const bell = byKey.get(`PM:${p}`);
    const start = bell?.startMinutes ?? 13 * 60 + 30 + (p - 1) * 50;
    result.push({
      shift: "PM",
      period: p,
      label: `C${p}`,
      startTime: formatMinutesToTime(start),
      endTime: formatMinutesToTime(start + PERIOD_DURATION_MINUTES),
    });
  }
  return result;
}

export function createPostgresTimetableStore(
  poolOrGetter: Pool | (() => Pool),
  testHooks?: TimetableStoreTestHooks,
): TimetableStore {
  return {
    async loadPlan(versionId: string): Promise<PlanInput> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query(
          "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        inTx = true;
        const loaded = await loadVersionStructureInTx(client, versionId);
        const classes = await queryManagedClasses(
          client,
          loaded.version.school_year,
        );
        const assignments = await queryActiveAssignments(
          client,
          loaded.version.school_year,
        );
        await client.query("COMMIT");
        inTx = false;
        return buildPlanInputFromLoaded(
          loaded.version,
          loaded.periods,
          classes,
          loaded.gradeSlots,
          loaded.quotas,
          assignments,
          loaded.lessons,
        );
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async saveDraft(
      ctx: RequestContext,
      versionId: string,
      input: PlanInput,
      expectedRevision: number,
    ): Promise<number> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await acquireTimetableLocksInOrder(client, input.schoolYear, [
          input.term,
        ]);

        const nextRevision = await applyDraftUpdateInTx(client, {
          ctx,
          versionId,
          expectedRevision,
          activeDays: input.activeDays,
          periods: input.periods,
          gradeSlots: input.gradeSlots,
          quotas: input.quotas,
          lessons: input.lessons,
          action: "draft_saved",
          checkLockedSlots: false,
          testHooks,
        });

        await client.query("COMMIT");
        inTx = false;
        return nextRevision;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getOrCreateDraftPlan(
      ctx: RequestContext,
      input: { schoolYear: string; term: Term },
    ): Promise<TimetablePlanDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await acquireTimetableLocksInOrder(client, input.schoolYear, [
          input.term,
        ]);

        const draftRes = await client.query<{ id: string }>(
          `SELECT id
           FROM public.timetable_versions
           WHERE school_year = $1 AND term = $2 AND status = 'draft'`,
          [input.schoolYear, input.term],
        );
        let draftId = draftRes.rows[0]?.id ?? null;

        if (!draftId) {
          const classes = await queryManagedClasses(client, input.schoolYear);
          const assignments = await queryActiveAssignments(
            client,
            input.schoolYear,
          );
          const pubRes = await client.query<{ id: string }>(
            `SELECT id
             FROM public.timetable_versions
             WHERE school_year = $1 AND term = $2 AND status = 'published'`,
            [input.schoolYear, input.term],
          );
          if (pubRes.rows[0]) {
            draftId = await cloneSourceIntoDraftInTx(client, {
              sourceVersionId: pubRes.rows[0].id,
              targetDraftId: null,
              schoolYear: input.schoolYear,
              term: input.term,
              actorUserId: ctx.actor.id,
              now: ctx.now,
              classes,
              assignments,
            });
          } else {
            draftId = await createEmptyDraftInTx(client, {
              schoolYear: input.schoolYear,
              term: input.term,
              actorUserId: ctx.actor.id,
              now: ctx.now,
              classes,
              assignments,
            });
          }
        }

        const planDto = await buildPlanDtoInTx(client, draftId);
        await client.query("COMMIT");
        inTx = false;
        return planDto;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async saveDraftPlan(
      ctx: RequestContext,
      input: SaveTimetableDraftPayload,
    ): Promise<TimetablePlanDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await acquireTimetableLocksInOrder(client, input.schoolYear, [
          input.term,
        ]);

        const draftRes = await client.query<{ id: string }>(
          `SELECT id
           FROM public.timetable_versions
           WHERE school_year = $1 AND term = $2 AND status = 'draft'`,
          [input.schoolYear, input.term],
        );
        const draftId = draftRes.rows[0]?.id;
        if (draftId !== input.expectedVersionId) {
          throw new TimetableError(
            "REVISION_CONFLICT",
            "Bản nháp đã được thay thế. Vui lòng tải lại.",
          );
        }

        await applyDraftUpdateInTx(client, {
          ctx,
          versionId: draftId,
          expectedRevision: input.expectedRevision,
          activeDays: input.activeDays,
          periods: input.periods,
          gradeSlots: input.gradeSlots,
          quotas: input.quotas,
          lessons: input.lessons,
          action: "draft_saved",
          checkLockedSlots: true,
          testHooks,
        });

        const dto = await buildPlanDtoInTx(client, draftId);
        await client.query("COMMIT");
        inTx = false;
        return dto;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async prepareGenerationSnapshot(
      ctx: RequestContext,
      input: {
        schoolYear: string;
        term: Term;
        expectedVersionId: string;
        expectedRevision: number;
      },
    ): Promise<{ versionId: string; revision: number; plan: PlanInput }> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await acquireTimetableLocksInOrder(client, input.schoolYear, [
          input.term,
        ]);

        const draftRes = await client.query<{ id: string; revision: number }>(
          `SELECT id, revision
           FROM public.timetable_versions
           WHERE school_year = $1 AND term = $2 AND status = 'draft'
           FOR SHARE`,
          [input.schoolYear, input.term],
        );
        const draft = draftRes.rows[0];
        if (!draft) {
          throw new TimetableError(
            "NOT_FOUND",
            "Không tìm thấy bản nháp thời khóa biểu để sinh lịch.",
          );
        }
        const currentRev = Number(draft.revision);
        if (
          draft.id !== input.expectedVersionId ||
          currentRev !== input.expectedRevision
        ) {
          throw new TimetableError(
            "REVISION_CONFLICT",
            "Bản nháp vừa thay đổi ở phiên khác. Vui lòng tải lại trước khi sinh lịch.",
            undefined,
            { currentRevision: currentRev },
          );
        }

        const loaded = await loadVersionStructureInTx(client, draft.id);
        const classes = await queryManagedClasses(client, input.schoolYear);
        const assignments = await queryActiveAssignments(
          client,
          input.schoolYear,
        );
        const plan = buildPlanInputFromLoaded(
          loaded.version,
          loaded.periods,
          classes,
          loaded.gradeSlots,
          loaded.quotas,
          assignments,
          loaded.lessons,
        );

        await client.query("COMMIT");
        inTx = false;

        return {
          versionId: draft.id,
          revision: currentRev,
          plan,
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async commitGeneratedDraft(
      ctx: RequestContext,
      input: {
        versionId: string;
        expectedRevision: number;
        plan: PlanInput;
        generatedLessons: readonly Lesson[];
      },
    ): Promise<TimetablePlanDto> {
      if (testHooks?.beforeGenerationCommit) {
        await testHooks.beforeGenerationCommit({
          versionId: input.versionId,
          expectedRevision: input.expectedRevision,
        });
      }

      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await acquireTimetableLocksInOrder(client, input.plan.schoolYear, [
          input.plan.term,
        ]);

        // Verify live assignments haven't changed since generation snapshot
        const liveAssignments = await queryActiveAssignments(
          client,
          input.plan.schoolYear,
          true,
        );
        const snapshotAsgMap = new Map(
          input.plan.assignments.map((a) => [
            `${a.classId}:${a.subjectCode}`,
            a,
          ]),
        );
        const liveAsgMap = new Map(
          liveAssignments.map((a) => [`${a.classId}:${a.subjectCode}`, a]),
        );
        if (snapshotAsgMap.size !== liveAsgMap.size) {
          throw new TimetableError(
            "REVISION_CONFLICT",
            "Phân công giảng dạy vừa thay đổi trong lúc hệ thống đang sinh lịch. Vui lòng thử sinh lại.",
          );
        }
        for (const [k, snap] of snapshotAsgMap) {
          const live = liveAsgMap.get(k);
          if (
            !live ||
            live.id !== snap.id ||
            live.revision !== snap.revision ||
            live.teacherId !== snap.teacherId ||
            live.teacherActive !== snap.teacherActive
          ) {
            throw new TimetableError(
              "REVISION_CONFLICT",
              "Phân công giảng dạy vừa thay đổi trong lúc hệ thống đang sinh lịch. Vui lòng thử sinh lại.",
            );
          }
        }

        const lockedKeys = new Set(
          input.plan.lessons
            .filter((l) => l.locked)
            .map((l) => `${l.classId}:${slotKey(l)}`),
        );

        const lessonsToSave: PlanLesson[] = input.generatedLessons.map((l) => ({
          ...l,
          locked: lockedKeys.has(`${l.classId}:${slotKey(l)}`),
        }));

        await applyDraftUpdateInTx(client, {
          ctx,
          versionId: input.versionId,
          expectedRevision: input.expectedRevision,
          activeDays: input.plan.activeDays,
          periods: input.plan.periods,
          gradeSlots: input.plan.gradeSlots,
          quotas: input.plan.quotas,
          lessons: lessonsToSave,
          action: "draft_generated",
          checkLockedSlots: false,
          testHooks,
        });

        const dto = await buildPlanDtoInTx(client, input.versionId);
        await client.query("COMMIT");
        inTx = false;
        return dto;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async publishDraft(
      ctx: RequestContext,
      input: {
        schoolYear: string;
        term: Term;
        expectedVersionId: string;
        expectedRevision: number;
      },
    ): Promise<TimetablePlanDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await acquireTimetableLocksInOrder(client, input.schoolYear, [
          input.term,
        ]);

        const draftRes = await client.query<{
          id: string;
          revision: number;
          stale_assignments: boolean;
        }>(
          `SELECT id, revision, stale_assignments
           FROM public.timetable_versions
           WHERE school_year = $1 AND term = $2 AND status = 'draft'
           FOR UPDATE`,
          [input.schoolYear, input.term],
        );
        const draft = draftRes.rows[0];
        if (!draft) {
          throw new TimetableError(
            "REVISION_CONFLICT",
            "Không còn bản nháp để công bố (có thể đã được công bố ở phiên khác).",
          );
        }
        const currentRev = Number(draft.revision);
        if (
          draft.id !== input.expectedVersionId ||
          currentRev !== input.expectedRevision
        ) {
          throw new TimetableError(
            "REVISION_CONFLICT",
            "Bản nháp vừa thay đổi trước khi công bố. Vui lòng tải lại.",
            undefined,
            { currentRevision: currentRev },
          );
        }

        const loaded = await loadVersionStructureInTx(client, draft.id);
        const classes = await queryManagedClasses(client, input.schoolYear);
        const assignments = await queryActiveAssignments(
          client,
          input.schoolYear,
          true,
        );
        const asgByKey = new Map(
          assignments.map((a) => [`${a.classId}:${a.subjectCode}`, a]),
        );

        // Refresh lesson teacher/assignment metadata from current active assignments before validating publish
        for (const l of loaded.lessons) {
          const liveAsg = asgByKey.get(`${l.class_id}:${l.subject_code}`);
          if (
            liveAsg &&
            (liveAsg.id !== l.assignment_id ||
              liveAsg.revision !== l.assignment_revision ||
              liveAsg.teacherId !== l.teacher_id)
          ) {
            await client.query(
              `UPDATE public.timetable_lessons
                  SET assignment_id = $2,
                      assignment_revision = $3,
                      teacher_id = $4
                WHERE version_id = $1
                  AND class_id = $5
                  AND day = $6
                  AND shift = $7
                  AND period = $8`,
              [
                draft.id,
                liveAsg.id,
                liveAsg.revision,
                liveAsg.teacherId,
                l.class_id,
                l.day,
                l.shift,
                l.period,
              ],
            );
          }
        }

        const reloaded = await loadVersionStructureInTx(client, draft.id);
        const plan = buildPlanInputFromLoaded(
          reloaded.version,
          reloaded.periods,
          classes,
          reloaded.gradeSlots,
          reloaded.quotas,
          assignments,
          reloaded.lessons,
        );
        const issues = validatePlan(plan, "publish");
        if (issues.length > 0) {
          throw new TimetableError(
            "VALIDATION_FAILED",
            issues[0]!.message,
            undefined,
            { issues },
          );
        }

        const pubRes = await client.query<{ id: string; revision: number }>(
          `SELECT id, revision
           FROM public.timetable_versions
           WHERE school_year = $1 AND term = $2 AND status = 'published'
           FOR UPDATE`,
          [input.schoolYear, input.term],
        );
        const existingPublished = pubRes.rows[0];
        if (existingPublished) {
          await client.query(
            `UPDATE public.timetable_versions
                SET status = 'archived',
                    archived_by = $2,
                    archived_at = $3,
                    updated_by = $2,
                    updated_at = $3
              WHERE id = $1`,
            [existingPublished.id, ctx.actor.id, ctx.now],
          );
          await appendTimetableEventInTx(client, {
            versionId: existingPublished.id,
            schoolYear: input.schoolYear,
            term: input.term,
            actorUserId: ctx.actor.id,
            action: "archived",
            previousRevision: Number(existingPublished.revision),
            newRevision: Number(existingPublished.revision),
            now: ctx.now,
          });
        }

        const publishedRev = currentRev + 1;
        await client.query(
          `UPDATE public.timetable_versions
              SET status = 'published',
                  revision = $2,
                  stale_assignments = false,
                  published_by = $3,
                  published_at = $4,
                  updated_by = $3,
                  updated_at = $4
            WHERE id = $1`,
          [draft.id, publishedRev, ctx.actor.id, ctx.now],
        );
        await appendTimetableEventInTx(client, {
          versionId: draft.id,
          schoolYear: input.schoolYear,
          term: input.term,
          actorUserId: ctx.actor.id,
          action: "published",
          previousRevision: currentRev,
          newRevision: publishedRev,
          now: ctx.now,
        });

        // Create next clean draft cloned from the newly published version so the workspace stays editable
        const nextDraftId = await cloneSourceIntoDraftInTx(client, {
          sourceVersionId: draft.id,
          targetDraftId: null,
          schoolYear: input.schoolYear,
          term: input.term,
          actorUserId: ctx.actor.id,
          now: ctx.now,
          classes,
          assignments,
        });

        const dto = await buildPlanDtoInTx(client, nextDraftId);
        await client.query("COMMIT");
        inTx = false;
        return dto;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async cloneVersionToDraft(
      ctx: RequestContext,
      input: {
        schoolYear: string;
        term: Term;
        sourceVersionId: string;
        expectedVersionId: string;
        expectedRevision: number;
      },
    ): Promise<TimetablePlanDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        await acquireTimetableLocksInOrder(client, input.schoolYear, [
          input.term,
        ]);

        const draftRes = await client.query<{ id: string; revision: number }>(
          `SELECT id, revision
           FROM public.timetable_versions
           WHERE school_year = $1 AND term = $2 AND status = 'draft'
           FOR UPDATE`,
          [input.schoolYear, input.term],
        );
        const existingDraft = draftRes.rows[0] ?? null;
        if (
          !existingDraft ||
          existingDraft.id !== input.expectedVersionId ||
          Number(existingDraft.revision) !== input.expectedRevision
        ) {
          throw new TimetableError(
            "REVISION_CONFLICT",
            "Bản nháp vừa thay đổi ở phiên khác. Vui lòng tải lại trước khi sao chép.",
            undefined,
            { currentRevision: existingDraft?.revision },
          );
        }

        const classes = await queryManagedClasses(client, input.schoolYear);
        const assignments = await queryActiveAssignments(
          client,
          input.schoolYear,
        );
        const draftId = await cloneSourceIntoDraftInTx(client, {
          sourceVersionId: input.sourceVersionId,
          targetDraftId: existingDraft.id,
          schoolYear: input.schoolYear,
          term: input.term,
          actorUserId: ctx.actor.id,
          now: ctx.now,
          classes,
          assignments,
        });

        const dto = await buildPlanDtoInTx(client, draftId);
        await client.query("COMMIT");
        inTx = false;
        return dto;
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getMyTimetable(
      ctx: RequestContext,
      input: { schoolYear: string; term: Term },
    ): Promise<TimetableViewDto> {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query(
          "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
        );
        inTx = true;

        const authStatus = await verifyReadActorSession(client, ctx, ctx.now);
        if (authStatus === "unauthenticated") {
          throw new TimetableError(
            "UNAUTHENTICATED",
            "Phiên đăng nhập không tồn tại hoặc đã hết hạn.",
          );
        }
        if (
          authStatus === "forbidden" ||
          (ctx.actor.role !== "student" && ctx.actor.role !== "teacher")
        ) {
          throw new TimetableError(
            "FORBIDDEN",
            "Tài khoản không có quyền xem thời khóa biểu cá nhân tại đây.",
          );
        }

        const pubRes = await client.query<{
          id: string;
          active_days: number[];
          published_at: Date;
        }>(
          `SELECT id, active_days, published_at
           FROM public.timetable_versions
           WHERE school_year = $1 AND term = $2 AND status = 'published'`,
          [input.schoolYear, input.term],
        );
        const pub = pubRes.rows[0] ?? null;

        let viewPeriods: TimetableViewPeriodDto[] =
          buildViewPeriods(DEFAULT_PERIOD_BELLS);
        let activeDays: number[] = Array.from(DEFAULT_ACTIVE_DAYS);

        if (pub) {
          activeDays = (pub.active_days ?? []).map(Number);
          const pRes = await client.query<{
            shift: TimetableShift;
            period: number;
            start_minutes: number;
          }>(
            `SELECT shift, period, start_minutes
             FROM public.timetable_periods
             WHERE version_id = $1`,
            [pub.id],
          );
          if (pRes.rows.length > 0) {
            viewPeriods = buildViewPeriods(
              pRes.rows.map((r) => ({
                shift: r.shift,
                period: Number(r.period),
                startMinutes: Number(r.start_minutes),
              })),
            );
          }
        }
        const periodLookup = new Map(
          viewPeriods.map((p) => [`${p.shift}:${p.period}`, p]),
        );

        if (ctx.actor.role === "student") {
          const stuRes = await client.query<{
            student_code: string;
            full_name: string;
            class_name: string;
            class_id: string | null;
            grade_level: number | null;
            roster_managed: boolean | null;
            is_unassigned_pool: boolean | null;
          }>(
            `SELECT s.student_code,
                    s.full_name,
                    s.class_name,
                    c.id AS class_id,
                    c.grade_level,
                    c.roster_managed,
                    c.is_unassigned_pool
             FROM public.thpt_students s
             LEFT JOIN public.thpt_classes c
               ON c.school_year = s.school_year
              AND c.class_code = s.class_name
              AND c.active = true
             WHERE s.user_id = $1
               AND s.school_year = $2
               AND s.status = 'active'
               AND s.teacher_qualification IS NULL`,
            [ctx.actor.id, input.schoolYear],
          );
          const stu = stuRes.rows[0];
          if (!stu) {
            await client.query("COMMIT");
            inTx = false;
            return {
              role: "student",
              schoolYear: input.schoolYear,
              term: input.term,
              status: "unlinked",
              classCode: null,
              gradeLevel: null,
              personName: null,
              personCode: null,
              activeDays,
              periods: viewPeriods,
              entries: [],
              publishedAt: null,
              message:
                "Tài khoản hiện chưa liên kết hồ sơ học sinh đang theo học.",
            };
          }

          if (!stu.class_id || stu.is_unassigned_pool || !stu.roster_managed) {
            await client.query("COMMIT");
            inTx = false;
            return {
              role: "student",
              schoolYear: input.schoolYear,
              term: input.term,
              status: "unassigned_class",
              classCode: null,
              gradeLevel:
                stu.grade_level !== null
                  ? (Number(stu.grade_level) as GradeLevel)
                  : null,
              personName: stu.full_name,
              personCode: stu.student_code,
              activeDays,
              periods: viewPeriods,
              entries: [],
              publishedAt: null,
              message:
                "Hồ sơ của bạn hiện chưa được xếp vào lớp chính thức nên chưa có thời khóa biểu.",
            };
          }

          if (!pub) {
            await client.query("COMMIT");
            inTx = false;
            return {
              role: "student",
              schoolYear: input.schoolYear,
              term: input.term,
              status: "unpublished",
              classCode: stu.class_name,
              gradeLevel: Number(stu.grade_level) as GradeLevel,
              personName: stu.full_name,
              personCode: stu.student_code,
              activeDays,
              periods: viewPeriods,
              entries: [],
              publishedAt: null,
              message: `Thời khóa biểu Học kỳ ${input.term} của lớp ${stu.class_name} chưa được công bố.`,
            };
          }

          const entriesRes = await client.query<{
            day: number;
            shift: TimetableShift;
            period: number;
            subject_code: SubjectCode;
            teacher_name: string;
            teacher_active: boolean;
          }>(
            `SELECT l.day,
                    l.shift,
                    l.period,
                    l.subject_code,
                    t.full_name AS teacher_name,
                    (t.status = 'active' AND t.teacher_qualification IS NOT NULL AND t.teacher_subject IS NOT NULL) AS teacher_active
             FROM public.timetable_lessons l
             JOIN public.thpt_students t ON t.id = l.teacher_id
             WHERE l.version_id = $1
               AND l.class_id = $2
             ORDER BY l.day ASC, CASE WHEN l.shift = 'AM' THEN 0 ELSE 1 END, l.period ASC`,
            [pub.id, stu.class_id],
          );

          await client.query("COMMIT");
          inTx = false;

          const entries: TimetableViewEntryDto[] = entriesRes.rows.map((r) => {
            const pInfo = periodLookup.get(`${r.shift}:${Number(r.period)}`);
            return {
              day: Number(r.day),
              dayLabel: TIMETABLE_DAY_LABELS[Number(r.day)] ?? `Thứ ${r.day}`,
              shift: r.shift,
              period: Number(r.period),
              startTime: pInfo?.startTime ?? "",
              endTime: pInfo?.endTime ?? "",
              subjectCode: r.subject_code,
              subjectLabel: SUBJECT_LABELS[r.subject_code],
              teacherName: r.teacher_active
                ? r.teacher_name
                : "Chờ phân công lại",
              teacherPendingReassignment: !r.teacher_active,
              classCode: stu.class_name,
            };
          });

          return {
            role: "student",
            schoolYear: input.schoolYear,
            term: input.term,
            status: "published",
            classCode: stu.class_name,
            gradeLevel: Number(stu.grade_level) as GradeLevel,
            personName: stu.full_name,
            personCode: stu.student_code,
            activeDays,
            periods: viewPeriods,
            entries,
            publishedAt: new Date(pub.published_at).toISOString(),
            message: `Thời khóa biểu lớp ${stu.class_name} · Học kỳ ${input.term}.`,
          };
        }

        // Teacher branch
        const teacherProfileRes = await client.query<{
          id: string;
          student_code: string;
          full_name: string;
          status: string;
          teacher_qualification: string | null;
          teacher_subject: string | null;
        }>(
          `SELECT id, student_code, full_name, status, teacher_qualification, teacher_subject
           FROM public.thpt_students
           WHERE user_id = $1
           LIMIT 1`,
          [ctx.actor.id],
        );
        const teacherProfile = teacherProfileRes.rows[0] ?? null;
        if (!teacherProfile) {
          await client.query("COMMIT");
          inTx = false;
          return {
            role: "teacher",
            schoolYear: input.schoolYear,
            term: input.term,
            status: "unlinked",
            classCode: null,
            gradeLevel: null,
            personName: null,
            personCode: null,
            activeDays,
            periods: viewPeriods,
            entries: [],
            publishedAt: null,
            message: "Tài khoản chưa liên kết hồ sơ giáo viên.",
          };
        }

        if (
          teacherProfile.status !== "active" ||
          !teacherProfile.teacher_qualification ||
          !teacherProfile.teacher_subject
        ) {
          throw new TimetableError(
            "FORBIDDEN",
            "Hồ sơ giáo viên đã ngừng hoạt động nên không thể xem lịch dạy.",
          );
        }

        const asgCountRes = await client.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count
           FROM public.teaching_assignments
           WHERE school_year = $1
             AND teacher_id = $2
             AND is_legacy = false`,
          [input.schoolYear, teacherProfile.id],
        );
        const hasAssignments = Number(asgCountRes.rows[0]?.count ?? 0) > 0;

        if (!hasAssignments) {
          await client.query("COMMIT");
          inTx = false;
          return {
            role: "teacher",
            schoolYear: input.schoolYear,
            term: input.term,
            status: "no_assignments",
            classCode: null,
            gradeLevel: null,
            personName: teacherProfile.full_name,
            personCode: teacherProfile.student_code,
            activeDays,
            periods: viewPeriods,
            entries: [],
            publishedAt: null,
            message:
              "Bạn chưa được phân công lớp giảng dạy nào trong năm học này.",
          };
        }

        if (!pub) {
          await client.query("COMMIT");
          inTx = false;
          return {
            role: "teacher",
            schoolYear: input.schoolYear,
            term: input.term,
            status: "unpublished",
            classCode: null,
            gradeLevel: null,
            personName: teacherProfile.full_name,
            personCode: teacherProfile.student_code,
            activeDays,
            periods: viewPeriods,
            entries: [],
            publishedAt: null,
            message: `Thời khóa biểu Học kỳ ${input.term} chưa được công bố.`,
          };
        }

        const teacherLessonsRes = await client.query<{
          day: number;
          shift: TimetableShift;
          period: number;
          subject_code: SubjectCode;
          class_code: string;
        }>(
          `SELECT l.day,
                  l.shift,
                  l.period,
                  l.subject_code,
                  c.class_code
           FROM public.timetable_lessons l
           JOIN public.thpt_classes c ON c.id = l.class_id
           WHERE l.version_id = $1
             AND l.teacher_id = $2
             AND c.active = true
           ORDER BY l.day ASC, CASE WHEN l.shift = 'AM' THEN 0 ELSE 1 END, l.period ASC`,
          [pub.id, teacherProfile.id],
        );

        await client.query("COMMIT");
        inTx = false;

        const entries: TimetableViewEntryDto[] = teacherLessonsRes.rows.map(
          (r) => {
            const pInfo = periodLookup.get(`${r.shift}:${Number(r.period)}`);
            return {
              day: Number(r.day),
              dayLabel: TIMETABLE_DAY_LABELS[Number(r.day)] ?? `Thứ ${r.day}`,
              shift: r.shift,
              period: Number(r.period),
              startTime: pInfo?.startTime ?? "",
              endTime: pInfo?.endTime ?? "",
              subjectCode: r.subject_code,
              subjectLabel: SUBJECT_LABELS[r.subject_code],
              teacherName: teacherProfile.full_name,
              classCode: r.class_code,
            };
          },
        );

        return {
          role: "teacher",
          schoolYear: input.schoolYear,
          term: input.term,
          status: "published",
          classCode: null,
          gradeLevel: null,
          personName: teacherProfile.full_name,
          personCode: teacherProfile.student_code,
          activeDays,
          periods: viewPeriods,
          entries,
          publishedAt: new Date(pub.published_at).toISOString(),
          message: `Lịch giảng dạy cá nhân · Học kỳ ${input.term}.`,
        };
      } catch (err) {
        if (inTx) await client.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
