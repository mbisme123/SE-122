import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { createPrivateAvatarStorage } from "../../src/modules/student-management/infrastructure/file-storage.ts";
import { pruneStudentImportAvatars } from "../../src/modules/student-management/infrastructure/import-cleanup.ts";
import { StudentAvatarCommitUnknownError } from "../../src/modules/student-management/domain/errors.ts";
import { createPostgresStudentManagementStore } from "../../src/modules/student-management/infrastructure/postgres.ts";
import { createSharpImageProcessor } from "../../src/modules/student-management/infrastructure/sharp-image-processor.ts";
import { createNodeZipParser } from "../../src/modules/student-management/infrastructure/zip-parser.ts";
import {
  confirmStudentImport,
  createSingleStudent,
  previewStudentImport,
  provisionStudentAccount,
  provisionStudentAccountsBatch,
  StudentManagementError,
  type KeycloakProvisioner,
  type KeycloakUserRecord,
} from "../../src/modules/student-management/public.ts";
import { closePool } from "../../src/server/db/pool.ts";
import {
  buildZipArchive,
  createSyntheticAvatar,
} from "../fixtures/t23-helpers.ts";
import {
  assignHomeroomTeacherDirect,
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

const { GET: studentsGet, POST: studentsPost } =
  await import("../../src/app/api/students/route.ts");
const { PATCH: studentPatch } =
  await import("../../src/app/api/students/[id]/route.ts");
const {
  GET: avatarGet,
  PUT: avatarPut,
  PATCH: avatarPatch,
  DELETE: avatarDelete,
} = await import("../../src/app/api/students/[id]/avatar/route.ts");
const { POST: importsPost } =
  await import("../../src/app/api/student-imports/route.ts");
const { GET: importRowAvatarGet } =
  await import("../../src/app/api/student-imports/[id]/rows/[rowNumber]/avatar/route.ts");
const { POST: importConfirmPost } =
  await import("../../src/app/api/student-imports/[id]/confirmations/route.ts");

function makeSessionToken(): {
  token: string;
  hash: string;
  handshakeHash: string;
} {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  const handshakeHash = createHash("sha256")
    .update(randomBytes(32))
    .digest("hex");
  return { token, hash, handshakeHash };
}

test("T23 student management integration: single admission, avatar lock, ZIP import, permissions, legacy compatibility, and provisioning recovery", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  const storageRoot = await mkdtemp(join(tmpdir(), "doan2-t23-int-"));
  const previousStorage = process.env.DOCUMENT_STORAGE_ROOT;
  const previousDatabaseUrl = process.env.DATABASE_URL;
  process.env.DOCUMENT_STORAGE_ROOT = storageRoot;
  process.env.DATABASE_URL = runtimeUrl;

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtime = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  const runId = randomUUID();
  const runTag = runId.slice(0, 8);
  const issuer = `https://t23-int.invalid/${runId}`;
  const now = new Date();
  const createdStudentIds: string[] = [];
  const createdBatchIds: string[] = [];
  const createdUserIds: string[] = [];

  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);

    const authConfig = readAuthConfig();
    const admin1Session = makeSessionToken();
    const admin2Session = makeSessionToken();
    const plainStaffSession = makeSessionToken();
    const student1Session = makeSessionToken();
    const student2Session = makeSessionToken();

    const usersRes = await admin.query<{ id: string; subject: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES
         ($1, 'admin-1', 'Quản trị 1', 'staff', $2),
         ($1, 'admin-2', 'Quản trị 2', 'staff', $2),
         ($1, 'staff-no-perm', 'Cán bộ thường', 'staff', $2),
         ($1, 'stu-1', 'Học sinh 1', 'student', $2),
         ($1, 'stu-2', 'Học sinh 2', 'student', $2)
       RETURNING id, subject`,
      [issuer, now],
    );
    const userBySub = new Map(usersRes.rows.map((r) => [r.subject, r.id]));
    for (const id of userBySub.values()) createdUserIds.push(id);

    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 't23-test'), ($2, 'students:manage', 't23-test')`,
      [userBySub.get("admin-1")!, userBySub.get("admin-2")!],
    );

    const expiresAt = new Date(now.getTime() + 60 * 60_000);
    for (const [sub, sess] of [
      ["admin-1", admin1Session],
      ["admin-2", admin2Session],
      ["staff-no-perm", plainStaffSession],
      ["stu-1", student1Session],
      ["stu-2", student2Session],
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

    const jpgBytes = await createSyntheticAvatar("jpeg", {
      withExifComment: "strip-me",
    });
    const pngBytes = await createSyntheticAvatar("png");

    function buildSingleForm(overrides: Record<string, string> = {}): FormData {
      const form = new FormData();
      form.set("studentCode", overrides.studentCode ?? `00${runTag}`);
      form.set("email", overrides.email ?? `single-${runTag}@example.invalid`);
      form.set("fullName", overrides.fullName ?? "Nguyễn Minh An");
      form.set("birthYear", overrides.birthYear ?? "2010");
      form.set("gender", overrides.gender ?? "nam");
      form.set("classCode", overrides.classCode ?? "10A1");
      form.set("schoolYear", overrides.schoolYear ?? "2026-2027");
      form.set(
        "avatar",
        new File([new Uint8Array(jpgBytes)], "avatar.jpg", {
          type: "image/jpeg",
        }),
      );
      return form;
    }

    let singleStudentId = "";

    await t.test(
      "enforces GVCN prerequisite on managed 2026-2027 classes before student creation",
      async () => {
        const res = await studentsPost(
          makeReq(
            "/api/students",
            admin1Session,
            {
              method: "POST",
              body: buildSingleForm({
                studentCode: `NOGVCN-${runTag}`,
                email: `nogvcn-${runTag}@example.invalid`,
                classCode: "12A2",
                schoolYear: "2026-2027",
              }),
            },
            true,
          ),
        );
        assert.equal(res.status, 409);
        const body = await res.json();
        assert.equal(body.error.code, "HOMEROOM_TEACHER_REQUIRED");
      },
    );

    // Seed homeroom teachers for 10A1, 10A2, 11A1 in 2026-2027 so T23 student admission tests proceed under the roster rule.
    for (const [idx, [classCode, gradeLevel]] of (
      [
        ["10A1", 10],
        ["10A2", 10],
        ["11A1", 11],
      ] as const
    ).entries()) {
      const teacherId = await seedSyntheticTeacher(admin, {
        code: `GV-T23-${classCode}-${runTag}`,
        email: `gv-t23-${classCode.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `Giáo viên Chủ nhiệm ${classCode}`,
        subject: idx === 0 ? "Toán" : idx === 1 ? "Văn" : "Anh",
        classCode,
        schoolYear: "2026-2027",
        gradeLevel,
      });
      createdStudentIds.push(teacherId);
      await assignHomeroomTeacherDirect(admin, {
        classCode,
        schoolYear: "2026-2027",
        teacherId,
        actorUserId: userBySub.get("admin-1")!,
      });
    }

    await t.test(
      "legacy T07 fixture row without T23 fields remains readable alongside T23 students",
      async () => {
        const legacyRes = await admin.query<{ id: string }>(
          `INSERT INTO public.thpt_students
           (student_code, full_name, grade_level, class_name, school_year, status, user_id, created_at)
           VALUES ($1, 'Fixture Học Sinh Cũ', 10, '10A1', '2025-2026', 'active', $2, $3)
           RETURNING id`,
          [`LEG-${runTag}`, userBySub.get("stu-2")!, now],
        );
        createdStudentIds.push(legacyRes.rows[0]!.id);

        const res = await studentsGet(makeReq("/api/students", admin1Session));
        assert.equal(res.status, 200);
        const body = await res.json();
        const found = body.data.students.find(
          (s: { id: string }) => s.id === legacyRes.rows[0]!.id,
        );
        assert.ok(found);
        assert.equal(found.admissionSource, "fixture");
        assert.equal(found.email, null);
        assert.equal(found.hasAvatar, false);
      },
    );

    await t.test(
      "single student creation succeeds, locks avatar in DB and API, and enforces permissions",
      async () => {
        // Student and staff-without-students:manage are denied
        for (const deniedActor of [student1Session, plainStaffSession]) {
          const getRes = await studentsGet(
            makeReq("/api/students", deniedActor),
          );
          assert.equal(getRes.status, 403);
          const postRes = await studentsPost(
            makeReq(
              "/api/students",
              deniedActor,
              { method: "POST", body: buildSingleForm() },
              true,
            ),
          );
          assert.equal(postRes.status, 403);
        }

        // Admin creates student successfully
        const createRes = await studentsPost(
          makeReq(
            "/api/students",
            admin1Session,
            { method: "POST", body: buildSingleForm() },
            true,
          ),
        );
        assert.equal(createRes.status, 201);
        const created = (await createRes.json()).data;
        singleStudentId = created.id;
        createdStudentIds.push(singleStudentId);
        assert.equal(created.studentCode, `00${runTag}`);
        assert.equal(created.accountProvisioningStatus, "not_provisioned");
        assert.equal(created.avatarLocked, true);
        assert.equal(created.gradeLevel, 10);

        // Duplicate code or email rejected and leaves no extra file
        const avatarDir = join(storageRoot, "student-avatars");
        const beforeFiles = await readdir(avatarDir);
        const dupCodeRes = await studentsPost(
          makeReq(
            "/api/students",
            admin1Session,
            {
              method: "POST",
              body: buildSingleForm({
                email: `other-${runTag}@example.invalid`,
              }),
            },
            true,
          ),
        );
        assert.equal(dupCodeRes.status, 409);
        assert.equal(
          (await dupCodeRes.json()).error.code,
          "DUPLICATE_STUDENT_CODE",
        );

        const dupEmailRes = await studentsPost(
          makeReq(
            "/api/students",
            admin1Session,
            {
              method: "POST",
              body: buildSingleForm({
                studentCode: `01${runTag}`,
                email: `SINGLE-${runTag}@example.invalid`,
              }),
            },
            true,
          ),
        );
        assert.equal(dupEmailRes.status, 409);
        assert.equal((await dupEmailRes.json()).error.code, "DUPLICATE_EMAIL");
        assert.deepEqual(await readdir(avatarDir), beforeFiles);

        // Invalid class rejected
        const badClassRes = await studentsPost(
          makeReq(
            "/api/students",
            admin1Session,
            {
              method: "POST",
              body: buildSingleForm({
                studentCode: `02${runTag}`,
                email: `02-${runTag}@example.invalid`,
                classCode: "99Z9",
              }),
            },
            true,
          ),
        );
        assert.equal(badClassRes.status, 422);

        // Corrupt image rejected
        const corruptForm = buildSingleForm({
          studentCode: `03${runTag}`,
          email: `03-${runTag}@example.invalid`,
        });
        corruptForm.set(
          "avatar",
          new File([Buffer.from("not-an-image")], "bad.jpg", {
            type: "image/jpeg",
          }),
        );
        const badImgRes = await studentsPost(
          makeReq(
            "/api/students",
            admin1Session,
            { method: "POST", body: corruptForm },
            true,
          ),
        );
        assert.equal(badImgRes.status, 422);

        // Avatar mutation blocked at server routes AND PostgreSQL trigger + grants
        for (const fn of [avatarPut, avatarPatch, avatarDelete]) {
          const mutRes = await fn(
            makeReq(
              `/api/students/${singleStudentId}/avatar`,
              admin1Session,
              { method: "PUT" },
              true,
            ),
            { params: Promise.resolve({ id: singleStudentId }) },
          );
          assert.equal(mutRes.status, 409);
          assert.equal((await mutRes.json()).error.code, "AVATAR_LOCKED");
        }

        const patchRes = await studentPatch(
          makeReq(
            `/api/students/${singleStudentId}`,
            admin1Session,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ avatarStorageKey: randomUUID() }),
            },
            true,
          ),
          { params: Promise.resolve({ id: singleStudentId }) },
        );
        assert.equal(patchRes.status, 409);
        assert.equal((await patchRes.json()).error.code, "AVATAR_LOCKED");

        // PostgreSQL trigger blocks avatar column update even as admin DB role
        await assert.rejects(
          admin.query(
            "UPDATE public.thpt_students SET avatar_storage_key = $2 WHERE id = $1",
            [singleStudentId, randomUUID()],
          ),
          /immutable/i,
        );
        // Runtime DB role is also denied updating avatar_storage_key by column grants
        await assert.rejects(
          runtime.query(
            "UPDATE public.thpt_students SET avatar_storage_key = $2 WHERE id = $1",
            [singleStudentId, randomUUID()],
          ),
          /permission denied/i,
        );

        // Admin reads avatar; unrelated student is denied
        const adminImgRes = await avatarGet(
          makeReq(`/api/students/${singleStudentId}/avatar`, admin1Session),
          { params: Promise.resolve({ id: singleStudentId }) },
        );
        assert.equal(adminImgRes.status, 200);
        assert.equal(adminImgRes.headers.get("content-type"), "image/jpeg");

        const otherStudentImgRes = await avatarGet(
          makeReq(`/api/students/${singleStudentId}/avatar`, student1Session),
          { params: Promise.resolve({ id: singleStudentId }) },
        );
        assert.equal(otherStudentImgRes.status, 403);
      },
    );

    await t.test(
      "ZIP import handles mixed Vietnamese rows, ownership isolation, expiry, idempotent retry, and concurrent confirm",
      async () => {
        const csv = [
          "student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file",
          `Z1-${runTag},z1-${runTag}@example.invalid,"Trần Ngọc, Bảo",2010,,10A2,2026-2027,avatars/z1.jpg`,
          `Z1-${runTag},z1b-${runTag}@example.invalid,Trùng Mã,2010,nam,10A2,2026-2027,avatars/z1.jpg`,
          `Z2-${runTag},z2-${runTag}@example.invalid,Thiếu Ảnh,2010,nu,10A2,2026-2027,avatars/missing.jpg`,
          `Z3-${runTag},z3-${runTag}@example.invalid,Ảnh Hỏng,2010,nam,10A2,2026-2027,avatars/bad.jpg`,
          `Z4-${runTag},z4-${runTag}@example.invalid,Lê Bảo Châu,2011,nu,11A1,2026-2027,avatars/z4.png`,
        ].join("\n");

        const mixedZip = buildZipArchive([
          { name: "students.csv", data: new TextEncoder().encode(csv) },
          { name: "avatars/z1.jpg", data: jpgBytes },
          {
            name: "avatars/bad.jpg",
            data: new TextEncoder().encode("corrupt"),
          },
          { name: "avatars/z4.png", data: pngBytes },
        ]);

        const previewForm = new FormData();
        previewForm.set(
          "file",
          new File([new Uint8Array(mixedZip)], "lop-mix.zip", {
            type: "application/zip",
          }),
        );
        const previewRes = await importsPost(
          makeReq(
            "/api/student-imports",
            admin1Session,
            { method: "POST", body: previewForm },
            true,
          ),
        );
        assert.equal(previewRes.status, 201);
        const batch = (await previewRes.json()).data;
        createdBatchIds.push(batch.id);
        assert.equal(batch.totalRows, 5);
        assert.equal(batch.validRows, 2);
        assert.equal(batch.invalidRows, 3);
        assert.equal(batch.rows[0].gender, "khong_cung_cap");
        assert.ok(batch.rows[1].fieldErrors.student_code);
        assert.ok(batch.rows[2].fieldErrors.avatar_file);
        assert.ok(batch.rows[3].fieldErrors.avatar_file);

        // Admin 1 can view staged avatar; Admin 2 and student are denied
        const row2AvatarRes = await importRowAvatarGet(
          makeReq(
            `/api/student-imports/${batch.id}/rows/2/avatar`,
            admin1Session,
          ),
          { params: Promise.resolve({ id: batch.id, rowNumber: "2" }) },
        );
        assert.equal(row2AvatarRes.status, 200);

        const admin2AvatarDenied = await importRowAvatarGet(
          makeReq(
            `/api/student-imports/${batch.id}/rows/2/avatar`,
            admin2Session,
          ),
          { params: Promise.resolve({ id: batch.id, rowNumber: "2" }) },
        );
        assert.equal(admin2AvatarDenied.status, 403);

        const admin2ConfirmDenied = await importConfirmPost(
          makeReq(
            `/api/student-imports/${batch.id}/confirmations`,
            admin2Session,
            { method: "POST" },
            true,
          ),
          { params: Promise.resolve({ id: batch.id }) },
        );
        assert.equal(admin2ConfirmDenied.status, 403);

        // Confirm mixed batch: creates only the 2 valid rows
        const confirmRes = await importConfirmPost(
          makeReq(
            `/api/student-imports/${batch.id}/confirmations`,
            admin1Session,
            { method: "POST" },
            true,
          ),
          { params: Promise.resolve({ id: batch.id }) },
        );
        assert.equal(confirmRes.status, 200);
        const confirmed = (await confirmRes.json()).data;
        assert.equal(confirmed.status, "completed");
        assert.equal(confirmed.createdCount, 2);
        assert.equal(confirmed.failedCount, 3);
        for (const r of confirmed.rows) {
          if (r.createdStudentId) createdStudentIds.push(r.createdStudentId);
        }

        // Retry same confirmation ID after timeout/network error is idempotent
        const retryConfirmRes = await importConfirmPost(
          makeReq(
            `/api/student-imports/${batch.id}/confirmations`,
            admin1Session,
            { method: "POST" },
            true,
          ),
          { params: Promise.resolve({ id: batch.id }) },
        );
        assert.equal(retryConfirmRes.status, 200);
        assert.equal((await retryConfirmRes.json()).data.createdCount, 2);

        // Staged files were cleaned up after confirmation
        const stagingDir = join(storageRoot, "student-import-staging");
        assert.deepEqual(await readdir(stagingDir), []);

        // Expired preview is rejected and cleans up staged files
        const expZip = buildZipArchive([
          {
            name: "students.csv",
            data: new TextEncoder().encode(
              `student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file\nEXP-${runTag},exp-${runTag}@example.invalid,Hết Hạn,2010,nam,10A1,2026-2027,avatars/e.jpg\n`,
            ),
          },
          { name: "avatars/e.jpg", data: jpgBytes },
        ]);
        const store = createPostgresStudentManagementStore(runtime);
        const deps = {
          store,
          avatarStorage: createPrivateAvatarStorage(
            join(storageRoot, "student-avatars"),
          ),
          stagingStorage: createPrivateAvatarStorage(stagingDir),
          imageProcessor: createSharpImageProcessor(),
          zipParser: createNodeZipParser(),
        };
        const admin1Ctx: RequestContext = {
          actor: {
            id: userBySub.get("admin-1")!,
            role: "staff",
            permissions: ["students:manage"],
          },
          sessionBindingHash: admin1Session.hash,
          requestId: randomUUID(),
          now,
        };
        const expBatch = await previewStudentImport(
          admin1Ctx,
          { filename: "exp.zip", bytes: expZip },
          deps,
        );
        createdBatchIds.push(expBatch.id);
        await pruneStudentImportAvatars(
          runtime,
          deps.stagingStorage,
          new Date(now.getTime() + 31 * 60_000),
        );
        assert.deepEqual(await readdir(stagingDir), []);
        assert.equal(
          (await store.getImportBatchForAdmin(expBatch.id, admin1Ctx.actor.id))
            ?.status,
          "expired",
        );
        await assert.rejects(
          confirmStudentImport(
            {
              ...admin1Ctx,
              now: new Date(now.getTime() + 31 * 60_000),
            },
            expBatch.id,
            deps,
          ),
          (err) =>
            err instanceof StudentManagementError &&
            err.code === "IMPORT_EXPIRED",
        );
        assert.deepEqual(await readdir(stagingDir), []);

        const retryBatch = await previewStudentImport(
          admin1Ctx,
          { filename: "retry.zip", bytes: expZip },
          deps,
        );
        createdBatchIds.push(retryBatch.id);
        await assert.rejects(
          confirmStudentImport(admin1Ctx, retryBatch.id, {
            ...deps,
            avatarStorage: {
              ...deps.avatarStorage,
              async write() {
                throw new Error("temporary storage failure");
              },
            },
          }),
          /temporary storage failure/,
        );
        const pending = await store.getImportBatchForAdmin(
          retryBatch.id,
          admin1Ctx.actor.id,
        );
        assert.equal(pending?.status, "confirming");
        assert.equal(pending?.rows[0]?.outcome, "pending");
        await assert.rejects(
          confirmStudentImport(admin1Ctx, retryBatch.id, {
            ...deps,
            store: {
              ...store,
              async confirmSingleImportRowTx(ctx, input) {
                await store.confirmSingleImportRowTx(ctx, input);
                throw new StudentAvatarCommitUnknownError();
              },
            },
          }),
          StudentAvatarCommitUnknownError,
        );
        const retried = await confirmStudentImport(
          admin1Ctx,
          retryBatch.id,
          deps,
        );
        assert.equal(retried.createdCount, 1);
        const studentId = retried.rows[0]!.createdStudentId!;
        createdStudentIds.push(studentId);
        const avatar = await runtime.query<{ avatar_storage_key: string }>(
          "SELECT avatar_storage_key FROM public.thpt_students WHERE id = $1",
          [studentId],
        );
        assert.ok(
          (await deps.avatarStorage.read(avatar.rows[0]!.avatar_storage_key))
            .length > 0,
        );

        const uncertainCode = `UNCERTAIN-${runTag}`;
        await assert.rejects(
          createSingleStudent(
            admin1Ctx,
            {
              studentCode: uncertainCode,
              email: `uncertain-${runTag}@example.invalid`,
              fullName: "Học Sinh Thử Lại",
              birthYear: 2010,
              gender: "nam",
              classCode: "10A1",
              schoolYear: "2026-2027",
              avatar: {
                name: "a.jpg",
                mediaType: "image/jpeg",
                bytes: jpgBytes,
              },
            },
            {
              ...deps,
              store: {
                ...store,
                async createSingleStudentTx(ctx, input) {
                  const saved = await store.createSingleStudentTx(ctx, input);
                  createdStudentIds.push(saved.id);
                  throw new StudentAvatarCommitUnknownError();
                },
              },
            },
          ),
          StudentAvatarCommitUnknownError,
        );
        const manual = await runtime.query<{ avatar_storage_key: string }>(
          "SELECT avatar_storage_key FROM public.thpt_students WHERE student_code = $1",
          [uncertainCode],
        );
        assert.ok(
          (await deps.avatarStorage.read(manual.rows[0]!.avatar_storage_key))
            .length > 0,
        );

        const teacherCode = `GV-${runTag}`;
        const teacherZip = buildZipArchive([
          {
            name: "students.csv",
            data: new TextEncoder().encode(
              [
                "teacher_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file,qualification,subject",
                `${teacherCode},gv-${runTag}@example.invalid,Nguyễn Minh Lan,1989,nu,10A1,2026-2027,avatars/e.jpg,Thạc sĩ Sư phạm,Ngữ văn`,
                `BAD-GV-${runTag},bad-gv-${runTag}@example.invalid,Thiếu Bằng Cấp,1990,nu,10A1,2026-2027,avatars/e.jpg,,Toán`,
              ].join("\n"),
            ),
          },
          { name: "avatars/e.jpg", data: jpgBytes },
        ]);
        const teacherBatch = await previewStudentImport(
          admin1Ctx,
          { filename: "teacher.zip", bytes: teacherZip },
          deps,
        );
        createdBatchIds.push(teacherBatch.id);
        assert.equal(teacherBatch.validRows, 1);
        assert.ok(teacherBatch.rows[1]?.fieldErrors.qualification);
        const teacherResult = await confirmStudentImport(
          admin1Ctx,
          teacherBatch.id,
          deps,
        );
        assert.equal(teacherResult.createdCount, 1);
        const teacherId = teacherResult.rows[0]!.createdStudentId!;
        createdStudentIds.push(teacherId);
        const catalogue = await studentsGet(
          makeReq("/api/students", admin1Session),
        );
        const { data } = await catalogue.json();
        assert.ok(
          !data.students.some((row: { id: string }) => row.id === teacherId),
        );
        assert.deepEqual(
          data.teachers.find((row: { id: string }) => row.id === teacherId)
            ?.teacher,
          {
            qualification: "Thạc sĩ Sư phạm",
            subject: "Ngữ văn",
          },
        );

        // Concurrent confirm by two admins with the same student code creates exactly 1 student
        const raceCode = `RACE-${runTag}`;
        const raceZipA = buildZipArchive([
          {
            name: "students.csv",
            data: new TextEncoder().encode(
              `student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file\n${raceCode},race-a-${runTag}@example.invalid,Race A,2010,nam,10A1,2026-2027,avatars/r.jpg\n`,
            ),
          },
          { name: "avatars/r.jpg", data: jpgBytes },
        ]);
        const raceZipB = buildZipArchive([
          {
            name: "students.csv",
            data: new TextEncoder().encode(
              `student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file\n${raceCode},race-b-${runTag}@example.invalid,Race B,2010,nu,10A1,2026-2027,avatars/r.jpg\n`,
            ),
          },
          { name: "avatars/r.jpg", data: jpgBytes },
        ]);
        const admin2Ctx: RequestContext = {
          actor: {
            id: userBySub.get("admin-2")!,
            role: "staff",
            permissions: ["students:manage"],
          },
          sessionBindingHash: admin2Session.hash,
          requestId: randomUUID(),
          now,
        };
        const [bA, bB] = await Promise.all([
          previewStudentImport(
            admin1Ctx,
            { filename: "a.zip", bytes: raceZipA },
            deps,
          ),
          previewStudentImport(
            admin2Ctx,
            { filename: "b.zip", bytes: raceZipB },
            deps,
          ),
        ]);
        createdBatchIds.push(bA.id, bB.id);
        const [cA, cB] = await Promise.all([
          confirmStudentImport(admin1Ctx, bA.id, deps),
          confirmStudentImport(admin2Ctx, bB.id, deps),
        ]);
        for (const r of [...cA.rows, ...cB.rows]) {
          if (r.createdStudentId) createdStudentIds.push(r.createdStudentId);
        }
        assert.equal(cA.createdCount + cB.createdCount, 1);
        assert.equal(cA.alreadyExistsCount + cB.alreadyExistsCount, 1);
      },
    );

    await t.test(
      "revoking students:manage mid-operation blocks write transactions",
      async () => {
        const store = createPostgresStudentManagementStore(runtime);
        const deps = {
          store,
          avatarStorage: createPrivateAvatarStorage(
            join(storageRoot, "student-avatars"),
          ),
          imageProcessor: createSharpImageProcessor(),
        };
        const admin2Ctx: RequestContext = {
          actor: {
            id: userBySub.get("admin-2")!,
            role: "staff",
            permissions: ["students:manage"],
          },
          sessionBindingHash: admin2Session.hash,
          requestId: randomUUID(),
          now,
        };
        await admin.query(
          "DELETE FROM public.user_permissions WHERE user_id = $1",
          [userBySub.get("admin-2")!],
        );
        await assert.rejects(
          createSingleStudent(
            admin2Ctx,
            {
              studentCode: `REV-${runTag}`,
              email: `rev-${runTag}@example.invalid`,
              fullName: "Bị Thu Hồi Quyền",
              birthYear: 2010,
              gender: "nam",
              classCode: "10A1",
              schoolYear: "2026-2027",
              avatar: {
                name: "a.jpg",
                mediaType: "image/jpeg",
                bytes: jpgBytes,
              },
            },
            deps,
          ),
          (err) =>
            err instanceof StudentManagementError && err.code === "FORBIDDEN",
        );
      },
    );

    await t.test(
      "account provisioning handles success, Keycloak outage, lost response reconciliation, PG link failure, email conflict, concurrency, and no password reset on retry",
      async () => {
        const store = createPostgresStudentManagementStore(runtime);
        const admin1Ctx: RequestContext = {
          actor: {
            id: userBySub.get("admin-1")!,
            role: "staff",
            permissions: ["students:manage"],
          },
          sessionBindingHash: admin1Session.hash,
          requestId: randomUUID(),
          now,
        };

        const kcUsers = new Map<
          string,
          KeycloakUserRecord & { password: string }
        >();
        let mode: "ok" | "unavailable" | "lost_response_after_create" = "ok";
        let createCalls = 0;

        const mockKc: KeycloakProvisioner = {
          issuer,
          async findUserById(subject) {
            return kcUsers.get(subject) ?? null;
          },
          async findUserByEmailOrUsername(emailNormalized) {
            for (const u of kcUsers.values()) {
              if (
                u.email === emailNormalized ||
                u.username === emailNormalized
              ) {
                return u;
              }
            }
            return null;
          },
          async createStudentUser(input) {
            createCalls += 1;
            if (mode === "unavailable") {
              throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
            }
            const sub = `kc-sub-${randomUUID()}`;
            kcUsers.set(sub, {
              id: sub,
              username: input.emailNormalized,
              email: input.emailNormalized,
              attributes: {
                doan2_t23_student_id: [input.studentId],
                doan2_t23_operation_id: [input.operationId],
              },
              password: input.temporaryPassword,
            });
            if (mode === "lost_response_after_create") {
              throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
            }
            return { subject: sub };
          },
          async ensureAdmissionRoleAssigned() {
            // no-op in mock
          },
          async disableUser(subject) {
            return kcUsers.has(subject) ? "disabled" : "not_found";
          },
          async logoutUserSessions(subject) {
            return kcUsers.has(subject) ? "revoked" : "not_found";
          },
        };

        // 1. Success & owner avatar ACL
        const res1 = await provisionStudentAccount(admin1Ctx, singleStudentId, {
          store,
          keycloak: mockKc,
        });
        assert.equal(res1.status, "provisioned");
        assert.equal(res1.alreadyProvisioned, false);
        createdUserIds.push(res1.userId);

        // Simulate student changing password in Keycloak; retry must NOT reset it or call create again
        const kcSub1 = Array.from(kcUsers.values()).find(
          (u) => u.email === `single-${runTag}@example.invalid`,
        )!;
        kcSub1.password = "student-chosen-new-pass";
        const callsBeforeRetry = createCalls;
        const retryProvisioned = await provisionStudentAccount(
          admin1Ctx,
          singleStudentId,
          { store, keycloak: mockKc },
        );
        assert.equal(retryProvisioned.alreadyProvisioned, true);
        assert.equal(createCalls, callsBeforeRetry);
        assert.equal(kcSub1.password, "student-chosen-new-pass");

        // Linked student can read own avatar
        const linkedSession = makeSessionToken();
        await admin.query(
          `INSERT INTO public.auth_sessions
           (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
           VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
          [
            linkedSession.hash,
            linkedSession.handshakeHash,
            res1.userId,
            now,
            expiresAt,
          ],
        );
        const ownerAvatarRes = await avatarGet(
          makeReq(`/api/students/${singleStudentId}/avatar`, linkedSession),
          { params: Promise.resolve({ id: singleStudentId }) },
        );
        assert.equal(ownerAvatarRes.status, 200);

        // 2. Lost response after Keycloak create -> retry reconciles same user without duplicate create
        const lostStudent = await createSingleStudent(
          admin1Ctx,
          {
            studentCode: `LOST-${runTag}`,
            email: `lost-${runTag}@example.invalid`,
            fullName: "Học Sinh Mất Phản Hồi",
            birthYear: 2010,
            gender: "nam",
            classCode: "10A1",
            schoolYear: "2026-2027",
            avatar: { name: "a.jpg", mediaType: "image/jpeg", bytes: jpgBytes },
          },
          {
            store,
            avatarStorage: createPrivateAvatarStorage(
              join(storageRoot, "student-avatars"),
            ),
            imageProcessor: createSharpImageProcessor(),
          },
        );
        createdStudentIds.push(lostStudent.id);

        mode = "lost_response_after_create";
        await assert.rejects(
          provisionStudentAccount(admin1Ctx, lostStudent.id, {
            store,
            keycloak: mockKc,
          }),
          (err) =>
            err instanceof StudentManagementError &&
            err.code === "KEYCLOAK_UNAVAILABLE",
        );
        const countAfterLost = createCalls;
        mode = "ok";
        const reconciled = await provisionStudentAccount(
          admin1Ctx,
          lostStudent.id,
          { store, keycloak: mockKc },
        );
        assert.equal(reconciled.status, "provisioned");
        assert.equal(createCalls, countAfterLost);
        createdUserIds.push(reconciled.userId);

        // 3. PG link failure after Keycloak create -> retry reconciles via keycloak_subject
        const pgFailStudent = await createSingleStudent(
          admin1Ctx,
          {
            studentCode: `PGF-${runTag}`,
            email: `pgf-${runTag}@example.invalid`,
            fullName: "Học Sinh Lỗi DB",
            birthYear: 2010,
            gender: "nu",
            classCode: "10A1",
            schoolYear: "2026-2027",
            avatar: { name: "a.jpg", mediaType: "image/jpeg", bytes: jpgBytes },
          },
          {
            store,
            avatarStorage: createPrivateAvatarStorage(
              join(storageRoot, "student-avatars"),
            ),
            imageProcessor: createSharpImageProcessor(),
          },
        );
        createdStudentIds.push(pgFailStudent.id);

        const flakyStore: typeof store = {
          ...store,
          async completeAccountProvisioningTx() {
            throw new Error("Simulated PG outage during link");
          },
        };
        await assert.rejects(
          provisionStudentAccount(admin1Ctx, pgFailStudent.id, {
            store: flakyStore,
            keycloak: mockKc,
          }),
          (err) =>
            err instanceof StudentManagementError &&
            err.code === "DEPENDENCY_UNAVAILABLE",
        );
        const callsBeforePgRetry = createCalls;
        const pgRecovered = await provisionStudentAccount(
          admin1Ctx,
          pgFailStudent.id,
          { store, keycloak: mockKc },
        );
        assert.equal(pgRecovered.status, "provisioned");
        assert.equal(createCalls, callsBeforePgRetry);
        createdUserIds.push(pgRecovered.userId);

        // 4. External pre-existing email conflict -> EMAIL_CONFLICT
        const conflictStudent = await createSingleStudent(
          admin1Ctx,
          {
            studentCode: `CONF-${runTag}`,
            email: `conf-${runTag}@example.invalid`,
            fullName: "Học Sinh Trùng Email Ngoài",
            birthYear: 2010,
            gender: "nam",
            classCode: "10A1",
            schoolYear: "2026-2027",
            avatar: { name: "a.jpg", mediaType: "image/jpeg", bytes: jpgBytes },
          },
          {
            store,
            avatarStorage: createPrivateAvatarStorage(
              join(storageRoot, "student-avatars"),
            ),
            imageProcessor: createSharpImageProcessor(),
          },
        );
        createdStudentIds.push(conflictStudent.id);

        kcUsers.set("external-sub", {
          id: "external-sub",
          username: `conf-${runTag}@example.invalid`,
          email: `conf-${runTag}@example.invalid`,
          attributes: {},
          password: "external-password",
        });
        await assert.rejects(
          provisionStudentAccount(admin1Ctx, conflictStudent.id, {
            store,
            keycloak: mockKc,
          }),
          (err) =>
            err instanceof StudentManagementError &&
            err.code === "EMAIL_CONFLICT",
        );

        // 5. Concurrent provisioning on same student allows one and rejects second with PROVISIONING_IN_PROGRESS
        const concStudent = await createSingleStudent(
          admin1Ctx,
          {
            studentCode: `CONC-${runTag}`,
            email: `conc-${runTag}@example.invalid`,
            fullName: "Học Sinh Đồng Thời",
            birthYear: 2010,
            gender: "nam",
            classCode: "10A1",
            schoolYear: "2026-2027",
            avatar: { name: "a.jpg", mediaType: "image/jpeg", bytes: jpgBytes },
          },
          {
            store,
            avatarStorage: createPrivateAvatarStorage(
              join(storageRoot, "student-avatars"),
            ),
            imageProcessor: createSharpImageProcessor(),
          },
        );
        createdStudentIds.push(concStudent.id);

        const slowKc: KeycloakProvisioner = {
          ...mockKc,
          async createStudentUser(input) {
            await new Promise((r) => setTimeout(r, 80));
            return mockKc.createStudentUser(input);
          },
        };
        const concResults = await Promise.allSettled([
          provisionStudentAccount(admin1Ctx, concStudent.id, {
            store,
            keycloak: slowKc,
          }),
          provisionStudentAccount(admin1Ctx, concStudent.id, {
            store,
            keycloak: slowKc,
          }),
        ]);
        const fulfilled = concResults.filter((r) => r.status === "fulfilled");
        const rejected = concResults.filter((r) => r.status === "rejected");
        assert.equal(fulfilled.length, 1);
        assert.equal(rejected.length, 1);
        assert.equal(
          (rejected[0] as PromiseRejectedResult).reason.code,
          "PROVISIONING_IN_PROGRESS",
        );
        createdUserIds.push(
          (fulfilled[0] as PromiseFulfilledResult<{ userId: string }>).value
            .userId,
        );

        // 6. Batch provisioning aggregates mixed outcomes cleanly
        const batchSummary = await provisionStudentAccountsBatch(
          admin1Ctx,
          [singleStudentId, conflictStudent.id],
          { store, keycloak: mockKc },
        );
        assert.equal(batchSummary.alreadyProvisionedCount, 1);
        assert.equal(batchSummary.conflictCount, 1);

        const conflicted = (await store.findStudentById(conflictStudent.id))!;
        assert.equal(conflicted.emailEditable, true);
        const correctedEmail = `fixed-${runTag}@example.invalid`;
        await store.updateStudentProfileTx(admin1Ctx, {
          studentId: conflictStudent.id,
          expectedRevision: conflicted.revision,
          email: correctedEmail,
          emailNormalized: correctedEmail,
          now: admin1Ctx.now,
        });
        const claim = {
          studentId: conflictStudent.id,
          targetIssuer: mockKc.issuer,
          staleAfterMs: 0,
        };
        const old = await store.beginAccountProvisioningTx(admin1Ctx, claim);
        const current = await store.beginAccountProvisioningTx(
          admin1Ctx,
          claim,
        );
        assert.equal(old.kind, "ready");
        assert.equal(current.kind, "ready");
        assert.equal(old.provisioning.attemptCount, 1);
        assert.equal(current.provisioning.attemptCount, 2);
        assert.equal(
          old.provisioning.operationId,
          current.provisioning.operationId,
        );
        await assert.rejects(
          store.checkpointProvisioningKeycloakSubject(
            conflictStudent.id,
            old.provisioning.operationId,
            1,
            "stale-subject",
            new Date(),
          ),
          { code: "PROVISIONING_IN_PROGRESS" },
        );
        await store.markAccountProvisioningRetryOrConflict(admin1Ctx, {
          studentId: conflictStudent.id,
          operationId: old.provisioning.operationId,
          attemptCount: 1,
          status: "retry_required",
          errorCode: "KEYCLOAK_UNAVAILABLE",
          now: admin1Ctx.now,
        });
        assert.equal(
          (await store.findStudentById(conflictStudent.id))
            ?.accountProvisioningStatus,
          "provisioning",
        );
        await store.markAccountProvisioningRetryOrConflict(admin1Ctx, {
          studentId: conflictStudent.id,
          operationId: current.provisioning.operationId,
          attemptCount: 2,
          status: "retry_required",
          errorCode: "KEYCLOAK_UNAVAILABLE",
          now: admin1Ctx.now,
        });
        const corrected = await provisionStudentAccount(
          admin1Ctx,
          conflictStudent.id,
          { store, keycloak: mockKc },
        );
        createdUserIds.push(corrected.userId);
        assert.equal(corrected.status, "provisioned");
        assert.equal(
          kcUsers.get("external-sub")?.email,
          `conf-${runTag}@example.invalid`,
        );

        // 7. Audit logs contain only actor, IDs, status, sanitized error code and never password 123456
        const logs = await admin.query<{
          action: string;
          status: string;
          error_code: string | null;
          metadata: Record<string, unknown>;
        }>(
          `SELECT action, status, error_code, metadata
           FROM public.student_management_audit_logs
           WHERE actor_user_id = ANY($1::uuid[])`,
          [createdUserIds],
        );
        assert.ok(logs.rows.length > 0);
        const serializedLogs = JSON.stringify(logs.rows);
        assert.equal(serializedLogs.includes("123456"), false);
        assert.equal(serializedLogs.includes("password"), false);
      },
    );
  } finally {
    try {
      if (createdBatchIds.length) {
        await admin.query(
          "DELETE FROM public.student_management_audit_logs WHERE import_batch_id = ANY($1::uuid[])",
          [createdBatchIds],
        );
        await admin.query(
          "DELETE FROM public.student_import_batches WHERE id = ANY($1::uuid[])",
          [createdBatchIds],
        );
      }
      if (createdStudentIds.length) {
        await admin.query(
          "DELETE FROM public.class_homeroom_assignments WHERE teacher_id = ANY($1::uuid[])",
          [createdStudentIds],
        );
        await admin.query(
          "DELETE FROM public.student_management_audit_logs WHERE student_id = ANY($1::uuid[])",
          [createdStudentIds],
        );
        await admin.query(
          "DELETE FROM public.student_account_provisionings WHERE student_id = ANY($1::uuid[])",
          [createdStudentIds],
        );
        await admin.query(
          "DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])",
          [createdStudentIds],
        );
      }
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
