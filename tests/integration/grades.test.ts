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
  type SaveGradeResultDto,
  type SubjectCode,
  type TermGradeSnapshotDto,
  type VoidGradeResultDto,
} from "../../src/contracts/grades.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { createPostgresGradesStore } from "../../src/modules/grades/infrastructure/postgres.ts";
import { saveGrade as saveGradeUseCase } from "../../src/modules/grades/public.ts";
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
const { POST: gradeStudentVoidPost } =
  await import("../../src/app/api/gradebooks/[classId]/terms/[term]/students/[studentId]/voids/route.ts");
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

test("T24 Slice 3: partial entry, 0 handling, voiding, atomic term snapshots, transfer, idempotency, and concurrency", async (t) => {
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
       WHERE school_year = '2026-2027' AND is_legacy = false`,
    );
    savedExistingAssignments = existingRes.rows;
    await admin.query(
      "DELETE FROM public.teaching_assignments WHERE school_year = '2026-2027' AND is_legacy = false",
    );

    const issuer = `https://grades-slice3-int.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const extraPhysicsSession = makeSessionToken();

    const teacherActors = new Map<
      SubjectCode,
      { userId: string; teacherId: string; session: ReturnType<typeof makeSessionToken> }
    >();

    const userSpecs: Array<{
      sub: string;
      role: "staff" | "teacher";
      displayName: string;
      session: ReturnType<typeof makeSessionToken>;
    }> = [
      {
        sub: `admin-${runTag}`,
        role: "staff",
        displayName: "Admin S3",
        session: adminSession,
      },
      {
        sub: `extra-physics-${runTag}`,
        role: "teacher",
        displayName: "GV Lý Thay thế",
        session: extraPhysicsSession,
      },
    ];
    for (const subject of SUBJECT_CODES) {
      userSpecs.push({
        sub: `teacher-${subject.toLowerCase()}-${runTag}`,
        role: "teacher",
        displayName: `GV ${SUBJECT_LABELS[subject]} S3`,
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
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
        [spec.session.hash, spec.session.handshakeHash, userId, now, expiresAt],
      );
    }

    const adminUserId = userBySub.get(`admin-${runTag}`)!;
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 'grades-s3-int')`,
      [adminUserId],
    );

    for (const subject of SUBJECT_CODES) {
      const spec = userSpecs.find(
        (u) => u.sub === `teacher-${subject.toLowerCase()}-${runTag}`,
      )!;
      const userId = userBySub.get(spec.sub)!;
      const teacherId = await seedSyntheticTeacher(admin, {
        code: `GV3-${subject}-${runTag}`,
        email: `gv3-${subject.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `GV ${SUBJECT_LABELS[subject]} ${runTag}`,
        subject: SUBJECT_LABELS[subject],
      });
      await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
        teacherId,
        userId,
      ]);
      createdStudentIds.push(teacherId);
      teacherActors.set(subject, {
        userId,
        teacherId,
        session: spec.session,
      });
    }

    const extraPhysicsTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV3-EXTRA-${runTag}`,
      email: `gv3-extra-${runTag}@example.invalid`,
      fullName: `GV Lý Mới ${runTag}`,
      subject: "Lý",
    });
    await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
      extraPhysicsTeacherId,
      userBySub.get(`extra-physics-${runTag}`)!,
    ]);
    createdStudentIds.push(extraPhysicsTeacherId);

    const classRes = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code FROM public.thpt_classes
       WHERE school_year = '2026-2027' AND class_code = ANY($1::text[])`,
      [GRADEBOOK_CLASS_CODES],
    );
    const classIdByCode = new Map(classRes.rows.map((r) => [r.class_code, r.id]));
    const id10A1 = classIdByCode.get("10A1")!;
    const id10A2 = classIdByCode.get("10A2")!;

    // Ensure 10A2 has a homeroom teacher for transfer tests
    const gvcn10A2 = await seedSyntheticTeacher(admin, {
      code: `GVCN3-10A2-${runTag}`,
      email: `gvcn3-10a2-${runTag}@example.invalid`,
      fullName: `GVCN 10A2 ${runTag}`,
      subject: "Toán",
      classCode: "10A2",
    });
    createdStudentIds.push(gvcn10A2);
    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A2",
      schoolYear: "2026-2027",
      teacherId: gvcn10A2,
      actorUserId: adminUserId,
    });

    // Ensure 10A1 & 10A2 have spare capacity for test students (clean up or ensure < 20)
    const stu1Code = `00G31${runTag}`;
    const stu2Code = `00G32${runTag}`;
    const stuPoolCode = `00G3P${runTag}`;
    const stuArchCode = `00G3A${runTag}`;
    const stu1Id = await seedSyntheticStudent(admin, {
      code: stu1Code,
      fullName: `Học sinh 1 ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2026-2027",
    });
    const stu2Id = await seedSyntheticStudent(admin, {
      code: stu2Code,
      fullName: `Học sinh 2 ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2026-2027",
    });
    const stuPoolId = await seedSyntheticStudent(admin, {
      code: stuPoolCode,
      fullName: `Học sinh Chờ ${runTag}`,
      gradeLevel: 10,
      classCode: "CHUA_XEP_10",
      schoolYear: "2026-2027",
    });
    const stuArchId = await seedSyntheticStudent(admin, {
      code: stuArchCode,
      fullName: `Học sinh Lưu trữ ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2026-2027",
      status: "archived",
    });
    createdStudentIds.push(stu1Id, stu2Id, stuPoolId, stuArchId);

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

    // Assign all 6 subjects for 10A1 and 10A2 (and verify 11A1 stays isolated)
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
                schoolYear: "2026-2027",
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

    const mathSession = teacherActors.get("MATH")!.session;

    await t.test(
      "Partial save (2 then 2), 0 handling, 6th subject snapshot (8.03), edit/void recalculation & term independence",
      async () => {
        // Reject subject override in PATCH body
        const overrideRes = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu1Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                subject: "PHYSICS",
                scores: { oral: 8 },
              }),
            },
            true,
            `k-ovr-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu1Id,
            }),
          },
        );
        assert.equal(overrideRes.status, 400);

        // Save 2 columns for Math in Term 1
        const part1Res = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu1Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                scores: { oral: 8, quiz15m: 7 },
              }),
            },
            true,
            `k-m1-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu1Id,
            }),
          },
        );
        assert.equal(part1Res.status, 200);
        const part1 = (await part1Res.json()).data as SaveGradeResultDto;
        assert.equal(part1.changed, true);
        assert.equal(part1.row.revision, 1);
        assert.equal(part1.row.subjectTotal, null);
        assert.equal("termTotal" in part1, false);

        // Save remaining 2 columns -> 8.20
        const part2Res = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu1Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { midterm: 9, final: 8 },
              }),
            },
            true,
            `k-m2-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu1Id,
            }),
          },
        );
        assert.equal(part2Res.status, 200);
        const part2 = (await part2Res.json()).data as SaveGradeResultDto;
        assert.equal(part2.row.revision, 2);
        assert.equal(part2.row.subjectTotal, 8.2);
        assert.equal(part2.row.subjectTotalFormatted, "8.20");

        // Term 2 remains completely empty for stu1
        const t2GbRes = await gradebookTermGet(
          makeReq(`/api/gradebooks/${id10A1}/terms/2`, mathSession),
          { params: Promise.resolve({ classId: id10A1, term: "2" }) },
        );
        const t2Gb = (await t2GbRes.json()).data as GradebookDto;
        const t2Row = t2Gb.students.find((s) => s.studentId === stu1Id)!;
        assert.equal(t2Row.revision, 0);
        assert.equal(t2Row.cells.oral.status, "empty");

        // Zero scores on stu2 (all 0 -> total 0.00)
        const zeroRes = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu2Id}`,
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
            `k-z-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(zeroRes.status, 200);
        const zeroData = (await zeroRes.json()).data as SaveGradeResultDto;
        assert.equal(zeroData.row.subjectTotal, 0);
        assert.equal(zeroData.row.subjectTotalFormatted, "0.00");

        // Complete the other 5 subjects for stu1 in Term 1: 7, 8, 9, 6, 10 -> term total 8.03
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
              `/api/gradebooks/${id10A1}/terms/1/students/${stu1Id}`,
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
              `k-${subj}-${runTag}`,
            ),
            {
              params: Promise.resolve({
                classId: id10A1,
                term: "1",
                studentId: stu1Id,
              }),
            },
          );
          assert.equal(r.status, 200);
        }

        const snapRes = await admin.query<{
          revision: number;
          completed_subject_count: number;
          is_complete: boolean;
          term_total_hundredths: number | null;
        }>(
          `SELECT revision, completed_subject_count, is_complete, term_total_hundredths
           FROM public.thpt_term_grade_snapshots
           WHERE student_id = $1 AND school_year = '2026-2027' AND term = 1
           ORDER BY revision DESC LIMIT 1`,
          [stu1Id],
        );
        assert.equal(snapRes.rows[0]?.is_complete, true);
        assert.equal(snapRes.rows[0]?.completed_subject_count, 6);
        assert.equal(snapRes.rows[0]?.term_total_hundredths, 803);
        const snapRevBeforeVoid = snapRes.rows[0]!.revision;

        // Void oral score of Math -> Math total becomes null, Term snapshot becomes incomplete (term_total null)
        const voidRes = await gradeStudentVoidPost(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu1Id}/voids`,
            mathSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 2,
                field: "oral",
                reason: "Nhập nhầm cột điểm miệng",
              }),
            },
            true,
            `k-void-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu1Id,
            }),
          },
        );
        assert.equal(voidRes.status, 200);
        const voidData = (await voidRes.json()).data as VoidGradeResultDto;
        assert.equal(voidData.row.revision, 3);
        assert.equal(voidData.row.cells.oral.status, "voided");
        assert.equal(voidData.row.cells.oral.score, null);
        assert.equal(voidData.row.subjectTotal, null);

        // Verify previous snapshot stayed immutable and new snapshot has is_complete = false
        const allSnaps = await admin.query<{
          revision: number;
          is_complete: boolean;
          term_total_hundredths: number | null;
        }>(
          `SELECT revision, is_complete, term_total_hundredths
           FROM public.thpt_term_grade_snapshots
           WHERE student_id = $1 AND school_year = '2026-2027' AND term = 1
           ORDER BY revision ASC`,
          [stu1Id],
        );
        const prevSnap = allSnaps.rows.find(
          (s) => s.revision === snapRevBeforeVoid,
        )!;
        const latestSnap = allSnaps.rows.at(-1)!;
        assert.equal(prevSnap.is_complete, true);
        assert.equal(prevSnap.term_total_hundredths, 803);
        assert.equal(latestSnap.revision, snapRevBeforeVoid + 1);
        assert.equal(latestSnap.is_complete, false);
        assert.equal(latestSnap.term_total_hundredths, null);

        // Re-enter oral=8 -> restored to 8.03
        const restoreRes = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu1Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 3,
                scores: { oral: 8 },
              }),
            },
            true,
            `k-restore-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu1Id,
            }),
          },
        );
        assert.equal(restoreRes.status, 200);
        const restoredSnap = await admin.query<{ term_total_hundredths: number | null }>(
          `SELECT term_total_hundredths
           FROM public.thpt_term_grade_snapshots
           WHERE student_id = $1 AND school_year = '2026-2027' AND term = 1
           ORDER BY revision DESC LIMIT 1`,
          [stu1Id],
        );
        assert.equal(restoredSnap.rows[0]?.term_total_hundredths, 803);
      },
    );

    await t.test(
      "Concurrent saves from two teachers preserve both subjects in snapshot & snapshot error rolls back grade+version",
      async () => {
        const [rChem, rEng] = await Promise.all([
          gradeStudentPatch(
            makeReq(
              `/api/gradebooks/${id10A1}/terms/2/students/${stu1Id}`,
              teacherActors.get("CHEMISTRY")!.session,
              {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  expectedRevision: 0,
                  scores: { oral: 9, quiz15m: 9, midterm: 9, final: 9 },
                }),
              },
              true,
              `k-conc-c-${runTag}`,
            ),
            {
              params: Promise.resolve({
                classId: id10A1,
                term: "2",
                studentId: stu1Id,
              }),
            },
          ),
          gradeStudentPatch(
            makeReq(
              `/api/gradebooks/${id10A1}/terms/2/students/${stu1Id}`,
              teacherActors.get("ENGLISH")!.session,
              {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  expectedRevision: 0,
                  scores: { oral: 7, quiz15m: 7, midterm: 7, final: 7 },
                }),
              },
              true,
              `k-conc-e-${runTag}`,
            ),
            {
              params: Promise.resolve({
                classId: id10A1,
                term: "2",
                studentId: stu1Id,
              }),
            },
          ),
        ]);
        assert.equal(rChem.status, 200);
        assert.equal(rEng.status, 200);

        const latestT2Snap = await admin.query<{
          subjects_state: Record<string, { subjectTotalThousandths: number | null }>;
          completed_subject_count: number;
        }>(
          `SELECT subjects_state, completed_subject_count
           FROM public.thpt_term_grade_snapshots
           WHERE student_id = $1 AND school_year = '2026-2027' AND term = 2
           ORDER BY revision DESC LIMIT 1`,
          [stu1Id],
        );
        assert.equal(latestT2Snap.rows[0]?.completed_subject_count, 2);
        assert.equal(
          latestT2Snap.rows[0]?.subjects_state.CHEMISTRY?.subjectTotalThousandths,
          9000,
        );
        assert.equal(
          latestT2Snap.rows[0]?.subjects_state.ENGLISH?.subjectTotalThousandths,
          7000,
        );

        // Simulated snapshot failure rolls back grade and version
        const failingStore = createPostgresGradesStore(() => runtime, {
          beforeSnapshotInsert() {
            throw new Error("Simulated snapshot disk failure");
          },
        });
        await assert.rejects(() =>
          saveGradeUseCase(
            {
              actor: {
                id: teacherActors.get("BIOLOGY")!.userId,
                role: "teacher",
              },
              sessionBindingHash: teacherActors.get("BIOLOGY")!.session.hash,
              requestId: randomUUID(),
              now: new Date(),
            },
            {
              classId: id10A1,
              term: 2,
              studentId: stu1Id,
              expectedRevision: 0,
              scores: { oral: 10 },
              idempotencyKey: `k-fail-snap-${runTag}`,
            },
            { store: failingStore },
          ),
        );
        const bioGradeCheck = await admin.query(
          `SELECT 1 FROM public.thpt_subject_grades
           WHERE student_id = $1 AND school_year = '2026-2027' AND term = 2 AND subject_code = 'BIOLOGY'`,
          [stu1Id],
        );
        assert.equal(bioGradeCheck.rowCount, 0);
        const bioVersionCheck = await admin.query(
          `SELECT 1 FROM public.thpt_grade_versions
           WHERE student_id = $1 AND school_year = '2026-2027' AND term = 2 AND subject_code = 'BIOLOGY'`,
          [stu1Id],
        );
        assert.equal(bioVersionCheck.rowCount, 0);
      },
    );

    await t.test(
      "Revision conflict (409), idempotency replay & mismatch (422), transfer 10A1->10A2, archived/pool blocks, and concurrent teacher replacement",
      async () => {
        // Stale expectedRevision -> 409
        const staleRes = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu2Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                scores: { oral: 5 },
              }),
            },
            true,
            `k-stale-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(staleRes.status, 409);

        // Idempotency replay creates only 1 version; different payload with same key returns 422
        const idemKey = `k-idem-${runTag}`;
        const firstSave = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu2Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { oral: 6 },
              }),
            },
            true,
            idemKey,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(firstSave.status, 200);
        const replaySave = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu2Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { oral: 6 },
              }),
            },
            true,
            idemKey,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(replaySave.status, 200);
        assert.equal(((await replaySave.json()).data as SaveGradeResultDto).row.revision, 2);

        const diffPayload = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu2Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { oral: 7 },
              }),
            },
            true,
            idemKey,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(diffPayload.status, 422);

        // Pool & archived student writes rejected 404
        for (const blockedStuId of [stuPoolId, stuArchId]) {
          const r = await gradeStudentPatch(
            makeReq(
              `/api/gradebooks/${id10A1}/terms/1/students/${blockedStuId}`,
              mathSession,
              {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  expectedRevision: 0,
                  scores: { oral: 7 },
                }),
              },
              true,
              `k-blk-${blockedStuId}`,
            ),
            {
              params: Promise.resolve({
                classId: id10A1,
                term: "1",
                studentId: blockedStuId,
              }),
            },
          );
          assert.equal(r.status, 404);
        }

        // Transfer stu2 from 10A1 -> 10A2 via T23 API
        const transferRes = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A2}/enrollments`,
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                studentId: stu2Id,
                expectedStudentRevision: 0,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(transferRes.status, 201);

        // Old class 10A1 write (including idempotency replay!) is rejected 404
        const staleClassReplay = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu2Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { oral: 6 },
              }),
            },
            true,
            idemKey,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(staleClassReplay.status, 404);

        // New class 10A2 shows existing Math grades and accepts next edit
        const gb10A2Res = await gradebookTermGet(
          makeReq(`/api/gradebooks/${id10A2}/terms/1`, mathSession),
          { params: Promise.resolve({ classId: id10A2, term: "1" }) },
        );
        assert.equal(gb10A2Res.status, 200);
        const gb10A2 = (await gb10A2Res.json()).data as GradebookDto;
        const movedRow = gb10A2.students.find((s) => s.studentId === stu2Id)!;
        assert.equal(movedRow.cells.oral.score, 6);
        assert.equal(movedRow.revision, 2);

        const update10A2 = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A2}/terms/1/students/${stu2Id}`,
            mathSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 2,
                scores: { oral: 8.5 },
              }),
            },
            true,
            `k-10a2-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A2,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(update10A2.status, 200);

        // Concurrent saveGrade vs teacher replacement for PHYSICS in 10A2
        const oldPhysicsSession = teacherActors.get("PHYSICS")!.session;
        const [replaceRes, concurrentSaveRes] = await Promise.all([
          teachingAssignmentsPut(
            makeReq(
              "/api/teaching-assignments",
              adminSession,
              {
                method: "PUT",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  schoolYear: "2026-2027",
                  classId: id10A2,
                  subject: "PHYSICS",
                  teacherId: extraPhysicsTeacherId,
                  expectedRevision: 1,
                }),
              },
              true,
            ),
          ),
          gradeStudentPatch(
            makeReq(
              `/api/gradebooks/${id10A2}/terms/1/students/${stu2Id}`,
              oldPhysicsSession,
              {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  expectedRevision: 0,
                  scores: { oral: 9 },
                }),
              },
              true,
              `k-race-phys-${runTag}`,
            ),
            {
              params: Promise.resolve({
                classId: id10A2,
                term: "1",
                studentId: stu2Id,
              }),
            },
          ),
        ]);
        assert.equal(replaceRes.status, 200);
        // Old teacher either committed cleanly BEFORE replacement (200) or was blocked AFTER (403)
        assert.ok([200, 403].includes(concurrentSaveRes.status));
        // Any subsequent write by old teacher on replaced class 10A2 MUST be 403, while 10A1 remains allowed
        const afterReplaceRes = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A2}/terms/1/students/${stu2Id}`,
            oldPhysicsSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { oral: 5 },
              }),
            },
            true,
            `k-after-repl-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A2,
              term: "1",
              studentId: stu2Id,
            }),
          },
        );
        assert.equal(afterReplaceRes.status, 403);

        const stillAssigned10A1Res = await gradeStudentPatch(
          makeReq(
            `/api/gradebooks/${id10A1}/terms/1/students/${stu1Id}`,
            oldPhysicsSession,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                scores: { oral: 5 },
              }),
            },
            true,
            `k-after-repl-10a1-${runTag}`,
          ),
          {
            params: Promise.resolve({
              classId: id10A1,
              term: "1",
              studentId: stu1Id,
            }),
          },
        );
        assert.equal(stillAssigned10A1Res.status, 200);
      },
    );

    // Unused type guard
    const _typeCheck: TermGradeSnapshotDto | null = null;
    assert.equal(_typeCheck, null);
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
