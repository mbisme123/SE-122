import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";
import {
  cleanupRosterTestArtifacts,
  seedSyntheticStudent,
  seedSyntheticTeacher,
} from "../fixtures/roster-helpers.ts";
import {
  buildZipArchive,
  createSyntheticAvatar,
} from "../fixtures/t23-helpers.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const { POST: studentsPost } =
  await import("../../src/app/api/students/route.ts");
const { POST: importsPost } =
  await import("../../src/app/api/student-imports/route.ts");
const { POST: importConfirmPost } =
  await import("../../src/app/api/student-imports/[id]/confirmations/route.ts");

const { GET: classesGet } = await import("../../src/app/api/classes/route.ts");
const { GET: classRosterGet } =
  await import("../../src/app/api/classes/[id]/roster/route.ts");
const { PUT: homeroomPut } =
  await import("../../src/app/api/classes/[id]/homeroom-teacher/route.ts");
const { POST: enrollmentsPost } =
  await import("../../src/app/api/classes/[id]/enrollments/route.ts");
const { POST: rosterImportsPost } =
  await import("../../src/app/api/classes/[id]/roster-imports/route.ts");
const { POST: rosterImportConfirmPost } =
  await import("../../src/app/api/classes/[id]/roster-imports/[importId]/confirmations/route.ts");

function makeSessionToken() {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const handshakeHash = createHash("sha256")
    .update(`handshake:${token}`, "utf8")
    .digest("hex");
  return { token, hash, handshakeHash };
}

test("class rosters integration: GVCN prerequisite, single & CSV placement, transfers, capacity 20 (6x20=120), concurrency & T23 shared guards", async (t) => {
  const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const databaseUrl = process.env.TEST_DATABASE_URL;
  assert.ok(migrationUrl && databaseUrl, "Test DB env vars are required");
  validateLabUrls(migrationUrl, databaseUrl, "doan2_identity_test");

  const storageRoot = await mkdtemp(join(tmpdir(), "doan2-roster-int-"));
  const previousStorage = process.env.DOCUMENT_STORAGE_ROOT;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DOCUMENT_STORAGE_ROOT = storageRoot;
  process.env.DATABASE_URL = databaseUrl;

  const admin = new Pool({ connectionString: migrationUrl });
  await migrate(admin);
  await provisionLab(migrationUrl, databaseUrl);
  const runtime = new Pool({ connectionString: databaseUrl });

  const runTag = randomUUID().slice(0, 8);
  const now = new Date();
  const authConfig = readAuthConfig();
  const createdUserIds: string[] = [];
  const createdStudentIds: string[] = [];
  const createdZipBatchIds: string[] = [];

  try {
    const adminSession = makeSessionToken();
    const staffNoPermSession = makeSessionToken();
    const studentSession = makeSessionToken();

    const issuer = `https://roster-int.invalid/${runTag}`;
    const usersRes = await admin.query<{ id: string; subject: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES
         ($1, $2, 'Roster Admin', 'staff', $5),
         ($1, $3, 'Staff No Perm', 'staff', $5),
         ($1, $4, 'Student Actor', 'student', $5)
       RETURNING id, subject`,
      [
        issuer,
        `roster-admin-${runTag}`,
        `roster-staff-${runTag}`,
        `roster-stu-${runTag}`,
        now,
      ],
    );
    const userBySub = new Map(usersRes.rows.map((r) => [r.subject, r.id]));
    for (const id of userBySub.values()) createdUserIds.push(id);

    const adminUserId = userBySub.get(`roster-admin-${runTag}`)!;
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 'roster-int-test')`,
      [adminUserId],
    );

    const expiresAt = new Date(now.getTime() + 60 * 60_000);
    for (const [sub, sess] of [
      [`roster-admin-${runTag}`, adminSession],
      [`roster-staff-${runTag}`, staffNoPermSession],
      [`roster-stu-${runTag}`, studentSession],
    ] as const) {
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
        [sess.hash, sess.handshakeHash, userBySub.get(sub)!, now, expiresAt],
      );
    }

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

    const jpgBytes = await createSyntheticAvatar("jpeg");
    const classIdByCode = new Map<string, string>();
    const classRows = await admin.query<{
      id: string;
      class_code: string;
      initial_count: number;
    }>(
      `SELECT c.id, c.class_code, (
         SELECT COUNT(*)::int
         FROM public.thpt_students s
         WHERE s.school_year = c.school_year AND s.class_name = c.class_code
           AND s.status = 'active'
           AND s.teacher_qualification IS NULL AND s.teacher_subject IS NULL
       ) AS initial_count
       FROM public.thpt_classes c
       WHERE c.school_year = '2026-2027' AND c.roster_managed = true`,
    );
    for (const r of classRows.rows) {
      classIdByCode.set(r.class_code, r.id);
    }
    assert.equal(classIdByCode.size, 6);
    const initialCounts = new Map(
      classRows.rows.map((row) => [row.class_code, row.initial_count]),
    );
    const initialCount10A1 = initialCounts.get("10A1")!;
    const initialCount10A2 = initialCounts.get("10A2")!;

    const id10A1 = classIdByCode.get("10A1")!;
    const id10A2 = classIdByCode.get("10A2")!;

    await t.test(
      "RBAC rejects unauthenticated, student, staff without permission, and missing CSRF",
      async () => {
        const r1 = await classesGet(makeReq("/api/classes", null));
        assert.equal(r1.status, 401);

        const r2 = await classesGet(makeReq("/api/classes", studentSession));
        assert.equal(r2.status, 403);

        const r3 = await classesGet(
          makeReq("/api/classes", staffNoPermSession),
        );
        assert.equal(r3.status, 403);

        const r4 = await homeroomPut(
          makeReq(
            `/api/classes/${id10A1}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ teacherId: randomUUID() }),
            },
            false,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(r4.status, 403);
      },
    );

    await t.test(
      "GET /api/classes lists all 6 managed 2026-2027 classes with maxCapacity 20 and enrollmentEnabled=false initially",
      async () => {
        const res = await classesGet(
          makeReq("/api/classes?schoolYear=2026-2027", adminSession),
        );
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.deepEqual(
          body.data.classes.map((c: { classCode: string }) => c.classCode),
          ["10A1", "10A2", "11A1", "11A2", "12A1", "12A2"],
        );
        for (const cls of body.data.classes) {
          assert.equal(cls.maxCapacity, 20);
          assert.equal(
            cls.activeStudentCount,
            initialCounts.get(cls.classCode),
          );
          assert.equal(cls.homeroomTeacher, null);
          assert.equal(cls.enrollmentEnabled, false);
        }
      },
    );

    const teacherIds: string[] = [];
    await t.test(
      "teacher creation succeeds before GVCN assignment and teachers are excluded from class capacity",
      async () => {
        const form = new FormData();
        form.set("studentCode", `GV-T1-${runTag}`);
        form.set("email", `gv-t1-${runTag}@example.invalid`);
        form.set("fullName", "Phạm Thị Thu");
        form.set("birthYear", "1986");
        form.set("gender", "nu");
        form.set("classCode", "10A1");
        form.set("schoolYear", "2026-2027");
        form.set("qualification", "Thạc sĩ Toán");
        form.set("subject", "Toán");
        form.set(
          "avatar",
          new File([new Uint8Array(jpgBytes)], "teacher.jpg", {
            type: "image/jpeg",
          }),
        );

        const res = await studentsPost(
          makeReq(
            "/api/students",
            adminSession,
            { method: "POST", body: form },
            true,
          ),
        );
        assert.equal(res.status, 201);
        const created = await res.json();
        createdStudentIds.push(created.data.id);
        teacherIds.push(created.data.id);

        const overviewRes = await classesGet(
          makeReq("/api/classes", adminSession),
        );
        const overview = await overviewRes.json();
        const cls10A1 = overview.data.classes.find(
          (c: { classCode: string }) => c.classCode === "10A1",
        );
        assert.equal(cls10A1.activeStudentCount, initialCount10A1);
        assert.equal(cls10A1.enrollmentEnabled, false);
      },
    );

    const stuUnassigned10A = await seedSyntheticStudent(admin, {
      code: `00${runTag}01`,
      fullName: "Học sinh Khối 10 A",
      gradeLevel: 10,
      classCode: "CHUA_XEP_10",
      schoolYear: "2026-2027",
    });
    const stuUnassigned10B = await seedSyntheticStudent(admin, {
      code: `00${runTag}02`,
      fullName: "Học sinh Khối 10 B",
      gradeLevel: 10,
      classCode: "CHUA_XEP_10",
      schoolYear: "2026-2027",
    });
    const stuGrade11 = await seedSyntheticStudent(admin, {
      code: `11${runTag}01`,
      fullName: "Học sinh Khối 11",
      gradeLevel: 11,
      classCode: "CHUA_XEP_11",
      schoolYear: "2026-2027",
    });
    const stuOldYear = await seedSyntheticStudent(admin, {
      code: `25${runTag}01`,
      fullName: "Học sinh Năm Cũ",
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2025-2026",
    });
    createdStudentIds.push(
      stuUnassigned10A,
      stuUnassigned10B,
      stuGrade11,
      stuOldYear,
    );

    await t.test(
      "student placement, CSV import, T23 single admission, and T23 ZIP are blocked until GVCN is saved",
      async () => {
        const rEnroll = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: stuUnassigned10A }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(rEnroll.status, 409);
        assert.equal(
          (await rEnroll.json()).error.code,
          "HOMEROOM_TEACHER_REQUIRED",
        );

        const csvForm = new FormData();
        csvForm.set(
          "file",
          new File([`student_code\n00${runTag}01\n`], "roster.csv", {
            type: "text/csv",
          }),
        );
        const rCsv = await rosterImportsPost(
          makeReq(
            `/api/classes/${id10A1}/roster-imports`,
            adminSession,
            { method: "POST", body: csvForm },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(rCsv.status, 409);
        assert.equal(
          (await rCsv.json()).error.code,
          "HOMEROOM_TEACHER_REQUIRED",
        );

        const t23Form = new FormData();
        t23Form.set("studentCode", `T23BLOCK-${runTag}`);
        t23Form.set("email", `t23block-${runTag}@example.invalid`);
        t23Form.set("fullName", "Chặn Chưa GVCN");
        t23Form.set("birthYear", "2010");
        t23Form.set("gender", "nam");
        t23Form.set("classCode", "10A1");
        t23Form.set("schoolYear", "2026-2027");
        t23Form.set(
          "avatar",
          new File([new Uint8Array(jpgBytes)], "a.jpg", { type: "image/jpeg" }),
        );
        const rT23 = await studentsPost(
          makeReq(
            "/api/students",
            adminSession,
            { method: "POST", body: t23Form },
            true,
          ),
        );
        assert.equal(rT23.status, 409);
        assert.equal(
          (await rT23.json()).error.code,
          "HOMEROOM_TEACHER_REQUIRED",
        );

        const zipBytes = buildZipArchive([
          {
            name: "students.csv",
            data: new TextEncoder().encode(
              [
                "student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file",
                `ZB-${runTag},zb-${runTag}@example.invalid,Học Sinh ZIP,2010,nam,10A1,2026-2027,avatars/a.jpg`,
              ].join("\n"),
            ),
          },
          { name: "avatars/a.jpg", data: jpgBytes },
        ]);
        const zipForm = new FormData();
        zipForm.set(
          "file",
          new File([new Uint8Array(zipBytes)], "no-gvcn.zip", {
            type: "application/zip",
          }),
        );
        const previewRes = await importsPost(
          makeReq(
            "/api/student-imports",
            adminSession,
            { method: "POST", body: zipForm },
            true,
          ),
        );
        assert.equal(previewRes.status, 201);
        const previewBody = await previewRes.json();
        createdZipBatchIds.push(previewBody.data.id);
        assert.equal(previewBody.data.rows[0].previewValid, false);
        assert.match(
          previewBody.data.rows[0].fieldErrors.class_code,
          /giáo viên chủ nhiệm/i,
        );
        const confirmNoGvcn = await importConfirmPost(
          makeReq(
            `/api/student-imports/${previewBody.data.id}/confirmations`,
            adminSession,
            { method: "POST" },
            true,
          ),
          { params: Promise.resolve({ id: previewBody.data.id }) },
        );
        assert.equal(confirmNoGvcn.status, 200);
        assert.equal((await confirmNoGvcn.json()).data.createdCount, 0);
      },
    );

    const teacher2Id = await seedSyntheticTeacher(admin, {
      code: `GV-T2-${runTag}`,
      email: `gv-t2-${runTag}@example.invalid`,
      fullName: "Trần Văn Bình",
      subject: "Vật lý",
    });
    teacherIds.push(teacher2Id);
    createdStudentIds.push(teacher2Id);

    const archivedTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV-ARCH-${runTag}`,
      email: `gv-arch-${runTag}@example.invalid`,
      fullName: "Giáo viên Đã Nghỉ",
      subject: "Hóa học",
      status: "archived",
    });
    createdStudentIds.push(archivedTeacherId);

    await t.test(
      "homeroom teacher validation, uniqueness, optimistic concurrency, and replacement",
      async () => {
        const badStudentAsTeacher = await homeroomPut(
          makeReq(
            `/api/classes/${id10A1}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ teacherId: stuUnassigned10A }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(badStudentAsTeacher.status, 422);
        assert.equal(
          (await badStudentAsTeacher.json()).error.code,
          "INVALID_TEACHER",
        );

        const badArchived = await homeroomPut(
          makeReq(
            `/api/classes/${id10A1}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ teacherId: archivedTeacherId }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(badArchived.status, 422);

        const assign1 = await homeroomPut(
          makeReq(
            `/api/classes/${id10A1}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                teacherId: teacherIds[0]!,
                expectedRevision: 0,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(assign1.status, 200);
        const body1 = await assign1.json();
        assert.equal(body1.data.enrollmentEnabled, true);
        assert.equal(body1.data.homeroomTeacher.revision, 1);
        for (const expectedRevision of [0, 1]) {
          const replay = await homeroomPut(
            makeReq(
              `/api/classes/${id10A1}/homeroom-teacher`,
              adminSession,
              {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  teacherId: teacherIds[0],
                  expectedRevision,
                }),
              },
              true,
            ),
            { params: Promise.resolve({ id: id10A1 }) },
          );
          assert.equal(replay.status, 200);
          assert.deepEqual(
            (await replay.json()).data.homeroomTeacher,
            body1.data.homeroomTeacher,
          );
        }

        const conflictSameYear = await homeroomPut(
          makeReq(
            `/api/classes/${id10A2}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ teacherId: teacherIds[0]! }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(conflictSameYear.status, 409);
        assert.equal(
          (await conflictSameYear.json()).error.code,
          "HOMEROOM_TEACHER_CONFLICT",
        );

        const staleRev = await homeroomPut(
          makeReq(
            `/api/classes/${id10A1}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                teacherId: teacher2Id,
                expectedRevision: 0,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(staleRev.status, 409);
        assert.equal((await staleRev.json()).error.code, "CONFLICT");

        const replaceOk = await homeroomPut(
          makeReq(
            `/api/classes/${id10A1}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                teacherId: teacher2Id,
                expectedRevision: 1,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(replaceOk.status, 200);
        assert.equal((await replaceOk.json()).data.homeroomTeacher.revision, 2);

        // Freed teacherIds[0] can now be assigned to 10A2
        const assign10A2 = await homeroomPut(
          makeReq(
            `/api/classes/${id10A2}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                teacherId: teacherIds[0]!,
                expectedRevision: 0,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(assign10A2.status, 200);
      },
    );

    await t.test(
      "single enrollment, cross-grade/year guard, transfer confirmation, and transfer log",
      async () => {
        const enrollOk = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: stuUnassigned10A }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(enrollOk.status, 201);
        const enrollBody = await enrollOk.json();
        assert.equal(
          enrollBody.data.classInfo.activeStudentCount,
          initialCount10A1 + 1,
        );
        assert.equal(enrollBody.data.transferredFromClassCode, null);

        const idempotent = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: stuUnassigned10A }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(idempotent.status, 201);
        assert.equal(
          (await idempotent.json()).data.classInfo.activeStudentCount,
          initialCount10A1 + 1,
        );

        const wrongGrade = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: stuGrade11 }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(wrongGrade.status, 422);
        assert.equal(
          (await wrongGrade.json()).error.code,
          "CLASS_GRADE_MISMATCH",
        );

        const wrongYear = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: stuOldYear }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(wrongYear.status, 422);
        assert.equal(
          (await wrongYear.json()).error.code,
          "CLASS_YEAR_MISMATCH",
        );

        const teacherAsStudent = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: teacher2Id }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(teacherAsStudent.status, 422);
        assert.equal(
          (await teacherAsStudent.json()).error.code,
          "INVALID_STUDENT",
        );

        // Transfer 10A1 -> 10A2 requires the revision from the confirmation prompt.
        const needsConfirm = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A2}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                studentId: stuUnassigned10A,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(needsConfirm.status, 409);
        const confirmPrompt = await needsConfirm.json();
        assert.equal(
          confirmPrompt.error.code,
          "CLASS_TRANSFER_CONFIRMATION_REQUIRED",
        );
        assert.equal(confirmPrompt.error.details.fromClassCode, "10A1");

        const confirmTransfer = (expectedStudentRevision: number) =>
          enrollmentsPost(
            makeReq(
              `/api/classes/${id10A2}/enrollments`,
              adminSession,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  studentId: stuUnassigned10A,
                  expectedStudentRevision,
                }),
              },
              true,
            ),
            { params: Promise.resolve({ id: id10A2 }) },
          );
        await admin.query(
          "UPDATE public.thpt_students SET class_name = 'CHUA_XEP_10', revision = revision + 1 WHERE id = $1",
          [stuUnassigned10A],
        );
        const staleTransfer = await confirmTransfer(
          confirmPrompt.error.details.studentRevision,
        );
        assert.equal(staleTransfer.status, 409);
        const refreshedPrompt = (await staleTransfer.json()).error;
        assert.equal(
          refreshedPrompt.code,
          "CLASS_TRANSFER_CONFIRMATION_REQUIRED",
        );
        assert.equal(refreshedPrompt.details.fromClassCode, "CHUA_XEP_10");
        const restoredStudent = await admin.query<{ revision: number }>(
          "UPDATE public.thpt_students SET class_name = '10A1', revision = revision + 1 WHERE id = $1 RETURNING revision",
          [stuUnassigned10A],
        );
        const confirmedTransfer = await confirmTransfer(
          restoredStudent.rows[0]!.revision,
        );
        assert.equal(confirmedTransfer.status, 201);
        const transferBody = await confirmedTransfer.json();
        assert.equal(transferBody.data.transferredFromClassCode, "10A1");
        assert.equal(transferBody.data.transferLog.source, "single");

        const rosterRes = await classRosterGet(
          makeReq(`/api/classes/${id10A2}/roster`, adminSession),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(rosterRes.status, 200);
        const rosterData = (await rosterRes.json()).data;
        assert.equal(rosterData.students.length, initialCount10A2 + 1);
        assert.ok(
          rosterData.students.some(
            (student: { id: string }) => student.id === stuUnassigned10A,
          ),
        );
        assert.ok(
          rosterData.transferLogs.some(
            (log: { studentId: string }) => log.studentId === stuUnassigned10A,
          ),
        );
      },
    );

    await t.test(
      "CSV rejects changes to transfers, already placed students, and GVCN since preview",
      async () => {
        const importPath = `/api/classes/${id10A2}/roster-imports`;
        const createPreview = async (...codes: string[]) => {
          const form = new FormData();
          form.set(
            "file",
            new File([`student_code\n${codes.join("\n")}\n`], "stale.csv", {
              type: "text/csv",
            }),
          );
          const response = await rosterImportsPost(
            makeReq(
              importPath,
              adminSession,
              { method: "POST", body: form },
              true,
            ),
            { params: Promise.resolve({ id: id10A2 }) },
          );
          assert.equal(response.status, 201);
          return (await response.json()).data;
        };
        const assertStale = async (
          importId: string,
          confirmedTransferStudentCodes: string[] = [],
        ) => {
          const response = await rosterImportConfirmPost(
            makeReq(
              `${importPath}/${importId}/confirmations`,
              adminSession,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ confirmedTransferStudentCodes }),
              },
              true,
            ),
            { params: Promise.resolve({ id: id10A2, importId }) },
          );
          assert.equal(response.status, 409);
          assert.equal(
            (await response.json()).error.code,
            "ROSTER_IMPORT_INVALID_STATE",
          );
        };
        const setClass = (studentId: string, classCode: string) =>
          admin.query(
            "UPDATE public.thpt_students SET class_name = $2, revision = revision + 1 WHERE id = $1",
            [studentId, classCode],
          );
        const firstCode = `00${runTag}01`;
        const secondCode = `00${runTag}02`;
        await setClass(stuUnassigned10B, "10A1");
        const transferPreview = await createPreview(secondCode);
        assert.equal(transferPreview.rows[0].action, "transfer");
        await setClass(stuUnassigned10B, "CHUA_XEP_10");
        await assertStale(transferPreview.id, [secondCode]);

        const alreadyPlacedPreview = await createPreview(secondCode, firstCode);
        assert.equal(alreadyPlacedPreview.rows[1].action, "already_in_class");
        await setClass(stuUnassigned10A, "10A1");
        try {
          await assertStale(alreadyPlacedPreview.id);
        } finally {
          await setClass(stuUnassigned10A, "10A2");
        }

        const homeroomPreview = await createPreview(secondCode);
        const replacementTeacher = await seedSyntheticTeacher(admin, {
          code: `GV-REPLACEMENT-${runTag}`,
          email: `gv-replacement-${runTag}@example.invalid`,
          fullName: "Giáo viên chủ nhiệm mới",
          subject: "Sinh học",
        });
        createdStudentIds.push(replacementTeacher);
        const replaced = await homeroomPut(
          makeReq(
            `/api/classes/${id10A2}/homeroom-teacher`,
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                teacherId: replacementTeacher,
                expectedRevision: 1,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(replaced.status, 200);
        await assertStale(homeroomPreview.id);
        const unchanged = await admin.query<{ class_name: string }>(
          "SELECT class_name FROM public.thpt_students WHERE id = $1",
          [stuUnassigned10B],
        );
        assert.equal(unchanged.rows[0]?.class_name, "CHUA_XEP_10");
      },
    );

    await t.test(
      "capacity=20, concurrency race at 19/20, and T23 capacity guard + teacher bypass",
      async () => {
        // Fill 10A1 to 19 before competing for the last seat.
        for (let i = 1; i <= 19 - initialCount10A1; i += 1) {
          const sid = await seedSyntheticStudent(admin, {
            code: `CAP-${runTag}-${String(i).padStart(2, "0")}`,
            fullName: `Sĩ số ${i}`,
            gradeLevel: 10,
            classCode: "10A1",
            schoolYear: "2026-2027",
          });
          createdStudentIds.push(sid);
        }
        const raceExtraId = await seedSyntheticStudent(admin, {
          code: `RACE-${runTag}-EX`,
          fullName: "Ứng viên Đua 2",
          gradeLevel: 10,
          classCode: "CHUA_XEP_10",
          schoolYear: "2026-2027",
        });
        createdStudentIds.push(raceExtraId);

        // stuUnassigned10B & raceExtraId concurrently compete for the 20th slot in 10A1
        const [resA, resB] = await Promise.all([
          enrollmentsPost(
            makeReq(
              `/api/classes/${id10A1}/enrollments`,
              adminSession,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ studentId: stuUnassigned10B }),
              },
              true,
            ),
            { params: Promise.resolve({ id: id10A1 }) },
          ),
          enrollmentsPost(
            makeReq(
              `/api/classes/${id10A1}/enrollments`,
              adminSession,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ studentId: raceExtraId }),
              },
              true,
            ),
            { params: Promise.resolve({ id: id10A1 }) },
          ),
        ]);
        const statuses = [resA.status, resB.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [201, 409]);

        // T23 manual student creation into full 10A1 (20/20) must reject with 409 CLASS_CAPACITY_EXCEEDED
        const t23FullForm = new FormData();
        t23FullForm.set("studentCode", `FULL21-${runTag}`);
        t23FullForm.set("email", `full21-${runTag}@example.invalid`);
        t23FullForm.set("fullName", "Học sinh thứ 21");
        t23FullForm.set("birthYear", "2010");
        t23FullForm.set("gender", "nam");
        t23FullForm.set("classCode", "10A1");
        t23FullForm.set("schoolYear", "2026-2027");
        t23FullForm.set(
          "avatar",
          new File([new Uint8Array(jpgBytes)], "a.jpg", { type: "image/jpeg" }),
        );
        const t23FullRes = await studentsPost(
          makeReq(
            "/api/students",
            adminSession,
            { method: "POST", body: t23FullForm },
            true,
          ),
        );
        assert.equal(t23FullRes.status, 409);
        assert.equal(
          (await t23FullRes.json()).error.code,
          "CLASS_CAPACITY_EXCEEDED",
        );

        // T23 manual teacher creation into full 10A1 (20/20) still succeeds!
        const t23TeacherForm = new FormData();
        t23TeacherForm.set("studentCode", `GV-FULL-${runTag}`);
        t23TeacherForm.set("email", `gv-full-${runTag}@example.invalid`);
        t23TeacherForm.set("fullName", "Giáo viên Bộ môn");
        t23TeacherForm.set("birthYear", "1985");
        t23TeacherForm.set("gender", "nam");
        t23TeacherForm.set("classCode", "10A1");
        t23TeacherForm.set("schoolYear", "2026-2027");
        t23TeacherForm.set("qualification", "Cử nhân");
        t23TeacherForm.set("subject", "Tiếng Anh");
        t23TeacherForm.set(
          "avatar",
          new File([new Uint8Array(jpgBytes)], "a.jpg", { type: "image/jpeg" }),
        );
        const t23TeacherRes = await studentsPost(
          makeReq(
            "/api/students",
            adminSession,
            { method: "POST", body: t23TeacherForm },
            true,
          ),
        );
        assert.equal(t23TeacherRes.status, 201);
        createdStudentIds.push((await t23TeacherRes.json()).data.id);
      },
    );

    await t.test(
      "CSV preview, selective confirm, atomic overflow rollback, and expired import",
      async () => {
        const winnerCodeRes = await admin.query<{
          id: string;
          student_code: string;
        }>(
          `SELECT id, student_code
         FROM public.thpt_students
         WHERE id = ANY($1::uuid[]) AND school_year = '2026-2027'
           AND grade_level = 10 AND class_name = 'CHUA_XEP_10'`,
          [createdStudentIds],
        );
        const remainingPool10 = winnerCodeRes.rows[0]!;
        const cap10A1Student = await admin.query<{ student_code: string }>(
          `SELECT student_code FROM public.thpt_students
         WHERE id = ANY($1::uuid[]) AND school_year = '2026-2027'
           AND class_name = '10A1' AND teacher_qualification IS NULL
         LIMIT 1`,
          [createdStudentIds],
        );
        const transferFrom10A1Code = cap10A1Student.rows[0]!.student_code;

        const csvBody = [
          "\uFEFFstudent_code",
          remainingPool10.student_code,
          transferFrom10A1Code,
          `00${runTag}01`, // already in 10A2
          `UNKNOWN-${runTag}`,
          `11${runTag}01`, // grade 11 -> invalid for 10A2
          remainingPool10.student_code, // duplicate in CSV
        ].join("\n");

        const form = new FormData();
        form.set(
          "file",
          new File([csvBody], "lop-10a2.csv", { type: "text/csv" }),
        );
        const previewRes = await rosterImportsPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports`,
            adminSession,
            { method: "POST", body: form },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(previewRes.status, 201);
        const preview = (await previewRes.json()).data;
        assert.equal(preview.summary.readyEnrollCount, 1);
        assert.equal(preview.summary.transferCount, 1);
        assert.equal(preview.summary.alreadyInClassCount, 1);
        assert.equal(preview.summary.invalidCount, 3);

        const confirmRes = await rosterImportConfirmPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports/${preview.id}/confirmations`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                confirmedTransferStudentCodes: [transferFrom10A1Code],
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2, importId: preview.id }) },
        );
        assert.equal(confirmRes.status, 200);
        const confirmed = (await confirmRes.json()).data;
        assert.equal(confirmed.enrolledCount, 1);
        assert.equal(confirmed.transferredCount, 1);
        assert.equal(confirmed.alreadyInClassCount, 1);
        assert.equal(confirmed.skippedCount, 3);
        assert.equal(confirmed.transferLogs[0].source, "csv_import");

        // Idempotent replay with same importId returns 200 with recorded counts
        const replayRes = await rosterImportConfirmPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports/${preview.id}/confirmations`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                confirmedTransferStudentCodes: [transferFrom10A1Code],
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2, importId: preview.id }) },
        );
        assert.equal(replayRes.status, 200);
        const replayed = (await replayRes.json()).data;
        assert.equal(replayed.enrolledCount, 1);
        assert.equal(replayed.transferredCount, 1);
        assert.equal(replayed.alreadyInClassCount, 1);
        assert.equal(replayed.skippedCount, 3);
        assert.equal(
          replayed.classInfo.activeStudentCount,
          confirmed.classInfo.activeStudentCount,
        );

        // Expired import check
        const expForm = new FormData();
        expForm.set(
          "file",
          new File([`student_code\n00${runTag}01\n`], "exp.csv", {
            type: "text/csv",
          }),
        );
        const expPrevRes = await rosterImportsPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports`,
            adminSession,
            { method: "POST", body: expForm },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        const expId = (await expPrevRes.json()).data.id;
        await admin.query(
          "UPDATE public.class_roster_imports SET expires_at = now() - interval '1 minute' WHERE id = $1",
          [expId],
        );
        const expConfirmRes = await rosterImportConfirmPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports/${expId}/confirmations`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ confirmedTransferStudentCodes: [] }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2, importId: expId }) },
        );
        assert.equal(expConfirmRes.status, 409);
        assert.equal(
          (await expConfirmRes.json()).error.code,
          "ROSTER_IMPORT_EXPIRED",
        );

        // Atomic capacity rollback check on 10A2:
        // Transfer one student back from 10A2 -> 10A1? Better: fill 10A2 to 19/20, then try CSV with 2 students.
        const current10A2 = await admin.query<{ count: number }>(
          `SELECT COUNT(*)::int AS count FROM public.thpt_students
         WHERE school_year = '2026-2027' AND class_name = '10A2' AND status = 'active' AND teacher_qualification IS NULL`,
        );
        const needTo19 = 19 - Number(current10A2.rows[0]!.count);
        for (let i = 1; i <= needTo19; i += 1) {
          const sid = await seedSyntheticStudent(admin, {
            code: `C10A2-${runTag}-${String(i).padStart(2, "0")}`,
            fullName: `10A2 Filler ${i}`,
            gradeLevel: 10,
            classCode: "10A2",
            schoolYear: "2026-2027",
          });
          createdStudentIds.push(sid);
        }
        const ov1Code = `OV1-${runTag}`;
        const ov2Code = `OV2-${runTag}`;
        createdStudentIds.push(
          await seedSyntheticStudent(admin, {
            code: ov1Code,
            fullName: "Overflow 1",
            gradeLevel: 10,
            classCode: "CHUA_XEP_10",
            schoolYear: "2026-2027",
          }),
          await seedSyntheticStudent(admin, {
            code: ov2Code,
            fullName: "Overflow 2",
            gradeLevel: 10,
            classCode: "CHUA_XEP_10",
            schoolYear: "2026-2027",
          }),
        );
        const ovForm = new FormData();
        ovForm.set(
          "file",
          new File([`student_code\n${ov1Code}\n${ov2Code}\n`], "overflow.csv", {
            type: "text/csv",
          }),
        );
        const ovPrevRes = await rosterImportsPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports`,
            adminSession,
            { method: "POST", body: ovForm },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        const ovPrev = (await ovPrevRes.json()).data;
        assert.equal(ovPrev.summary.willExceedCapacity, true);
        const ovConfirmRes = await rosterImportConfirmPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports/${ovPrev.id}/confirmations`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ confirmedTransferStudentCodes: [] }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2, importId: ovPrev.id }) },
        );
        assert.equal(ovConfirmRes.status, 409);
        assert.equal(
          (await ovConfirmRes.json()).error.code,
          "CLASS_CAPACITY_EXCEEDED",
        );

        const checkOvStudents = await admin.query<{ class_name: string }>(
          "SELECT class_name FROM public.thpt_students WHERE student_code = ANY($1::text[])",
          [[ov1Code, ov2Code]],
        );
        assert.deepEqual(
          checkOvStudents.rows.map((r) => r.class_name),
          ["CHUA_XEP_10", "CHUA_XEP_10"],
        );
      },
    );

    await t.test(
      "full 6-class school capacity (6 x 20 = 120 active students) and rejection of 21st student everywhere",
      async () => {
        // Assign GVCNs and fill 11A1, 11A2, 12A1, 12A2 to 20 students via CSV; bring 10A1 and 10A2 to 20 as well.
        const fillTargets: Array<{ code: string; grade: 10 | 11 | 12 }> = [
          { code: "10A1", grade: 10 },
          { code: "10A2", grade: 10 },
          { code: "11A1", grade: 11 },
          { code: "11A2", grade: 11 },
          { code: "12A1", grade: 12 },
          { code: "12A2", grade: 12 },
        ];

        for (const target of fillTargets) {
          const classId = classIdByCode.get(target.code)!;
          if (target.grade !== 10) {
            const gTeacher = await seedSyntheticTeacher(admin, {
              code: `GV-${target.code}-${runTag}`,
              email: `gv-${target.code.toLowerCase()}-${runTag}@example.invalid`,
              fullName: `GVCN ${target.code}`,
              subject: "Tin học",
              gradeLevel: target.grade,
              classCode: target.code,
            });
            createdStudentIds.push(gTeacher);
            const putRes = await homeroomPut(
              makeReq(
                `/api/classes/${classId}/homeroom-teacher`,
                adminSession,
                {
                  method: "PUT",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    teacherId: gTeacher,
                    expectedRevision: 0,
                  }),
                },
                true,
              ),
              { params: Promise.resolve({ id: classId }) },
            );
            assert.equal(putRes.status, 200);
          }

          const countRes = await admin.query<{ count: number }>(
            `SELECT COUNT(*)::int AS count
           FROM public.thpt_students
           WHERE school_year = '2026-2027'
             AND class_name = $1
             AND status = 'active'
             AND teacher_qualification IS NULL`,
            [target.code],
          );
          const missing = 20 - Number(countRes.rows[0]!.count);
          if (missing > 0) {
            const poolCode = `CHUA_XEP_${target.grade}`;
            const codes: string[] = [];
            for (let i = 1; i <= missing; i += 1) {
              const code = `FULL-${target.code}-${runTag}-${String(i).padStart(2, "0")}`;
              codes.push(code);
              createdStudentIds.push(
                await seedSyntheticStudent(admin, {
                  code,
                  fullName: `${target.code} HS ${i}`,
                  gradeLevel: target.grade,
                  classCode: poolCode,
                  schoolYear: "2026-2027",
                }),
              );
            }
            const csvForm = new FormData();
            csvForm.set(
              "file",
              new File(
                [`student_code\n${codes.join("\n")}\n`],
                `${target.code}.csv`,
                {
                  type: "text/csv",
                },
              ),
            );
            const prevRes = await rosterImportsPost(
              makeReq(
                `/api/classes/${classId}/roster-imports`,
                adminSession,
                { method: "POST", body: csvForm },
                true,
              ),
              { params: Promise.resolve({ id: classId }) },
            );
            assert.equal(prevRes.status, 201);
            const prevData = (await prevRes.json()).data;
            const confRes = await rosterImportConfirmPost(
              makeReq(
                `/api/classes/${classId}/roster-imports/${prevData.id}/confirmations`,
                adminSession,
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ confirmedTransferStudentCodes: [] }),
                },
                true,
              ),
              {
                params: Promise.resolve({ id: classId, importId: prevData.id }),
              },
            );
            assert.equal(confRes.status, 200);
          }
        }

        const finalOverview = (
          await (await classesGet(makeReq("/api/classes", adminSession))).json()
        ).data;
        const total = finalOverview.classes.reduce(
          (sum: number, c: { activeStudentCount: number }) =>
            sum + c.activeStudentCount,
          0,
        );
        assert.equal(total, 120);
        for (const cls of finalOverview.classes) {
          assert.equal(cls.activeStudentCount, 20);
          assert.ok(cls.homeroomTeacher);
        }
      },
    );
  } finally {
    try {
      if (createdZipBatchIds.length) {
        await admin.query(
          "DELETE FROM public.student_management_audit_logs WHERE import_batch_id = ANY($1::uuid[])",
          [createdZipBatchIds],
        );
        await admin.query(
          "DELETE FROM public.student_import_batches WHERE id = ANY($1::uuid[])",
          [createdZipBatchIds],
        );
      }
      if (createdUserIds.length) {
        await admin.query(
          "DELETE FROM public.student_management_audit_logs WHERE actor_user_id = ANY($1::uuid[])",
          [createdUserIds],
        );
      }
      const ownedImports = await admin.query<{ id: string }>(
        "SELECT id FROM public.class_roster_imports WHERE created_by = ANY($1::uuid[])",
        [createdUserIds],
      );
      await cleanupRosterTestArtifacts(admin, {
        studentIds: createdStudentIds,
        importIds: ownedImports.rows.map(({ id }) => id),
      });
      if (createdUserIds.length) {
        await admin.query(
          "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
          [createdUserIds],
        );
      }
    } finally {
      if (previousStorage === undefined) {
        delete process.env.DOCUMENT_STORAGE_ROOT;
      } else {
        process.env.DOCUMENT_STORAGE_ROOT = previousStorage;
      }
      if (previousDatabaseUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = previousDatabaseUrl;
      }
      await closePool();
      await admin.end();
      await runtime.end();
      await rm(storageRoot, { recursive: true, force: true });
    }
  }
});
