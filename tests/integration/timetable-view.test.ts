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
  GRADEBOOK_SCHOOL_YEAR,
  SUBJECT_CODES,
} from "../../src/contracts/grades.ts";
import {
  DEFAULT_PERIOD_BELLS,
  GRADE_LEVELS,
  type PlanGradeSlot,
  type PlanQuota,
  type TimetablePlanDto,
  type TimetableViewDto,
} from "../../src/contracts/timetable.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";
import {
  assignHomeroomTeacherDirect,
  cleanupRosterTestArtifacts,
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

const myTimetableRoute =
  await import("../../src/app/api/me/timetable/route.ts");
const { GET: meTimetableGet } = myTimetableRoute;
const { PUT: teachingAssignmentsPut } =
  await import("../../src/app/api/teaching-assignments/route.ts");
const { GET: timetablesGet, PUT: timetablesPut } =
  await import("../../src/app/api/timetables/route.ts");
const { POST: timetablesPublishPost } =
  await import("../../src/app/api/timetables/publish/route.ts");
const { POST: enrollmentsPost } =
  await import("../../src/app/api/classes/[id]/enrollments/route.ts");

function makeSessionToken() {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const handshakeHash = createHash("sha256")
    .update(`handshake:${token}`, "utf8")
    .digest("hex");
  return { token, hash, handshakeHash };
}

function assertNoInternalUuids(
  rawText: string,
  view: TimetableViewDto,
  forbiddenUuids: readonly string[],
) {
  for (const id of forbiddenUuids) {
    assert.equal(
      rawText.includes(id),
      false,
      `TimetableView response leaked internal UUID ${id}`,
    );
  }
  const obj = view as unknown as Record<string, unknown>;
  for (const key of [
    "versionId",
    "classId",
    "teacherId",
    "studentId",
    "assignmentId",
  ]) {
    assert.equal(key in obj, false, `Unexpected top-level key ${key}`);
  }
  for (const entry of view.entries) {
    const eObj = entry as unknown as Record<string, unknown>;
    for (const key of [
      "id",
      "versionId",
      "classId",
      "teacherId",
      "assignmentId",
    ]) {
      assert.equal(key in eObj, false, `Unexpected entry key ${key}`);
    }
  }
}

test("T26 Step 6: /api/me/timetable role-scoped read, transfer, pool, multi-grade teacher, archived teacher, and privacy", async () => {
  const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const databaseUrl = process.env.TEST_DATABASE_URL;
  assert.ok(migrationUrl && databaseUrl, "Test DB env vars are required");
  validateLabUrls(migrationUrl, databaseUrl, "doan2_identity_test");

  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;

  const admin = new Pool({ connectionString: migrationUrl });
  await migrate(admin);
  await provisionLab(migrationUrl, databaseUrl);
  const runtime = new Pool({ connectionString: databaseUrl });

  const runTag = randomUUID().slice(0, 8);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60_000);
  const authConfig = readAuthConfig();

  const createdUserIds: string[] = [];
  const createdStudentIds: string[] = [];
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
    await admin.query(
      "DELETE FROM public.timetable_events WHERE school_year = $1",
      [GRADEBOOK_SCHOOL_YEAR],
    );
    await admin.query(
      "DELETE FROM public.timetable_versions WHERE school_year = $1",
      [GRADEBOOK_SCHOOL_YEAR],
    );

    const issuer = `https://timetable-view-int.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const stuSession = makeSessionToken();
    const poolStuSession = makeSessionToken();
    const unlinkedStuSession = makeSessionToken();
    const mathTeacherSession = makeSessionToken();
    const otherMathSession = makeSessionToken();
    const unassignedTeacherSession = makeSessionToken();

    const userSpecs = [
      {
        sub: `admin-${runTag}`,
        role: "staff" as const,
        name: "Admin TT6",
        sess: adminSession,
      },
      {
        sub: `stu-${runTag}`,
        role: "student" as const,
        name: "HS Chuyển Lớp",
        sess: stuSession,
      },
      {
        sub: `pool-${runTag}`,
        role: "student" as const,
        name: "HS Chờ",
        sess: poolStuSession,
      },
      {
        sub: `unlinked-${runTag}`,
        role: "student" as const,
        name: "HS Chưa Link",
        sess: unlinkedStuSession,
      },
      {
        sub: `gv-math-${runTag}`,
        role: "teacher" as const,
        name: "Cô An Toán",
        sess: mathTeacherSession,
      },
      {
        sub: `gv-math2-${runTag}`,
        role: "teacher" as const,
        name: "Thầy Bình Toán",
        sess: otherMathSession,
      },
      {
        sub: `gv-none-${runTag}`,
        role: "teacher" as const,
        name: "GV Chưa Giao",
        sess: unassignedTeacherSession,
      },
    ];
    const userBySub = new Map<string, string>();
    for (const u of userSpecs) {
      const res = await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [issuer, u.sub, u.name, u.role, now],
      );
      const userId = res.rows[0]!.id;
      userBySub.set(u.sub, userId);
      createdUserIds.push(userId);
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
        [u.sess.hash, u.sess.handshakeHash, userId, now, expiresAt],
      );
    }
    const adminUserId = userBySub.get(`admin-${runTag}`)!;
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 'tt-view-int')`,
      [adminUserId],
    );

    const stuId = await seedSyntheticStudent(admin, {
      code: `00V61${runTag}`,
      fullName: `HS Chuyển Lớp ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [stuId, userBySub.get(`stu-${runTag}`)!],
    );
    const poolStuId = await seedSyntheticStudent(admin, {
      code: `00V6P${runTag}`,
      fullName: `HS Chờ ${runTag}`,
      gradeLevel: 10,
      classCode: "CHUA_XEP_10",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [poolStuId, userBySub.get(`pool-${runTag}`)!],
    );
    createdStudentIds.push(stuId, poolStuId);

    const coAnId = await seedSyntheticTeacher(admin, {
      code: `GV6-AN-${runTag}`,
      email: `gv6-an-${runTag}@example.invalid`,
      fullName: `Cô An ${runTag}`,
      subject: "Toán",
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [coAnId, userBySub.get(`gv-math-${runTag}`)!],
    );

    const thayBinhId = await seedSyntheticTeacher(admin, {
      code: `GV6-BINH-${runTag}`,
      email: `gv6-binh-${runTag}@example.invalid`,
      fullName: `Thầy Bình ${runTag}`,
      subject: "Toán",
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [thayBinhId, userBySub.get(`gv-math2-${runTag}`)!],
    );

    const gvNoneId = await seedSyntheticTeacher(admin, {
      code: `GV6-NONE-${runTag}`,
      email: `gv6-none-${runTag}@example.invalid`,
      fullName: `GV Chưa Giao ${runTag}`,
      subject: "Lý",
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [gvNoneId, userBySub.get(`gv-none-${runTag}`)!],
    );

    const physTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV6-PHYS-${runTag}`,
      email: `gv6-phys-${runTag}@example.invalid`,
      fullName: `Thầy Lý ${runTag}`,
      subject: "Lý",
    });
    const gvcn10A2Id = await seedSyntheticTeacher(admin, {
      code: `GVCN6-10A2-${runTag}`,
      email: `gvcn6-10a2-${runTag}@example.invalid`,
      fullName: `GVCN 10A2 ${runTag}`,
      subject: "Toán",
    });
    createdStudentIds.push(
      coAnId,
      thayBinhId,
      gvNoneId,
      physTeacherId,
      gvcn10A2Id,
    );

    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A2",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
      teacherId: gvcn10A2Id,
      actorUserId: adminUserId,
    });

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
    const classByCode = new Map(classesRes.rows.map((c) => [c.class_code, c]));
    const id10A1 = classByCode.get("10A1")!.id;
    const id10A2 = classByCode.get("10A2")!.id;
    const id11A1 = classByCode.get("11A1")!.id;
    const id11A2 = classByCode.get("11A2")!.id;
    const id12A1 = classByCode.get("12A1")!.id;
    const id12A2 = classByCode.get("12A2")!.id;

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

    // 1. Route is GET-only, Cache-Control private no-store, rejects 401/403/400 extra params
    assert.equal(typeof myTimetableRoute.GET, "function");
    for (const m of ["POST", "PUT", "PATCH", "DELETE"] as const) {
      assert.equal((myTimetableRoute as Record<string, unknown>)[m], undefined);
    }
    assert.equal(
      (await meTimetableGet(makeReq("/api/me/timetable?term=1", null))).status,
      401,
    );
    assert.equal(
      (await meTimetableGet(makeReq("/api/me/timetable?term=1", adminSession)))
        .status,
      403,
    );
    for (const badQs of [
      "term=1&studentId=abc",
      "term=1&teacherId=abc",
      "term=1&classId=abc",
      "term=3",
    ]) {
      assert.equal(
        (
          await meTimetableGet(
            makeReq(`/api/me/timetable?${badQs}`, stuSession),
          )
        ).status,
        400,
      );
    }

    // Assign Cô An to 10A1 & 11A1 (MATH), Thầy Bình to 10A2/11A2/12A1/12A2 (MATH), and Thầy Lý to all 6 classes (PHYSICS)
    for (const cls of classesRes.rows) {
      const mathTeacher =
        cls.id === id10A1 || cls.id === id11A1 ? coAnId : thayBinhId;
      await teachingAssignmentsPut(
        makeReq(
          "/api/teaching-assignments",
          adminSession,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: GRADEBOOK_SCHOOL_YEAR,
              classId: cls.id,
              subject: "MATH",
              teacherId: mathTeacher,
              expectedRevision: 0,
            }),
          },
          true,
        ),
      );
      await teachingAssignmentsPut(
        makeReq(
          "/api/teaching-assignments",
          adminSession,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: GRADEBOOK_SCHOOL_YEAR,
              classId: cls.id,
              subject: "PHYSICS",
              teacherId: physTeacherId,
              expectedRevision: 0,
            }),
          },
          true,
        ),
      );
    }

    // Create draft in Term 1 BEFORE publishing -> student & teacher must see "unpublished", NEVER draft
    const t1Draft = (
      await (
        await timetablesGet(makeReq("/api/timetables?term=1", adminSession))
      ).json()
    ).data as TimetablePlanDto;

    const slots: PlanGradeSlot[] = [
      { gradeLevel: 10, day: 2, shift: "AM", period: 1 },
      { gradeLevel: 10, day: 2, shift: "AM", period: 2 },
      { gradeLevel: 11, day: 2, shift: "AM", period: 3 },
      { gradeLevel: 11, day: 2, shift: "AM", period: 4 },
      { gradeLevel: 12, day: 3, shift: "AM", period: 1 },
      { gradeLevel: 12, day: 3, shift: "AM", period: 2 },
    ];
    const quotas: PlanQuota[] = GRADE_LEVELS.flatMap((g) =>
      SUBJECT_CODES.map((s) => ({
        gradeLevel: g,
        subjectCode: s,
        weeklyPeriods: s === "MATH" || s === "PHYSICS" ? 1 : 0,
      })),
    );
    const lessons = [
      { classId: id10A1, day: 2, shift: "AM", period: 1, subjectCode: "MATH" },
      {
        classId: id10A1,
        day: 2,
        shift: "AM",
        period: 2,
        subjectCode: "PHYSICS",
      },
      {
        classId: id10A2,
        day: 2,
        shift: "AM",
        period: 1,
        subjectCode: "PHYSICS",
      },
      { classId: id10A2, day: 2, shift: "AM", period: 2, subjectCode: "MATH" },
      {
        classId: id11A1,
        day: 2,
        shift: "AM",
        period: 3,
        subjectCode: "PHYSICS",
      },
      { classId: id11A1, day: 2, shift: "AM", period: 4, subjectCode: "MATH" },
      { classId: id11A2, day: 2, shift: "AM", period: 3, subjectCode: "MATH" },
      {
        classId: id11A2,
        day: 2,
        shift: "AM",
        period: 4,
        subjectCode: "PHYSICS",
      },
      { classId: id12A1, day: 3, shift: "AM", period: 1, subjectCode: "MATH" },
      {
        classId: id12A1,
        day: 3,
        shift: "AM",
        period: 2,
        subjectCode: "PHYSICS",
      },
      {
        classId: id12A2,
        day: 3,
        shift: "AM",
        period: 1,
        subjectCode: "PHYSICS",
      },
      { classId: id12A2, day: 3, shift: "AM", period: 2, subjectCode: "MATH" },
    ];

    const saveDraftRes = await timetablesPut(
      makeReq(
        "/api/timetables",
        adminSession,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 1,
            expectedVersionId: t1Draft.versionId,
            expectedRevision: t1Draft.revision,
            activeDays: [2, 3],
            periods: DEFAULT_PERIOD_BELLS,
            gradeSlots: slots,
            quotas,
            lessons,
          }),
        },
        true,
      ),
    );
    assert.equal(saveDraftRes.status, 200);
    const savedDraft = (await saveDraftRes.json()).data as TimetablePlanDto;

    // While unpublished: student sees unpublished, pool student sees unassigned_class, unlinked sees unlinked, gvNone sees no_assignments
    const unpubRes = await meTimetableGet(
      makeReq("/api/me/timetable?term=1", stuSession),
    );
    assert.equal(unpubRes.headers.get("cache-control"), "private, no-store");
    const unpubView = (await unpubRes.json()).data as TimetableViewDto;
    assert.equal(unpubView.status, "unpublished");
    assert.equal(unpubView.entries.length, 0);

    const poolView = (
      await (
        await meTimetableGet(
          makeReq("/api/me/timetable?term=1", poolStuSession),
        )
      ).json()
    ).data as TimetableViewDto;
    assert.equal(poolView.status, "unassigned_class");

    const unlinkedView = (
      await (
        await meTimetableGet(
          makeReq("/api/me/timetable?term=1", unlinkedStuSession),
        )
      ).json()
    ).data as TimetableViewDto;
    assert.equal(unlinkedView.status, "unlinked");

    const noAsgView = (
      await (
        await meTimetableGet(
          makeReq("/api/me/timetable?term=1", unassignedTeacherSession),
        )
      ).json()
    ).data as TimetableViewDto;
    assert.equal(noAsgView.status, "no_assignments");

    // 2. Publish Term 1
    const pubRes = await timetablesPublishPost(
      makeReq(
        "/api/timetables/publish",
        adminSession,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 1,
            expectedVersionId: savedDraft.versionId,
            expectedRevision: savedDraft.revision,
          }),
        },
        true,
      ),
    );
    assert.equal(pubRes.status, 200);
    const pubPlan = (await pubRes.json()).data as TimetablePlanDto;

    // Student in 10A1 sees 10A1 schedule (Mon S1=MATH Cô An, S2=PHYSICS Thầy Lý), zero UUIDs
    const stu10A1Res = await meTimetableGet(
      makeReq("/api/me/timetable?term=1", stuSession),
    );
    const stu10A1Text = await stu10A1Res.text();
    const stu10A1View = JSON.parse(stu10A1Text).data as TimetableViewDto;
    assert.equal(stu10A1View.status, "published");
    assert.equal(stu10A1View.classCode, "10A1");
    assert.equal(stu10A1View.entries.length, 2);
    assert.equal(stu10A1View.entries[0]?.subjectCode, "MATH");
    assert.ok(stu10A1View.entries[0]?.teacherName?.includes("Cô An"));
    assertNoInternalUuids(stu10A1Text, stu10A1View, [
      stuId,
      id10A1,
      coAnId,
      pubPlan.publishedVersion!.id,
    ]);

    // Term 2 remains unpublished
    const stuTerm2View = (
      await (
        await meTimetableGet(makeReq("/api/me/timetable?term=2", stuSession))
      ).json()
    ).data as TimetableViewDto;
    assert.equal(stuTerm2View.status, "unpublished");

    // Multi-grade teacher Cô An sees 10A1 (Mon S1) AND 11A1 (Mon S2) in one week!
    const coAnRes = await meTimetableGet(
      makeReq("/api/me/timetable?term=1", mathTeacherSession),
    );
    const coAnText = await coAnRes.text();
    const coAnView = JSON.parse(coAnText).data as TimetableViewDto;
    assert.equal(coAnView.status, "published");
    assert.deepEqual(
      coAnView.entries.map((e) => e.classCode),
      ["10A1", "11A1"],
    );
    assertNoInternalUuids(coAnText, coAnView, [coAnId, id10A1, id11A1]);

    // 3. Transfer student 10A1 -> 10A2 -> immediately sees 10A2 schedule (S1=PHYSICS, S2=MATH Thầy Bình)
    const stuRevRes = await admin.query<{ revision: number }>(
      "SELECT revision FROM public.thpt_students WHERE id = $1",
      [stuId],
    );
    const transferRes = await enrollmentsPost(
      makeReq(
        `/api/classes/${id10A2}/enrollments`,
        adminSession,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            studentId: stuId,
            expectedStudentRevision: Number(stuRevRes.rows[0]!.revision),
          }),
        },
        true,
      ),
      { params: Promise.resolve({ id: id10A2 }) },
    );
    assert.equal(transferRes.status, 201);

    const stu10A2View = (
      await (
        await meTimetableGet(makeReq("/api/me/timetable?term=1", stuSession))
      ).json()
    ).data as TimetableViewDto;
    assert.equal(stu10A2View.classCode, "10A2");
    assert.equal(stu10A2View.entries[0]?.subjectCode, "PHYSICS");
    assert.equal(stu10A2View.entries[1]?.subjectCode, "MATH");
    assert.ok(stu10A2View.entries[1]?.teacherName?.includes("Thầy Bình"));

    // 4. Reassign 10A1 MATH from Cô An to Thầy Bình (conflict-free since Thầy Bình teaches 10A2 at S2, not S1)
    // Former teacher Cô An immediately loses 10A1 and only sees 11A1
    const asg10A1Math = pubPlan.assignments.find(
      (a) => a.classId === id10A1 && a.subjectCode === "MATH",
    )!;
    const reassignRes = await teachingAssignmentsPut(
      makeReq(
        "/api/teaching-assignments",
        adminSession,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            classId: id10A1,
            subject: "MATH",
            teacherId: thayBinhId,
            expectedRevision: asg10A1Math.revision,
          }),
        },
        true,
      ),
    );
    assert.equal(reassignRes.status, 200);

    const coAnAfter = (
      await (
        await meTimetableGet(
          makeReq("/api/me/timetable?term=1", mathTeacherSession),
        )
      ).json()
    ).data as TimetableViewDto;
    assert.deepEqual(
      coAnAfter.entries.map((e) => e.classCode),
      ["11A1"],
    );

    // 5. Archive Thầy Bình -> Thầy Bình gets 403 (schedule hidden), student in 10A2 sees "Chờ phân công lại" for MATH
    await admin.query(
      "UPDATE public.thpt_students SET status = 'archived' WHERE id = $1",
      [thayBinhId],
    );
    assert.equal(
      (
        await meTimetableGet(
          makeReq("/api/me/timetable?term=1", otherMathSession),
        )
      ).status,
      403,
    );
    const stuAfterArchive = (
      await (
        await meTimetableGet(makeReq("/api/me/timetable?term=1", stuSession))
      ).json()
    ).data as TimetableViewDto;
    const mathEntry = stuAfterArchive.entries.find(
      (e) => e.subjectCode === "MATH",
    )!;
    assert.equal(mathEntry.teacherName, "Chờ phân công lại");
    assert.equal(mathEntry.teacherPendingReassignment, true);
  } finally {
    await admin
      .query("DELETE FROM public.timetable_events WHERE school_year = $1", [
        GRADEBOOK_SCHOOL_YEAR,
      ])
      .catch(() => {});
    await admin
      .query("DELETE FROM public.timetable_versions WHERE school_year = $1", [
        GRADEBOOK_SCHOOL_YEAR,
      ])
      .catch(() => {});
    await admin
      .query(
        "DELETE FROM public.teaching_assignment_logs WHERE school_year = $1 AND (actor_user_id = ANY($2::uuid[]) OR new_teacher_id = ANY($3::uuid[]))",
        [GRADEBOOK_SCHOOL_YEAR, createdUserIds, createdStudentIds],
      )
      .catch(() => {});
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
    await cleanupRosterTestArtifacts(admin, {
      studentIds: createdStudentIds,
    }).catch(() => {});
    if (createdUserIds.length > 0) {
      await admin
        .query(
          "DELETE FROM public.student_management_audit_logs WHERE actor_user_id = ANY($1::uuid[])",
          [createdUserIds],
        )
        .catch(() => {});
      await admin
        .query(
          "DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])",
          [createdUserIds],
        )
        .catch(() => {});
      await admin
        .query(
          "DELETE FROM public.user_permissions WHERE user_id = ANY($1::uuid[])",
          [createdUserIds],
        )
        .catch(() => {});
      await admin
        .query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [
          createdUserIds,
        ])
        .catch(() => {});
    }
    process.env.DATABASE_URL = previousDatabaseUrl;
    await closePool();
    await runtime.end();
    await admin.end();
  }
});
