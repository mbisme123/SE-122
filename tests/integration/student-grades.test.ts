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
  SUBJECT_LABELS,
  type GradeImportPreviewDto,
  type StudentTranscriptDto,
  type SubjectCode,
} from "../../src/contracts/grades.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { createPostgresGradesStore } from "../../src/modules/grades/infrastructure/postgres.ts";
import {
  GradesError,
  getLatestTermGradeSnapshot,
  getOwnTranscript,
} from "../../src/modules/grades/public.ts";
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

const myGradesRoute = await import("../../src/app/api/me/grades/route.ts");
const { GET: meGradesGet } = myGradesRoute;
const { PUT: teachingAssignmentsPut } =
  await import("../../src/app/api/teaching-assignments/route.ts");
const { PATCH: gradeStudentPatch } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/students/[studentId]/route.ts");
const { POST: gradeStudentVoidPost } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/students/[studentId]/voids/route.ts");
const { POST: gradeImportsPost } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/imports/route.ts");
const { POST: gradeImportConfirmPost } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/imports/[importId]/confirmations/route.ts");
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

function assertNoPrivateFieldsInTranscriptPayload(
  rawText: string,
  transcript: StudentTranscriptDto,
  forbiddenTokens: readonly string[],
) {
  for (const token of forbiddenTokens) {
    assert.equal(
      rawText.includes(token),
      false,
      `Transcript response leaked forbidden token "${token}"`,
    );
  }
  const obj = transcript as unknown as Record<string, unknown>;
  for (const key of [
    "id",
    "studentId",
    "userId",
    "teacherId",
    "assignmentId",
    "classId",
    "checksum",
    "revision",
    "email",
    "reason",
    "logs",
    "sourceFilename",
  ]) {
    assert.equal(key in obj, false, `Unexpected top-level key "${key}"`);
  }
  if (transcript.student) {
    const stuObj = transcript.student as unknown as Record<string, unknown>;
    for (const key of ["id", "studentId", "userId", "email", "revision"]) {
      assert.equal(key in stuObj, false, `Unexpected student key "${key}"`);
    }
  }
}

test("T25: student read-only transcript, authz, 0/empty/voided states, CSV visibility, transfer, 6-subject total, and privacy", async (t) => {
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

    const issuer = `https://student-grades-int.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const stuASession = makeSessionToken();
    const stuBSession = makeSessionToken();
    const unlinkedStudentSession = makeSessionToken();
    const revokedStudentSession = makeSessionToken();
    const extraMathSession = makeSessionToken();

    const teacherActors = new Map<
      SubjectCode,
      {
        userId: string;
        teacherId: string;
        session: ReturnType<typeof makeSessionToken>;
      }
    >();

    const userSpecs: Array<{
      sub: string;
      role: "staff" | "teacher" | "student";
      displayName: string;
      session: ReturnType<typeof makeSessionToken>;
      revoked?: boolean;
    }> = [
      {
        sub: `admin-${runTag}`,
        role: "staff",
        displayName: "Admin T25",
        session: adminSession,
      },
      {
        sub: `stu-a-${runTag}`,
        role: "student",
        displayName: "Nguyễn Văn A T25",
        session: stuASession,
      },
      {
        sub: `stu-b-${runTag}`,
        role: "student",
        displayName: "Trần Thị B T25",
        session: stuBSession,
      },
      {
        sub: `stu-unlinked-${runTag}`,
        role: "student",
        displayName: "Học sinh Chưa Liên Kết T25",
        session: unlinkedStudentSession,
      },
      {
        sub: `stu-revoked-${runTag}`,
        role: "student",
        displayName: "Học sinh Thu Hồi Phiên T25",
        session: revokedStudentSession,
        revoked: true,
      },
      {
        sub: `extra-math-${runTag}`,
        role: "teacher",
        displayName: "GV Toán Mới T25",
        session: extraMathSession,
      },
    ];
    for (const subject of SUBJECT_CODES) {
      userSpecs.push({
        sub: `teacher-${subject.toLowerCase()}-${runTag}`,
        role: "teacher",
        displayName: `GV ${SUBJECT_LABELS[subject]} T25`,
        session: makeSessionToken(),
      });
    }

    const userBySub = new Map<string, string>();
    for (const spec of userSpecs) {
      const res = await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [issuer, spec.sub, spec.displayName, spec.role, now],
      );
      const userId = res.rows[0]!.id;
      userBySub.set(spec.sub, userId);
      createdUserIds.push(userId);
      // Logout removes the session row, leaving the old token unusable.
      if (spec.revoked) continue;
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, $3, $4, NULL, $5, $5, $6, true)`,
        [
          spec.session.hash,
          spec.session.handshakeHash,
          "authenticated",
          userId,
          now,
          expiresAt,
        ],
      );
    }

    const adminUserId = userBySub.get(`admin-${runTag}`)!;
    const stuAUserId = userBySub.get(`stu-a-${runTag}`)!;
    const stuBUserId = userBySub.get(`stu-b-${runTag}`)!;
    const stuRevokedUserId = userBySub.get(`stu-revoked-${runTag}`)!;

    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 't25-int')`,
      [adminUserId],
    );

    for (const subject of SUBJECT_CODES) {
      const spec = userSpecs.find(
        (u) => u.sub === `teacher-${subject.toLowerCase()}-${runTag}`,
      )!;
      const userId = userBySub.get(spec.sub)!;
      const teacherId = await seedSyntheticTeacher(admin, {
        code: `GV25-${subject}-${runTag}`,
        email: `gv25-${subject.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `GV ${SUBJECT_LABELS[subject]} T25 ${runTag}`,
        subject: SUBJECT_LABELS[subject],
      });
      await admin.query(
        "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
        [teacherId, userId],
      );
      createdStudentIds.push(teacherId);
      teacherActors.set(subject, {
        userId,
        teacherId,
        session: spec.session,
      });
    }

    const extraMathTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV25-MATH2-${runTag}`,
      email: `gv25-math2-${runTag}@example.invalid`,
      fullName: `GV Toán Thay Thế ${runTag}`,
      subject: "Toán",
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [extraMathTeacherId, userBySub.get(`extra-math-${runTag}`)!],
    );
    createdStudentIds.push(extraMathTeacherId);

    const classRes = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code FROM public.thpt_classes
       WHERE school_year = $1 AND class_code = ANY($2::text[])`,
      [GRADEBOOK_SCHOOL_YEAR, GRADEBOOK_CLASS_CODES],
    );
    const classIdByCode = new Map(classRes.rows.map((r) => [r.class_code, r.id]));
    const id10A1 = classIdByCode.get("10A1")!;
    const id10A2 = classIdByCode.get("10A2")!;

    // Ensure 10A2 has homeroom teacher for transfer test
    const gvcn10A2 = await seedSyntheticTeacher(admin, {
      code: `GVCN25-10A2-${runTag}`,
      email: `gvcn25-10a2-${runTag}@example.invalid`,
      fullName: `GVCN 10A2 ${runTag}`,
      subject: "Toán",
      classCode: "10A2",
    });
    createdStudentIds.push(gvcn10A2);
    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A2",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
      teacherId: gvcn10A2,
      actorUserId: adminUserId,
    });

    const stuACode = `00S1${runTag}`;
    const stuBCode = `00S2${runTag}`;
    const stuAEmail = `stu-a-${runTag}@secret-school.invalid`;
    const stuBEmail = `stu-b-${runTag}@secret-school.invalid`;

    const stuAId = await seedSyntheticStudent(admin, {
      code: stuACode,
      email: stuAEmail,
      fullName: `Nguyễn Minh A ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
    });
    const stuBId = await seedSyntheticStudent(admin, {
      code: stuBCode,
      email: stuBEmail,
      fullName: `Trần Bảo B ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
    });
    createdStudentIds.push(stuAId, stuBId);

    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [stuAId, stuAUserId],
    );
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [stuBId, stuBUserId],
    );

    function makeReq(
      path: string,
      actor: { token: string; hash: string } | null,
      init: RequestInit = {},
      withCsrf = false,
      idempotencyKey?: string,
    ): NextRequest {
      const headers = new Headers(init.headers);
      if (actor) {
        headers.set("cookie", `doan2_session=${actor.token}`);
      }
      if (withCsrf && actor) {
        headers.set("origin", authConfig.appUrl.origin);
        headers.set("x-csrf-token", csrfToken(actor.hash, authConfig));
      }
      if (idempotencyKey) {
        headers.set("idempotency-key", idempotencyKey);
      }
      return new NextRequest(new URL(path, authConfig.appUrl), {
        method: init.method ?? "GET",
        headers,
        body: init.body,
      });
    }

    // Assign all 6 subjects for 10A1 and 10A2
    for (const classId of [id10A1, id10A2]) {
      for (const subject of SUBJECT_CODES) {
        const res = await teachingAssignmentsPut(
          makeReq(
            "/api/teaching-assignments",
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                schoolYear: GRADEBOOK_SCHOOL_YEAR,
                classId,
                subject,
                teacherId: teacherActors.get(subject)!.teacherId,
                expectedRevision: 0,
              }),
            },
            true,
          ),
        );
        assert.equal(res.status, 200);
      }
    }

    await t.test(
      "Route is strictly read-only, enforces 401/403/400, sets private no-store, and blocks student writes",
      async () => {
        assert.equal(typeof myGradesRoute.GET, "function");
        for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
          assert.equal(
            (myGradesRoute as Record<string, unknown>)[method],
            undefined,
            `GET-only route must not export ${method}`,
          );
        }

        // Unauthenticated -> 401
        const unauthRes = await meGradesGet(makeReq("/api/me/grades", null));
        assert.equal(unauthRes.status, 401);
        assert.equal(
          unauthRes.headers.get("cache-control"),
          "private, no-store",
        );

        // Revoked session -> 401
        const revokedRes = await meGradesGet(
          makeReq("/api/me/grades", revokedStudentSession),
        );
        assert.equal(revokedRes.status, 401);
        assert.equal(
          revokedRes.headers.get("cache-control"),
          "private, no-store",
        );

        // Direct store call with revoked session -> UNAUTHENTICATED
        const directStore = createPostgresGradesStore(() => runtime);
        await assert.rejects(
          () =>
            getOwnTranscript(
              {
                actor: { id: stuRevokedUserId, role: "student" },
                sessionBindingHash: revokedStudentSession.hash,
                requestId: randomUUID(),
                now: new Date(),
              },
              1,
              { store: directStore },
            ),
          (err: unknown) =>
            err instanceof GradesError && err.code === "UNAUTHENTICATED",
        );

        // Teacher & staff -> 403 and no student data leaked
        for (const nonStudentSession of [
          teacherActors.get("MATH")!.session,
          adminSession,
        ]) {
          const r = await meGradesGet(
            makeReq("/api/me/grades", nonStudentSession),
          );
          assert.equal(r.status, 403);
          assert.equal(r.headers.get("cache-control"), "private, no-store");
          const txt = await r.text();
          assert.equal(txt.includes(stuACode), false);
          assert.equal(txt.includes(stuBCode), false);
        }

        // Invalid or repeated term or studentId/userId query params -> 400
        for (const qs of [
          "term=0",
          "term=3",
          "term=abc",
          "term=",
          "term=1&term=2",
          "term=1&term=1",
          `studentId=${stuAId}`,
          `userId=${stuAUserId}`,
          `term=1&studentId=${stuAId}`,
          "schoolYear=2026-2027",
        ]) {
          const badRes = await meGradesGet(
            makeReq(`/api/me/grades?${qs}`, stuASession),
          );
          assert.equal(
            badRes.status,
            400,
            `Expected 400 for /api/me/grades?${qs}`,
          );
          assert.equal(badRes.headers.get("cache-control"), "private, no-store");
        }

        // Student cannot call T24 write APIs
        const stuSaveAttempt = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stuAId}`,
            stuASession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ expectedRevision: 0, scores: { oral: 10 } }),
            },
            true,
            `k-stu-save-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stuAId,
            }),
          },
        );
        assert.equal(stuSaveAttempt.status, 403);

        const stuVoidAttempt = await gradeStudentVoidPost(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stuAId}/voids`,
            stuASession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                field: "oral",
                reason: "Hack",
              }),
            },
            true,
            `k-stu-void-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stuAId,
            }),
          },
        );
        assert.equal(stuVoidAttempt.status, 403);

        const stuAssignAttempt = await teachingAssignmentsPut(
          makeReq(
            "/api/teaching-assignments",
            stuASession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                schoolYear: GRADEBOOK_SCHOOL_YEAR,
                classId: id10A1,
                subject: "MATH",
                teacherId: extraMathTeacherId,
                expectedRevision: 1,
              }),
            },
            true,
          ),
        );
        assert.equal(stuAssignAttempt.status, 403);

        const stuCsvAttempt = await gradeImportsPost(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/imports`,
            stuASession,
            { method: "POST" },
            true,
          ),
          { params: Promise.resolve({ classId: id10A1, term: "1" }) },
        );
        assert.equal(stuCsvAttempt.status, 403);

        const stuCsvConfirmAttempt = await gradeImportConfirmPost(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/imports/${randomUUID()}/confirmations`,
            stuASession,
            { method: "POST" },
            true,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              importId: randomUUID(),
            }),
          },
        );
        assert.equal(stuCsvConfirmAttempt.status, 403);
      },
    );

    await t.test(
      "Unlinked student, empty term, 0 vs empty vs voided, CSV confirm, 6-subject completion, transfer, teacher reassignment & privacy",
      async () => {
        // 1. Unlinked student
        const unlinkedRes = await meGradesGet(
          makeReq("/api/me/grades", unlinkedStudentSession),
        );
        assert.equal(unlinkedRes.status, 200);
        const unlinkedData = (await unlinkedRes.json()).data as StudentTranscriptDto;
        assert.equal(unlinkedData.linked, false);
        assert.equal(unlinkedData.hasGrades, false);
        assert.equal(unlinkedData.student, null);
        assert.deepEqual(unlinkedData.subjects, []);
        assert.equal(unlinkedData.termTotal, null);

        // 2. Linked student before any grades
        const initialARes = await meGradesGet(
          makeReq("/api/me/grades", stuASession),
        );
        assert.equal(initialARes.status, 200);
        const initialA = (await initialARes.json()).data as StudentTranscriptDto;
        assert.equal(initialA.linked, true);
        assert.equal(initialA.hasGrades, false);
        assert.equal(initialA.term, 1);
        assert.equal(initialA.subjects.length, 6);
        assert.equal(initialA.completedSubjectCount, 0);
        assert.equal(initialA.termTotal, null);
        assert.equal(initialA.subjects[0]?.cells.oral.status, "empty");

        const mathSession = teacherActors.get("MATH")!.session;

        // 3. Partial save with 0 for stuA (oral=0, quiz15m=8) and all-0 for stuB (total 0.00)
        const saveStuA1 = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stuAId}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                scores: { oral: 0, quiz15m: 8 },
              }),
            },
            true,
            `k-t25-a1-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stuAId,
            }),
          },
        );
        assert.equal(saveStuA1.status, 200);

        const saveStuBZero = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stuBId}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                scores: { oral: 0, quiz15m: 0, midterm: 0, final: 0 },
              }),
            },
            true,
            `k-t25-b0-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stuBId,
            }),
          },
        );
        assert.equal(saveStuBZero.status, 200);

        // Read stuA Term 1: oral is 0 (scored), midterm is empty, stuB data absent
        const readA1Res = await meGradesGet(
          makeReq("/api/me/grades?term=1", stuASession),
        );
        assert.equal(readA1Res.status, 200);
        const readA1Raw = await readA1Res.text();
        const readA1 = (JSON.parse(readA1Raw) as { data: StudentTranscriptDto }).data;
        assert.equal(readA1.hasGrades, true);
        const mathA1 = readA1.subjects.find((s) => s.subjectCode === "MATH")!;
        assert.deepEqual(mathA1.cells.oral, { status: "scored", score: 0 });
        assert.deepEqual(mathA1.cells.quiz15m, { status: "scored", score: 8 });
        assert.deepEqual(mathA1.cells.midterm, { status: "empty", score: null });
        assert.equal(mathA1.subjectTotal, null);
        assertNoPrivateFieldsInTranscriptPayload(readA1Raw, readA1, [
          stuBCode,
          `Trần Bảo B ${runTag}`,
          stuBId,
          stuAId,
          stuAUserId,
          stuAEmail,
          stuBEmail,
          id10A1,
        ]);

        // Read stuB Term 1: Math total is 0.00, stuA absent
        const readB1Res = await meGradesGet(
          makeReq("/api/me/grades?term=1", stuBSession),
        );
        assert.equal(readB1Res.status, 200);
        const readB1Raw = await readB1Res.text();
        const readB1 = (JSON.parse(readB1Raw) as { data: StudentTranscriptDto }).data;
        const mathB1 = readB1.subjects.find((s) => s.subjectCode === "MATH")!;
        assert.equal(mathB1.subjectTotal, 0);
        assert.equal(mathB1.subjectTotalFormatted, "0.00");
        assert.equal(readB1.completedSubjectCount, 1);
        assert.equal(readB1.termTotal, null);
        assertNoPrivateFieldsInTranscriptPayload(readB1Raw, readB1, [
          stuACode,
          `Nguyễn Minh A ${runTag}`,
          stuAId,
          stuBId,
          stuBUserId,
          stuAEmail,
          stuBEmail,
        ]);

        // 4. Edit oral=8 & void quiz15m with secret reason -> immediate visibility & reason hidden
        const secretVoidReason = `Lý do bí mật nội bộ ${runTag}`;
        const editStuA = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stuAId}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { oral: 8, midterm: 9, final: 8 },
              }),
            },
            true,
            `k-t25-a2-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stuAId,
            }),
          },
        );
        assert.equal(editStuA.status, 200);

        const voidStuA = await gradeStudentVoidPost(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stuAId}/voids`,
            mathSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 2,
                field: "quiz15m",
                reason: secretVoidReason,
              }),
            },
            true,
            `k-t25-void-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stuAId,
            }),
          },
        );
        assert.equal(voidStuA.status, 200);

        const afterVoidRes = await meGradesGet(
          makeReq("/api/me/grades?term=1", stuASession),
        );
        const afterVoidRaw = await afterVoidRes.text();
        const afterVoid = (JSON.parse(afterVoidRaw) as { data: StudentTranscriptDto }).data;
        const mathAfterVoid = afterVoid.subjects.find(
          (s) => s.subjectCode === "MATH",
        )!;
        assert.deepEqual(mathAfterVoid.cells.oral, { status: "scored", score: 8 });
        assert.deepEqual(mathAfterVoid.cells.quiz15m, {
          status: "voided",
          score: null,
        });
        assert.equal(mathAfterVoid.subjectTotal, null);
        assertNoPrivateFieldsInTranscriptPayload(afterVoidRaw, afterVoid, [
          secretVoidReason,
        ]);

        // 5. CSV import preview & confirm restores quiz15m=7 -> Math total = (8+7+27+40)/10 = 8.20
        const csvName = `secret-batch-${runTag}.csv`;
        const csvContent = `student_code,oral,quiz_15m,midterm,final\n${stuACode},,7,,\n`;
        const form = new FormData();
        form.set(
          "file",
          new File([csvContent], csvName, { type: "text/csv" }),
        );
        const previewRes = await gradeImportsPost(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/imports`,
            mathSession,
            { method: "POST", body: form },
            true,
          ),
          { params: Promise.resolve({ classId: id10A1, term: "1" }) },
        );
        assert.equal(previewRes.status, 201);
        const preview = (await previewRes.json()).data as GradeImportPreviewDto;

        const confirmRes = await gradeImportConfirmPost(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/imports/${preview.id}/confirmations`,
            mathSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "{}",
            },
            true,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              importId: preview.id,
            }),
          },
        );
        assert.equal(confirmRes.status, 200);

        const afterCsvRes = await meGradesGet(
          makeReq("/api/me/grades?term=1", stuASession),
        );
        const afterCsvRaw = await afterCsvRes.text();
        const afterCsv = (JSON.parse(afterCsvRaw) as { data: StudentTranscriptDto }).data;
        const mathAfterCsv = afterCsv.subjects.find(
          (s) => s.subjectCode === "MATH",
        )!;
        assert.equal(mathAfterCsv.subjectTotal, 8.2);
        assert.equal(mathAfterCsv.subjectTotalFormatted, "8.20");
        assertNoPrivateFieldsInTranscriptPayload(afterCsvRaw, afterCsv, [
          csvName,
          preview.id,
        ]);

        // 6. Complete remaining 5 subjects (7, 8, 9, 6, 10) -> termTotal 8.03 matching getLatestTermGradeSnapshot
        const targets: Array<[SubjectCode, number]> = [
          ["PHYSICS", 7],
          ["CHEMISTRY", 8],
          ["LITERATURE", 9],
          ["ENGLISH", 6],
          ["BIOLOGY", 10],
        ];
        for (const [subj, score] of targets) {
          const r = await gradeStudentPatch(
            makeReq(
              `/api/gradebooks/${id10A1}/terms/1/students/${stuAId}`,
              teacherActors.get(subj)!.session,
              {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  expectedRevision: 0,
                  scores: {
                    oral: score,
                    quiz15m: score,
                    midterm: score,
                    final: score,
                  },
                }),
              },
              true,
              `k-t25-${subj}-${runTag}`,
            ),
            {
              params: Promise.resolve({
                classId: id10A1,
                term: "1",
                studentId: stuAId,
              }),
            },
          );
          assert.equal(r.status, 200);
        }

        const completeRes = await meGradesGet(
          makeReq("/api/me/grades?term=1", stuASession),
        );
        const complete = (await completeRes.json()).data as StudentTranscriptDto;
        assert.equal(complete.completedSubjectCount, 6);
        assert.equal(complete.isComplete, true);
        assert.equal(complete.termTotal, 8.03);
        assert.equal(complete.termTotalFormatted, "8.03");

        const snapshot = await getLatestTermGradeSnapshot(
          {
            actor: { id: stuAUserId, role: "student" },
            sessionBindingHash: stuASession.hash,
            requestId: randomUUID(),
            now: new Date(),
          },
          { studentId: stuAId, schoolYear: GRADEBOOK_SCHOOL_YEAR, term: 1 },
          { store: createPostgresGradesStore(() => runtime) },
        );
        assert.equal(snapshot?.termTotal, complete.termTotal);

        // Term 2 remains empty while Term 1 is complete
        const term2Res = await meGradesGet(
          makeReq("/api/me/grades?term=2", stuASession),
        );
        const term2 = (await term2Res.json()).data as StudentTranscriptDto;
        assert.equal(term2.term, 2);
        assert.equal(term2.hasGrades, false);
        assert.equal(term2.completedSubjectCount, 0);
        assert.equal(term2.termTotal, null);

        // 7. Transfer stuA 10A1 -> 10A2 and reassign Math teacher -> grades preserved, className updated
        const transferRes = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A2}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                studentId: stuAId,
                expectedStudentRevision: 0,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(transferRes.status, 201);

        const reassignMathRes = await teachingAssignmentsPut(
          makeReq(
            "/api/teaching-assignments",
            adminSession,
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                schoolYear: GRADEBOOK_SCHOOL_YEAR,
                classId: id10A2,
                subject: "MATH",
                teacherId: extraMathTeacherId,
                expectedRevision: 1,
              }),
            },
            true,
          ),
        );
        assert.equal(reassignMathRes.status, 200);

        const afterTransferRes = await meGradesGet(
          makeReq("/api/me/grades?term=1", stuASession),
        );
        const afterTransfer = (await afterTransferRes.json()).data as StudentTranscriptDto;
        assert.equal(afterTransfer.student?.className, "10A2");
        assert.equal(afterTransfer.termTotal, 8.03);
        assert.equal(
          afterTransfer.subjects.find((s) => s.subjectCode === "MATH")
            ?.subjectTotalFormatted,
          "8.20",
        );
      },
    );
  } finally {
    await admin
      .query(
        "DELETE FROM public.grade_mutation_idempotency WHERE actor_user_id = ANY($1::uuid[]) OR student_id = ANY($2::uuid[])",
        [createdUserIds, createdStudentIds],
      )
      .catch(() => {});
    await admin
      .query(
        "DELETE FROM public.thpt_term_grade_snapshots WHERE student_id = ANY($1::uuid[])",
        [createdStudentIds],
      )
      .catch(() => {});
    await admin
      .query(
        "DELETE FROM public.thpt_grade_versions WHERE student_id = ANY($1::uuid[])",
        [createdStudentIds],
      )
      .catch(() => {});
    await admin
      .query(
        "DELETE FROM public.thpt_subject_grades WHERE student_id = ANY($1::uuid[])",
        [createdStudentIds],
      )
      .catch(() => {});
    await admin
      .query(
        "DELETE FROM public.grade_csv_imports WHERE created_by = ANY($1::uuid[])",
        [createdUserIds],
      )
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
          `INSERT INTO public.teaching_assignments (school_year, class_id, subject_code, teacher_id, revision, assigned_by, assigned_at, is_legacy)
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
