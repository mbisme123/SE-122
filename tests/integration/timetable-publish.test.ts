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
  type SubjectCode,
} from "../../src/contracts/grades.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  DEFAULT_PERIOD_BELLS,
  GRADE_LEVELS,
  type PlanGradeSlot,
  type PlanQuota,
  type TimetablePlanDto,
} from "../../src/contracts/timetable.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { createPostgresTimetableStore } from "../../src/modules/timetable/infrastructure/postgres.ts";
import {
  TimetableError,
  generateTimetableDraft as generateTimetableDraftUseCase,
} from "../../src/modules/timetable/public.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { seedSyntheticTeacher } from "../fixtures/roster-helpers.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const { GET: timetablesGet, PUT: timetablesPut } =
  await import("../../src/app/api/timetables/route.ts");
const { POST: timetablesGeneratePost } =
  await import("../../src/app/api/timetables/generate/route.ts");
const { POST: timetablesPublishPost } =
  await import("../../src/app/api/timetables/publish/route.ts");
const { PUT: teachingAssignmentsPut } =
  await import("../../src/app/api/teaching-assignments/route.ts");

function makeSessionToken() {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const handshakeHash = createHash("sha256")
    .update(`handshake:${token}`, "utf8")
    .digest("hex");
  return { token, hash, handshakeHash };
}

test("T26 Step 5: draft management, locked-slot protection, generation race, concurrent publish, assignment sync/conflict, and archived teacher warning", async () => {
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
  const createdTeacherIds: string[] = [];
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

    // Clean any pre-existing timetable versions in test DB for 2026-2027 so test owns clean state
    await admin.query(
      "DELETE FROM public.timetable_events WHERE school_year = $1",
      [GRADEBOOK_SCHOOL_YEAR],
    );
    await admin.query(
      "DELETE FROM public.timetable_versions WHERE school_year = $1",
      [GRADEBOOK_SCHOOL_YEAR],
    );

    const issuer = `https://timetable-publish-int.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const staffNoPermSession = makeSessionToken();
    const studentSession = makeSessionToken();

    const usersSpec = [
      {
        sub: `admin-${runTag}`,
        role: "staff" as const,
        name: "Admin TT5",
        sess: adminSession,
      },
      {
        sub: `noperm-${runTag}`,
        role: "staff" as const,
        name: "Staff NoPerm",
        sess: staffNoPermSession,
      },
      {
        sub: `stu-${runTag}`,
        role: "student" as const,
        name: "Student TT5",
        sess: studentSession,
      },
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
       VALUES ($1, 'students:manage', 'tt-pub-int')`,
      [adminUserId],
    );

    const teacherBySubject = new Map<SubjectCode, string>();
    for (const subj of SUBJECT_CODES) {
      const tId = await seedSyntheticTeacher(admin, {
        code: `GV5-${subj}-${runTag}`,
        email: `gv5-${subj.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `GV5 ${subj} ${runTag}`,
        subject: subj,
      });
      createdTeacherIds.push(tId);
      teacherBySubject.set(subj, tId);
    }
    const extraMathTeacherId = await seedSyntheticTeacher(admin, {
      code: `GV5-MATH2-${runTag}`,
      email: `gv5-math2-${runTag}@example.invalid`,
      fullName: `GV5 Toán Riêng ${runTag}`,
      subject: "Toán",
    });
    createdTeacherIds.push(extraMathTeacherId);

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

    function makeReq(
      path: string,
      actor: { token: string; hash: string } | null,
      init: RequestInit = {},
      withCsrf = false,
      badOrigin = false,
    ): NextRequest {
      const headers = new Headers(init.headers);
      if (actor) {
        headers.set("cookie", `doan2_session=${actor.token}`);
      }
      if (withCsrf && actor) {
        headers.set(
          "origin",
          badOrigin ? "https://evil.invalid" : authConfig.appUrl.origin,
        );
        headers.set("x-csrf-token", csrfToken(actor.hash, authConfig));
      }
      return new NextRequest(new URL(path, authConfig.appUrl), {
        method: init.method ?? "GET",
        headers,
        body: init.body,
      });
    }

    // Assign all 36 slots
    for (const cls of classesRes.rows) {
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
                classId: cls.id,
                subject,
                teacherId: teacherBySubject.get(subject)!,
                expectedRevision: 0,
              }),
            },
            true,
          ),
        );
        assert.equal(res.status, 200);
      }
    }

    // 1. Auth & CSRF checks
    assert.equal(
      (await timetablesGet(makeReq("/api/timetables?term=1", null))).status,
      401,
    );
    assert.equal(
      (await timetablesGet(makeReq("/api/timetables?term=1", studentSession)))
        .status,
      403,
    );
    assert.equal(
      (
        await timetablesGet(
          makeReq("/api/timetables?term=1", staffNoPermSession),
        )
      ).status,
      403,
    );

    const get1 = await timetablesGet(
      makeReq("/api/timetables?term=1", adminSession),
    );
    assert.equal(get1.status, 200);
    let draft = (await get1.json()).data as TimetablePlanDto;
    assert.equal(draft.revision, 1);
    const firstDraft = draft;

    // Missing CSRF or bad origin on PUT/POST -> 403
    assert.equal(
      (
        await timetablesPublishPost(
          makeReq(
            "/api/timetables/publish",
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                schoolYear: GRADEBOOK_SCHOOL_YEAR,
                term: 1,
                expectedVersionId: draft.versionId,
                expectedRevision: draft.revision,
              }),
            },
            false,
          ),
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await timetablesPublishPost(
          makeReq(
            "/api/timetables/publish",
            adminSession,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                schoolYear: GRADEBOOK_SCHOOL_YEAR,
                term: 1,
                expectedVersionId: draft.versionId,
                expectedRevision: draft.revision,
              }),
            },
            true,
            true,
          ),
        )
      ).status,
      403,
    );

    // Incomplete draft cannot be published (422)
    const emptyPubRes = await timetablesPublishPost(
      makeReq(
        "/api/timetables/publish",
        adminSession,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 1,
            expectedVersionId: draft.versionId,
            expectedRevision: draft.revision,
          }),
        },
        true,
      ),
    );
    assert.equal(emptyPubRes.status, 422);

    // 2. Configure 30 slots/week (Mon-Fri, S1-S4 & C1-C2) + 5 periods/subject + 1 locked Math lesson on 10A1 S1 Mon
    const activeDays = [2, 3, 4, 5, 6];
    const gradeSlots: PlanGradeSlot[] = [];
    for (const gradeLevel of GRADE_LEVELS) {
      for (const day of activeDays) {
        for (const period of [1, 2, 3, 4]) {
          gradeSlots.push({ gradeLevel, day, shift: "AM", period });
        }
        for (const period of [1, 2]) {
          gradeSlots.push({ gradeLevel, day, shift: "PM", period });
        }
      }
    }
    const quotas: PlanQuota[] = GRADE_LEVELS.flatMap((gradeLevel) =>
      SUBJECT_CODES.map((subjectCode) => ({
        gradeLevel,
        subjectCode,
        weeklyPeriods: 5,
      })),
    );

    const saveCfgRes = await timetablesPut(
      makeReq(
        "/api/timetables",
        adminSession,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 1,
            expectedVersionId: draft.versionId,
            expectedRevision: draft.revision,
            activeDays,
            periods: DEFAULT_PERIOD_BELLS,
            gradeSlots,
            quotas,
            lessons: [
              {
                classId: id10A1,
                day: 2,
                shift: "AM",
                period: 1,
                subjectCode: "MATH",
                locked: true,
              },
            ],
          }),
        },
        true,
      ),
    );
    assert.equal(saveCfgRes.status, 200);
    draft = (await saveCfgRes.json()).data as TimetablePlanDto;
    assert.equal(draft.lessons.length, 1);
    assert.equal(draft.lessons[0]?.locked, true);

    // 3. Locked-slot conflict: trying to remove Mon S1 from grade 10 while 10A1 S1 is locked -> 409 LOCKED_SLOT_CONFLICT
    const lockConflictRes = await timetablesPut(
      makeReq(
        "/api/timetables",
        adminSession,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 1,
            expectedVersionId: draft.versionId,
            expectedRevision: draft.revision,
            activeDays,
            periods: DEFAULT_PERIOD_BELLS,
            gradeSlots: gradeSlots.filter(
              (gs) =>
                !(
                  gs.gradeLevel === 10 &&
                  gs.day === 2 &&
                  gs.shift === "AM" &&
                  gs.period === 1
                ),
            ),
            quotas,
            lessons: draft.lessons.map((l) => ({
              classId: l.classId,
              day: l.day,
              shift: l.shift,
              period: l.period,
              subjectCode: l.subjectCode,
              locked: l.locked,
            })),
          }),
        },
        true,
      ),
    );
    assert.equal(lockConflictRes.status, 409);
    const lockConflictBody = await lockConflictRes.json();
    assert.equal(lockConflictBody.error.code, "LOCKED_SLOT_CONFLICT");

    // 4. Generate failure (when infeasible) must NOT overwrite existing draft
    // Test concurrent assignment modification during generate using test hook -> 409 REVISION_CONFLICT
    const adminCtx: RequestContext = {
      actor: {
        id: adminUserId,
        role: "staff",
        permissions: ["students:manage"],
      },
      sessionBindingHash: adminSession.hash,
      requestId: randomUUID(),
      now,
    };
    const raceStore = createPostgresTimetableStore(runtime, {
      beforeGenerationCommit: async () => {
        await admin.query(
          `UPDATE public.teaching_assignments
              SET revision = revision + 1
            WHERE school_year = $1
              AND class_id = $2
              AND subject_code = 'MATH'
              AND is_legacy = false`,
          [GRADEBOOK_SCHOOL_YEAR, id10A2],
        );
      },
    });
    await assert.rejects(
      () =>
        generateTimetableDraftUseCase(
          adminCtx,
          {
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 1,
            expectedVersionId: draft.versionId,
            expectedRevision: draft.revision,
          },
          { store: raceStore },
        ),
      (err: unknown) =>
        err instanceof TimetableError && err.code === "REVISION_CONFLICT",
    );
    // Draft revision and locked lesson remained untouched after aborted race
    const afterRaceDraft = (
      await (
        await timetablesGet(makeReq("/api/timetables?term=1", adminSession))
      ).json()
    ).data as TimetablePlanDto;
    assert.equal(afterRaceDraft.revision, draft.revision);
    assert.equal(afterRaceDraft.lessons.length, 1);

    // 5. Generate full 180-lesson timetable via HTTP API
    const genRes = await timetablesGeneratePost(
      makeReq(
        "/api/timetables/generate",
        adminSession,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 1,
            expectedVersionId: draft.versionId,
            expectedRevision: draft.revision,
          }),
        },
        true,
      ),
    );
    assert.equal(genRes.status, 200);
    draft = (await genRes.json()).data as TimetablePlanDto;
    assert.equal(draft.lessons.length, 180);
    assert.equal(draft.publishIssues.length, 0);

    // 6. Concurrent publish with identical expectedRevision -> exactly one 200, one 409!
    const [pubA, pubB] = await Promise.all([
      timetablesPublishPost(
        makeReq(
          "/api/timetables/publish",
          adminSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: GRADEBOOK_SCHOOL_YEAR,
              term: 1,
              expectedVersionId: draft.versionId,
              expectedRevision: draft.revision,
            }),
          },
          true,
        ),
      ),
      timetablesPublishPost(
        makeReq(
          "/api/timetables/publish",
          adminSession,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              schoolYear: GRADEBOOK_SCHOOL_YEAR,
              term: 1,
              expectedVersionId: draft.versionId,
              expectedRevision: draft.revision,
            }),
          },
          true,
        ),
      ),
    ]);
    const pubStatuses = [pubA.status, pubB.status].sort();
    assert.deepEqual(pubStatuses, [200, 409]);

    const publishedPlanRes = await timetablesGet(
      makeReq("/api/timetables?term=1", adminSession),
    );
    const afterPubPlan = (await publishedPlanRes.json())
      .data as TimetablePlanDto;
    assert.ok(afterPubPlan.publishedVersion);
    // A new draft can reuse revision 1, but never the previous draft's ID.
    assert.notEqual(afterPubPlan.versionId, firstDraft.versionId);
    assert.equal(afterPubPlan.revision, firstDraft.revision);
    const mutate = (path: string, body: Record<string, unknown>) => {
      const req = makeReq(
        path,
        adminSession,
        {
          method: path === "/api/timetables" ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ term: 1, ...body }),
        },
        true,
      );
      return path === "/api/timetables"
        ? timetablesPut(req)
        : path.endsWith("publish")
          ? timetablesPublishPost(req)
          : timetablesGeneratePost(req);
    };
    const old = {
      expectedVersionId: firstDraft.versionId,
      expectedRevision: firstDraft.revision,
    };
    const current = {
      expectedVersionId: afterPubPlan.versionId,
      expectedRevision: afterPubPlan.revision,
    };
    const clone = { cloneFromVersionId: afterPubPlan.publishedVersion!.id };
    const put = (body: Record<string, unknown>) =>
      mutate("/api/timetables", body);
    assert.equal(
      (await put({ ...clone, expectedVersionId: current.expectedVersionId }))
        .status,
      400,
    );
    assert.equal((await put({ ...clone, expectedRevision: 1 })).status, 400);
    assert.equal((await put({ ...clone, ...old })).status, 409);
    assert.equal(
      (await put({ ...clone, ...current, expectedRevision: 2 })).status,
      409,
    );
    assert.equal(
      (await put({ ...current, cloneFromVersionId: current.expectedVersionId }))
        .status,
      400,
    );
    assert.equal(
      (
        await put({
          ...old,
          activeDays,
          periods: DEFAULT_PERIOD_BELLS,
          gradeSlots,
          quotas,
          lessons: [],
        })
      ).status,
      409,
    );
    assert.equal((await mutate("/api/timetables/generate", old)).status, 409);
    assert.equal((await mutate("/api/timetables/publish", old)).status, 409);
    const republish = () => mutate("/api/timetables/publish", current);
    const results = await Promise.all([republish(), republish()]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const latest = (
      await (
        await timetablesGet(makeReq("/api/timetables?term=1", adminSession))
      ).json()
    ).data as TimetablePlanDto;
    assert.equal(latest.lessons.length, 180);
    const prevPubId = latest.publishedVersion!.id;

    // 7. Reassign 10A2 MATH from teacher-MATH to extraMathTeacherId -> conflict-free!
    // Must sync published timetable into a new published version & mark draft stale
    const current10A2MathAsg = afterPubPlan.assignments.find(
      (a) => a.classId === id10A2 && a.subjectCode === "MATH",
    )!;
    const conflictFreeReassign = await teachingAssignmentsPut(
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
            expectedRevision: current10A2MathAsg.revision,
          }),
        },
        true,
      ),
    );
    assert.equal(conflictFreeReassign.status, 200);

    const afterSyncPlan = (
      await (
        await timetablesGet(makeReq("/api/timetables?term=1", adminSession))
      ).json()
    ).data as TimetablePlanDto;
    assert.equal(afterSyncPlan.staleAssignments, true);
    assert.ok(afterSyncPlan.publishedVersion);
    assert.notEqual(afterSyncPlan.publishedVersion!.id, prevPubId);
    assert.ok(afterSyncPlan.archivedVersions.some((v) => v.id === prevPubId));

    // 8. Deterministic Term 2 conflict test:
    // 10A1 (teacher-MATH) and 10A2 (extraMathTeacherId) BOTH have MATH at Mon S1 (day=2, shift='AM', period=1).
    // Trying to assign teacher-MATH back to 10A2 MATH MUST fail 409 TIMETABLE_CONFLICT and roll back.
    const t2DraftRes = await timetablesGet(
      makeReq("/api/timetables?term=2", adminSession),
    );
    assert.equal(t2DraftRes.status, 200);
    const t2Draft = (await t2DraftRes.json()).data as TimetablePlanDto;

    const id11A1 = classByCode.get("11A1")!.id;
    const id11A2 = classByCode.get("11A2")!.id;
    const id12A1 = classByCode.get("12A1")!.id;
    const id12A2 = classByCode.get("12A2")!.id;

    const t2Slots: PlanGradeSlot[] = [
      { gradeLevel: 10, day: 2, shift: "AM", period: 1 },
      { gradeLevel: 10, day: 2, shift: "AM", period: 2 },
      { gradeLevel: 10, day: 2, shift: "AM", period: 3 },
      { gradeLevel: 11, day: 3, shift: "AM", period: 1 },
      { gradeLevel: 11, day: 3, shift: "AM", period: 2 },
      { gradeLevel: 12, day: 4, shift: "AM", period: 1 },
      { gradeLevel: 12, day: 4, shift: "AM", period: 2 },
    ];
    const t2Quotas: PlanQuota[] = GRADE_LEVELS.flatMap((gradeLevel) =>
      SUBJECT_CODES.map((subjectCode) => ({
        gradeLevel,
        subjectCode,
        weeklyPeriods:
          gradeLevel === 10
            ? subjectCode === "MATH" ||
              subjectCode === "PHYSICS" ||
              subjectCode === "CHEMISTRY"
              ? 1
              : 0
            : subjectCode === "MATH" || subjectCode === "PHYSICS"
              ? 1
              : 0,
      })),
    );
    const t2Lessons = [
      { classId: id10A1, day: 2, shift: "AM", period: 1, subjectCode: "MATH" },
      {
        classId: id10A1,
        day: 2,
        shift: "AM",
        period: 2,
        subjectCode: "PHYSICS",
      },
      {
        classId: id10A1,
        day: 2,
        shift: "AM",
        period: 3,
        subjectCode: "CHEMISTRY",
      },
      { classId: id10A2, day: 2, shift: "AM", period: 1, subjectCode: "MATH" },
      {
        classId: id10A2,
        day: 2,
        shift: "AM",
        period: 2,
        subjectCode: "CHEMISTRY",
      },
      {
        classId: id10A2,
        day: 2,
        shift: "AM",
        period: 3,
        subjectCode: "PHYSICS",
      },
      { classId: id11A1, day: 3, shift: "AM", period: 1, subjectCode: "MATH" },
      {
        classId: id11A1,
        day: 3,
        shift: "AM",
        period: 2,
        subjectCode: "PHYSICS",
      },
      {
        classId: id11A2,
        day: 3,
        shift: "AM",
        period: 1,
        subjectCode: "PHYSICS",
      },
      { classId: id11A2, day: 3, shift: "AM", period: 2, subjectCode: "MATH" },
      { classId: id12A1, day: 4, shift: "AM", period: 1, subjectCode: "MATH" },
      {
        classId: id12A1,
        day: 4,
        shift: "AM",
        period: 2,
        subjectCode: "PHYSICS",
      },
      {
        classId: id12A2,
        day: 4,
        shift: "AM",
        period: 1,
        subjectCode: "PHYSICS",
      },
      { classId: id12A2, day: 4, shift: "AM", period: 2, subjectCode: "MATH" },
    ];

    const saveT2Res = await timetablesPut(
      makeReq(
        "/api/timetables",
        adminSession,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 2,
            expectedVersionId: t2Draft.versionId,
            expectedRevision: t2Draft.revision,
            activeDays: [2, 3, 4],
            periods: DEFAULT_PERIOD_BELLS,
            gradeSlots: t2Slots,
            quotas: t2Quotas,
            lessons: t2Lessons,
          }),
        },
        true,
      ),
    );
    assert.equal(saveT2Res.status, 200);
    const t2Saved = (await saveT2Res.json()).data as TimetablePlanDto;

    const pubT2Res = await timetablesPublishPost(
      makeReq(
        "/api/timetables/publish",
        adminSession,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            term: 2,
            expectedVersionId: t2Saved.versionId,
            expectedRevision: t2Saved.revision,
          }),
        },
        true,
      ),
    );
    assert.equal(pubT2Res.status, 200);
    const t2Published = (await pubT2Res.json()).data as TimetablePlanDto;

    const asg10A2Math = t2Published.assignments.find(
      (a) => a.classId === id10A2 && a.subjectCode === "MATH",
    )!;
    assert.equal(asg10A2Math.teacherId, extraMathTeacherId);

    const conflictReassign = await teachingAssignmentsPut(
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
            teacherId: teacherBySubject.get("MATH")!,
            expectedRevision: asg10A2Math.revision,
          }),
        },
        true,
      ),
    );
    assert.equal(conflictReassign.status, 409);
    const conflictErr = await conflictReassign.json();
    assert.equal(conflictErr.error.code, "TIMETABLE_CONFLICT");

    // Verify 10A2 assignment rolled back and remains extraMathTeacherId
    const checkPlan = (
      await (
        await timetablesGet(makeReq("/api/timetables?term=2", adminSession))
      ).json()
    ).data as TimetablePlanDto;
    assert.equal(
      checkPlan.assignments.find(
        (a) => a.classId === id10A2 && a.subjectCode === "MATH",
      )?.teacherId,
      extraMathTeacherId,
    );

    // 9. Archive extraMathTeacherId -> staff workspace shows warning and "Chờ phân công lại" on affected cells
    await admin.query(
      "UPDATE public.thpt_students SET status = 'archived' WHERE id = $1",
      [extraMathTeacherId],
    );
    const archivedWarnRes = await timetablesGet(
      makeReq("/api/timetables?term=1", adminSession),
    );
    assert.equal(archivedWarnRes.status, 200);
    const archivedWarnDto = (await archivedWarnRes.json())
      .data as TimetablePlanDto;
    assert.ok(
      archivedWarnDto.warnings.some((w) => w.includes("ngừng hoạt động")),
    );
    assert.ok(
      archivedWarnDto.lessons.some(
        (l) =>
          l.classId === id10A2 &&
          l.subjectCode === "MATH" &&
          !l.teacherActive &&
          l.teacherName === "Chờ phân công lại",
      ),
    );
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
        [GRADEBOOK_SCHOOL_YEAR, createdUserIds, createdTeacherIds],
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
    if (createdTeacherIds.length > 0) {
      await admin
        .query("DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])", [
          createdTeacherIds,
        ])
        .catch(() => {});
    }
    if (createdUserIds.length > 0) {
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
