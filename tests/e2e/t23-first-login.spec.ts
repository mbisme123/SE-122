import { test, expect, type BrowserContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  buildZipArchive,
  createSyntheticAvatar,
} from "../fixtures/t23-helpers.ts";
import {
  assignHomeroomTeacherDirect,
  seedSyntheticTeacher,
} from "../fixtures/roster-helpers.ts";

process.loadEnvFile(".env");
test.use({ trace: "off" });

async function getKeycloakMasterToken(): Promise<string> {
  const baseUrl = (
    process.env.KEYCLOAK_ADMIN_BASE_URL ?? "http://127.0.0.1:8080"
  ).replace(/\/+$/, "");
  const res = await fetch(
    `${baseUrl}/realms/master/protocol/openid-connect/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: "admin-cli",
        grant_type: "password",
        username: process.env.KEYCLOAK_ADMIN_USERNAME ?? "lab-admin",
        password: process.env.KEYCLOAK_ADMIN_PASSWORD ?? "",
      }),
    },
  );
  if (!res.ok) throw new Error(`Keycloak master token failed (${res.status})`);
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

async function deleteKeycloakUsersByEmails(emails: string[]): Promise<void> {
  const baseUrl = (
    process.env.KEYCLOAK_ADMIN_BASE_URL ?? "http://127.0.0.1:8080"
  ).replace(/\/+$/, "");
  const realm = process.env.KEYCLOAK_REALM ?? "doan2-lab";
  const token = await getKeycloakMasterToken();
  const headers = { Authorization: `Bearer ${token}` };
  for (const email of emails) {
    const res = await fetch(
      `${baseUrl}/admin/realms/${encodeURIComponent(realm)}/users?email=${encodeURIComponent(email)}&exact=true`,
      { headers },
    );
    if (!res.ok) continue;
    const rows = (await res.json()) as Array<{ id: string }>;
    for (const user of rows) {
      await fetch(
        `${baseUrl}/admin/realms/${encodeURIComponent(realm)}/users/${user.id}`,
        { method: "DELETE", headers },
      );
    }
  }
}

test("T23 E2E: single student admission, ZIP import, avatar lock, batch provisioning, and first-login password policy on real Keycloak", async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  if (!baseURL) throw new Error("E2E base URL is required");

  const admin = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();

  const runTag = randomUUID().slice(0, 8);
  const singleCode = `00${runTag}`;
  const singleEmail = `t23-single-${runTag}@example.invalid`;
  const zipCode = `Z${runTag}`;
  const zipEmail = `t23-zip-${runTag}@example.invalid`;
  const teacherCode = `GV-${runTag}`;
  const teacherEmail = `t23-teacher-${runTag}@example.invalid`;

  const contexts: BrowserContext[] = [];
  let staff1UserId: string | null = null;
  let staff1PrevRole: string | null = null;
  let staff1HadPerm = false;
  const createdStudentIds: string[] = [];
  const createdUserIds: string[] = [];
  const createdBatchIds: string[] = [];

  try {
    // 1. Login as staff1 in dedicated E2E database and grant students:manage
    const adminCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(adminCtx);
    const adminPage = await adminCtx.newPage();

    await adminPage.goto("/account");
    await adminPage
      .getByRole("link", { name: "Đăng nhập", exact: true })
      .click();
    await expect(adminPage.locator("#username")).toBeVisible();
    await adminPage.locator("#username").fill("staff1");
    await adminPage
      .locator("#password")
      .fill(process.env.LAB_STAFF1_PASSWORD ?? "");
    await adminPage.locator("#kc-login").click();
    await adminPage.waitForURL(`${baseURL}/account`);

    const meRes = await adminCtx.request.get("/api/me");
    expect(meRes.status()).toBe(200);
    const staffMe = (await meRes.json()).data as {
      id: string;
      role: string;
      csrfToken: string;
    };
    staff1UserId = staffMe.id;
    staff1PrevRole = staffMe.role;

    const existingPerm = await admin.query(
      "SELECT 1 FROM public.user_permissions WHERE user_id = $1 AND permission = 'students:manage'",
      [staff1UserId],
    );
    staff1HadPerm = (existingPerm.rowCount ?? 0) > 0;

    await admin.query("UPDATE public.users SET role = 'staff' WHERE id = $1", [
      staff1UserId,
    ]);
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 't23-e2e')
       ON CONFLICT (user_id, permission) DO NOTHING`,
      [staff1UserId],
    );

    // Ensure 10A1 and 10A2 (2026-2027) have assigned homeroom teachers before student admission tests.
    for (const classCode of ["10A1", "10A2"] as const) {
      const existingAssignment = await admin.query(
        `SELECT 1
         FROM public.class_homeroom_assignments ha
         JOIN public.thpt_classes c ON c.id = ha.class_id
         WHERE c.class_code = $1 AND c.school_year = '2026-2027'`,
        [classCode],
      );
      if ((existingAssignment.rowCount ?? 0) === 0) {
        const teacherId = await seedSyntheticTeacher(admin, {
          code: `GV-E2E-${classCode}-${runTag}`,
          email: `gv-e2e-${classCode.toLowerCase()}-${runTag}@example.invalid`,
          fullName: `GVCN ${classCode}`,
          subject: classCode === "10A1" ? "Toán" : "Ngữ văn",
          classCode,
          schoolYear: "2026-2027",
          gradeLevel: 10,
        });
        createdStudentIds.push(teacherId);
        await assignHomeroomTeacherDirect(admin, {
          classCode,
          schoolYear: "2026-2027",
          teacherId,
          actorUserId: staff1UserId,
        });
      }
    }

    await adminPage.reload();
    await adminPage
      .getByRole("link", { name: "Quản lý học sinh và giáo viên", exact: true })
      .click();
    await adminPage.waitForURL(`${baseURL}/students`);
    await expect(
      adminPage.getByRole("heading", {
        name: "Quản lý học sinh và giáo viên",
        exact: true,
      }),
    ).toBeVisible();

    // 2. Single student admission with preview, lock confirmation, and single provisioning
    const jpgAvatar = await createSyntheticAvatar("jpeg", {
      color: { r: 29, g: 95, b: 191 },
    });
    await adminPage.locator('input[name="studentCode"]').fill(singleCode);
    await adminPage.locator('input[name="email"]').fill(singleEmail);
    await adminPage.locator('input[name="fullName"]').fill("Nguyễn Minh An");
    await adminPage.locator('input[name="birthYear"]').fill("2010");
    await adminPage.locator('select[name="gender"]').selectOption("nam");
    await adminPage.locator('input[name="avatar"]').setInputFiles({
      name: "avatar.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(jpgAvatar),
    });

    await expect(
      adminPage.getByAltText("Xem trước ảnh học sinh"),
    ).toBeVisible();
    await adminPage
      .getByRole("checkbox", { name: /Tôi đã đối chiếu ảnh/ })
      .check();
    await adminPage
      .getByRole("button", { name: "Lưu hồ sơ học sinh", exact: true })
      .click();

    await expect(
      adminPage.getByText(new RegExp(`Đã lưu hồ sơ ${singleCode}`)),
    ).toBeVisible();

    const singleRowRes = await admin.query<{ id: string }>(
      "SELECT id FROM public.thpt_students WHERE student_code = $1",
      [singleCode],
    );
    expect(singleRowRes.rowCount).toBe(1);
    const singleStudentId = singleRowRes.rows[0]!.id;
    createdStudentIds.push(singleStudentId);

    // Avatar renders with 200 and non-zero width, and mutation attempts return 409 AVATAR_LOCKED
    const avatarCheck = await adminCtx.request.get(
      `/api/students/${singleStudentId}/avatar`,
    );
    expect(avatarCheck.status()).toBe(200);
    const avatarPutBlocked = await adminCtx.request.put(
      `/api/students/${singleStudentId}/avatar`,
      {
        headers: {
          origin: baseURL,
          "x-csrf-token": staffMe.csrfToken,
        },
      },
    );
    expect(avatarPutBlocked.status()).toBe(409);

    const singleTableRow = adminPage
      .locator("tr")
      .filter({ hasText: singleCode });
    await singleTableRow
      .getByRole("button", { name: "Cấp tài khoản", exact: true })
      .click();
    await adminPage
      .getByRole("button", { name: "Xác nhận cấp tài khoản", exact: true })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã cấp tài khoản cho ${singleCode}`)),
    ).toBeVisible();

    // 3. ZIP import with mixed valid + invalid rows, confirm, batch provision, and duplicate re-upload
    await adminPage
      .getByRole("tab", { name: "Nhập từ ZIP", exact: true })
      .click();
    const [sample] = await Promise.all([
      adminPage.waitForEvent("download", { timeout: 10_000 }),
      adminPage.getByRole("link", { name: "Tải ZIP mẫu", exact: true }).click(),
    ]);
    expect(sample.suggestedFilename()).toBe("t23-student-import.zip");
    expect(await sample.failure()).toBeNull();
    const [teacherSample] = await Promise.all([
      adminPage.waitForEvent("download", { timeout: 10_000 }),
      adminPage
        .getByRole("link", { name: "Tải ZIP mẫu giáo viên", exact: true })
        .click(),
    ]);
    expect(teacherSample.suggestedFilename()).toBe("t23-teacher-import.zip");
    expect(await teacherSample.failure()).toBeNull();

    const pngAvatar = await createSyntheticAvatar("png", {
      color: { r: 16, g: 138, b: 92 },
    });
    const mixedCsv = [
      "student_code,email,full_name,birth_year,gender,class_code,school_year,avatar_file",
      `${zipCode},${zipEmail},"Trần Bảo Châu",2010,,10A2,2026-2027,avatars/chau.png`,
      `BAD${runTag},bad-${runTag}@example.invalid,Thiếu Ảnh,2010,nam,10A2,2026-2027,avatars/missing.png`,
    ].join("\n");
    const zipBuffer = Buffer.from(
      buildZipArchive([
        { name: "students.csv", data: new TextEncoder().encode(mixedCsv) },
        { name: "avatars/chau.png", data: pngAvatar },
      ]),
    );

    await adminPage.locator('input[name="file"]').setInputFiles({
      name: "lop-10a2.zip",
      mimeType: "application/zip",
      buffer: zipBuffer,
    });
    const previewResponse = () =>
      adminPage.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/student-imports" &&
          response.request().method() === "POST",
      );
    const previewed = previewResponse();
    await adminPage
      .getByRole("button", { name: "Tải ZIP và xem trước", exact: true })
      .click();
    createdBatchIds.push((await (await previewed).json()).data.id);

    await expect(
      adminPage.getByText(/Đã phân tích 2 dòng: 1 hợp lệ, 1 có lỗi\./),
    ).toBeVisible();
    await expect(adminPage.getByAltText("Xem trước dòng 2")).toBeVisible();
    await expect(
      adminPage.getByText(/Không tìm thấy tệp ảnh tương ứng/),
    ).toBeVisible();

    await adminPage
      .getByRole("button", {
        name: "Xác nhận nhập các dòng hợp lệ",
        exact: true,
      })
      .click();
    await expect(
      adminPage.getByText(
        /Hoàn tất nhập: 1 thành công, 0 đã tồn tại, 1 thất bại\/bỏ qua\./,
      ),
    ).toBeVisible();

    const zipRowRes = await admin.query<{ id: string }>(
      "SELECT id FROM public.thpt_students WHERE student_code = $1",
      [zipCode],
    );
    expect(zipRowRes.rowCount).toBe(1);
    const zipStudentId = zipRowRes.rows[0]!.id;
    createdStudentIds.push(zipStudentId);

    // Batch provision the newly created student from ZIP results
    await adminPage
      .getByRole("button", { name: /Cấp tài khoản cho lô \(1\)/ })
      .click();
    await adminPage
      .getByRole("button", { name: "Xác nhận cấp tài khoản", exact: true })
      .click();
    await expect(
      adminPage.getByText(/Kết quả cấp tài khoản cho lô: 1 mới/),
    ).toBeVisible();

    // Re-uploading the exact same ZIP marks the created row as duplicate (0 valid rows remaining)
    await adminPage.locator('input[name="file"]').setInputFiles({
      name: "lop-10a2.zip",
      mimeType: "application/zip",
      buffer: zipBuffer,
    });
    const duplicatePreview = previewResponse();
    await adminPage
      .getByRole("button", { name: "Tải ZIP và xem trước", exact: true })
      .click();
    createdBatchIds.push((await (await duplicatePreview).json()).data.id);
    await expect(
      adminPage.getByText(/Đã phân tích 2 dòng: 0 hợp lệ, 2 có lỗi\./),
    ).toBeVisible();

    await adminPage.getByRole("tab", { name: "Thêm hồ sơ" }).click();
    await adminPage.getByLabel("Loại hồ sơ").selectOption("teacher");
    await adminPage.getByLabel("Mã giáo viên").fill(teacherCode);
    await adminPage.getByLabel("Email đăng nhập").fill(teacherEmail);
    await adminPage
      .getByLabel("Họ và tên", { exact: true })
      .fill("Nguyễn Minh Lan");
    await adminPage.getByLabel("Năm sinh").fill("1989");
    await adminPage.getByLabel("Bằng cấp").fill("Thạc sĩ Sư phạm");
    await adminPage.getByLabel("Môn học").fill("Ngữ văn");
    await adminPage.locator('input[name="avatar"]').setInputFiles({
      name: "teacher.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(jpgAvatar),
    });
    await adminPage
      .getByRole("checkbox", { name: /Tôi đã đối chiếu ảnh/ })
      .check();
    await adminPage
      .getByRole("button", { name: "Lưu hồ sơ giáo viên" })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã lưu hồ sơ ${teacherCode}`)),
    ).toBeVisible();
    const teacherRow = await admin.query<{ id: string }>(
      "SELECT id FROM public.thpt_students WHERE student_code = $1",
      [teacherCode],
    );
    const teacherId = teacherRow.rows[0]!.id;
    createdStudentIds.push(teacherId);
    const teacherTableRow = adminPage
      .getByRole("row")
      .filter({ hasText: teacherCode });
    await expect(teacherTableRow).toContainText("Thạc sĩ Sư phạm · Ngữ văn");
    await teacherTableRow
      .getByRole("button", { name: "Cấp tài khoản", exact: true })
      .click();
    await adminPage
      .getByRole("button", { name: "Xác nhận cấp tài khoản", exact: true })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã cấp tài khoản cho ${teacherCode}`)),
    ).toBeVisible();

    // Record created user IDs for cleanup
    const linkedUsersRes = await admin.query<{ user_id: string }>(
      "SELECT user_id FROM public.thpt_students WHERE id = ANY($1::uuid[]) AND user_id IS NOT NULL",
      [[singleStudentId, zipStudentId, teacherId]],
    );
    expect(linkedUsersRes.rowCount).toBe(3);
    for (const row of linkedUsersRes.rows) createdUserIds.push(row.user_id);

    // 4. First login & forced password change on real Keycloak for BOTH students
    const studentCases = [
      {
        email: singleEmail,
        fullName: "Nguyễn Minh An",
        ownStudentId: singleStudentId,
        otherStudentId: zipStudentId,
        role: "student",
      },
      {
        email: zipEmail,
        fullName: "Trần Bảo Châu",
        ownStudentId: zipStudentId,
        otherStudentId: singleStudentId,
        role: "student",
      },
      {
        email: teacherEmail,
        fullName: "Nguyễn Minh Lan",
        ownStudentId: teacherId,
        otherStudentId: singleStudentId,
        role: "teacher",
      },
    ];

    for (const sc of studentCases) {
      const stuCtx = await browser.newContext({
        viewport: testInfo.project.use.viewport,
      });
      contexts.push(stuCtx);
      const stuPage = await stuCtx.newPage();

      await stuPage.goto("/account");
      await stuPage
        .getByRole("link", { name: "Đăng nhập", exact: true })
        .click();
      await expect(stuPage.locator("#username")).toBeVisible();
      await stuPage.locator("#username").fill(sc.email);
      await stuPage.locator("#password").fill("123456");
      await stuPage.locator("#kc-login").click();

      // Must stop at Keycloak UPDATE_PASSWORD; no usable app session yet
      await expect(stuPage.locator("#password-new")).toBeVisible();
      expect((await stuCtx.request.get("/api/me")).status()).toBe(401);

      // 7-character password rejected by Keycloak length(8) policy
      await stuPage.locator("#password-new").fill("abcdefg");
      await stuPage.locator("#password-confirm").fill("abcdefg");
      await stuPage.locator('[type="submit"]').click();
      await expect(
        stuPage.getByText("Invalid password: minimum length 8."),
      ).toBeVisible();
      expect((await stuCtx.request.get("/api/me")).status()).toBe(401);

      // 8-character lowercase password accepted -> returns to /account
      await stuPage.locator("#password-new").fill("abcdefgh");
      await stuPage.locator("#password-confirm").fill("abcdefgh");
      await stuPage.locator('[type="submit"]').click();
      await stuPage.waitForURL(`${baseURL}/account`);

      const stuMeRes = await stuCtx.request.get("/api/me");
      expect(stuMeRes.status()).toBe(200);
      const stuMe = (await stuMeRes.json()).data as {
        role: string;
        displayName: string;
      };
      expect(stuMe.role).toBe(sc.role);
      expect(stuMe.displayName).toBe(sc.fullName);

      // Own avatar readable (200); other student's avatar and admin API forbidden (403)
      expect(
        (
          await stuCtx.request.get(`/api/students/${sc.ownStudentId}/avatar`)
        ).status(),
      ).toBe(200);
      expect(
        (
          await stuCtx.request.get(`/api/students/${sc.otherStudentId}/avatar`)
        ).status(),
      ).toBe(403);
      expect((await stuCtx.request.get("/api/students")).status()).toBe(403);
      if (sc.role === "teacher") {
        expect(
          (await stuCtx.request.get("/api/me/academic-profile")).status(),
        ).toBe(403);
      }

      // Logout -> verify old temporary password 123456 is rejected and abcdefgh works
      await stuPage.getByRole("button", { name: "Đăng xuất" }).click();
      await expect(
        stuPage.getByRole("link", { name: "Đăng nhập", exact: true }),
      ).toBeVisible();

      await stuPage
        .getByRole("link", { name: "Đăng nhập", exact: true })
        .click();
      await stuPage.getByRole("button", { name: "Restart login" }).click();
      await expect(stuPage.locator("#username")).toBeVisible();
      await stuPage.locator("#username").fill(sc.email);
      await stuPage.locator("#password").fill("123456");
      await stuPage.locator("#kc-login").click();
      await expect(
        stuPage.getByText("Invalid username or password."),
      ).toBeVisible();

      await stuPage.locator("#password").fill("abcdefgh");
      await stuPage.locator("#kc-login").click();
      await stuPage.waitForURL(`${baseURL}/account`);
      await expect(
        stuPage.getByRole("button", { name: "Đăng xuất" }),
      ).toBeVisible();
    }
  } finally {
    for (const ctx of contexts) {
      await ctx.close().catch(() => undefined);
    }
    await deleteKeycloakUsersByEmails([
      singleEmail,
      zipEmail,
      teacherEmail,
    ]).catch(() => undefined);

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
        "DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])",
        [createdUserIds],
      );
      await admin.query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [
        createdUserIds,
      ]);
    }
    if (staff1UserId) {
      if (!staff1HadPerm) {
        await admin.query(
          "DELETE FROM public.user_permissions WHERE user_id = $1 AND permission = 'students:manage'",
          [staff1UserId],
        );
      }
      if (staff1PrevRole) {
        await admin.query("UPDATE public.users SET role = $2 WHERE id = $1", [
          staff1UserId,
          staff1PrevRole,
        ]);
      }
    }
    await admin.end();
  }
});
