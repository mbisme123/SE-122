import type { PoolClient } from "pg";
import { SUBJECT_LABELS, type SubjectCode, type Term } from "../../../contracts/grades.ts";
import { TIMETABLE_DAY_LABELS, type TimetableShift } from "../../../contracts/timetable.ts";

export interface TimetableAssignmentSyncConflict {
  term: Term;
  day: number;
  dayLabel: string;
  shift: TimetableShift;
  period: number;
  classCode: string;
  conflictClassCode: string;
}

export type TimetableAssignmentSyncResult =
  | { ok: true; syncedTerms: Term[]; markedDraftTerms: Term[] }
  | { ok: false; conflicts: TimetableAssignmentSyncConflict[] };

export async function syncTimetablesOnAssignmentChangeInTx(
  client: PoolClient,
  params: {
    schoolYear: string;
    classId: string;
    classCode: string;
    subjectCode: SubjectCode;
    assignmentId: string;
    assignmentRevision: number;
    previousTeacherId: string | null;
    newTeacherId: string;
    actorUserId: string;
    now: Date;
  },
): Promise<TimetableAssignmentSyncResult> {
  // Lock timetable terms in deterministic ascending order (caller already holds teaching-assignment:{schoolYear})
  for (const term of [1, 2] as const) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `timetable:${params.schoolYear}:${term}`,
    ]);
  }

  const conflicts: TimetableAssignmentSyncConflict[] = [];
  const pubUpdates: Array<{
    oldVersionId: string;
    oldRevision: number;
    activeDays: number[];
    createdBy: string;
    createdAt: Date;
    term: Term;
  }> = [];

  for (const term of [1, 2] as const) {
    const pubRes = await client.query<{
      id: string;
      revision: number;
      active_days: number[];
      created_by: string;
      created_at: Date;
    }>(
      `SELECT id, revision, active_days, created_by, created_at
       FROM public.timetable_versions
       WHERE school_year = $1 AND term = $2 AND status = 'published'
       FOR UPDATE`,
      [params.schoolYear, term],
    );
    const pub = pubRes.rows[0];
    if (!pub) continue;

    const affectedRes = await client.query<{
      day: number;
      shift: TimetableShift;
      period: number;
    }>(
      `SELECT day, shift, period
       FROM public.timetable_lessons
       WHERE version_id = $1
         AND class_id = $2
         AND subject_code = $3`,
      [pub.id, params.classId, params.subjectCode],
    );
    if (affectedRes.rows.length === 0) continue;

    // Check if newTeacherId already teaches another class at any of those slots in this published version
    for (const slot of affectedRes.rows) {
      const clashRes = await client.query<{ class_code: string }>(
        `SELECT c.class_code
         FROM public.timetable_lessons l
         JOIN public.thpt_classes c ON c.id = l.class_id
         WHERE l.version_id = $1
           AND l.teacher_id = $2
           AND l.day = $3
           AND l.shift = $4
           AND l.period = $5
           AND l.class_id <> $6`,
        [
          pub.id,
          params.newTeacherId,
          slot.day,
          slot.shift,
          slot.period,
          params.classId,
        ],
      );
      for (const clash of clashRes.rows) {
        conflicts.push({
          term,
          day: Number(slot.day),
          dayLabel: TIMETABLE_DAY_LABELS[Number(slot.day)] ?? `Thứ ${slot.day}`,
          shift: slot.shift,
          period: Number(slot.period),
          classCode: params.classCode,
          conflictClassCode: clash.class_code,
        });
      }
    }

    if (conflicts.length === 0) {
      pubUpdates.push({
        oldVersionId: pub.id,
        oldRevision: Number(pub.revision),
        activeDays: (pub.active_days ?? []).map(Number),
        createdBy: pub.created_by,
        createdAt: pub.created_at,
        term,
      });
    }
  }

  if (conflicts.length > 0) {
    return { ok: false, conflicts };
  }

  const syncedTerms: Term[] = [];
  for (const item of pubUpdates) {
    await client.query(
      `UPDATE public.timetable_versions
          SET status = 'archived',
              archived_by = $2,
              archived_at = $3,
              updated_by = $2,
              updated_at = $3
        WHERE id = $1`,
      [item.oldVersionId, params.actorUserId, params.now],
    );
    await client.query(
      `INSERT INTO public.timetable_events (
         version_id, school_year, term, actor_user_id, action,
         previous_revision, new_revision, details, created_at
       ) VALUES ($1, $2, $3, $4, 'archived', $5, $5, $6::jsonb, $7)`,
      [
        item.oldVersionId,
        params.schoolYear,
        item.term,
        params.actorUserId,
        item.oldRevision,
        JSON.stringify({ reason: "assignment_synced" }),
        params.now,
      ],
    );

    const nextRevision = item.oldRevision + 1;
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO public.timetable_versions (
         school_year, term, revision, status, active_days,
         stale_assignments, is_building, source_version_id,
         created_by, created_at, updated_by, updated_at, published_by, published_at
       ) VALUES ($1, $2, $3, 'published', $4::smallint[], false, true, $5, $6, $7, $8, $9, $8, $9)
       RETURNING id`,
      [
        params.schoolYear,
        item.term,
        nextRevision,
        item.activeDays,
        item.oldVersionId,
        item.createdBy,
        item.createdAt,
        params.actorUserId,
        params.now,
      ],
    );
    const newVersionId = inserted.rows[0]!.id;

    await client.query(
      `INSERT INTO public.timetable_periods (version_id, shift, period, start_minutes)
       SELECT $2, shift, period, start_minutes
       FROM public.timetable_periods
       WHERE version_id = $1`,
      [item.oldVersionId, newVersionId],
    );
    await client.query(
      `INSERT INTO public.timetable_grade_slots (version_id, grade_level, day, shift, period)
       SELECT $2, grade_level, day, shift, period
       FROM public.timetable_grade_slots
       WHERE version_id = $1`,
      [item.oldVersionId, newVersionId],
    );
    await client.query(
      `INSERT INTO public.timetable_quotas (version_id, grade_level, subject_code, weekly_periods)
       SELECT $2, grade_level, subject_code, weekly_periods
       FROM public.timetable_quotas
       WHERE version_id = $1`,
      [item.oldVersionId, newVersionId],
    );
    await client.query(
      `INSERT INTO public.timetable_lessons (
         version_id, class_id, grade_level, day, shift, period,
         subject_code, assignment_id, assignment_revision, teacher_id, locked
       )
       SELECT $2,
              class_id,
              grade_level,
              day,
              shift,
              period,
              subject_code,
              CASE WHEN class_id = $3 AND subject_code = $4 THEN $5 ELSE assignment_id END,
              CASE WHEN class_id = $3 AND subject_code = $4 THEN $6 ELSE assignment_revision END,
              CASE WHEN class_id = $3 AND subject_code = $4 THEN $7 ELSE teacher_id END,
              locked
       FROM public.timetable_lessons
       WHERE version_id = $1`,
      [
        item.oldVersionId,
        newVersionId,
        params.classId,
        params.subjectCode,
        params.assignmentId,
        params.assignmentRevision,
        params.newTeacherId,
      ],
    );

    await client.query(
      `UPDATE public.timetable_versions
          SET is_building = false
        WHERE id = $1`,
      [newVersionId],
    );

    await client.query(
      `INSERT INTO public.timetable_events (
         version_id, school_year, term, actor_user_id, action,
         previous_revision, new_revision, details, created_at
       ) VALUES ($1, $2, $3, $4, 'assignment_synced', $5, $6, $7::jsonb, $8)`,
      [
        newVersionId,
        params.schoolYear,
        item.term,
        params.actorUserId,
        item.oldRevision,
        nextRevision,
        JSON.stringify({
          classId: params.classId,
          classCode: params.classCode,
          subjectCode: params.subjectCode,
          subjectLabel: SUBJECT_LABELS[params.subjectCode],
          previousTeacherId: params.previousTeacherId,
          newTeacherId: params.newTeacherId,
        }),
        params.now,
      ],
    );

    syncedTerms.push(item.term);
  }

  const markedDraftTerms: Term[] = [];
  for (const term of [1, 2] as const) {
    const draftRes = await client.query<{ id: string; revision: number }>(
      `SELECT id, revision
       FROM public.timetable_versions
       WHERE school_year = $1 AND term = $2 AND status = 'draft'
       FOR UPDATE`,
      [params.schoolYear, term],
    );
    const draft = draftRes.rows[0];
    if (!draft) continue;

    await client.query(
      `UPDATE public.timetable_versions
          SET stale_assignments = true,
              updated_by = $2,
              updated_at = $3
        WHERE id = $1`,
      [draft.id, params.actorUserId, params.now],
    );
    await client.query(
      `INSERT INTO public.timetable_events (
         version_id, school_year, term, actor_user_id, action,
         previous_revision, new_revision, details, created_at
       ) VALUES ($1, $2, $3, $4, 'draft_marked_stale', $5, $5, $6::jsonb, $7)`,
      [
        draft.id,
        params.schoolYear,
        term,
        params.actorUserId,
        Number(draft.revision),
        JSON.stringify({
          classId: params.classId,
          classCode: params.classCode,
          subjectCode: params.subjectCode,
        }),
        params.now,
      ],
    );
    markedDraftTerms.push(term);
  }

  return { ok: true, syncedTerms, markedDraftTerms };
}
