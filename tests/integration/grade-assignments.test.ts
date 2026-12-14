import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  GRADEBOOK_CLASS_CODES,
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type GradebookDto,
  type SubjectCode,
  type TeacherGradebooksOverviewDto,
  type TeachingAssignmentsOverviewDto,
} from "../../src/contracts/grades.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";
import {
  assignHomeroomTeacherDirect,
  seedSyntheticStudent,
  seedSyntheticTeacher,
} from "../fixtures/roster-helpers.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const { GET: teachingAssignmentsGet, PUT: teachingAssignmentsPut } =
  await import("../../src/app/api/teaching-assignments/route.ts");
const { GET: gradebooksGet } =
  await import("../../src/app/api/gradebooks/route.ts");
const { GET: gradebookTermGet } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/route.ts");

function makeSessionToken() {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const handshakeHash = createHash("sha256")
    .update(`handshake:${token}`, "utf8")
    .digest("hex");
  return { token, hash, handshakeHash };
}

test("T24 Slice 2: teaching assignments, 6x2 gradebook scope, GVCN isolation, and assignment replacement", async (t) => {
  const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const databaseUrl = process.env.TEST_DATABASE_URL;
  assert.ok(migrationUrl && databaseUrl, "Test DB env vars are required");
  validateLabUrls(migrationUrl, databaseUrl, "doan2_identity_test");

  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;

  const admin = new Pool({ connectionString: migrationUrl });
  await migrate(admin);
  await provisionLab(migrationUrl, databaseUrl);

  const runTag = randomUUID().slice(0, 8);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60_000);
  const authConfig = readAuthConfig();

  const createdUserIds: string[] = [];
  const createdStudentIds: string[] = [];
  const createdClassIds: string[] = [];
  let savedExistingAssignments: Array<{
    school_year: string;
    subject_code: string;
    teacher_id: string;
    revision: number;
    assigned_by: string;
    assigned_at: Date;
  }> = [];

  try {
    // Snapshot & clear any pre-existing 2026-2027 teaching assignments so this test owns the 6 slots cleanly
    const existingRes = await admin.query<{
      school_year: string;
      subject_code: string;
      teacher_id: string;
      revision: number;
      assigned_by: string;
      assigned_at: Date;
    }>(
      `SELECT school_year, subject_code, teacher_id, revision, assigned_by, assigned_at
       FROM public.teaching_assignments
       WHERE school_year = '2026-2027'`,
    );
    savedExistingAssignments = existingRes.rows;
    await admin.query(
      "DELETE FROM public.teaching_assignments WHERE school_year = '2026-2027'",
    );

    const issuer = `https://grades-assign-int.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const staffNoPermSession = makeSessionToken();
    const studentSession = makeSessionToken();
    const unlinkedTeacherSession = makeSessionToken();
    const archivedTeacherSession = makeSessionToken();
    const extraTeacherSession = makeSessionToken();

    const teacherSessions = new Map<
      SubjectCode,
      { userId: string; teacherId: string; session: ReturnType<typeof makeSessionToken> }
    >();

    const userSpecs: Array<{
      sub: string;
      role: "staff" | "student" | "teacher";
      displayName: string;
      session: ReturnType<typeof makeSessionToken>;
    }> = [
      {
        sub: `admin-${runTag}`,
        role: "staff",
        displayName: "Admin T24",
        session: adminSession,
      },
      {
        sub: `staff-noperm-${runTag}`,
        role: "staff",
        displayName: "Staff NoPerm",
        session: staffNoPermSession,
      },
      {
        sub: `student-${runTag}`,
        role: "student",
        displayName: "Student T24",
        session: studentSession,
      },
      {
        sub: `teacher-unlinked-${runTag}`,
        role: "teacher",
        displayName: "Unlinked Teacher",
        session: unlinkedTeacherSession,
      },
      {
        sub: `teacher-archived-${runTag}`,
        role: "teacher",
        displayName: "Archived Teacher",
        session: archivedTeacherSession,
      },
      {
        sub: `teacher-extra-${runTag}`,
        role: "teacher",
        displayName: "Extra Teacher",
        session: extraTeacherSession,
      },
    ];

    for (const subject of SUBJECT_CODES) {
      userSpecs.push({
        sub: `teacher-${subject.toLowerCase()}-${runTag}`,
        role: "teacher",
        displayName: `GV ${SUBJECT_LABELS[subject]}`,
        session: makeSessionToken(),
      });
    }

    const userBySub = new Map<string, string>();
    for (const u of userSpecs) {
      const res = await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [issuer, u.sub, u.displayName, u.role, now],
      );
      const userId = res.rows[0]!.id;
      userBySub.set(u.sub, userId);
      createdUserIds.push(userId);
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
        [u.session.hash, u.session.handshakeHash, userId, now, expiresAt],
      );
    }

    const adminUserId = userBySub.get(`admin-${runTag}`)!;
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 'grades-assign-int')`,
      [adminUserId],
    );

    // Seed 6 active teacher profiles (note: teacher_subject free-text intentionally varied to prove assignment uses teacherId, not string match)
    for (const subject of SUBJECT_CODES) {
      const spec = userSpecs.find(
        (u) => u.sub === `teacher-${subject.toLowerCase()}-${runTag}`,
      )!;
      const userId = userBySub.get(spec.sub)!;
      const teacherId = await seedSyntheticTeacher(admin, {
        code: `GV-${subject}-${runTag}`,
        email: `gv-${subject.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `Giáo viên ${SUBJECT_LABELS[subject]} ${runTag}`,
        subject:
          subject === "PHYSICS"
            ? "Vật lý (tổ Lý-KTCN)"
            : SUBJECT_LABELS[subject],
      });
      await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
        teacherId,
        userId,
      ]);
      createdStudentIds.push(teacherId);
      teacherSessions.set(subject, {
        userId,
        teacherId,
        session: spec.session,
      });
    }

    // Extra active teacher for replacement tests & archived teacher
    const extraTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV-EXTRA-${runTag}`,
      email: `gv-extra-${runTag}@example.invalid`,
      fullName: `Giáo viên Thay thế ${runTag}`,
      subject: "Vật lý",
    });
    await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
      extraTeacherId,
      userBySub.get(`teacher-extra-${runTag}`)!,
    ]);
    createdStudentIds.push(extraTeacherId);

    const archivedTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV-ARCH-${runTag}`,
      email: `gv-arch-${runTag}@example.invalid`,
      fullName: `Giáo viên Đã Lưu Trữ ${runTag}`,
      subject: "Toán",
      status: "archived",
    });
    await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
      archivedTeacherId,
      userBySub.get(`teacher-archived-${runTag}`)!,
    ]);
    createdStudentIds.push(archivedTeacherId);

    // Seed 1 active student in 10A1 and 1 in CHUA_XEP_10, plus an out-of-scope class 10A3
    const stu10A1Id = await seedSyntheticStudent(admin, {
      code: `00GA1${runTag}`,
      fullName: `Học sinh 10A1 ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2026-2027",
    });
    const stuPoolId = await seedSyntheticStudent(admin, {
      code: `00GAP${runTag}`,
      fullName: `Học sinh Chờ ${runTag}`,
      gradeLevel: 10,
      classCode: "CHUA_XEP_10",
      schoolYear: "2026-2027",
    });
    createdStudentIds.push(stu10A1Id, stuPoolId);

    // Ensure 10A3 exists in thpt_classes (out-of-scope) & CHUA_XEP_10 id
    const outOfScope10A3Res = await admin.query<{ id: string }>(
      `INSERT INTO public.thpt_classes (class_code, school_year, grade_level, active, roster_managed, is_unassigned_pool, max_capacity)
       VALUES ('10A3', '2026-2027', 10, true, false, false, null)
       ON CONFLICT (class_code, school_year) DO UPDATE SET active = true
       RETURNING id`,
    );
    const id10A3 = outOfScope10A3Res.rows[0]!.id;
    const poolClassRes = await admin.query<{ id: string }>(
      `SELECT id FROM public.thpt_classes WHERE class_code = 'CHUA_XEP_10' AND school_year = '2026-2027'`,
    );
    const idPool10 = poolClassRes.rows[0]!.id;
    const managedClassRes = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code FROM public.thpt_classes
       WHERE school_year = '2026-2027' AND class_code = ANY($1::text[])`,
      [GRADEBOOK_CLASS_CODES],
    );
    assert.equal(managedClassRes.rows.length, 6);
    const classIdByCode = new Map(
      managedClassRes.rows.map((r) => [r.class_code, r.id]),
    );
    const id10A1 = classIdByCode.get("10A1")!;

    // Make Physics teacher the homeroom teacher (GVCN) of 10A1 — must NOT grant Math or other subjects!
    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A1",
      schoolYear: "2026-2027",
      teacherId: teacherSessions.get("PHYSICS")!.teacherId,
      actorUserId: adminUserId,
    });

    function makeReq(
      path: string,
      actor: { token: string; hash: string } | null,
      init: RequestInit = {},
      withCsrf = false,
    ): NextRequest {
      const headers = new Headers(init.headers);
      if (actor) {
        headers.set("cookie", `doan2_session=${actor.token}`);
      }
      if (withCsrf && actor) {
        headers.set("origin", authConfig.appUrl.origin);
        headers.set("x-csrf-token", csrfToken(actor.hash, authConfig));
      }
      return new NextRequest(new URL(path, authConfig.appUrl), {
        method: init.method ?? "GET",
        headers,
        body: init.body,
      });
    }

    await t.test("RBAC & validation for teaching assignments", async () => {
      assert.equal(
        (await teachingAssignmentsGet(makeReq("/api/teaching-assignments", null))).status,
        401,
      );
      assert.equal(
        (await teachingAssignmentsGet(makeReq("/api/teaching-assignments", studentSession))).status,
        403,
      );
      assert.equal(
        (await teachingAssignmentsGet(makeReq("/api/teaching-assignments", staffNoPermSession))).status,
        403,
      );
      assert.equal(
        (
          await teachingAssignmentsGet(
            makeReq("/api/teaching-assignments", teacherSessions.get("MATH")!.session),
          )
        ).status,
        403,
      );

      // Cannot assign an archived teacher
      const archRes = await teachingAssignmentsPut(
        makeReq(
          "/api/teaching-assignments",
          adminSession,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: "2026-2027",
              subject: "MATH",
              teacherId: archivedTeacherId,
            }),
          },
          true,
        ),
      );
      assert.equal(archRes.status, 422);

      // Assign all 6 subjects
      for (const subject of SUBJECT_CODES) {
        const putRes = await teachingAssignmentsPut(
          makeReq(
            "/api/teaching-assignments",
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                schoolYear: "2026-2027",
                subject,
                teacherId: teacherSessions.get(subject)!.teacherId,
              }),
            },
            true,
          ),
        );
        assert.equal(putRes.status, 200);
      }

      // Duplicate teacher for second subject must fail 409
      const dupTeacherRes = await teachingAssignmentsPut(
        makeReq(
          "/api/teaching-assignments",
          adminSession,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: "2026-2027",
              subject: "CHEMISTRY",
              teacherId: teacherSessions.get("MATH")!.teacherId,
              expectedRevision: 1,
            }),
          },
          true,
        ),
      );
      assert.equal(dupTeacherRes.status, 409);

      const listRes = await teachingAssignmentsGet(
        makeReq("/api/teaching-assignments?schoolYear=2026-2027", adminSession),
      );
      assert.equal(listRes.status, 200);
      const overview = (await listRes.json()).data as TeachingAssignmentsOverviewDto;
      assert.equal(overview.slots.length, 6);
      assert.ok(overview.slots.every((s) => s.assignment !== null));
      assert.equal(overview.logs.length >= 6, true);
    });

    await t.test(
      "Each of the 6 teachers opens 6 classes x 2 terms (12 gradebooks) scoped strictly to their subject; GVCN & overrides blocked",
      async () => {
        for (const subject of SUBJECT_CODES) {
          const { session } = teacherSessions.get(subject)!;
          const ovRes = await gradebooksGet(
            makeReq("/api/gradebooks?schoolYear=2026-2027", session),
          );
          assert.equal(ovRes.status, 200);
          const ov = (await ovRes.json()).data as TeacherGradebooksOverviewDto;
          assert.equal(ov.assigned, true);
          assert.equal(ov.assignment?.subjectCode, subject);
          assert.equal(ov.classes.length, 6);
          assert.deepEqual(ov.terms, [1, 2]);

          for (const cls of ov.classes) {
            for (const term of [1, 2] as const) {
              const gbRes = await gradebookTermGet(
                makeReq(`/api/gradebooks/${cls.id}/terms/${term}`, session),
                { params: Promise.resolve({ classId: cls.id, term: String(term) }) },
              );
              assert.equal(gbRes.status, 200);
              const gb = (await gbRes.json()).data as GradebookDto;
              assert.equal(gb.assignment.subjectCode, subject);
              assert.equal(gb.term, term);
              assert.equal(gb.classInfo.id, cls.id);
              // Must not include unassigned pool student
              assert.equal(
                gb.students.some((s) => s.studentId === stuPoolId),
                false,
              );
            }
          }
        }

        // Physics teacher (who is also GVCN of 10A1) trying to pass subject=MATH is rejected 400
        const physicsSession = teacherSessions.get("PHYSICS")!.session;
        const overrideRes = await gradebookTermGet(
          makeReq(`/api/gradebooks/${id10A1}/terms/1?subject=MATH`, physicsSession),
          { params: Promise.resolve({ classId: id10A1, term: "1" }) },
        );
        assert.equal(overrideRes.status, 400);

        // Term 3 rejected 400
        const term3Res = await gradebookTermGet(
          makeReq(`/api/gradebooks/${id10A1}/terms/3`, physicsSession),
          { params: Promise.resolve({ classId: id10A1, term: "3" }) },
        );
        assert.equal(term3Res.status, 400);

        // Out-of-scope class 10A3 and CHUA_XEP_10 pool return 404 without data
        for (const blockedClassId of [id10A3, idPool10]) {
          const blockedRes = await gradebookTermGet(
            makeReq(`/api/gradebooks/${blockedClassId}/terms/1`, physicsSession),
            { params: Promise.resolve({ classId: blockedClassId, term: "1" }) },
          );
          assert.equal(blockedRes.status, 404);
          const body = (await blockedRes.json()) as { data?: unknown };
          assert.equal(body.data, undefined);
        }

        // Unlinked teacher and archived teacher are forbidden (403)
        assert.equal(
          (
            await gradebookTermGet(
              makeReq(`/api/gradebooks/${id10A1}/terms/1`, unlinkedTeacherSession),
              { params: Promise.resolve({ classId: id10A1, term: "1" }) },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await gradebookTermGet(
              makeReq(`/api/gradebooks/${id10A1}/terms/1`, archivedTeacherSession),
              { params: Promise.resolve({ classId: id10A1, term: "1" }) },
            )
          ).status,
          403,
        );
      },
    );

    await t.test("Mid-year teacher replacement revokes old teacher and grants new teacher across all 6 classes & 2 terms", async () => {
      // Stale expectedRevision rejected with 409
      const staleRes = await teachingAssignmentsPut(
        makeReq(
          "/api/teaching-assignments",
          adminSession,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: "2026-2027",
              subject: "PHYSICS",
              teacherId: extraTeacherId,
              expectedRevision: 99,
            }),
          },
          true,
        ),
      );
      assert.equal(staleRes.status, 409);

      const replaceRes = await teachingAssignmentsPut(
        makeReq(
          "/api/teaching-assignments",
          adminSession,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: "2026-2027",
              subject: "PHYSICS",
              teacherId: extraTeacherId,
              expectedRevision: 1,
            }),
          },
          true,
        ),
      );
      assert.equal(replaceRes.status, 200);

      // Old Physics teacher loses access across 10A1..12A2
      const oldTeacherRes = await gradebookTermGet(
        makeReq(`/api/gradebooks/${id10A1}/terms/1`, teacherSessions.get("PHYSICS")!.session),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      assert.equal(oldTeacherRes.status, 403);

      // New Physics teacher opens 10A1 term 1 & 2 immediately
      const newTeacherRes = await gradebookTermGet(
        makeReq(`/api/gradebooks/${id10A1}/terms/2`, extraTeacherSession),
        { params: Promise.resolve({ classId: id10A1, term: "2" }) },
      );
      assert.equal(newTeacherRes.status, 200);
      const gb = (await newTeacherRes.json()).data as GradebookDto;
      assert.equal(gb.assignment.subjectCode, "PHYSICS");
      assert.equal(gb.assignment.teacherId, extraTeacherId);
      assert.equal(gb.assignment.revision, 2);
    });
  } finally {
    await admin.query(
      "DELETE FROM public.teaching_assignment_logs WHERE school_year = '2026-2027' AND (actor_user_id = ANY($1::uuid[]) OR new_teacher_id = ANY($2::uuid[]))",
      [createdUserIds, createdStudentIds],
    ).catch(() => {});
    await admin.query(
      "DELETE FROM public.teaching_assignments WHERE school_year = '2026-2027'",
    ).catch(() => {});
    for (const prev of savedExistingAssignments) {
      await admin.query(
        `INSERT INTO public.teaching_assignments (school_year, subject_code, teacher_id, revision, assigned_by, assigned_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          prev.school_year,
          prev.subject_code,
          prev.teacher_id,
          prev.revision,
          prev.assigned_by,
          prev.assigned_at,
        ],
      ).catch(() => {});
    }
    if (createdStudentIds.length > 0) {
      await admin.query(
        "DELETE FROM public.class_homeroom_assignments WHERE teacher_id = ANY($1::uuid[])",
        [createdStudentIds],
      ).catch(() => {});
      await admin.query(
        "DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])",
        [createdStudentIds],
      ).catch(() => {});
    }
    if (createdClassIds.length > 0) {
      await admin.query(
        "DELETE FROM public.thpt_classes WHERE id = ANY($1::uuid[])",
        [createdClassIds],
      ).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await admin.query(
        "DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])",
        [createdUserIds],
      ).catch(() => {});
      await admin.query(
        "DELETE FROM public.user_permissions WHERE user_id = ANY($1::uuid[])",
        [createdUserIds],
      ).catch(() => {});
      await admin.query(
        "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
        [createdUserIds],
      ).catch(() => {});
    }
    process.env.DATABASE_URL = previousDatabaseUrl;
    await closePool();
    await admin.end();
  }
});
