import { test, expect, type BrowserContext } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  GRADEBOOK_CLASS_CODES,
  GRADEBOOK_SCHOOL_YEAR,
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type SubjectCode,
} from "../../src/contracts/grades.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import {
  assignHomeroomTeacherDirect,
  cleanupRosterTestArtifacts,
  seedSyntheticStudent,
  seedSyntheticTeacher,
} from "../fixtures/roster-helpers.ts";

process.loadEnvFile(".env");
test.use({ trace: "off" });

function makeSessionToken() {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token, "utf8").digest("hex");
  const handshakeHash = createHash("sha256")
    .update(`handshake:${token}`, "utf8")
    .digest("hex");
  return { token, hash, handshakeHash };
}

test("T26 E2E: staff plans/generates/swaps/locks/publishes, student views/switches terms/transfers, teacher views multi-grade schedule, session expiry", async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  if (!baseURL) throw new Error("E2E base URL is required");

  const admin = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();

  const runTag = randomUUID().slice(0, 8);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60_000);
  const authConfig = readAuthConfig();

  const contexts: BrowserContext[] = [];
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
    await admin.query(
      "DELETE FROM public.timetable_events WHERE school_year = $1",
      [GRADEBOOK_SCHOOL_YEAR],
    );
    await admin.query(
      "DELETE FROM public.timetable_versions WHERE school_year = $1",
      [GRADEBOOK_SCHOOL_YEAR],
    );

    const issuer = `https://timetable-e2e.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const stuSession = makeSessionToken();
    const mathTeacherSession = makeSessionToken();

    const adminUserId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, 'staff', $4) RETURNING id`,
        [issuer, `admin-tt-${runTag}`, `Cán bộ TKB ${runTag}`, now],
      )
    ).rows[0]!.id;
    const stuUserId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, 'student', $4) RETURNING id`,
        [issuer, `stu-tt-${runTag}`, `Nguyễn Minh Anh ${runTag}`, now],
      )
    ).rows[0]!.id;
    const mathUserId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, 'teacher', $4) RETURNING id`,
        [issuer, `gv-math-tt-${runTag}`, `Cô Toán ${runTag}`, now],
      )
    ).rows[0]!.id;
    createdUserIds.push(adminUserId, stuUserId, mathUserId);

    for (const [uid, sess] of [
      [adminUserId, adminSession],
      [stuUserId, stuSession],
      [mathUserId, mathTeacherSession],
    ] as const) {
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
        [sess.hash, sess.handshakeHash, uid, now, expiresAt],
      );
    }
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 't26-e2e')`,
      [adminUserId],
    );

    const stuId = await seedSyntheticStudent(admin, {
      code: `00T26${runTag}`,
      fullName: `Nguyễn Minh Anh ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [stuId, stuUserId],
    );
    createdStudentIds.push(stuId);

    const teacherBySubjectA1 = new Map<SubjectCode, string>();
    const teacherBySubjectA2 = new Map<SubjectCode, string>();
    for (const subj of SUBJECT_CODES) {
      const tId1 = await seedSyntheticTeacher(admin, {
        code: `GV26E1-${subj}-${runTag}`,
        email: `gv26e1-${subj.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `Cô ${SUBJECT_LABELS[subj]} 1 ${runTag}`,
        subject: SUBJECT_LABELS[subj],
      });
      if (subj === "MATH") {
        await admin.query(
          "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
          [tId1, mathUserId],
        );
      }
      const tId2 = await seedSyntheticTeacher(admin, {
        code: `GV26E2-${subj}-${runTag}`,
        email: `gv26e2-${subj.toLowerCase()}-${runTag}@example.invalid`,
        fullName: `Thầy ${SUBJECT_LABELS[subj]} 2 ${runTag}`,
        subject: SUBJECT_LABELS[subj],
      });
      createdStudentIds.push(tId1, tId2);
      teacherBySubjectA1.set(subj, tId1);
      teacherBySubjectA2.set(subj, tId2);
    }

    const gvcn10A2 = await seedSyntheticTeacher(admin, {
      code: `GVCN26-10A2-${runTag}`,
      email: `gvcn26-${runTag}@example.invalid`,
      fullName: `GVCN 10A2 ${runTag}`,
      subject: "Toán",
    });
    createdStudentIds.push(gvcn10A2);
    await assignHomeroomTeacherDirect(admin, {
      classCode: "10A2",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
      teacherId: gvcn10A2,
      actorUserId: adminUserId,
    });

    const classRes = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code FROM public.thpt_classes
       WHERE school_year = $1 AND class_code = ANY($2::text[])`,
      [GRADEBOOK_SCHOOL_YEAR, GRADEBOOK_CLASS_CODES],
    );
    const id10A2 = classRes.rows.find((c) => c.class_code === "10A2")!.id;

    // Assign all 36 class-subject pairs via API (A1 classes vs A2 classes so each teacher has free slots for swaps & multi-grade coverage)
    for (const cls of classRes.rows) {
      const mapForClass = cls.class_code.endsWith("A1")
        ? teacherBySubjectA1
        : teacherBySubjectA2;
      for (const subject of SUBJECT_CODES) {
        const res = await fetch(`${baseURL}/api/teaching-assignments`, {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            cookie: `doan2_session=${adminSession.token}`,
            origin: authConfig.appUrl.origin,
            "x-csrf-token": csrfToken(adminSession.hash, authConfig),
          },
          body: JSON.stringify({
            schoolYear: GRADEBOOK_SCHOOL_YEAR,
            classId: cls.id,
            subject,
            teacherId: mapForClass.get(subject)!,
            expectedRevision: 0,
          }),
        });
        expect(res.status).toBe(200);
      }
    }

    const originUrl = new URL(baseURL);
    const isMobile = testInfo.project.name === "mobile";

    // 1. Staff opens /account -> Thời khóa biểu -> configures, generates, swaps 2 cells, locks, hits validation error, fixes, publishes
    const staffCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(staffCtx);
    await staffCtx.addCookies([
      {
        name: "doan2_session",
        value: adminSession.token,
        domain: originUrl.hostname,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const staffPage = await staffCtx.newPage();
    await staffPage.goto("/account");
    await staffPage
      .getByRole("link", { name: "Thời khóa biểu", exact: true })
      .click();
    await staffPage.waitForURL(`${baseURL}/timetable`, { timeout: 15_000 });
    await expect(
      staffPage.getByRole("heading", { name: /Quản lý thời khóa biểu THPT/ }),
    ).toBeVisible();

    const term1 = staffPage.getByRole("button", {
      name: "Học kỳ 1",
      exact: true,
    });
    const term2 = staffPage.getByRole("button", {
      name: "Học kỳ 2",
      exact: true,
    });
    const save = staffPage.getByRole("button", {
      name: "Lưu nháp",
      exact: true,
    });
    const reload = staffPage.getByRole("button", {
      name: "Tải lại",
      exact: true,
    });
    const monday = staffPage.getByRole("checkbox", {
      name: "Thứ 2",
      exact: true,
    });
    await staffPage.route(
      "**/api/timetables?*term=2",
      async (route) => {
        await route.fulfill({
          status: 503,
          json: { error: { message: "Lỗi tải học kỳ 2" } },
        });
      },
      { times: 1 },
    );
    await term2.click();
    await expect(staffPage.getByText("Lỗi tải học kỳ 2")).toBeVisible();
    await expect(term1).toHaveAttribute("aria-pressed", "true");
    await term2.click();
    await expect(term2).toHaveAttribute("aria-pressed", "true");
    await term1.click();
    await expect(term1).toHaveAttribute("aria-pressed", "true");

    // Configure 30 standard slots & 5 periods per subject for Khối 10, 11, 12
    for (const g of [10, 11, 12] as const) {
      await staffPage
        .getByRole("button", { name: `Khối ${g}`, exact: true })
        .click();
      await staffPage
        .getByRole("button", {
          name: new RegExp(`Bật 30 ô chuẩn Khối ${g}`),
        })
        .click();
      for (const subj of SUBJECT_CODES) {
        await staffPage
          .getByLabel(`Định mức ${SUBJECT_LABELS[subj]} Khối ${g}`)
          .fill("5");
      }
    }

    staffPage.once("dialog", (d) => d.dismiss());
    await term2.click();
    await expect(term1).toHaveAttribute("aria-pressed", "true");
    await expect(staffPage.getByLabel("Định mức Toán Khối 12")).toHaveValue(
      "5",
    );

    await staffPage
      .getByRole("button", { name: "Lưu nháp", exact: true })
      .click();
    await expect(
      staffPage.getByText("Đã lưu bản nháp thời khóa biểu."),
    ).toBeVisible();

    let resume!: () => void;
    const wait = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await staffPage.route(
      "**/api/timetables/generate",
      async (route) => {
        await wait;
        await route.continue();
      },
      { times: 1 },
    );
    await staffPage
      .getByRole("button", { name: "Sinh lịch tự động", exact: true })
      .click();
    try {
      await expect(term2).toBeDisabled();
      await expect(save).toBeDisabled();
    } finally {
      resume();
    }
    await expect(
      staffPage.getByText(/Đã sinh xong 180 tiết vào bản nháp/),
    ).toBeVisible();

    await expect(staffPage.getByText(/Toán 5\/5 tiết/)).toBeVisible();

    const slot = staffPage.getByRole("checkbox", {
      name: "Khối 12 Thứ 2 S1",
      exact: true,
    });
    staffPage.once("dialog", (d) => d.dismiss());
    await slot.click();
    await expect(slot).toBeChecked();
    staffPage.once("dialog", (d) => d.accept());
    await slot.click();
    await expect(slot).not.toBeChecked();
    await save.click();
    await expect(
      staffPage.getByText("Đã lưu bản nháp thời khóa biểu."),
    ).toBeVisible();
    await slot.click();
    await save.click();
    await expect(
      staffPage.getByText("Đã lưu bản nháp thời khóa biểu."),
    ).toBeVisible();
    await staffPage
      .getByRole("button", { name: "Sinh lịch tự động", exact: true })
      .click();
    await expect(
      staffPage.getByText(/Đã sinh xong 180 tiết vào bản nháp/),
    ).toBeVisible();
    // Pick two enabled 10A1 cells whose teachers are both free in the other slot so atomic swap saves cleanly
    const swapPair = await staffPage.evaluate(async () => {
      const res = await fetch("/api/timetables?schoolYear=2026-2027&term=1");
      const { data: plan } = (await res.json()) as {
        data: {
          classes: Array<{ id: string; classCode: string }>;
          lessons: Array<{
            classId: string;
            day: number;
            shift: "AM" | "PM";
            period: number;
            subjectCode: string;
            teacherId: string;
          }>;
        };
      };
      const c10a1 = plan.classes.find((c) => c.classCode === "10A1")!;
      const lessons10a1 = plan.lessons.filter((l) => l.classId === c10a1.id);
      const otherBusy = new Set<string>(
        plan.lessons
          .filter((l) => l.classId !== c10a1.id)
          .map((l) => `${l.teacherId}:${l.day}:${l.shift}:${l.period}`),
      );
      const dailyCount = new Map<string, number>();
      for (const l of lessons10a1) {
        const dk = `${l.day}:${l.subjectCode}`;
        dailyCount.set(dk, (dailyCount.get(dk) ?? 0) + 1);
      }
      const candidates: Array<{
        a: (typeof lessons10a1)[number];
        b: (typeof lessons10a1)[number];
        sameDay: boolean;
      }> = [];
      for (let i = 0; i < lessons10a1.length; i++) {
        for (let j = i + 1; j < lessons10a1.length; j++) {
          const a = lessons10a1[i]!;
          const b = lessons10a1[j]!;
          if (a.subjectCode === b.subjectCode) continue;
          const aBusyAtB = otherBusy.has(
            `${a.teacherId}:${b.day}:${b.shift}:${b.period}`,
          );
          const bBusyAtA = otherBusy.has(
            `${b.teacherId}:${a.day}:${a.shift}:${a.period}`,
          );
          if (aBusyAtB || bBusyAtA) continue;
          const sameDay = a.day === b.day;
          if (!sameDay) {
            const aInBDay = dailyCount.get(`${b.day}:${a.subjectCode}`) ?? 0;
            const bInADay = dailyCount.get(`${a.day}:${b.subjectCode}`) ?? 0;
            if (aInBDay >= 2 || bInADay >= 2) continue;
          }
          candidates.push({ a, b, sameDay });
        }
      }
      candidates.sort((x, y) => Number(y.sameDay) - Number(x.sameDay));
      return candidates[0] ?? null;
    });
    expect(swapPair).not.toBeNull();

    // Swap those two cells in a single atomic save
    await staffPage
      .getByRole("button", { name: "Đổi 2 ô", exact: true })
      .click();
    const visibleContainer = isMobile
      ? staffPage.locator(".timetable-mobile-only")
      : staffPage.locator(".timetable-desktop-only");

    if (isMobile) {
      await visibleContainer
        .getByRole("button", { name: `Thứ ${swapPair!.a.day}`, exact: true })
        .click();
    }
    const keyA = `${swapPair!.a.day}:${swapPair!.a.shift}:${swapPair!.a.period}`;
    const keyB = `${swapPair!.b.day}:${swapPair!.b.shift}:${swapPair!.b.period}`;
    await visibleContainer
      .locator(`[data-cell-key="${keyA}"]`)
      .getByRole("button", { name: "Chọn ô" })
      .click();
    if (isMobile && swapPair!.b.day !== swapPair!.a.day) {
      await visibleContainer
        .getByRole("button", { name: `Thứ ${swapPair!.b.day}`, exact: true })
        .click();
    }
    await visibleContainer
      .locator(`[data-cell-key="${keyB}"]`)
      .getByRole("button", { name: "Đổi vào đây" })
      .click();
    await expect(
      staffPage.getByText("Đã đổi 2 ô và lưu bản nháp."),
    ).toBeVisible();

    if (isMobile) {
      await visibleContainer
        .getByRole("button", { name: "Thứ 2", exact: true })
        .click();
    }

    // Lock cell 2:AM:1 and verify toggle works
    await visibleContainer
      .locator('[data-cell-key="2:AM:1"]')
      .getByRole("button", { name: "Khóa", exact: true })
      .click();
    await expect(
      visibleContainer
        .locator('[data-cell-key="2:AM:1"]')
        .getByRole("button", { name: "Mở khóa", exact: true }),
    ).toBeVisible();

    await monday.click();
    await expect(monday).toBeChecked();
    await expect(
      staffPage.getByText(/Có tiết đang khóa trong khung này/),
    ).toBeVisible();
    // Save draft with lock, then test error & jump-to-cell: unlock 2:AM:1, temporarily change 2:AM:3 to match 2:AM:1 and 2:AM:2 if needed or clear 2:AM:1 to trigger MISSING_LESSON
    await staffPage
      .getByRole("button", { name: "Lưu nháp", exact: true })
      .click();
    await expect(
      staffPage.getByText("Đã lưu bản nháp thời khóa biểu."),
    ).toBeVisible();

    await visibleContainer
      .locator('[data-cell-key="2:AM:1"]')
      .getByRole("button", { name: "Mở khóa", exact: true })
      .click();
    const prevSubjVal = await visibleContainer
      .locator('[data-cell-key="2:AM:1"] select')
      .inputValue();
    await visibleContainer
      .locator('[data-cell-key="2:AM:1"] select')
      .selectOption("");
    await expect(staffPage.getByText(/Kiểm tra quy tắc/)).toBeVisible();
    await staffPage
      .getByRole("button", { name: "Đi tới ô", exact: true })
      .first()
      .click();

    // Restore subject, save, and publish
    await visibleContainer
      .locator('[data-cell-key="2:AM:1"] select')
      .selectOption(prevSubjVal);
    await staffPage
      .getByRole("button", { name: "Lưu nháp", exact: true })
      .click();
    await expect(
      staffPage.getByText("Đã lưu bản nháp thời khóa biểu."),
    ).toBeVisible();

    await staffPage
      .getByRole("button", { name: "Công bố lịch", exact: true })
      .click();
    await expect(
      staffPage.getByText(/Đã công bố thời khóa biểu Học kỳ 1/),
    ).toBeVisible();

    staffPage.once("dialog", (d) => d.accept());
    await monday.click();
    await expect(monday).not.toBeChecked();
    staffPage.once("dialog", (d) => d.dismiss());
    await reload.click();
    await expect(monday).not.toBeChecked();
    staffPage.once("dialog", (d) => d.accept());
    await reload.click();
    await expect(monday).toBeChecked();
    const cloneBtn = staffPage.getByRole("button", {
      name: "Sao chép vào nháp",
      exact: true,
    });
    staffPage.once("dialog", (d) => d.accept());
    await cloneBtn.click();
    await expect(
      staffPage.getByText(/Đã sao chép phiên bản đã chọn/),
    ).toBeVisible();

    // Also switch to teacher view in staff panel briefly
    await staffPage
      .getByRole("button", { name: "Theo giáo viên", exact: true })
      .click();
    await expect(
      staffPage.getByLabel("Chọn giáo viên xem lịch dạy"),
    ).toBeVisible();

    const staffOverflow = await staffPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(staffOverflow).toBe(false);

    // 2. Student opens /account -> /timetable, checks mobile day selector / desktop grid, rapid term switch race, and transfer 10A1 -> 10A2
    const stuCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(stuCtx);
    await stuCtx.addCookies([
      {
        name: "doan2_session",
        value: stuSession.token,
        domain: originUrl.hostname,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const stuPage = await stuCtx.newPage();
    await stuPage.goto("/account");
    await stuPage
      .getByRole("link", { name: "Thời khóa biểu", exact: true })
      .click();
    await stuPage.waitForURL(`${baseURL}/timetable`, { timeout: 15_000 });
    await expect(stuPage.getByTestId("timetable-class-code")).toHaveText(
      "10A1",
    );
    await expect(stuPage.getByTestId("timetable-entry-count")).toHaveText("30");

    if (isMobile) {
      await stuPage.getByRole("button", { name: "Thứ 3", exact: true }).click();
      await expect(
        stuPage.getByRole("button", { name: "Thứ 3", exact: true }),
      ).toHaveAttribute("aria-pressed", "true");
    }

    const stuOverflow = await stuPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(stuOverflow).toBe(false);

    // Rapid term switch race: delay term=2 response, click HK2 then quickly HK1 -> final view must stay HK1 (not overwritten by late HK2)
    let delayedResolve: (() => void) | null = null;
    await stuPage.route("**/api/me/timetable?term=2", async (route) => {
      await new Promise<void>((resolve) => {
        delayedResolve = resolve;
      });
      await route.continue().catch(() => {});
    });
    await stuPage
      .getByRole("button", { name: "Học kỳ 2", exact: true })
      .click();
    await stuPage
      .getByRole("button", { name: "Học kỳ 1", exact: true })
      .click();
    await expect(stuPage.getByTestId("timetable-class-code")).toHaveText(
      "10A1",
    );
    if (delayedResolve) {
      (delayedResolve as () => void)();
    }
    await stuPage.unroute("**/api/me/timetable?term=2");
    await expect(
      stuPage.getByRole("heading", {
        name: /Thời khóa biểu lớp 10A1 · Học kỳ 1/,
      }),
    ).toBeVisible();

    // Transfer student 10A1 -> 10A2 and reload -> sees 10A2
    const stuRevRes = await admin.query<{ revision: number }>(
      "SELECT revision FROM public.thpt_students WHERE id = $1",
      [stuId],
    );
    const transferRes = await fetch(
      `${baseURL}/api/classes/${id10A2}/enrollments`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `doan2_session=${adminSession.token}`,
          origin: authConfig.appUrl.origin,
          "x-csrf-token": csrfToken(adminSession.hash, authConfig),
        },
        body: JSON.stringify({
          studentId: stuId,
          expectedStudentRevision: Number(stuRevRes.rows[0]!.revision),
        }),
      },
    );
    expect(transferRes.status).toBe(201);

    await stuPage.getByRole("button", { name: "Tải lại", exact: true }).click();
    await expect(stuPage.getByTestId("timetable-class-code")).toHaveText(
      "10A2",
    );

    // 3. Teacher opens /account -> /timetable and sees 15 periods across all 3 grades (10A1, 11A1, 12A1)
    const teacherCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(teacherCtx);
    await teacherCtx.addCookies([
      {
        name: "doan2_session",
        value: mathTeacherSession.token,
        domain: originUrl.hostname,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const teacherPage = await teacherCtx.newPage();
    await teacherPage.goto("/account");
    await teacherPage
      .getByRole("link", { name: "Thời khóa biểu", exact: true })
      .click();
    await teacherPage.waitForURL(`${baseURL}/timetable`, { timeout: 15_000 });
    await expect(
      teacherPage.getByRole("heading", { name: /Lịch giảng dạy · Học kỳ 1/ }),
    ).toBeVisible();
    await expect(teacherPage.getByTestId("timetable-entry-count")).toHaveText(
      "15",
    );

    // 4. Session expiry clears displayed schedule and prompts re-login
    await admin.query(
      `UPDATE public.auth_sessions
       SET created_at = $2, last_seen_at = $2, expires_at = $3
       WHERE user_id = $1`,
      [
        mathUserId,
        new Date(now.getTime() - 2 * 60 * 60_000),
        new Date(now.getTime() - 60_000),
      ],
    );
    await teacherPage
      .getByRole("button", { name: "Học kỳ 2", exact: true })
      .click();
    await expect(
      teacherPage.getByRole("heading", { name: "Phiên đăng nhập đã hết hạn" }),
    ).toBeVisible();
    await expect(teacherPage.getByTestId("timetable-entry-count")).toHaveCount(
      0,
    );
  } finally {
    for (const ctx of contexts) {
      await ctx.close().catch(() => {});
    }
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
    await admin.end();
  }
});
