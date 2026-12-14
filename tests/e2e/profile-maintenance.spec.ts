import { test, expect, type BrowserContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "pg";
import {
  assignHomeroomTeacherDirect,
  cleanupRosterTestArtifacts,
  seedSyntheticTeacher,
} from "../fixtures/roster-helpers.ts";
import { createSyntheticAvatar } from "../fixtures/t23-helpers.ts";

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

test("T23 E2E profile maintenance: edit, class transfer, class removal, archive, GVCN swap, and real Keycloak disable on desktop & mobile", async ({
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
  let logoutFaultFile: string | undefined;
  const stuCode = `00PM${runTag}`;
  const stuEmail = `pm-stu-${runTag}@example.invalid`;
  const stuInitialName = `Nguyễn An ${runTag}`;
  const stuEditedName = `Nguyễn An Đã Sửa ${runTag}`;
  const stuPassword = `Pass_${runTag}`;

  const teacher1Code = `GV-PM1-${runTag}`;
  const teacher2Code = `GV-PM2-${runTag}`;
  const teacher1Name = `Cô Hoa ${runTag}`;
  const teacher2Name = `Thầy Minh ${runTag}`;

  const contexts: BrowserContext[] = [];
  let staff1UserId: string | null = null;
  let staff1PrevRole: string | null = null;
  let staff1HadPerm = false;
  const createdStudentIds: string[] = [];
  const createdUserIds: string[] = [];

  try {
    // 1. Login admin staff1 via Keycloak
    const adminCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(adminCtx);
    const adminPage = await adminCtx.newPage();

    await adminPage.goto("/account");
    await adminPage
      .getByRole("link", { name: "Đăng nhập", exact: true })
      .click();
    await expect(adminPage.locator("#username")).toBeVisible({
      timeout: 15_000,
    });
    await adminPage.locator("#username").fill("staff1");
    await adminPage
      .locator("#password")
      .fill(process.env.LAB_STAFF1_PASSWORD ?? "");
    await adminPage.locator("#kc-login").click();
    await adminPage.waitForURL(`${baseURL}/account`, { timeout: 15_000 });

    const meRes = await adminCtx.request.get("/api/me");
    expect(meRes.status()).toBe(200);
    const staffMe = (await meRes.json()).data as { id: string; role: string };
    staff1UserId = staffMe.id;
    staff1PrevRole = staffMe.role;
    const permRow = await admin.query(
      "SELECT 1 FROM public.user_permissions WHERE user_id = $1 AND permission = 'students:manage'",
      [staff1UserId],
    );
    staff1HadPerm = (permRow.rowCount ?? 0) > 0;

    await admin.query("UPDATE public.users SET role = 'staff' WHERE id = $1", [
      staff1UserId,
    ]);
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 'pm-e2e')
       ON CONFLICT (user_id, permission) DO NOTHING`,
      [staff1UserId],
    );

    // Seed two teachers and ensure 10A1 + 10A2 have GVCN
    const teacher1Id = await seedSyntheticTeacher(admin, {
      code: teacher1Code,
      email: `gv-pm1-${runTag}@example.invalid`,
      fullName: teacher1Name,
      subject: "Toán",
      classCode: "10A1",
      schoolYear: "2026-2027",
      gradeLevel: 10,
    });
    const teacher2Id = await seedSyntheticTeacher(admin, {
      code: teacher2Code,
      email: `gv-pm2-${runTag}@example.invalid`,
      fullName: teacher2Name,
      subject: "Vật lý",
      classCode: "10A2",
      schoolYear: "2026-2027",
      gradeLevel: 10,
    });
    createdStudentIds.push(teacher1Id, teacher2Id);

    const backupTeacher10A2Id = await seedSyntheticTeacher(admin, {
      code: `GV-PMB-${runTag}`,
      email: `gv-pmb-${runTag}@example.invalid`,
      fullName: `Cô Dự Phòng ${runTag}`,
      subject: "Ngữ văn",
      classCode: "10A1",
      schoolYear: "2026-2027",
      gradeLevel: 10,
    });
    createdStudentIds.push(backupTeacher10A2Id);

    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A1",
      schoolYear: "2026-2027",
      teacherId: teacher1Id,
      actorUserId: staff1UserId,
    });
    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A2",
      schoolYear: "2026-2027",
      teacherId: teacher2Id,
      actorUserId: staff1UserId,
    });

    // 2. Admin admits student in 10A1 & provisions Keycloak account
    await adminPage.goto("/students");
    const jpgAvatar = await createSyntheticAvatar("jpeg");
    await adminPage.locator('input[name="studentCode"]').fill(stuCode);
    await adminPage.locator('input[name="email"]').fill(stuEmail);
    await adminPage.locator('input[name="fullName"]').fill(stuInitialName);
    await adminPage.locator('input[name="birthYear"]').fill("2010");
    await adminPage.locator('select[name="gender"]').selectOption("nam");
    await adminPage
      .getByLabel("Lớp và năm học")
      .selectOption("2026-2027::10A1");
    await adminPage.locator('input[name="avatar"]').setInputFiles({
      name: "stu.jpg",
      mimeType: "image/jpeg",
      buffer: Buffer.from(jpgAvatar),
    });
    await expect(
      adminPage.getByAltText("Xem trước ảnh học sinh"),
    ).toBeVisible();
    await adminPage.getByLabel(/Tôi đã đối chiếu ảnh khớp đúng người/).check();
    await adminPage
      .getByRole("button", { name: "Lưu hồ sơ học sinh", exact: true })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã lưu hồ sơ ${stuCode}`)),
    ).toBeVisible();

    const stuRowRes = await admin.query<{ id: string }>(
      "SELECT id FROM public.thpt_students WHERE student_code = $1",
      [stuCode],
    );
    const stuId = stuRowRes.rows[0]!.id;
    createdStudentIds.push(stuId);

    const stuRow = adminPage.locator("tr").filter({ hasText: stuCode });
    await stuRow
      .getByRole("button", { name: "Cấp tài khoản", exact: true })
      .click();
    await adminPage
      .getByRole("button", { name: "Xác nhận cấp tài khoản", exact: true })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã cấp tài khoản cho ${stuCode}`)),
    ).toBeVisible();

    const provStuRes = await admin.query<{ user_id: string; subject: string }>(
      "SELECT s.user_id, u.subject FROM public.thpt_students s JOIN public.users u ON u.id = s.user_id WHERE s.id = $1",
      [stuId],
    );
    if (provStuRes.rows[0]?.user_id) {
      createdUserIds.push(provStuRes.rows[0].user_id);
    }
    const subject = provStuRes.rows[0]?.subject;
    const testStorage = process.env.DOAN2_E2E_STORAGE_ROOT;
    if (!subject || !/^[\da-f-]{36}$/i.test(subject) || !testStorage) {
      throw new Error(
        "Missing Keycloak subject or E2E storage for the test account",
      );
    }
    logoutFaultFile = join(
      testStorage,
      `keycloak-logout-${subject}.unavailable`,
    );

    // 3. Real Keycloak first login -> temp password 123456 -> new 8+ char password
    const stuCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(stuCtx);
    const stuPage = await stuCtx.newPage();
    await stuPage.goto("/account");
    await stuPage.getByRole("link", { name: "Đăng nhập", exact: true }).click();
    await expect(stuPage.locator("#username")).toBeVisible({ timeout: 15_000 });
    await stuPage.locator("#username").fill(stuEmail);
    await stuPage.locator("#password").fill("123456");
    await stuPage.locator("#kc-login").click();
    await expect(stuPage.locator("#password-new")).toBeVisible({
      timeout: 15_000,
    });
    await stuPage.locator("#password-new").fill(stuPassword);
    await stuPage.locator("#password-confirm").fill(stuPassword);
    await stuPage
      .locator('input[type="submit"], button[type="submit"]')
      .first()
      .click();
    await stuPage.waitForURL(`${baseURL}/account`, { timeout: 15_000 });

    expect((await stuCtx.request.get("/api/me")).status()).toBe(200);

    // 4. Admin edits student name; verify email is read-only & persists across reload
    await stuRow.getByRole("button", { name: "Sửa", exact: true }).click();
    await expect(adminPage.getByLabel("Email cần sửa")).toBeDisabled();
    await adminPage.getByLabel("Họ và tên cần sửa").fill(stuEditedName);
    // Model a second admin saving another field while the edit form is open.
    await admin.query(
      "UPDATE public.thpt_students SET birth_year = 2011, revision = revision + 1 WHERE id = $1",
      [stuId],
    );
    const saveChanges = adminPage.getByRole("button", {
      name: "Lưu thay đổi",
      exact: true,
    });
    await saveChanges.click();
    await adminPage
      .getByRole("button", { name: "Tải dữ liệu mới", exact: true })
      .click();
    await expect(adminPage.getByLabel("Năm sinh cần sửa")).toHaveValue("2011");
    await expect(adminPage.getByLabel("Họ và tên cần sửa")).toHaveValue(
      stuEditedName,
    );
    await adminPage
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã cập nhật hồ sơ ${stuCode}`)),
    ).toBeVisible();

    await adminPage.reload();
    await expect(
      adminPage.locator("tr").filter({ hasText: stuCode }),
    ).toContainText(stuEditedName);
    await expect(
      adminPage.locator("tr").filter({ hasText: stuCode }),
    ).toContainText("2011");

    // 5. Roster tab: edit student visible -> transfer 10A1 -> 10A2 -> remove from 10A2 (login stays alive) -> re-enroll
    await adminPage.getByRole("tab", { name: "Xếp lớp", exact: true }).click();
    await adminPage.getByRole("button", { name: /^10A1/ }).click();
    const rosterStuRow = adminPage
      .locator('section[aria-labelledby="class-detail-heading"] tr')
      .filter({ hasText: stuCode });
    await expect(rosterStuRow).toContainText(stuEditedName);

    await rosterStuRow
      .getByRole("button", { name: "Chuyển lớp", exact: true })
      .click();
    const target10A2 = await admin.query<{ id: string }>(
      "SELECT id FROM public.thpt_classes WHERE class_code = '10A2' AND school_year = '2026-2027'",
    );
    await adminPage
      .getByLabel("Chọn lớp đích để chuyển")
      .selectOption({ value: target10A2.rows[0]!.id });
    await adminPage
      .getByRole("button", { name: "Xác nhận chuyển lớp đích", exact: true })
      .click();
    await expect(
      adminPage.getByText(
        new RegExp(`Đã chuyển học sinh .*${stuCode}.* sang lớp 10A2`),
      ),
    ).toBeVisible();

    // Switch to 10A2 and remove student with reason
    await adminPage.getByRole("button", { name: /^10A2/ }).click();
    const roster10A2Row = adminPage
      .locator('section[aria-labelledby="class-detail-heading"] tr')
      .filter({ hasText: stuCode });
    await roster10A2Row
      .getByRole("button", { name: "Đưa ra khỏi lớp", exact: true })
      .click();
    await adminPage
      .getByLabel("Lý do đưa ra khỏi lớp")
      .fill("Tạm chuyển nhóm chờ");
    await adminPage
      .getByRole("button", { name: "Xác nhận đưa ra khỏi lớp", exact: true })
      .click();
    await expect(
      adminPage.getByText(/Tài khoản đăng nhập vẫn hoạt động bình thường/),
    ).toBeVisible();

    // Removed student session STILL works!
    expect((await stuCtx.request.get("/api/me")).status()).toBe(200);

    // Re-enroll into 10A2
    await adminPage
      .getByLabel("Tìm theo mã học sinh hoặc họ tên")
      .fill(stuCode);
    await adminPage
      .getByLabel("Chọn học sinh để xếp vào lớp")
      .selectOption({ value: stuId });
    await adminPage
      .getByRole("button", { name: "Thêm học sinh vào lớp", exact: true })
      .click();
    await expect(
      adminPage.getByText(
        new RegExp(`Đã xếp học sinh .*${stuCode}.* vào lớp 10A2`),
      ),
    ).toBeVisible();

    // 6. Teacher flow: edit teacher1 subject -> blocked archive while GVCN -> jump to replace GVCN -> archive teacher1
    await adminPage
      .getByRole("tab", { name: "Thêm hồ sơ", exact: true })
      .click();
    await adminPage
      .getByLabel("Danh mục đang xem", { exact: true })
      .selectOption("teacher");
    const teacherRow = adminPage
      .locator("tr")
      .filter({ hasText: teacher1Code });
    await teacherRow.getByRole("button", { name: "Sửa", exact: true }).click();
    await adminPage.getByLabel("Môn học cần sửa").fill("Sinh học");
    await adminPage
      .getByRole("button", { name: "Lưu thay đổi", exact: true })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã cập nhật hồ sơ ${teacher1Code}`)),
    ).toBeVisible();

    await teacherRow
      .getByRole("button", { name: "Lưu trữ hồ sơ", exact: true })
      .click();
    await adminPage.getByLabel("Lý do lưu trữ").fill("Nghỉ công tác");
    await adminPage
      .getByRole("button", { name: "Xác nhận lưu trữ hồ sơ", exact: true })
      .click();
    await expect(
      adminPage.getByRole("button", { name: /Đổi GVCN lớp 10A1/ }),
    ).toBeVisible();
    await adminPage.getByRole("button", { name: /Đổi GVCN lớp 10A1/ }).click();

    await expect(
      adminPage.getByText(
        new RegExp(`Đang phụ trách: ${teacher1Name} · Sinh học`),
      ),
    ).toBeVisible();
    await adminPage
      .getByLabel("Chọn giáo viên chủ nhiệm")
      .selectOption({ value: backupTeacher10A2Id });
    await adminPage
      .getByRole("button", { name: "Lưu giáo viên chủ nhiệm", exact: true })
      .click();
    await expect(
      adminPage.getByText(
        new RegExp(`Đã lưu giáo viên chủ nhiệm Cô Dự Phòng ${runTag}`),
      ),
    ).toBeVisible();

    await adminPage
      .getByRole("tab", { name: "Thêm hồ sơ", exact: true })
      .click();
    await adminPage
      .getByLabel("Danh mục đang xem", { exact: true })
      .selectOption("teacher");
    await adminPage
      .locator("tr")
      .filter({ hasText: teacher1Code })
      .getByRole("button", { name: "Lưu trữ hồ sơ", exact: true })
      .click();
    await adminPage.getByLabel("Lý do lưu trữ").fill("Nghỉ công tác");
    await adminPage
      .getByRole("button", { name: "Xác nhận lưu trữ hồ sơ", exact: true })
      .click();
    await expect(
      adminPage.getByText(new RegExp(`Đã lưu trữ hồ sơ ${teacher1Code}`)),
    ).toBeVisible();

    // 7. Archive with real Keycloak disable and a temporary failure on session logout.
    await writeFile(logoutFaultFile, "", { flag: "wx" });
    await adminPage
      .getByLabel("Danh mục đang xem", { exact: true })
      .selectOption("student");
    await adminPage
      .locator("tr")
      .filter({ hasText: stuCode })
      .getByRole("button", { name: "Lưu trữ hồ sơ", exact: true })
      .click();
    await adminPage.getByLabel("Lý do lưu trữ").fill("Chuyển trường");
    await adminPage
      .getByRole("button", { name: "Xác nhận lưu trữ hồ sơ", exact: true })
      .click();
    await expect(
      adminPage.getByText(
        new RegExp(`Đã lưu trữ hồ sơ ${stuCode}.*Chờ khóa Keycloak.*10A2`),
      ),
    ).toBeVisible();

    await adminPage.getByLabel("Lọc trạng thái hồ sơ").selectOption("archived");
    const archivedStudent = adminPage
      .locator("tr")
      .filter({ hasText: stuCode });
    await expect(archivedStudent).toContainText("Chờ khóa Keycloak");
    expect((await stuCtx.request.get("/api/me")).status()).toBe(401);

    await rm(logoutFaultFile);
    await archivedStudent
      .getByRole("button", { name: "Thử khóa lại Keycloak", exact: true })
      .click();
    await expect(archivedStudent).toContainText("Đã khóa");
    const profileSearch = adminPage.getByRole("searchbox", {
      name: "Tìm hồ sơ",
    });
    await profileSearch.fill("khong-khop-bat-ky-ho-so");
    await expect(archivedStudent).toHaveCount(0);
    await expect(
      adminPage.getByText("Không tìm thấy hồ sơ phù hợp."),
    ).toBeVisible();
    await profileSearch.fill(stuCode.toLowerCase());
    await expect(archivedStudent).toBeVisible();
    await profileSearch.clear();

    // A delayed archived response must not replace the active list.
    const filter = adminPage.getByLabel("Lọc trạng thái hồ sơ");
    const archivedRequest = /\/api\/students\?status=archived$/;
    const requestStarted = Promise.withResolvers<void>();
    const releaseRequest = Promise.withResolvers<void>();
    const requestFinished = Promise.withResolvers<void>();
    await filter.selectOption("active");
    await adminPage.route(archivedRequest, async (route) => {
      requestStarted.resolve();
      await releaseRequest.promise;
      try {
        await route.continue().catch(() => undefined);
      } finally {
        requestFinished.resolve();
      }
    });
    try {
      await filter.selectOption("archived");
      await requestStarted.promise;
      await expect(
        adminPage.getByRole("status").getByText("Đang tải danh sách hồ sơ…"),
      ).toBeVisible();
      await expect(archivedStudent).toHaveCount(0);
      const activeResponse = adminPage.waitForResponse((response) =>
        response.url().endsWith("/api/students?status=active"),
      );
      await filter.selectOption("active");
      await activeResponse;
      releaseRequest.resolve();
      await requestFinished.promise;
      await expect(archivedStudent).toHaveCount(0);
    } finally {
      releaseRequest.resolve();
      await adminPage.unroute(archivedRequest);
    }

    // Fresh login on real Keycloak is blocked because user is disabled
    const blockedLoginCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(blockedLoginCtx);
    const blockedPage = await blockedLoginCtx.newPage();
    await blockedPage.goto("/account");
    await blockedPage
      .getByRole("link", { name: "Đăng nhập", exact: true })
      .click();
    await expect(blockedPage.locator("#username")).toBeVisible({
      timeout: 15_000,
    });
    await blockedPage.locator("#username").fill(stuEmail);
    await blockedPage.locator("#password").fill(stuPassword);
    await blockedPage.locator("#kc-login").click();
    await expect(
      blockedPage.locator(".kc-feedback-text, #input-error"),
    ).toBeVisible({
      timeout: 15_000,
    });

    // No horizontal overflow on desktop/mobile
    const noOverflow = await adminPage.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noOverflow).toBe(true);
  } finally {
    if (logoutFaultFile) await rm(logoutFaultFile, { force: true });
    await Promise.all(contexts.map((c) => c.close().catch(() => undefined)));
    await deleteKeycloakUsersByEmails([stuEmail]).catch(() => undefined);
    await cleanupRosterTestArtifacts(admin, {
      studentIds: createdStudentIds,
    });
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
