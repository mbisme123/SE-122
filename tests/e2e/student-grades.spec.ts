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

test("T25 E2E: student views read-only transcript from /account, switches terms, reloads after edit/void, handles race/error/expired/unlinked/non-student", async ({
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

    const issuer = `https://student-grades-e2e.invalid/${runTag}`;
    const adminSession = makeSessionToken();
    const studentSession = makeSessionToken();
    const unlinkedSession = makeSessionToken();

    const adminUserRes = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES ($1, $2, $3, 'staff', $4)
       RETURNING id`,
      [issuer, `admin-e2e-${runTag}`, `Admin E2E ${runTag}`, now],
    );
    const adminUserId = adminUserRes.rows[0]!.id;
    createdUserIds.push(adminUserId);
    await admin.query(
      `INSERT INTO public.auth_sessions
       (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
       VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
      [adminSession.hash, adminSession.handshakeHash, adminUserId, now, expiresAt],
    );
    await admin.query(
      `INSERT INTO public.user_permissions (user_id, permission, granted_by)
       VALUES ($1, 'students:manage', 't25-e2e')`,
      [adminUserId],
    );

    const stuUserRes = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES ($1, $2, $3, 'student', $4)
       RETURNING id`,
      [issuer, `stu-e2e-${runTag}`, `Nguyễn Minh Anh ${runTag}`, now],
    );
    const stuUserId = stuUserRes.rows[0]!.id;
    createdUserIds.push(stuUserId);
    await admin.query(
      `INSERT INTO public.auth_sessions
       (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
       VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
      [studentSession.hash, studentSession.handshakeHash, stuUserId, now, expiresAt],
    );

    const unlinkedUserRes = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES ($1, $2, $3, 'student', $4)
       RETURNING id`,
      [issuer, `unlinked-e2e-${runTag}`, `Học sinh Chưa Liên Kết ${runTag}`, now],
    );
    const unlinkedUserId = unlinkedUserRes.rows[0]!.id;
    createdUserIds.push(unlinkedUserId);
    await admin.query(
      `INSERT INTO public.auth_sessions
       (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
       VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
      [unlinkedSession.hash, unlinkedSession.handshakeHash, unlinkedUserId, now, expiresAt],
    );

    const mathTeacherSession = makeSessionToken();
    const mathUserRes = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES ($1, $2, $3, 'teacher', $4)
       RETURNING id`,
      [issuer, `gv-math-e2e-${runTag}`, `GV Toán ${runTag}`, now],
    );
    const mathUserId = mathUserRes.rows[0]!.id;
    createdUserIds.push(mathUserId);
    await admin.query(
      `INSERT INTO public.auth_sessions
       (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
       VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
      [
        mathTeacherSession.hash,
        mathTeacherSession.handshakeHash,
        mathUserId,
        now,
        expiresAt,
      ],
    );

    const mathTeacherCode = `GV25E-MATH-${runTag}`;
    const mathTeacherId = await seedSyntheticTeacher(admin, {
      code: mathTeacherCode,
      email: `gv25e-math-${runTag}@example.invalid`,
      fullName: `Cô Toán ${runTag}`,
      subject: "Toán",
      classCode: "10A1",
      schoolYear: GRADEBOOK_SCHOOL_YEAR,
    });
    await admin.query(
      "UPDATE public.thpt_students SET user_id = $2 WHERE id = $1",
      [mathTeacherId, mathUserId],
    );
    createdStudentIds.push(mathTeacherId);

    const stuCode = `00E25${runTag}`;
    const stuId = await seedSyntheticStudent(admin, {
      code: stuCode,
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

    const classRes = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code FROM public.thpt_classes
       WHERE school_year = $1 AND class_code = ANY($2::text[])`,
      [GRADEBOOK_SCHOOL_YEAR, GRADEBOOK_CLASS_CODES],
    );
    const id10A1 = classRes.rows.find((r) => r.class_code === "10A1")!.id;

    // Assign Math teacher via API
    const assignRes = await fetch(`${baseURL}/api/teaching-assignments`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        cookie: `doan2_session=${adminSession.token}`,
        origin: authConfig.appUrl.origin,
        "x-csrf-token": csrfToken(adminSession.hash, authConfig),
      },
      body: JSON.stringify({
        schoolYear: GRADEBOOK_SCHOOL_YEAR,
        classId: id10A1,
        subject: "MATH" satisfies SubjectCode,
        teacherId: mathTeacherId,
        expectedRevision: 0,
      }),
    });
    expect(assignRes.status).toBe(200);

    // 1. Teacher saves partial Math scores with 0 (oral=0, quiz15m=8)
    const patch1 = await fetch(
      `${baseURL}/api/gradebooks/${id10A1}/terms/1/students/${stuId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: `doan2_session=${mathTeacherSession.token}`,
          origin: authConfig.appUrl.origin,
          "x-csrf-token": csrfToken(mathTeacherSession.hash, authConfig),
          "idempotency-key": `e2e25-p1-${runTag}`,
        },
        body: JSON.stringify({
          expectedRevision: 0,
          scores: { oral: 0, quiz15m: 8 },
        }),
      },
    );
    expect(patch1.status).toBe(200);

    // 2. Student opens /account -> clicks "Bảng điểm của tôi" -> /my-grades
    const originUrl = new URL(baseURL);
    const studentCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(studentCtx);
    await studentCtx.addCookies([
      {
        name: "doan2_session",
        value: studentSession.token,
        domain: originUrl.hostname,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);

    const studentPage = await studentCtx.newPage();
    await studentPage.goto("/account");
    const myGradesLink = studentPage.getByRole("link", {
      name: "Bảng điểm của tôi",
      exact: true,
    });
    await expect(myGradesLink).toBeVisible();
    await myGradesLink.click();
    await studentPage.waitForURL(`${baseURL}/my-grades`, { timeout: 15_000 });

    await expect(
      studentPage.getByRole("heading", { name: "Bảng điểm của tôi" }),
    ).toBeVisible();
    await expect(studentPage.getByText(`Mã học sinh`)).toBeVisible();
    await expect(studentPage.getByText(stuCode)).toBeVisible();
    await expect(studentPage.getByTestId("completed-subject-count")).toHaveText(
      "0/6",
    );
    await expect(studentPage.getByTestId("term-total")).toHaveText(
      "Chưa đủ điểm",
    );

    // Strictly read-only: no inputs, textareas, forms, or teacher action buttons
    await expect(
      studentPage.locator("main input, main textarea, main select, main form"),
    ).toHaveCount(0);
    await expect(
      studentPage.getByRole("button", { name: /^(Lưu|Hủy điểm|Xem trước CSV|Xác nhận nhập CSV)$/ }),
    ).toHaveCount(0);

    // All 6 subjects rendered; Math shows 0, 8, Chưa nhập, Chưa nhập, Chưa đủ điểm
    for (const code of SUBJECT_CODES) {
      await expect(
        studentPage.locator(`tr[data-subject-code="${code}"]`),
      ).toContainText(SUBJECT_LABELS[code]);
    }
    const mathRow = studentPage.locator('tr[data-subject-code="MATH"]');
    await expect(mathRow.locator('td[data-cell-field="oral"]')).toHaveText("0");
    await expect(mathRow.locator('td[data-cell-field="quiz15m"]')).toHaveText(
      "8",
    );
    await expect(mathRow.locator('td[data-cell-field="midterm"]')).toHaveText(
      "Chưa nhập",
    );
    await expect(mathRow.locator('td[data-cell-field="final"]')).toHaveText(
      "Chưa nhập",
    );
    await expect(mathRow.locator("td[data-cell-total]")).toHaveText(
      "Chưa đủ điểm",
    );

    // Responsive no horizontal overflow
    const hasOverflow = await studentPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);

    // 3. Switch to Term 2 -> empty state
    await studentPage
      .getByRole("button", { name: "Học kỳ 2", exact: true })
      .click();
    await expect(
      studentPage.getByText(/Chưa có điểm nào được nhập cho Học kỳ 2/),
    ).toBeVisible();
    await expect(mathRow.locator('td[data-cell-field="oral"]')).toHaveText(
      "Chưa nhập",
    );

    // 4. Teacher completes Math Term 1 (midterm=9, final=8 -> (0+8+27+40)/10 = 7.50); student switches back to Term 1
    const patch2 = await fetch(
      `${baseURL}/api/gradebooks/${id10A1}/terms/1/students/${stuId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: `doan2_session=${mathTeacherSession.token}`,
          origin: authConfig.appUrl.origin,
          "x-csrf-token": csrfToken(mathTeacherSession.hash, authConfig),
          "idempotency-key": `e2e25-p2-${runTag}`,
        },
        body: JSON.stringify({
          expectedRevision: 1,
          scores: { midterm: 9, final: 8 },
        }),
      },
    );
    expect(patch2.status).toBe(200);

    await studentPage
      .getByRole("button", { name: "Học kỳ 1", exact: true })
      .click();
    await expect(mathRow.locator("td[data-cell-total]")).toHaveText("7.50");
    await expect(studentPage.getByTestId("completed-subject-count")).toHaveText(
      "1/6",
    );

    // 5. Teacher voids oral -> student clicks Tải lại -> sees "Đã hủy", "Chưa đủ điểm", and secret reason absent
    const secretReason = `Lý do ẩn E2E ${runTag}`;
    const voidRes = await fetch(
      `${baseURL}/api/gradebooks/${id10A1}/terms/1/students/${stuId}/voids`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `doan2_session=${mathTeacherSession.token}`,
          origin: authConfig.appUrl.origin,
          "x-csrf-token": csrfToken(mathTeacherSession.hash, authConfig),
          "idempotency-key": `e2e25-void-${runTag}`,
        },
        body: JSON.stringify({
          expectedRevision: 2,
          field: "oral",
          reason: secretReason,
        }),
      },
    );
    expect(voidRes.status).toBe(200);

    await studentPage
      .getByRole("button", { name: "Tải lại", exact: true })
      .click();
    await expect(mathRow.locator('td[data-cell-field="oral"]')).toHaveText(
      "Đã hủy",
    );
    await expect(mathRow.locator("td[data-cell-total]")).toHaveText(
      "Chưa đủ điểm",
    );
    await expect(studentPage.getByTestId("completed-subject-count")).toHaveText(
      "0/6",
    );
    await expect(studentPage.locator("body")).not.toContainText(secretReason);

    // 6. Out-of-order response race: delay Term 2, keep Term 1 fast, click Term 2 then Term 1 rapidly -> Term 1 stays active
    await studentPage.route("**/api/me/grades?term=2", async (route) => {
      await new Promise((r) => setTimeout(r, 350));
      await route.continue().catch(() => {});
    });
    await studentPage
      .getByRole("button", { name: "Học kỳ 2", exact: true })
      .click();
    await studentPage
      .getByRole("button", { name: "Học kỳ 1", exact: true })
      .click();
    await studentPage.waitForTimeout(450);
    await expect(
      studentPage.getByRole("heading", {
        name: "Bảng điểm chi tiết · Học kỳ 1",
      }),
    ).toBeVisible();
    await expect(mathRow.locator('td[data-cell-field="oral"]')).toHaveText(
      "Đã hủy",
    );
    await studentPage.unroute("**/api/me/grades?term=2");

    // 7. Failed term switch clears stale Term 1 scores and shows Retry; clicking Retry recovers
    let failOnce = true;
    await studentPage.route("**/api/me/grades?term=2", async (route) => {
      if (failOnce) {
        failOnce = false;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({
            error: {
              code: "DEPENDENCY_UNAVAILABLE",
              message: "Lỗi tạm thời khi tải bảng điểm.",
            },
          }),
        });
        return;
      }
      await route.continue();
    });
    await studentPage
      .getByRole("button", { name: "Học kỳ 2", exact: true })
      .click();
    await expect(
      studentPage.getByRole("heading", { name: "Chưa thể tải bảng điểm" }),
    ).toBeVisible();
    await expect(studentPage.locator("table.transcript-table")).toHaveCount(0);
    await studentPage
      .getByRole("button", { name: "Thử lại", exact: true })
      .click();
    await expect(
      studentPage.getByRole("heading", {
        name: "Bảng điểm chi tiết · Học kỳ 2",
      }),
    ).toBeVisible();
    await studentPage.unroute("**/api/me/grades?term=2");

    // Switching accounts in the same browser must clear the previous student's data.
    await studentCtx.addCookies([{
      name: "doan2_session",
      value: unlinkedSession.token,
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    }]);
    await studentPage.getByRole("button", { name: "Tải lại", exact: true }).click();
    await expect(studentPage.getByRole("heading", {
      name: "Tài khoản chưa liên kết hồ sơ học sinh",
    })).toBeVisible();
    await expect(studentPage.getByText(stuCode)).toHaveCount(0);
    await expect(studentPage.locator("table.transcript-table")).toHaveCount(0);
    await studentCtx.addCookies([{
      name: "doan2_session",
      value: studentSession.token,
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    }]);
    await studentPage.getByRole("button", { name: "Học kỳ 1", exact: true }).click();
    await expect(studentPage.getByText(stuCode)).toBeVisible();

    // 8. Session revoked -> clicking Tải lại clears scores and prompts login; reload shows Cần đăng nhập
    await admin.query(
      "DELETE FROM public.auth_sessions WHERE token_hash = $1",
      [studentSession.hash],
    );
    await studentPage
      .getByRole("button", { name: "Tải lại", exact: true })
      .click();
    await expect(
      studentPage.getByRole("heading", { name: "Phiên đăng nhập đã hết hạn" }),
    ).toBeVisible();
    await expect(studentPage.locator("table.transcript-table")).toHaveCount(0);
    await expect(
      studentPage.getByRole("link", { name: "Đăng nhập lại", exact: true }),
    ).toBeVisible();

    await studentPage.reload();
    await expect(
      studentPage.getByRole("heading", { name: "Cần đăng nhập" }),
    ).toBeVisible();

    // 9. Unlinked student sees guidance to contact staff
    const unlinkedCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(unlinkedCtx);
    await unlinkedCtx.addCookies([
      {
        name: "doan2_session",
        value: unlinkedSession.token,
        domain: originUrl.hostname,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const unlinkedPage = await unlinkedCtx.newPage();
    await unlinkedPage.goto("/my-grades");
    await expect(
      unlinkedPage.getByRole("heading", {
        name: "Tài khoản chưa liên kết hồ sơ học sinh",
      }),
    ).toBeVisible();

    // 10. Teacher visiting /my-grades sees forbidden message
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
    await teacherPage.goto("/my-grades");
    await expect(
      teacherPage.getByRole("heading", { name: "Không có quyền truy cập" }),
    ).toBeVisible();
  } finally {
    for (const ctx of contexts) {
      await ctx.close().catch(() => {});
    }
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
