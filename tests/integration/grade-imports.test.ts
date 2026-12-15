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
  GRADE_CSV_MAX_BYTES,
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type GradeImportConfirmResultDto,
  type GradeImportPreviewDto,
  type GradebookDto,
  type SubjectCode,
} from "../../src/contracts/grades.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { createPostgresGradesStore } from "../../src/modules/grades/infrastructure/postgres.ts";
import {
  confirmGradeImport as confirmGradeImportUseCase,
  GradesError,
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

const { PUT: teachingAssignmentsPut } =
  await import("../../src/app/api/teaching-assignments/route.ts");
const { GET: gradebookTermGet } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/route.ts");
const { PATCH: gradeStudentPatch } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/students/[studentId]/route.ts");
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

test("T24 Slice 4: CSV preview, BOM/leading-zero/empty-vs-0, stale checks, rollback & idempotent confirm receipt", async (t) => {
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
  const createdImportIds: string[] = [];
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
       WHERE school_year = '2026-2027' AND is_legacy = false`,
    );
    savedExistingAssignments = existingRes.rows;
    await admin.query(
      "DELETE FROM public.teaching_assignments WHERE school_year = '2026-2027' AND is_legacy = false",
    );

    const issuer = `https://grades-csv-int.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const mathSession = makeSessionToken();
    const backupMathSession = makeSessionToken();

    const usersSpec = [
      { sub: `admin-${runTag}`, role: "staff" as const, name: "Admin CSV", sess: adminSession },
      { sub: `math-${runTag}`, role: "teacher" as const, name: "GV Toán CSV", sess: mathSession },
      { sub: `math2-${runTag}`, role: "teacher" as const, name: "GV Toán 2 CSV", sess: backupMathSession },
    ];
    const userBySub = new Map<string, string>();
    for (const u of usersSpec) {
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
       VALUES ($1, 'students:manage', 'grades-csv-int')`,
      [adminUserId],
    );

    const mathTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV4-MATH-${runTag}`,
      email: `gv4-math-${runTag}@example.invalid`,
      fullName: `GV Toán CSV ${runTag}`,
      subject: "Toán",
    });
    const backupMathTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV4-MATH2-${runTag}`,
      email: `gv4-math2-${runTag}@example.invalid`,
      fullName: `GV Toán Thay Thế ${runTag}`,
      subject: "Toán",
    });
    await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
      mathTeacherId,
      userBySub.get(`math-${runTag}`)!,
    ]);
    await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
      backupMathTeacherId,
      userBySub.get(`math2-${runTag}`)!,
    ]);
    createdStudentIds.push(mathTeacherId, backupMathTeacherId);

    const classRes = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code FROM public.thpt_classes
       WHERE school_year = '2026-2027' AND class_code = ANY($1::text[])`,
      [GRADEBOOK_CLASS_CODES],
    );
    const classIdByCode = new Map(classRes.rows.map((r) => [r.class_code, r.id]));
    const id10A1 = classIdByCode.get("10A1")!;
    const id10A2 = classIdByCode.get("10A2")!;

    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A2",
      schoolYear: "2026-2027",
      teacherId: backupMathTeacherId,
      actorUserId: adminUserId,
    });

    // Leading zero student code in 10A1 + second student in 10A1 + third student in 10A2
    const stuACode = `00101${runTag}`;
    const stuBCode = `00102${runTag}`;
    const stuOtherClassCode = `00201${runTag}`;
    const stuAId = await seedSyntheticStudent(admin, {
      code: stuACode,
      fullName: `Nguyễn An ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2026-2027",
    });
    const stuBId = await seedSyntheticStudent(admin, {
      code: stuBCode,
      fullName: `Trần Bình ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2026-2027",
    });
    const stuOtherId = await seedSyntheticStudent(admin, {
      code: stuOtherClassCode,
      fullName: `Lê Ngoài Lớp ${runTag}`,
      gradeLevel: 10,
      classCode: "10A2",
      schoolYear: "2026-2027",
    });
    createdStudentIds.push(stuAId, stuBId, stuOtherId);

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

    function makeCsvForm(content: string | Uint8Array, filename = "grades.csv") {
      const form = new FormData();
      const bytes =
        typeof content === "string"
          ? new TextEncoder().encode(content)
          : new Uint8Array(content);
      form.set("file", new File([bytes], filename, { type: "text/csv" }));
      return form;
    }

    // Assign Math teacher for 10A1 only (10A2 stays unassigned -> CSV preview on 10A2 must be 403)
    const assignRes = await teachingAssignmentsPut(
      makeReq(
        "/api/teaching-assignments",
        adminSession,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: "2026-2027",
            classId: id10A1,
            subject: "MATH",
            teacherId: mathTeacherId,
            expectedRevision: 0,
          }),
        },
        true,
      ),
    );
    assert.equal(assignRes.status, 200);

    const forbiddenOtherClassCsv = await gradeImportsPost(
      makeReq(
        `/api/gradebooks/${id10A2}/terms/1/imports`,
        mathSession,
        {
          method: "POST",
          body: makeCsvForm(`student_code,oral,quiz_15m,midterm,final\n${stuOtherClassCode},8,8,8,8\n`),
        },
        true,
      ),
      { params: Promise.resolve({ classId: id10A2, term: "1" }) },
    );
    assert.equal(forbiddenOtherClassCsv.status, 403);

    // Seed existing oral=8 for stuA so we can verify blank CSV cell preserves 8!
    const preSaveRes = await gradeStudentPatch(
      makeReq(
        `/api/gradebooks/${id10A1}/terms/1/students/${stuAId}`,
        mathSession,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            expectedRevision: 0,
            scores: { oral: 8, midterm: 6 },
          }),
        },
        true,
        `k-pre-${runTag}`,
      ),
      { params: Promise.resolve({ classId: id10A1, term: "1", studentId: stuAId }) },
    );
    assert.equal(preSaveRes.status, 200);

    await t.test("Invalid rows (duplicate, out-of-class, comma decimal), oversized & >100 rows block confirm", async () => {
      // > 64 KiB rejected 413
      const oversized = new Uint8Array(GRADE_CSV_MAX_BYTES + 1);
      oversized.fill(0x30);
      const tooBigRes = await gradeImportsPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports`,
          mathSession,
          { method: "POST", body: makeCsvForm(oversized, "big.csv") },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      assert.equal(tooBigRes.status, 413);

      // > 100 rows rejected 422
      const lines101 = ["student_code,oral,quiz_15m,midterm,final"];
      for (let i = 1; i <= 101; i += 1) lines101.push(`00${i},8,,,`);
      const tooManyRes = await gradeImportsPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports`,
          mathSession,
          { method: "POST", body: makeCsvForm(lines101.join("\n")) },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      assert.equal(tooManyRes.status, 422);

      // Preview with duplicate + out-of-class + comma decimal
      const badCsv = [
        "student_code,oral,quiz_15m,midterm,final",
        `${stuACode},8,7,,`,
        `${stuACode},9,,,`,
        `${stuOtherClassCode},8,,,`,
        `${stuBCode},,"7,5",,`,
      ].join("\n");
      const badPrevRes = await gradeImportsPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports`,
          mathSession,
          { method: "POST", body: makeCsvForm(badCsv) },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      assert.equal(badPrevRes.status, 201);
      const badPrev = (await badPrevRes.json()).data as GradeImportPreviewDto;
      createdImportIds.push(badPrev.id);
      assert.equal(badPrev.canConfirm, false);
      assert.equal(badPrev.summary.invalidCount, 3);

      const confirmBad = await gradeImportConfirmPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports/${badPrev.id}/confirmations`,
          mathSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1", importId: badPrev.id }) },
      );
      assert.equal(confirmBad.status, 422);
    });

    await t.test("BOM, leading zeros, blank preserves 8, 0 writes 0, mid-batch rollback & repeat confirm receipt", async () => {
      const validCsv = `\uFEFFstudent_code,oral,quiz_15m,midterm,final\r\n${stuACode},,7,,9\r\n${stuBCode},,0,7.5,\r\n`;
      const prevRes = await gradeImportsPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports`,
          mathSession,
          { method: "POST", body: makeCsvForm(validCsv, "bom.csv") },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      assert.equal(prevRes.status, 201);
      const prev = (await prevRes.json()).data as GradeImportPreviewDto;
      createdImportIds.push(prev.id);
      assert.equal(prev.canConfirm, true);
      assert.equal(prev.summary.updateCount, 2);
      // Verify stuA preview shows oral=8 preserved, quiz15m=7, midterm=6 preserved, final=9 -> total 8.20!
      const rowA = prev.rows.find((r) => r.studentCode === stuACode)!;
      assert.equal(rowA.resultingScores?.oral, 8);
      assert.equal(rowA.resultingSubjectTotal, 7.8); // (8 + 7 + 3*6 + 5*9)/10 = (8+7+18+45)/10 = 78/10 = 7.80
      const rowB = prev.rows.find((r) => r.studentCode === stuBCode)!;
      assert.equal(rowB.resultingScores?.quiz15m, 0);
      assert.equal(rowB.resultingScores?.midterm, 7.5);

      // Simulate mid-batch failure on 2nd row -> whole transaction MUST roll back!
      const failingBatchStore = createPostgresGradesStore(() => runtime, {
        afterBatchRowWrite({ index }) {
          if (index === 1) {
            throw new Error("Simulated mid-batch failure");
          }
        },
      });
      await assert.rejects(() =>
        confirmGradeImportUseCase(
          {
            actor: { id: userBySub.get(`math-${runTag}`)!, role: "teacher" },
            sessionBindingHash: mathSession.hash,
            requestId: randomUUID(),
            now: new Date(),
          },
          { classId: id10A1, term: 1, importId: prev.id },
          { store: failingBatchStore },
        ),
      );

      // Verify stuA stayed untouched at revision 1 (no quiz15m or final written)
      const gbBefore = (
        await (
          await gradebookTermGet(
            makeReq(`/api/gradebooks/${id10A1}/terms/1`, mathSession),
            { params: Promise.resolve({ classId: id10A1, term: "1" }) },
          )
        ).json()
      ).data as GradebookDto;
      const stuABefore = gbBefore.students.find((s) => s.studentId === stuAId)!;
      assert.equal(stuABefore.revision, 1);
      assert.equal(stuABefore.cells.final.status, "empty");
      assert.equal(gbBefore.students.find((s) => s.studentId === stuBId)!.revision, 0);

      // Now confirm cleanly!
      const confirmRes = await gradeImportConfirmPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports/${prev.id}/confirmations`,
          mathSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1", importId: prev.id }) },
      );
      assert.equal(confirmRes.status, 200);
      const receipt1 = (await confirmRes.json()).data as GradeImportConfirmResultDto;
      assert.equal(receipt1.updatedCount, 2);
      const confirmedA = receipt1.updatedRows.find((r) => r.studentId === stuAId)!;
      assert.equal(confirmedA.cells.oral.score, 8);
      assert.equal(confirmedA.cells.quiz15m.score, 7);
      assert.equal(confirmedA.cells.midterm.score, 6);
      assert.equal(confirmedA.cells.final.score, 9);
      assert.equal(confirmedA.subjectTotal, 7.8);
      const confirmedB = receipt1.updatedRows.find((r) => r.studentId === stuBId)!;
      assert.equal(confirmedB.cells.quiz15m.score, 0);
      assert.equal(confirmedB.cells.midterm.score, 7.5);

      // Repeat confirmation returns exact same receipt without bumping revisions
      const confirmReplayRes = await gradeImportConfirmPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports/${prev.id}/confirmations`,
          mathSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1", importId: prev.id }) },
      );
      assert.equal(confirmReplayRes.status, 200);
      const receipt2 = (await confirmReplayRes.json()).data as GradeImportConfirmResultDto;
      assert.deepEqual(receipt2, receipt1);
    });

    await t.test("Stale preview after grade edit, student transfer, or assignment change returns 409", async () => {
      // 1. Stale because grade changed after preview
      const prev1Res = await gradeImportsPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports`,
          mathSession,
          {
            method: "POST",
            body: makeCsvForm(
              `student_code,oral,quiz_15m,midterm,final\n${stuBCode},9,,,\n`,
            ),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      const prev1 = (await prev1Res.json()).data as GradeImportPreviewDto;
      createdImportIds.push(prev1.id);

      const editRes = await gradeStudentPatch(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/students/${stuBId}`,
          mathSession,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ expectedRevision: 1, scores: { oral: 5 } }),
          },
          true,
          `k-stale-csv-${runTag}`,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1", studentId: stuBId }) },
      );
      assert.equal(editRes.status, 200);

      const staleGradeConfirm = await gradeImportConfirmPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports/${prev1.id}/confirmations`,
          mathSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1", importId: prev1.id }) },
      );
      assert.equal(staleGradeConfirm.status, 409);

      // 2. Stale because student transferred out of 10A1 after preview
      const prev2Res = await gradeImportsPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports`,
          mathSession,
          {
            method: "POST",
            body: makeCsvForm(
              `student_code,oral,quiz_15m,midterm,final\n${stuBCode},10,,,\n`,
            ),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      const prev2 = (await prev2Res.json()).data as GradeImportPreviewDto;
      createdImportIds.push(prev2.id);

      const transferRes = await enrollmentsPost(
        makeReq(
          `/api/classes/${id10A2}/enrollments`,
          adminSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              studentId: stuBId,
              expectedStudentRevision: 0,
            }),
          },
          true,
        ),
        { params: Promise.resolve({ id: id10A2 }) },
      );
      assert.equal(transferRes.status, 201);

      const staleTransferConfirm = await gradeImportConfirmPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports/${prev2.id}/confirmations`,
          mathSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1", importId: prev2.id }) },
      );
      assert.equal(staleTransferConfirm.status, 409);

      // 3. Stale / Forbidden because teaching assignment changed after preview
      const prev3Res = await gradeImportsPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports`,
          mathSession,
          {
            method: "POST",
            body: makeCsvForm(
              `student_code,oral,quiz_15m,midterm,final\n${stuACode},,,,10\n`,
            ),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1" }) },
      );
      const prev3 = (await prev3Res.json()).data as GradeImportPreviewDto;
      createdImportIds.push(prev3.id);

      const replaceRes = await teachingAssignmentsPut(
        makeReq(
          "/api/teaching-assignments",
          adminSession,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: "2026-2027",
              classId: id10A1,
              subject: "MATH",
              teacherId: backupMathTeacherId,
              expectedRevision: 1,
            }),
          },
          true,
        ),
      );
      assert.equal(replaceRes.status, 200);

      // Verify old CSV preview was expired upon teacher replacement
      const previewStatusRes = await admin.query<{ status: string }>(
        "SELECT status FROM public.grade_csv_imports WHERE id = $1",
        [prev3.id],
      );
      assert.equal(previewStatusRes.rows[0]?.status, "expired");

      const oldTeacherConfirm = await gradeImportConfirmPost(
        makeReq(
          `/api/gradebooks/${id10A1}/terms/1/imports/${prev3.id}/confirmations`,
          mathSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          },
          true,
        ),
        { params: Promise.resolve({ classId: id10A1, term: "1", importId: prev3.id }) },
      );
      assert.equal(oldTeacherConfirm.status, 403);
    });

    const _unused: { s?: SubjectCode; l?: typeof SUBJECT_LABELS; e?: GradesError } = {};
    assert.equal(_unused.s, undefined);
    assert.equal(SUBJECT_CODES.length, 6);
  } finally {
    await admin.query(
      "DELETE FROM public.grade_mutation_idempotency WHERE actor_user_id = ANY($1::uuid[]) OR student_id = ANY($2::uuid[])",
      [createdUserIds, createdStudentIds],
    ).catch(() => {});
    await admin.query(
      "DELETE FROM public.thpt_term_grade_snapshots WHERE student_id = ANY($1::uuid[])",
      [createdStudentIds],
    ).catch(() => {});
    await admin.query(
      "DELETE FROM public.thpt_grade_versions WHERE student_id = ANY($1::uuid[])",
      [createdStudentIds],
    ).catch(() => {});
    await admin.query(
      "DELETE FROM public.thpt_subject_grades WHERE student_id = ANY($1::uuid[])",
      [createdStudentIds],
    ).catch(() => {});
    if (createdImportIds.length > 0) {
      await admin.query(
        "DELETE FROM public.grade_csv_imports WHERE id = ANY($1::uuid[])",
        [createdImportIds],
      ).catch(() => {});
    }
    await admin.query(
      "DELETE FROM public.teaching_assignment_logs WHERE school_year = '2026-2027' AND (actor_user_id = ANY($1::uuid[]) OR new_teacher_id = ANY($2::uuid[]))",
      [createdUserIds, createdStudentIds],
    ).catch(() => {});
    await admin.query(
      "DELETE FROM public.teaching_assignments WHERE school_year = '2026-2027' AND is_legacy = false",
    ).catch(() => {});
    for (const prev of savedExistingAssignments) {
      await admin.query(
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
      ).catch(() => {});
    }
    await cleanupRosterTestArtifacts(admin, { studentIds: createdStudentIds }).catch(() => {});
    if (createdUserIds.length > 0) {
      await admin.query(
        "DELETE FROM public.student_management_audit_logs WHERE actor_user_id = ANY($1::uuid[])",
        [createdUserIds],
      ).catch(() => {});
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
    await runtime.end();
    await admin.end();
  }
});
