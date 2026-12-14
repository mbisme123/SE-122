import { test, expect, type BrowserContext } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  cleanupRosterTestArtifacts,
  seedSyntheticStudent,
  seedSyntheticTeacher,
} from "../fixtures/roster-helpers.ts";

process.loadEnvFile(".env");
test.use({ trace: "off" });

test("Class rosters E2E: GVCN prerequisite, persistent reload, single search placement, CSV import, and responsive desktop/mobile", async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(90_000);
  if (!baseURL) throw new Error("E2E base URL is required");

  const admin = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();

  const runTag = randomUUID().slice(0, 8);
  const teacherCode = `GV-ROSTER-${runTag}`;
  const stuSingleCode = `00R1${runTag}`;
  const stuCsvACode = `00R2${runTag}`;
  const stuCsvBCode = `00R3${runTag}`;
  const csvFilename = `10a2-roster-${runTag}.csv`;

  const contexts: BrowserContext[] = [];
  let staff1UserId: string | null = null;
  let staff1PrevRole: string | null = null;
  let staff1HadPerm = false;
  const createdStudentIds: string[] = [];

  try {
    // Seed 1 synthetic teacher and 3 unassigned Grade 10 students
    createdStudentIds.push(
      await seedSyntheticTeacher(admin, {
        code: teacherCode,
        email: `gv-roster-${runTag}@example.invalid`,
        fullName: `Cô Hương ${runTag}`,
        subject: "Toán",
        classCode: "10A1",
        schoolYear: "2026-2027",
        gradeLevel: 10,
      }),
    );
    for (const [code, name] of [
      [stuSingleCode, `Nguyễn An ${runTag}`],
      [stuCsvACode, `Trần Bình ${runTag}`],
      [stuCsvBCode, `Lê Châu ${runTag}`],
    ] as const) {
      createdStudentIds.push(
        await seedSyntheticStudent(admin, {
          code,
          fullName: name,
          gradeLevel: 10,
          classCode: "CHUA_XEP_10",
          schoolYear: "2026-2027",
        }),
      );
    }

    const ctx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(ctx);
    const page = await ctx.newPage();

    await page.goto("/account");
    await page.getByRole("link", { name: "Đăng nhập", exact: true }).click();
    await expect(page.locator("#username")).toBeVisible({ timeout: 15_000 });
    await page.locator("#username").fill("staff1");
    await page.locator("#password").fill(process.env.LAB_STAFF1_PASSWORD ?? "");
    await page.locator("#kc-login").click();
    await page.waitForURL(`${baseURL}/account`, { timeout: 15_000 });

    const meRes = await ctx.request.get("/api/me");
    expect(meRes.status()).toBe(200);
    const staffMe = (await meRes.json()).data as {
      id: string;
      role: string;
    };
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
       VALUES ($1, 'students:manage', 'roster-e2e')
       ON CONFLICT (user_id, permission) DO NOTHING`,
      [staff1UserId],
    );

    await page.goto("/students");
    await expect(
      page.getByRole("heading", {
        name: "Quản lý học sinh và giáo viên",
        exact: true,
      }),
    ).toBeVisible();

    await page.getByRole("tab", { name: "Xếp lớp", exact: true }).click();
    await expect(
      page.getByRole("heading", {
        name: /Xếp lớp năm học 2026-2027/,
      }),
    ).toBeVisible();

    // Ensure all 6 class cards are visible (10A1..12A2)
    for (const code of ["10A1", "10A2", "11A1", "11A2", "12A1", "12A2"]) {
      await expect(
        page.getByRole("button", { name: new RegExp(`^${code}`) }),
      ).toBeVisible();
    }

    // Lock state on 10A2 (fresh class without GVCN)
    await page.getByRole("button", { name: /^10A2/ }).click();
    await expect(
      page.getByText(/Chưa lưu giáo viên chủ nhiệm cho lớp 10A2/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Thêm học sinh vào lớp", exact: true }),
    ).toBeDisabled();
    await expect(
      page.getByRole("button", { name: "Tải CSV và xem trước", exact: true }),
    ).toBeDisabled();

    // Assign GVCN and save
    await page
      .getByLabel("Chọn giáo viên chủ nhiệm")
      .selectOption({ value: createdStudentIds[0]! });
    await page
      .getByRole("button", { name: "Lưu giáo viên chủ nhiệm", exact: true })
      .click();
    await expect(
      page.getByText(
        new RegExp(
          `Đã lưu giáo viên chủ nhiệm Cô Hương ${runTag} cho lớp 10A2`,
        ),
      ),
    ).toBeVisible();

    // Reload and verify GVCN persisted and controls unlocked
    await page.reload();
    await page.getByRole("tab", { name: "Xếp lớp", exact: true }).click();
    await page.getByRole("button", { name: /^10A2/ }).click();
    await expect(
      page.getByText(new RegExp(`Đang phụ trách: Cô Hương ${runTag}`)),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Tải CSV và xem trước", exact: true }),
    ).toBeEnabled();

    // Keep 10A1 pending while switching away from 10A2, then select 11A1.
    const {
      rows: [class10A1],
    } = await admin.query<{ id: string }>(
      "SELECT id FROM public.thpt_classes WHERE school_year = '2026-2027' AND class_code = '10A1'",
    );
    const slowRoster = `**/api/classes/${class10A1!.id}/roster`;
    let releaseRoster = () => {};
    const rosterGate = new Promise<void>((resolve) => {
      releaseRoster = resolve;
    });
    let markRosterRequested = () => {};
    const rosterRequested = new Promise<void>((resolve) => {
      markRosterRequested = resolve;
    });
    let markRosterFinished = () => {};
    const rosterFinished = new Promise<void>((resolve) => {
      markRosterFinished = resolve;
    });
    await page.route(slowRoster, async (route) => {
      markRosterRequested();
      await rosterGate;
      try {
        await route.continue().catch(() => undefined);
      } finally {
        markRosterFinished();
      }
    });
    try {
      await page.getByRole("button", { name: /^10A1/ }).click();
      await rosterRequested;
      await expect(
        page.getByRole("heading", { name: /^Lớp 10A2/ }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", {
          name: "Thêm học sinh vào lớp",
          exact: true,
        }),
      ).toHaveCount(0);
      await page.getByRole("button", { name: /^11A1/ }).click();
      await expect(
        page.getByRole("heading", { name: /^Lớp 11A1/ }),
      ).toBeVisible();
      releaseRoster();
      await rosterFinished;
      await expect(
        page.getByRole("heading", { name: /^Lớp 11A1/ }),
      ).toBeVisible();
    } finally {
      releaseRoster();
      await page.unroute(slowRoster);
    }
    await page.getByRole("button", { name: /^10A2/ }).click();

    // Add single student from search
    await page
      .getByLabel("Tìm theo mã học sinh hoặc họ tên")
      .fill(stuSingleCode);
    await page
      .getByLabel("Chọn học sinh để xếp vào lớp")
      .selectOption({ value: createdStudentIds[1]! });
    await page
      .getByRole("button", { name: "Thêm học sinh vào lớp", exact: true })
      .click();
    await expect(
      page.getByText(
        new RegExp(`Đã xếp học sinh .*${stuSingleCode}.* vào lớp 10A2`),
      ),
    ).toBeVisible();

    // Upload CSV of 2 remaining students -> preview -> confirm
    const previewButton = page.getByRole("button", {
      name: "Tải CSV và xem trước",
      exact: true,
    });
    await expect(previewButton).toBeEnabled();
    await page.locator('input[type="file"][name="file"]').setInputFiles({
      name: csvFilename,
      mimeType: "text/csv",
      buffer: Buffer.from(
        `student_code\n${stuCsvACode}\n${stuCsvBCode}\n`,
        "utf8",
      ),
    });
    await previewButton.click();
    await expect(
      page.getByText(/Đã kiểm tra 2 dòng: 2 thêm mới/),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Xác nhận xếp lớp từ CSV", exact: true })
      .click();
    await expect(
      page.getByText(/Hoàn tất nhập CSV lớp 10A2: thêm mới 2/),
    ).toBeVisible();

    const detailSection = page.locator(
      'section[aria-labelledby="class-detail-heading"]',
    );
    for (const code of [stuSingleCode, stuCsvACode, stuCsvBCode]) {
      await expect(
        detailSection.getByRole("cell", { name: code, exact: true }).last(),
      ).toBeVisible();
    }

    // No horizontal page overflow on active viewport (covers desktop & mobile project)
    const noOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    );
    expect(noOverflow).toBe(true);
  } finally {
    await Promise.all(contexts.map((c) => c.close().catch(() => undefined)));
    const ownedImports = await admin.query<{ id: string }>(
      "SELECT id FROM public.class_roster_imports WHERE created_by = $1 AND source_filename = $2",
      [staff1UserId, csvFilename],
    );
    await cleanupRosterTestArtifacts(admin, {
      studentIds: createdStudentIds,
      importIds: ownedImports.rows.map(({ id }) => id),
    });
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
