import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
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
import { resolveSession } from "../../src/server/composition/identity.ts";
import { processPendingKeycloakDeactivations } from "../../src/server/composition/student-management.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { createPostgresStudentManagementStore } from "../../src/modules/student-management/infrastructure/postgres.ts";
import {
  assignHomeroomTeacherDirect,
  cleanupRosterTestArtifacts,
  seedSyntheticStudent,
  seedSyntheticTeacher,
} from "../fixtures/roster-helpers.ts";
import { createSyntheticAvatar } from "../fixtures/t23-helpers.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const { GET: studentsGet, POST: studentsPost } =
  await import("../../src/app/api/students/route.ts");
const { PATCH: studentPatch } =
  await import("../../src/app/api/students/[id]/route.ts");
const { POST: studentProvisionPost } =
  await import("../../src/app/api/students/[id]/account-provisioning/route.ts");
const { POST: studentArchivePost } =
  await import("../../src/app/api/students/[id]/archive/route.ts");
const { POST: studentArchiveRetryPost } =
  await import("../../src/app/api/students/[id]/archive/keycloak-retries/route.ts");

const { GET: classesGet } = await import("../../src/app/api/classes/route.ts");
const { GET: classRosterGet } =
  await import("../../src/app/api/classes/[id]/roster/route.ts");
const { POST: enrollmentsPost } =
  await import("../../src/app/api/classes/[id]/enrollments/route.ts");
const { POST: removalPost } =
  await import("../../src/app/api/classes/[id]/enrollments/[studentId]/removals/route.ts");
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

type MockKcUser = {
  id: string;
  username: string;
  email: string;
  enabled: boolean;
  attributes: Record<string, string[]>;
  sessionsRevoked: number;
};

async function startMockKeycloakServer(realm: string) {
  const users = new Map<string, MockKcUser>();
  let mode: "ok" | "outage_503" | "lost_ack_disable" = "ok";
  let disableCalls = 0;

  async function readJson(
    req: IncomingMessage,
  ): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  const server = createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (
        req.method === "POST" &&
        url.pathname === `/realms/${realm}/protocol/openid-connect/token`
      ) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ access_token: "mock-token", expires_in: 300 }),
        );
        return;
      }

      if (mode === "outage_503") {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "mock_outage" }));
        return;
      }

      const prefix = `/admin/realms/${realm}`;
      if (req.method === "GET" && url.pathname === `${prefix}/users`) {
        const email = url.searchParams.get("email");
        const username = url.searchParams.get("username");
        const found = Array.from(users.values()).filter(
          (u) =>
            (email && u.email === email) ||
            (username && u.username === username),
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(found));
        return;
      }

      if (req.method === "POST" && url.pathname === `${prefix}/users`) {
        const body = await readJson(req);
        const id = `kc-${randomUUID()}`;
        const email = String(body.email ?? "");
        const attrs = (body.attributes ?? {}) as Record<string, string[]>;
        users.set(id, {
          id,
          username: String(body.username ?? email),
          email,
          enabled: Boolean(body.enabled ?? true),
          attributes: attrs,
          sessionsRevoked: 0,
        });
        res.writeHead(201, {
          Location: `${prefix}/users/${id}`,
        });
        res.end();
        return;
      }

      const userMatch = /^\/admin\/realms\/([^/]+)\/users\/([^/]+)$/.exec(
        url.pathname,
      );
      if (userMatch) {
        const sub = decodeURIComponent(userMatch[2]!);
        const u = users.get(sub);
        if (!u) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(u));
          return;
        }
        if (req.method === "PUT") {
          disableCalls += 1;
          const body = await readJson(req);
          if (typeof body.enabled === "boolean") {
            u.enabled = body.enabled;
          }
          if (mode === "lost_ack_disable") {
            res.writeHead(500);
            res.end();
            return;
          }
          res.writeHead(204);
          res.end();
          return;
        }
      }

      const roleAvailMatch =
        /^\/admin\/realms\/([^/]+)\/users\/([^/]+)\/role-mappings\/realm\/available$/.exec(
          url.pathname,
        );
      if (roleAvailMatch && req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify([
            { id: "r-stu", name: "student" },
            { id: "r-tch", name: "teacher" },
          ]),
        );
        return;
      }

      const roleMatch =
        /^\/admin\/realms\/([^/]+)\/users\/([^/]+)\/role-mappings\/realm$/.exec(
          url.pathname,
        );
      if (roleMatch) {
        if (req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify([]));
          return;
        }
        if (req.method === "POST") {
          res.writeHead(204);
          res.end();
          return;
        }
      }

      const logoutMatch =
        /^\/admin\/realms\/([^/]+)\/users\/([^/]+)\/logout$/.exec(url.pathname);
      if (logoutMatch && req.method === "POST") {
        const sub = decodeURIComponent(logoutMatch[2]!);
        const u = users.get(sub);
        if (!u) {
          res.writeHead(404);
          res.end();
          return;
        }
        u.sessionsRevoked += 1;
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    },
  );

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Mock Keycloak failed to bind");
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    users,
    getDisableCalls: () => disableCalls,
    setMode(next: "ok" | "outage_503" | "lost_ack_disable") {
      mode = next;
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("profile maintenance integration: edit, class removal/transfer, archive, app revocation, and Keycloak deactivation/retry", async (t) => {
  const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const databaseUrl = process.env.TEST_DATABASE_URL;
  assert.ok(migrationUrl && databaseUrl, "Test DB env vars are required");
  validateLabUrls(migrationUrl, databaseUrl, "doan2_identity_test");

  const storageRoot = await mkdtemp(join(tmpdir(), "doan2-pm-int-"));
  const previousStorage = process.env.DOCUMENT_STORAGE_ROOT;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  const previousKcBaseUrl = process.env.KEYCLOAK_ADMIN_BASE_URL;

  const authConfig = readAuthConfig();
  const realm = process.env.KEYCLOAK_REALM ?? "doan2-lab";
  const mockKc = await startMockKeycloakServer(realm);

  process.env.DOCUMENT_STORAGE_ROOT = storageRoot;
  process.env.DATABASE_URL = databaseUrl;
  process.env.KEYCLOAK_ADMIN_BASE_URL = mockKc.baseUrl;

  const admin = new Pool({ connectionString: migrationUrl });
  await migrate(admin);
  await provisionLab(migrationUrl, databaseUrl);
  const runtime = new Pool({ connectionString: databaseUrl });

  const runTag = randomUUID().slice(0, 8);
  const now = new Date();
  const createdUserIds: string[] = [];
  const createdStudentIds: string[] = [];
  const createdRosterImportIds: string[] = [];

  try {
    const admin1Session = makeSessionToken();
    const admin2Session = makeSessionToken();
    const staffNoPermSession = makeSessionToken();
    const issuer = authConfig.issuer;

    const usersRes = await admin.query<{ id: string; subject: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES
         ($1, $2, 'PM Admin 1', 'staff', $5),
         ($1, $3, 'PM Admin 2', 'staff', $5),
         ($1, $4, 'PM Staff Plain', 'staff', $5)
       RETURNING id, subject`,
      [
        issuer,
        `pm-admin1-${runTag}`,
        `pm-admin2-${runTag}`,
        `pm-staff-${runTag}`,
        now,
      ],
    );
    const userBySub = new Map(usersRes.rows.map((r) => [r.subject, r.id]));
    for (const id of userBySub.values()) createdUserIds.push(id);

    const admin1Id = userBySub.get(`pm-admin1-${runTag}`)!;
    const admin2Id = userBySub.get(`pm-admin2-${runTag}`)!;
    const plainStaffId = userBySub.get(`pm-staff-${runTag}`)!;
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 'pm-int'), ($2, 'students:manage', 'pm-int')`,
      [admin1Id, admin2Id],
    );

    const expiresAt = new Date(now.getTime() + 60 * 60_000);
    for (const [sub, sess] of [
      [`pm-admin1-${runTag}`, admin1Session],
      [`pm-admin2-${runTag}`, admin2Session],
      [`pm-staff-${runTag}`, staffNoPermSession],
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
    const classRows = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code
       FROM public.thpt_classes
       WHERE school_year = '2026-2027' AND roster_managed = true`,
    );
    const classIdByCode = new Map(
      classRows.rows.map((r) => [r.class_code, r.id]),
    );
    const id10A1 = classIdByCode.get("10A1")!;
    const id10A2 = classIdByCode.get("10A2")!;

    const teacher1Id = await seedSyntheticTeacher(admin, {
      code: `GV-PM1-${runTag}`,
      email: `gv-pm1-${runTag}@example.invalid`,
      fullName: "Cô Giáo Một",
      subject: "Toán",
      classCode: "10A1",
      schoolYear: "2026-2027",
      gradeLevel: 10,
    });
    const teacher2Id = await seedSyntheticTeacher(admin, {
      code: `GV-PM2-${runTag}`,
      email: `gv-pm2-${runTag}@example.invalid`,
      fullName: "Thầy Giáo Hai",
      subject: "Văn",
      classCode: "10A2",
      schoolYear: "2026-2027",
      gradeLevel: 10,
    });
    createdStudentIds.push(teacher1Id, teacher2Id);

    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A1",
      schoolYear: "2026-2027",
      teacherId: teacher1Id,
      actorUserId: admin1Id,
    });
    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A2",
      schoolYear: "2026-2027",
      teacherId: teacher2Id,
      actorUserId: admin1Id,
    });

    await t.test(
      "runtime DB role cannot directly update status or users.active",
      async () => {
        await assert.rejects(
          runtime.query(
            "UPDATE public.thpt_students SET status = 'archived' WHERE id = $1",
            [teacher1Id],
          ),
          /permission denied/i,
        );
        await assert.rejects(
          runtime.query(
            "UPDATE public.users SET active = false WHERE id = $1",
            [plainStaffId],
          ),
          /permission denied/i,
        );
        const functionPermissions = await runtime.query(
          `SELECT has_function_privilege(current_user, 'public.deactivate_archived_profile_user(uuid,uuid)', 'EXECUTE') AS arbitrary_account,
                  has_function_privilege(current_user, 'public.archive_thpt_student_profile(uuid,integer,uuid,text,timestamptz)', 'EXECUTE') AS profile_only,
                  has_function_privilege(current_user, 'public.archive_thpt_profile_with_account(uuid,integer,uuid,text,timestamptz)', 'EXECUTE') AS scoped_archive`,
        );
        assert.deepEqual(functionPermissions.rows[0], {
          arbitrary_account: false,
          profile_only: false,
          scoped_archive: true,
        });
      },
    );

    // Create two students in 10A1 via POST /api/students
    const stu1Form = new FormData();
    stu1Form.set("studentCode", `00PM1-${runTag}`);
    stu1Form.set("email", `pm-s1-${runTag}@example.invalid`);
    stu1Form.set("fullName", "Học Sinh Một");
    stu1Form.set("birthYear", "2010");
    stu1Form.set("gender", "nam");
    stu1Form.set("classCode", "10A1");
    stu1Form.set("schoolYear", "2026-2027");
    stu1Form.set(
      "avatar",
      new File([new Uint8Array(jpgBytes)], "s1.jpg", { type: "image/jpeg" }),
    );
    const s1Create = await studentsPost(
      makeReq(
        "/api/students",
        admin1Session,
        { method: "POST", body: stu1Form },
        true,
      ),
    );
    assert.equal(s1Create.status, 201);
    const stu1 = (await s1Create.json()).data;
    createdStudentIds.push(stu1.id);

    const legacyStudentId = await seedSyntheticStudent(admin, {
      code: `LEG-PM-${runTag}`,
      fullName: "Học Sinh Cũ Không Email",
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2025-2026",
    });
    await admin.query(
      "UPDATE public.thpt_students SET email = NULL, email_normalized = NULL, birth_year = NULL, gender = NULL WHERE id = $1",
      [legacyStudentId],
    );
    createdStudentIds.push(legacyStudentId);

    await t.test(
      "Slice A: profile edit for student, teacher, legacy record, duplicate email, locked fields, conflict, and clean audit",
      async () => {
        // Locked fields -> 422 / 409 AVATAR_LOCKED
        const avatarAttempt = await studentPatch(
          makeReq(
            `/api/students/${stu1.id}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                avatarStorageKey: "x",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(avatarAttempt.status, 409);
        assert.equal((await avatarAttempt.json()).error.code, "AVATAR_LOCKED");

        const lockedAttempt = await studentPatch(
          makeReq(
            `/api/students/${stu1.id}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                studentCode: "NEWCODE",
                classCode: "10A2",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(lockedAttempt.status, 422);
        const lockedBody = await lockedAttempt.json();
        assert.ok(lockedBody.error.fieldErrors.studentCode);
        assert.ok(lockedBody.error.fieldErrors.classCode);

        // Duplicate email case-insensitive
        const dupEmail = await studentPatch(
          makeReq(
            `/api/students/${stu1.id}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                email: `GV-PM1-${runTag}@example.invalid`.toUpperCase(),
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(dupEmail.status, 409);
        assert.equal((await dupEmail.json()).error.code, "DUPLICATE_EMAIL");

        // Edit stu1 email & name -> rev 0 -> 1
        const editStuOk = await studentPatch(
          makeReq(
            `/api/students/${stu1.id}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                fullName: "Học Sinh Một Mới",
                email: `PM-S1-NEW-${runTag}@example.invalid`,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(editStuOk.status, 200);
        const editedStu = (await editStuOk.json()).data;
        assert.equal(editedStu.fullName, "Học Sinh Một Mới");
        assert.equal(editedStu.revision, 1);

        // Stale revision from admin2 -> 409 CONFLICT
        const staleEdit = await studentPatch(
          makeReq(
            `/api/students/${stu1.id}`,
            admin2Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                fullName: "Xung Đột",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(staleEdit.status, 409);
        const staleError = (await staleEdit.json()).error;
        assert.equal(staleError.code, "CONFLICT");
        assert.equal(staleError.details.serverRecord.id, stu1.id);
        assert.equal(
          staleError.details.serverRecord.avatarUrl,
          `/api/students/${stu1.id}/avatar`,
        );
        for (const internalField of [
          "avatarStorageKey",
          "avatarSha256",
          "emailNormalized",
        ]) {
          assert.equal(
            Object.hasOwn(staleError.details.serverRecord, internalField),
            false,
          );
        }

        // Legacy fixture without T23 fields can still be edited partially
        const editLegacy = await studentPatch(
          makeReq(
            `/api/students/${legacyStudentId}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                fullName: "Học Sinh Cũ Đã Sửa",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: legacyStudentId }) },
        );
        assert.equal(editLegacy.status, 200);
        assert.equal(
          (await editLegacy.json()).data.fullName,
          "Học Sinh Cũ Đã Sửa",
        );

        // Teacher qualification/subject edit updates GVCN card
        const editTeacher = await studentPatch(
          makeReq(
            `/api/students/${teacher1Id}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                subject: "Vật lý",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: teacher1Id }) },
        );
        assert.equal(editTeacher.status, 200);
        const overview = (
          await (
            await classesGet(makeReq("/api/classes", admin1Session))
          ).json()
        ).data;
        const cls10A1 = overview.classes.find(
          (c: { classCode: string }) => c.classCode === "10A1",
        );
        assert.equal(cls10A1.homeroomTeacher.subject, "Vật lý");

        // Verify audit log contains changedFields only and NO email PII
        const auditRes = await admin.query<{
          metadata: Record<string, unknown>;
        }>(
          `SELECT metadata FROM public.student_management_audit_logs
         WHERE student_id = $1 AND action = 'profile_updated'`,
          [stu1.id],
        );
        assert.equal(auditRes.rowCount, 1);
        const serialized = JSON.stringify(auditRes.rows[0]!.metadata);
        assert.equal(serialized.includes("@example.invalid"), false);
        assert.ok(Array.isArray(auditRes.rows[0]!.metadata.changedFields));
      },
    );

    await t.test(
      "Slice B: removal from 20/20 class frees slot, logs removal, allows re-enroll, and invalidates stale CSV previews",
      async () => {
        // Fill remaining slots in 10A1 to reach exact 20/20 capacity
        const roster10A1BeforeFill = (
          await (
            await classRosterGet(
              makeReq(`/api/classes/${id10A1}/roster`, admin1Session),
              { params: Promise.resolve({ id: id10A1 }) },
            )
          ).json()
        ).data;
        const fillersNeeded = Math.max(
          0,
          20 - (roster10A1BeforeFill.classInfo.activeStudentCount as number),
        );
        const fillerIds: string[] = [];
        for (let i = 1; i <= fillersNeeded; i += 1) {
          const sid = await seedSyntheticStudent(admin, {
            code: `PMFILL-${runTag}-${String(i).padStart(2, "0")}`,
            fullName: `Filler ${i}`,
            gradeLevel: 10,
            classCode: "10A1",
            schoolYear: "2026-2027",
          });
          fillerIds.push(sid);
          createdStudentIds.push(sid);
        }

        const poolBackup = await seedSyntheticStudent(admin, {
          code: `PMPOOL-${runTag}`,
          fullName: "Học Sinh Chờ",
          gradeLevel: 10,
          classCode: "CHUA_XEP_10",
          schoolYear: "2026-2027",
        });
        createdStudentIds.push(poolBackup);

        // Remove stu1 from 20/20 10A1 (stu1 currently has revision 1)
        const rmWrongRev = await removalPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments/${stu1.id}/removals`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedStudentRevision: 0,
                reason: "Kiểm tra stale",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1, studentId: stu1.id }) },
        );
        assert.equal(rmWrongRev.status, 409);
        assert.equal((await rmWrongRev.json()).error.code, "CONFLICT");

        // Create CSV preview for 10A2 containing stu1 while stu1 is still in 10A1
        const csvForm = new FormData();
        csvForm.set(
          "file",
          new File(
            [`student_code\n00PM1-${runTag}\n`],
            "stale-after-remove.csv",
            {
              type: "text/csv",
            },
          ),
        );
        const csvPrevRes = await rosterImportsPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports`,
            admin1Session,
            { method: "POST", body: csvForm },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(csvPrevRes.status, 201);
        const csvPrev = (await csvPrevRes.json()).data;
        createdRosterImportIds.push(csvPrev.id);

        // Now remove stu1 from 10A1 cleanly -> 19/20 and stu1 goes to CHUA_XEP_10 (rev 2)
        const rmOk = await removalPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments/${stu1.id}/removals`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedStudentRevision: 1,
                reason: "Chuyển về nhóm chờ",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1, studentId: stu1.id }) },
        );
        assert.equal(rmOk.status, 200);
        const rmData = (await rmOk.json()).data;
        assert.equal(rmData.classInfo.activeStudentCount, 19);
        assert.equal(rmData.unassignedPoolClassCode, "CHUA_XEP_10");
        assert.equal(rmData.transferLog.source, "removal");
        assert.equal(rmData.transferLog.reason, "Chuyển về nhóm chờ");

        // Stale CSV preview on 10A2 must fail because stu1 left 10A1 since preview!
        const staleCsvConfirm = await rosterImportConfirmPost(
          makeReq(
            `/api/classes/${id10A2}/roster-imports/${csvPrev.id}/confirmations`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                confirmedTransferStudentCodes: [`00PM1-${runTag}`],
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2, importId: csvPrev.id }) },
        );
        assert.equal(staleCsvConfirm.status, 409);
        assert.equal(
          (await staleCsvConfirm.json()).error.code,
          "ROSTER_IMPORT_INVALID_STATE",
        );

        // Fill the freed 20th slot in 10A1 with poolBackup
        const fillFreed = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A1}/enrollments`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: poolBackup }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A1 }) },
        );
        assert.equal(fillFreed.status, 201);
        assert.equal(
          (await fillFreed.json()).data.classInfo.activeStudentCount,
          20,
        );

        // Re-enroll stu1 into 10A2
        const reEnroll = await enrollmentsPost(
          makeReq(
            `/api/classes/${id10A2}/enrollments`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ studentId: stu1.id }),
            },
            true,
          ),
          { params: Promise.resolve({ id: id10A2 }) },
        );
        assert.equal(reEnroll.status, 201);
      },
    );

    await t.test(
      "Slices C & D: archive rules, email lock, GVCN block/unblock, immediate app revocation, Keycloak lock & retry",
      async () => {
        // Provision stu1 with Mock Keycloak -> links user_id & locks email
        const provRes = await studentProvisionPost(
          makeReq(
            `/api/students/${stu1.id}/account-provisioning`,
            admin1Session,
            { method: "POST" },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(provRes.status, 200);
        const stu1UserId = (await provRes.json()).data.userId as string;
        createdUserIds.push(stu1UserId);

        // Active student session exists
        const linkedStuSession = makeSessionToken();
        await admin.query(
          `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
          [
            linkedStuSession.hash,
            linkedStuSession.handshakeHash,
            stu1UserId,
            now,
            expiresAt,
          ],
        );
        assert.ok(await resolveSession(linkedStuSession.token, now));

        const catalogBeforeArchive = (
          await (
            await studentsGet(makeReq("/api/students", admin1Session))
          ).json()
        ).data;
        const stu1Revision = catalogBeforeArchive.students.find(
          (s: { id: string }) => s.id === stu1.id,
        ).revision as number;

        // Email update on linked student returns 409 EMAIL_LOCKED
        const emailLockedRes = await studentPatch(
          makeReq(
            `/api/students/${stu1.id}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: stu1Revision,
                email: `blocked-${runTag}@example.invalid`,
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(emailLockedRes.status, 409);
        assert.equal((await emailLockedRes.json()).error.code, "EMAIL_LOCKED");

        // Archiving teacher1 while assigned to 10A1 returns 409 TEACHER_HAS_HOMEROOM
        const teacherBlock = await studentArchivePost(
          makeReq(
            `/api/students/${teacher1Id}/archive`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 1,
                reason: "Nghỉ hưu",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: teacher1Id }) },
        );
        assert.equal(teacherBlock.status, 409);
        const tBlockBody = await teacherBlock.json();
        assert.equal(tBlockBody.error.code, "TEACHER_HAS_HOMEROOM");
        assert.equal(tBlockBody.error.details.classes[0].classCode, "10A1");

        const roster10A2Before = (
          await (
            await classRosterGet(
              makeReq(`/api/classes/${id10A2}/roster`, admin1Session),
              {
                params: Promise.resolve({ id: id10A2 }),
              },
            )
          ).json()
        ).data;

        // Simulate Keycloak outage while archiving stu1 (linked user):
        // App MUST archive + deactivate users.active + delete auth_sessions IMMEDIATELY, leaving retry_required!
        mockKc.setMode("outage_503");
        const archiveWithOutage = await studentArchivePost(
          makeReq(
            `/api/students/${stu1.id}/archive`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: stu1Revision,
                reason: "Chuyển trường",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(archiveWithOutage.status, 200);
        const archivedOutage = (await archiveWithOutage.json()).data;
        assert.equal(archivedOutage.student.status, "archived");
        assert.equal(archivedOutage.releasedClassCode, "10A2");
        assert.equal(archivedOutage.keycloakLockStatus, "retry_required");

        // Immediate app revocation verified!
        assert.equal(await resolveSession(linkedStuSession.token, now), null);
        const userRow = await admin.query<{ active: boolean }>(
          "SELECT active FROM public.users WHERE id = $1",
          [stu1UserId],
        );
        assert.equal(userRow.rows[0]!.active, false);

        // 10A2 roster count dropped by 1
        const roster10A2 = (
          await (
            await classRosterGet(
              makeReq(`/api/classes/${id10A2}/roster`, admin1Session),
              {
                params: Promise.resolve({ id: id10A2 }),
              },
            )
          ).json()
        ).data;
        assert.equal(
          roster10A2.classInfo.activeStudentCount,
          roster10A2Before.classInfo.activeStudentCount - 1,
        );

        // Default GET /api/students hides archived stu1; ?status=archived lists it!
        const activeList = (
          await (
            await studentsGet(makeReq("/api/students", admin1Session))
          ).json()
        ).data;
        assert.equal(
          activeList.students.some((s: { id: string }) => s.id === stu1.id),
          false,
        );
        const archivedList = (
          await (
            await studentsGet(
              makeReq("/api/students?status=archived", admin1Session),
            )
          ).json()
        ).data;
        const foundArchived = archivedList.students.find(
          (s: { id: string }) => s.id === stu1.id,
        );
        assert.ok(foundArchived);
        assert.equal(foundArchived.keycloakLockStatus, "retry_required");

        // Jobs must respect backoff when the periodic worker runs.
        const store = createPostgresStudentManagementStore(runtime);
        const staleAfterMs = 120_000;
        assert.equal(
          (
            await store.listDueDeactivationJobStudentIds(
              new Date(),
              staleAfterMs,
              25,
            )
          ).includes(stu1.id),
          false,
        );
        const retryLock = () =>
          studentArchiveRetryPost(
            makeReq(
              `/api/students/${stu1.id}/archive/keycloak-retries`,
              admin1Session,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({}),
              },
              true,
            ),
            { params: Promise.resolve({ id: stu1.id }) },
          );
        // Keycloak applies the disable but returns an error. The next attempt
        // must detect that the account is already disabled and continue to logout.
        mockKc.setMode("lost_ack_disable");
        const lostAck = await retryLock();
        assert.equal(lostAck.status, 200);
        assert.equal(
          (await lostAck.json()).data.keycloakLockStatus,
          "retry_required",
        );
        const kcUser = Array.from(mockKc.users.values()).find(
          (u) => u.email === `pm-s1-new-${runTag}@example.invalid`,
        )!;
        assert.equal(kcUser.enabled, false);
        assert.equal(kcUser.sessionsRevoked, 0);
        const disableCallsAfterLostAck = mockKc.getDisableCalls();
        await admin.query(
          "UPDATE public.student_account_deactivations SET next_retry_at = now() WHERE student_id = $1",
          [stu1.id],
        );
        const held = await store.claimDeactivationJobTx({
          studentId: stu1.id,
          now: new Date(),
          staleAfterMs,
        });
        assert.ok(held);
        const retryRes = await retryLock();
        assert.equal(retryRes.status, 200);
        assert.equal(
          (await retryRes.json()).data.keycloakLockStatus,
          "processing",
        );
        assert.equal(
          await store.claimDeactivationJobTx({
            studentId: stu1.id,
            now: new Date(),
            staleAfterMs,
          }),
          null,
        );

        // Simulate an interrupted worker, recover the lease, then reject its late result.
        await admin.query(
          "UPDATE public.student_account_deactivations SET updated_at = now() - interval '3 minutes' WHERE student_id = $1",
          [stu1.id],
        );
        mockKc.setMode("ok");
        await processPendingKeycloakDeactivations();
        assert.equal(
          (await store.findStudentById(stu1.id))?.keycloakLockStatus,
          "locked",
        );
        assert.equal(
          await store.markDeactivationJobOutcomeTx({
            jobId: held.id,
            attemptCount: held.attemptCount,
            studentId: stu1.id,
            actorUserId: admin1Id,
            status: "retry_required",
            errorCode: "KEYCLOAK_UNAVAILABLE",
            now: new Date(),
          }),
          false,
        );
        assert.equal(
          (await store.findStudentById(stu1.id))?.keycloakLockStatus,
          "locked",
        );

        assert.equal(kcUser.enabled, false);
        assert.ok(kcUser.sessionsRevoked >= 1);
        assert.equal(mockKc.getDisableCalls(), disableCallsAfterLostAck);

        // Idempotent retry when already locked does NOT invoke Keycloak again
        const callsBefore = mockKc.getDisableCalls();
        const idempotentRetry = await studentArchiveRetryPost(
          makeReq(
            `/api/students/${stu1.id}/archive/keycloak-retries`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({}),
            },
            true,
          ),
          { params: Promise.resolve({ id: stu1.id }) },
        );
        assert.equal(idempotentRetry.status, 200);
        assert.equal(mockKc.getDisableCalls(), callsBefore);

        const unlinked = await seedSyntheticStudent(admin, {
          code: `UNLINKED-${runTag}`,
          fullName: "Unlinked Student",
          gradeLevel: 10,
          classCode: "CHUA_XEP_10",
          schoolYear: "2026-2027",
        });
        createdStudentIds.push(unlinked);
        const provisionerSecret =
          process.env.KEYCLOAK_PROVISIONER_CLIENT_SECRET;
        delete process.env.KEYCLOAK_PROVISIONER_CLIENT_SECRET;
        try {
          const response = await studentArchivePost(
            makeReq(
              `/api/students/${unlinked}/archive`,
              admin1Session,
              {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  expectedRevision: 0,
                  reason: "Test lưu trữ",
                }),
              },
              true,
            ),
            { params: Promise.resolve({ id: unlinked }) },
          );
          assert.equal(response.status, 200);
          const { data } = await response.json();
          assert.equal(data.student.status, "archived");
          assert.equal(data.keycloakLockStatus, "not_applicable");
        } finally {
          if (provisionerSecret !== undefined) {
            process.env.KEYCLOAK_PROVISIONER_CLIENT_SECRET = provisionerSecret;
          }
        }

        // Self-admin privilege protection
        const selfLinkedStudent = await seedSyntheticStudent(admin, {
          code: `SELF-${runTag}`,
          fullName: "Self Privileged Guard",
          gradeLevel: 10,
          classCode: "CHUA_XEP_10",
          schoolYear: "2026-2027",
        });
        await admin.query(
          "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
          [selfLinkedStudent, admin1Id],
        );
        createdStudentIds.push(selfLinkedStudent);
        const privGuard = await studentArchivePost(
          makeReq(
            `/api/students/${selfLinkedStudent}/archive`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                reason: "Test guard",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: selfLinkedStudent }) },
        );
        assert.equal(privGuard.status, 403);
        assert.equal(
          (await privGuard.json()).error.code,
          "CANNOT_ARCHIVE_PRIVILEGED_ACCOUNT",
        );

        // Realm/issuer mismatch fails safely without touching Keycloak
        const foreignUserRes = await admin.query<{ id: string }>(
          `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ('https://other-realm.invalid/realms/other', $1, 'Foreign Student', 'student', $2)
         RETURNING id`,
          [`foreign-${runTag}`, now],
        );
        createdUserIds.push(foreignUserRes.rows[0]!.id);
        const foreignStu = await seedSyntheticStudent(admin, {
          code: `FOR-${runTag}`,
          fullName: "Foreign Realm Stu",
          gradeLevel: 10,
          classCode: "CHUA_XEP_10",
          schoolYear: "2026-2027",
        });
        await admin.query(
          "UPDATE public.thpt_students SET user_id = $2, account_provisioning_status = 'provisioned' WHERE id = $1",
          [foreignStu, foreignUserRes.rows[0]!.id],
        );
        createdStudentIds.push(foreignStu);
        const foreignArchive = await studentArchivePost(
          makeReq(
            `/api/students/${foreignStu}/archive`,
            admin1Session,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                expectedRevision: 0,
                reason: "Foreign issuer check",
              }),
            },
            true,
          ),
          { params: Promise.resolve({ id: foreignStu }) },
        );
        assert.equal(foreignArchive.status, 200);
        assert.equal(
          (await foreignArchive.json()).data.keycloakLockStatus,
          "failed",
        );
      },
    );
  } finally {
    try {
      await cleanupRosterTestArtifacts(admin, {
        studentIds: createdStudentIds,
        importIds: createdRosterImportIds,
      });
      if (createdUserIds.length) {
        await admin.query(
          "DELETE FROM public.student_management_audit_logs WHERE actor_user_id = ANY($1::uuid[])",
          [createdUserIds],
        );
        await admin.query(
          "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
          [createdUserIds],
        );
      }
    } finally {
      await mockKc.close();
      if (previousStorage === undefined)
        delete process.env.DOCUMENT_STORAGE_ROOT;
      else process.env.DOCUMENT_STORAGE_ROOT = previousStorage;
      if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previousDatabaseUrl;
      if (previousKcBaseUrl === undefined)
        delete process.env.KEYCLOAK_ADMIN_BASE_URL;
      else process.env.KEYCLOAK_ADMIN_BASE_URL = previousKcBaseUrl;
      await closePool();
      await admin.end();
      await runtime.end();
      await rm(storageRoot, { recursive: true, force: true });
    }
  }
});
