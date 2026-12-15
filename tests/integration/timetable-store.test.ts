import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  GRADEBOOK_CLASS_CODES,
  GRADEBOOK_SCHOOL_YEAR,
  SUBJECT_CODES,
  type SubjectCode,
} from "../../src/contracts/grades.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  DEFAULT_PERIOD_BELLS,
  GRADE_LEVELS,
  type PlanInput,
} from "../../src/contracts/timetable.ts";
import { createPostgresTimetableStore } from "../../src/modules/timetable/infrastructure/postgres.ts";
import { seedSyntheticTeacher } from "../fixtures/roster-helpers.ts";

function makeSessionToken() {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const handshakeHash = createHash("sha256")
    .update(`handshake:${token}`, "utf8")
    .digest("hex");
  return { token, hash, handshakeHash };
}

test("T26 Step 3: timetable store schema, constraints, triggers, term isolation, rollback, and doan2_app grants", async () => {
  const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const databaseUrl = process.env.TEST_DATABASE_URL;
  assert.ok(migrationUrl && databaseUrl, "Test DB env vars are required");
  validateLabUrls(migrationUrl, databaseUrl, "doan2_identity_test");

  const admin = new Pool({ connectionString: migrationUrl });
  await migrate(admin);
  await provisionLab(migrationUrl, databaseUrl);
  const runtime = new Pool({ connectionString: databaseUrl });

  const runTag = randomUUID().slice(0, 8);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60_000);

  const createdUserIds: string[] = [];
  const createdTeacherIds: string[] = [];
  const createdVersionIds: string[] = [];
  let savedExistingAssignments: Array<{
    school_year: string;
    class_id: string;
    subject_code: string;
    teacher_id: string;
    revision: number;
    assigned_by: string;
    assigned_at: Date;
  }> = [];

  try {
    const existingRes = await admin.query<{
      school_year: string;
      class_id: string;
      subject_code: string;
      teacher_id: string;
      revision: number;
      assigned_by: string;
      assigned_at: Date;
    }>(
      `SELECT school_year, class_id, subject_code, teacher_id, revision, assigned_by, assigned_at
       FROM public.teaching_assignments
       WHERE school_year = $1 AND is_legacy = false`,
      [GRADEBOOK_SCHOOL_YEAR],
    );
    savedExistingAssignments = existingRes.rows;
    await admin.query(
      "DELETE FROM public.teaching_assignments WHERE school_year = $1 AND is_legacy = false",
      [GRADEBOOK_SCHOOL_YEAR],
    );

    const issuer = `https://timetable-store-int.invalid/${runTag}`;
    const adminSess = makeSessionToken();
    const userRes = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES ($1, $2, $3, 'staff', $4) RETURNING id`,
      [issuer, `tt-admin-${runTag}`, `Admin TT ${runTag}`, now],
    );
    const adminUserId = userRes.rows[0]!.id;
    createdUserIds.push(adminUserId);
    await admin.query(
      `INSERT INTO public.auth_sessions
       (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
       VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
      [adminSess.hash, adminSess.handshakeHash, adminUserId, now, expiresAt],
    );
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 'tt-store-int')`,
      [adminUserId],
    );

    const ctx: RequestContext = {
      actor: { id: adminUserId, role: "staff" },
      sessionBindingHash: adminSess.hash,
      requestId: randomUUID(),
      now,
    };

    const teacherBySubject = new Map<SubjectCode, string>();
    for (const subj of SUBJECT_CODES) {
      const tId = await seedSyntheticTeacher(admin, {
        code: `GVTT-${subj}-${runTag}`,
        email: `gvtt-${subj.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `GV ${subj} ${runTag}`,
        subject: subj,
      });
      createdTeacherIds.push(tId);
      teacherBySubject.set(subj, tId);
    }

    const classesRes = await admin.query<{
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
         AND class_code = ANY($2::text[])`,
      [GRADEBOOK_SCHOOL_YEAR, GRADEBOOK_CLASS_CODES],
    );
    assert.equal(classesRes.rows.length, 6);
    const classByCode = new Map(classesRes.rows.map((c) => [c.class_code, c]));

    const assignmentIds = new Map<string, string>();
    for (const cls of classesRes.rows) {
      for (const subj of SUBJECT_CODES) {
        const ins = await admin.query<{ id: string }>(
          `INSERT INTO public.teaching_assignments
             (school_year, class_id, subject_code, teacher_id, revision, assigned_by, assigned_at, is_legacy)
           VALUES ($1, $2, $3, $4, 1, $5, $6, false)
           RETURNING id`,
          [
            GRADEBOOK_SCHOOL_YEAR,
            cls.id,
            subj,
            teacherBySubject.get(subj)!,
            adminUserId,
            now,
          ],
        );
        assignmentIds.set(`${cls.id}:${subj}`, ins.rows[0]!.id);
      }
    }

    const store = createPostgresTimetableStore(runtime);

    // 1. Create drafts for both term 1 and term 2 through store (least-privilege doan2_app)
    const draft1 = await store.getOrCreateDraftPlan(ctx, {
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
      term: 1,
    });
    const draft2 = await store.getOrCreateDraftPlan(ctx, {
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
      term: 2,
    });
    createdVersionIds.push(draft1.versionId, draft2.versionId);
    assert.equal(draft1.term, 1);
    assert.equal(draft2.term, 2);
    assert.notEqual(draft1.versionId, draft2.versionId);

    // 2. Save a valid draft for both term 1 and term 2 sharing the exact same slots
    const id10A1 = classByCode.get("10A1")!.id;
    const id11A1 = classByCode.get("11A1")!.id;
    const basePlan1 = await store.loadPlan(draft1.versionId);
    const sampleSlots = [
      { gradeLevel: 10 as const, day: 2, shift: "AM" as const, period: 1 },
      { gradeLevel: 10 as const, day: 2, shift: "AM" as const, period: 2 },
      { gradeLevel: 11 as const, day: 2, shift: "AM" as const, period: 1 },
      { gradeLevel: 11 as const, day: 2, shift: "AM" as const, period: 2 },
    ];
    const sampleQuotas = GRADE_LEVELS.flatMap((g) =>
      SUBJECT_CODES.map((s) => ({
        gradeLevel: g,
        subjectCode: s,
        weeklyPeriods:
          (g === 10 || g === 11) && (s === "MATH" || s === "PHYSICS") ? 1 : 0,
      })),
    );
    const sampleLessons: PlanInput["lessons"] = [
      { classId: id10A1, day: 2, shift: "AM", period: 1, subjectCode: "MATH", locked: true },
      { classId: id11A1, day: 2, shift: "AM", period: 2, subjectCode: "MATH", locked: false },
    ];

    const newRev1 = await store.saveDraft(
      ctx,
      draft1.versionId,
      {
        ...basePlan1,
        activeDays: [2, 3, 4, 5, 6],
        periods: DEFAULT_PERIOD_BELLS,
        gradeSlots: sampleSlots,
        quotas: sampleQuotas,
        lessons: sampleLessons,
      },
      draft1.revision,
    );
    assert.equal(newRev1, draft1.revision + 1);

    const basePlan2 = await store.loadPlan(draft2.versionId);
    const newRev2 = await store.saveDraft(
      ctx,
      draft2.versionId,
      {
        ...basePlan2,
        activeDays: [2, 3, 4, 5, 6],
        periods: DEFAULT_PERIOD_BELLS,
        gradeSlots: sampleSlots,
        quotas: sampleQuotas,
        lessons: sampleLessons,
      },
      draft2.revision,
    );
    assert.equal(newRev2, draft2.revision + 1);

    // Verify server derived teacherId & assignmentId and preserved them on reload
    const reloaded1 = await store.loadPlan(draft1.versionId);
    assert.equal(reloaded1.lessons.length, 2);
    assert.equal(
      reloaded1.lessons[0]?.teacherId,
      teacherBySubject.get("MATH"),
    );

    // 3. DB UNIQUE constraints prevent duplicate class slot or duplicate teacher slot across grades
    await assert.rejects(
      () =>
        runtime.query(
          `INSERT INTO public.timetable_lessons
             (version_id, class_id, grade_level, day, shift, period, subject_code, assignment_id, assignment_revision, teacher_id, locked)
           VALUES ($1, $2, 10, 2, 'AM', 1, 'PHYSICS', $3, 1, $4, false)`,
          [
            draft1.versionId,
            id10A1,
            assignmentIds.get(`${id10A1}:PHYSICS`),
            teacherBySubject.get("PHYSICS"),
          ],
        ),
      /unique|duplicate/i,
    );

    await assert.rejects(
      () =>
        runtime.query(
          `INSERT INTO public.timetable_lessons
             (version_id, class_id, grade_level, day, shift, period, subject_code, assignment_id, assignment_revision, teacher_id, locked)
           VALUES ($1, $2, 11, 2, 'AM', 1, 'MATH', $3, 1, $4, false)`,
          [
            draft1.versionId,
            id11A1,
            assignmentIds.get(`${id11A1}:MATH`),
            teacherBySubject.get("MATH"),
          ],
        ),
      /unique|duplicate/i,
    );

    // 4. Mid-transaction rollback preserves previous saved lessons cleanly
    const failingStore = createPostgresTimetableStore(runtime, {
      beforeSaveDraftLessons: () => {
        throw new Error("Simulated mid-transaction failure");
      },
    });
    await assert.rejects(() =>
      failingStore.saveDraft(
        ctx,
        draft1.versionId,
        {
          ...reloaded1,
          lessons: [
            { classId: id10A1, day: 2, shift: "AM", period: 2, subjectCode: "PHYSICS" },
          ],
        },
        newRev1,
      ),
    );
    const afterRollback = await store.loadPlan(draft1.versionId);
    assert.equal(afterRollback.lessons.length, 2);
    assert.equal(afterRollback.lessons[0]?.subjectCode, "MATH");

    // 5. Child rows of published/archived versions cannot be edited or deleted directly
    const pubVerRes = await admin.query<{ id: string }>(
      `INSERT INTO public.timetable_versions
         (school_year, term, revision, status, active_days, stale_assignments, is_building,
          created_by, created_at, updated_by, updated_at, published_by, published_at)
       VALUES ($1, 1, 1, 'published', ARRAY[2]::smallint[], false, false, $2, $3, $2, $3, $2, $3)
       RETURNING id`,
      [GRADEBOOK_SCHOOL_YEAR, adminUserId, now],
    );
    const pubVerId = pubVerRes.rows[0]!.id;
    createdVersionIds.push(pubVerId);

    await assert.rejects(
      () =>
        runtime.query(
          `INSERT INTO public.timetable_periods (version_id, shift, period, start_minutes)
           VALUES ($1, 'AM', 1, 420)`,
          [pubVerId],
        ),
      /published/i,
    );

    // Verify doan2_app cannot delete timetable_versions or update timetable_events
    await assert.rejects(
      () =>
        runtime.query("DELETE FROM public.timetable_versions WHERE id = $1", [
          draft1.versionId,
        ]),
      /permission denied/i,
    );
    await assert.rejects(
      () =>
        runtime.query(
          "UPDATE public.timetable_events SET action = 'published' WHERE version_id = $1",
          [draft1.versionId],
        ),
      /permission denied|append-only/i,
    );
  } finally {
    if (createdVersionIds.length > 0) {
      await admin
        .query("DELETE FROM public.timetable_events WHERE version_id = ANY($1::uuid[])", [
          createdVersionIds,
        ])
        .catch(() => {});
      await admin
        .query("DELETE FROM public.timetable_versions WHERE id = ANY($1::uuid[])", [
          createdVersionIds,
        ])
        .catch(() => {});
    }
    await admin
      .query(
        "DELETE FROM public.teaching_assignments WHERE school_year = $1 AND is_legacy = false",
        [GRADEBOOK_SCHOOL_YEAR],
      )
      .catch(() => {});
    for (const prev of savedExistingAssignments) {
      await admin
        .query(
          `INSERT INTO public.teaching_assignments
             (school_year, class_id, subject_code, teacher_id, revision, assigned_by, assigned_at, is_legacy)
           VALUES ($1, $2, $3, $4, $5, $6, $7, false)`,
          [
            prev.school_year,
            prev.class_id,
            prev.subject_code,
            prev.teacher_id,
            prev.revision,
            prev.assigned_by,
            prev.assigned_at,
          ],
        )
        .catch(() => {});
    }
    if (createdTeacherIds.length > 0) {
      await admin
        .query("DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])", [
          createdTeacherIds,
        ])
        .catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await admin
        .query("DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])", [
          createdUserIds,
        ])
        .catch(() => {});
      await admin
        .query("DELETE FROM public.user_permissions WHERE user_id = ANY($1::uuid[])", [
          createdUserIds,
        ])
        .catch(() => {});
      await admin
        .query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [
          createdUserIds,
        ])
        .catch(() => {});
    }
    await runtime.end();
    await admin.end();
  }
});
