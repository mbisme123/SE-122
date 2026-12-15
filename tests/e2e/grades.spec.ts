import { test, expect, type BrowserContext } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  GRADEBOOK_CLASS_CODES,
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

test("T24 E2E: teaching assignment, partial save with 0, reload, CSV completion, term/class isolation, and 6th-subject snapshot", async ({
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
  let staff1UserId: string | null = null;
  let staff1PrevRole: string | null = null;
  let staff1HadPerm = false;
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

    const issuer = `https://grades-e2e.invalid/${runTag}`;
    const teacherMap = new Map<
      SubjectCode,
      {
        userId: string;
        teacherId: string;
        teacherCode: string;
        fullName: string;
        session: ReturnType<typeof makeSessionToken>;
      }
    >();

    for (const subject of SUBJECT_CODES) {
      const session = makeSessionToken();
      const userRes = await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, 'teacher', $4)
         RETURNING id`,
        [
          issuer,
          `gv-e2e-${subject.toLowerCase()}-${runTag}`,
          `GV ${SUBJECT_LABELS[subject]} ${runTag}`,
          now,
        ],
      );
      const userId = userRes.rows[0]!.id;
      createdUserIds.push(userId);
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, handshake_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, auth_claimed)
         VALUES ($1, $2, 'authenticated', $3, NULL, $4, $4, $5, true)`,
        [session.hash, session.handshakeHash, userId, now, expiresAt],
      );

      const teacherCode = `GV-E2E-${subject}-${runTag}`;
      const fullName = `Cô ${SUBJECT_LABELS[subject]} ${runTag}`;
      const teacherId = await seedSyntheticTeacher(admin, {
        code: teacherCode,
        email: `gv-e2e-${subject.toLowerCase()}-${runTag}@example.invalid`,
        fullName,
        subject: SUBJECT_LABELS[subject],
        classCode: "10A1",
        schoolYear: "2026-2027",
      });
      await admin.query("UPDATE public.thpt_students SET user_id = $2 WHERE id = $1", [
        teacherId,
        userId,
      ]);
      createdStudentIds.push(teacherId);
      teacherMap.set(subject, {
        userId,
        teacherId,
        teacherCode,
        fullName,
        session,
      });
    }

    const stu10A1Code = `00E1${runTag}`;
    const stu10A2Code = `00E2${runTag}`;
    const stu10A1Id = await seedSyntheticStudent(admin, {
      code: stu10A1Code,
      fullName: `Nguyễn Minh Anh ${runTag}`,
      gradeLevel: 10,
      classCode: "10A1",
      schoolYear: "2026-2027",
    });
    const stu10A2Id = await seedSyntheticStudent(admin, {
      code: stu10A2Code,
      fullName: `Trần Bảo Châu ${runTag}`,
      gradeLevel: 10,
      classCode: "10A2",
      schoolYear: "2026-2027",
    });
    createdStudentIds.push(stu10A1Id, stu10A2Id);

    const classRes = await admin.query<{ id: string; class_code: string }>(
      `SELECT id, class_code FROM public.thpt_classes
       WHERE school_year = '2026-2027' AND class_code = ANY($1::text[])`,
      [GRADEBOOK_CLASS_CODES],
    );
    const classIdByCode = new Map(classRes.rows.map((r) => [r.class_code, r.id]));
    const id10A1 = classIdByCode.get("10A1")!;

    // 1. Staff logs in via Keycloak and assigns Math teacher
    const staffCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(staffCtx);
    const staffPage = await staffCtx.newPage();

    await staffPage.goto("/account");
    await staffPage.getByRole("link", { name: "Đăng nhập", exact: true }).click();
    await expect(staffPage.locator("#username")).toBeVisible({ timeout: 15_000 });
    await staffPage.locator("#username").fill("staff1");
    await staffPage
      .locator("#password")
      .fill(process.env.LAB_STAFF1_PASSWORD ?? "");
    await staffPage.locator("#kc-login").click();
    await staffPage.waitForURL(`${baseURL}/account`, { timeout: 15_000 });

    const meRes = await staffCtx.request.get("/api/me");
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
       VALUES ($1, 'students:manage', 'grades-e2e')
       ON CONFLICT (user_id, permission) DO NOTHING`,
      [staff1UserId],
    );

    await staffPage.goto("/students");
    await staffPage.getByRole("tab", { name: "Xếp lớp", exact: true }).click();
    await staffPage
      .getByRole("button", { name: "Phân công bộ môn", exact: true })
      .click();
    await expect(
      staffPage.getByRole("heading", { name: /Phân công bộ môn/ }),
    ).toBeVisible();

    const mathTeacher = teacherMap.get("MATH")!;
    const mathRow = staffPage.locator('[data-assignment-key="10A1:MATH"]');
    await mathRow.getByRole("combobox").selectOption(mathTeacher.teacherId);
    await mathRow.getByRole("button", { name: "Lưu phân công" }).click();
    await expect(
      staffPage.getByText(/Đã lưu phân công môn Toán lớp 10A1/),
    ).toBeVisible();

    const staffSessionToken = (await staffCtx.cookies()).find(
      (c) => c.name === "doan2_session",
    )!.value;
    const staffCsrf = csrfToken(
      createHash("sha256").update(staffSessionToken, "utf8").digest("hex"),
      authConfig,
    );
    for (const code of GRADEBOOK_CLASS_CODES.filter((c) => c !== "10A1")) {
      const assignMathRest = await staffCtx.request.put("/api/teaching-assignments", {
        headers: {
          origin: baseURL,
          "x-csrf-token": staffCsrf,
        },
        data: {
          schoolYear: "2026-2027",
          classId: classIdByCode.get(code)!,
          subject: "MATH",
          teacherId: mathTeacher.teacherId,
          expectedRevision: 0,
        },
      });
      expect(assignMathRest.status()).toBe(200);
    }

    // 2. Math teacher opens /account -> /grades, sees 6 classes, saves partial with 0, reloads
    const teacherCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(teacherCtx);
    const originUrl = new URL(baseURL);
    await teacherCtx.addCookies([
      {
        name: "doan2_session",
        value: mathTeacher.session.token,
        domain: originUrl.hostname,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);

    const teacherPage = await teacherCtx.newPage();
    await teacherPage.goto("/account");
    await teacherPage.getByRole("link", { name: "Nhập điểm", exact: true }).click();
    await teacherPage.waitForURL(`${baseURL}/grades`, { timeout: 15_000 });

    await expect(
      teacherPage.getByRole("heading", { name: /Nhập điểm môn Toán/ }),
    ).toBeVisible();
    for (const code of GRADEBOOK_CLASS_CODES) {
      await expect(
        teacherPage.locator('select[aria-label="Chọn lớp"] option', {
          hasText: code,
        }),
      ).toHaveCount(1);
    }

    const stuRow = teacherPage.locator(`[data-student-code="${stu10A1Code}"]`);
    await expect(stuRow).toBeVisible();
    await stuRow.locator('input[data-field="oral"]').fill("8");
    await stuRow.locator('input[data-field="quiz15m"]').fill("0");
    await stuRow.getByRole("button", { name: "Lưu", exact: true }).click();
    await expect(stuRow.getByText("Đã lưu: 8")).toBeVisible();
    await expect(stuRow.getByText("Đã lưu: 0")).toBeVisible();
    await expect(stuRow.getByText("Chưa đủ điểm")).toBeVisible();

    // Reload and verify 8 and 0 persisted
    await teacherPage.reload();
    const stuRowAfterReload = teacherPage.locator(
      `[data-student-code="${stu10A1Code}"]`,
    );
    await expect(
      stuRowAfterReload.locator('input[data-field="oral"]'),
    ).toHaveValue("8");
    await expect(
      stuRowAfterReload.locator('input[data-field="quiz15m"]'),
    ).toHaveValue("0");
    await expect(stuRowAfterReload.getByText("Chưa đủ điểm")).toBeVisible();

    // 3. Upload CSV filling remaining columns (midterm=9, final=8) while leaving oral & quiz_15m blank
    // Weighted total = (8 + 0 + 3*9 + 5*8)/10 = 7.50
    const csvContent = `student_code,oral,quiz_15m,midterm,final\n${stu10A1Code},,,9,8\n`;
    await teacherPage
      .locator('input[type="file"][name="file"]')
      .setInputFiles({
        name: "math-10a1.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csvContent, "utf8"),
      });
    await teacherPage
      .getByRole("button", { name: "Xem trước CSV", exact: true })
      .click();
    await expect(
      teacherPage.getByText(/Xem trước cho: Toán · 10A1 · Học kỳ 1/),
    ).toBeVisible();
    await teacherPage
      .getByRole("button", { name: "Xác nhận nhập CSV", exact: true })
      .click();
    await expect(stuRowAfterReload.getByText("7.50")).toBeVisible();

    // 4. Switch to Term 2 and Class 10A2 to confirm separate data
    await teacherPage.getByRole("button", { name: "Học kỳ 2", exact: true }).click();
    await expect(
      teacherPage
        .locator(`[data-student-code="${stu10A1Code}"]`)
        .locator('input[data-field="oral"]'),
    ).toHaveValue("");

    await teacherPage.getByRole("button", { name: "Học kỳ 1", exact: true }).click();
    await teacherPage
      .locator('select[aria-label="Chọn lớp"]')
      .selectOption({ label: "10A2 (Khối 10)" });
    await expect(
      teacherPage
        .locator(`[data-student-code="${stu10A2Code}"]`)
        .locator('input[data-field="oral"]'),
    ).toHaveValue("");

    // Check responsive no-horizontal-overflow
    const hasOverflow = await teacherPage.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);

    // 5. Assign and enter remaining 5 subjects via API to trigger complete term snapshot
    const otherSubjects: Array<[SubjectCode, number]> = [
      ["PHYSICS", 7],
      ["CHEMISTRY", 8],
      ["LITERATURE", 9],
      ["ENGLISH", 6],
      ["BIOLOGY", 10],
    ];
    for (const [subj, score] of otherSubjects) {
      const t = teacherMap.get(subj)!;
      const assignRes = await staffCtx.request.put("/api/teaching-assignments", {
        headers: {
          origin: baseURL,
          "x-csrf-token": csrfToken(
            createHash("sha256")
              .update(
                (await staffCtx.cookies()).find((c) => c.name === "doan2_session")!
                  .value,
                "utf8",
              )
              .digest("hex"),
            authConfig,
          ),
        },
        data: {
          schoolYear: "2026-2027",
          classId: id10A1,
          subject: subj,
          teacherId: t.teacherId,
          expectedRevision: 0,
        },
      });
      expect(assignRes.status()).toBe(200);

      const patchRes = await fetch(
        `${baseURL}/api/gradebooks/${id10A1}/terms/1/students/${stu10A1Id}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            cookie: `doan2_session=${t.session.token}`,
            origin: authConfig.appUrl.origin,
            "x-csrf-token": csrfToken(t.session.hash, authConfig),
            "idempotency-key": `e2e-${subj}-${runTag}`,
          },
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
      );
      expect(patchRes.status).toBe(200);
    }

    // Verify term snapshot completed: (7.50 + 7 + 8 + 9 + 6 + 10) / 6 = 47.50 / 6 = 7.9166 -> 7.92 (792 hundredths)
    const snapRes = await admin.query<{
      is_complete: boolean;
      completed_subject_count: number;
      term_total_hundredths: number | null;
    }>(
      `SELECT is_complete, completed_subject_count, term_total_hundredths
       FROM public.thpt_term_grade_snapshots
       WHERE student_id = $1 AND school_year = '2026-2027' AND term = 1
       ORDER BY revision DESC LIMIT 1`,
      [stu10A1Id],
    );
    expect(snapRes.rows[0]?.is_complete).toBe(true);
    expect(snapRes.rows[0]?.completed_subject_count).toBe(6);
    expect(snapRes.rows[0]?.term_total_hundredths).toBe(792);
  } finally {
    for (const ctx of contexts) {
      await ctx.close().catch(() => {});
    }
    if (staff1UserId) {
      if (staff1PrevRole) {
        await admin
          .query("UPDATE public.users SET role = $2 WHERE id = $1", [
            staff1UserId,
            staff1PrevRole,
          ])
          .catch(() => {});
      }
      if (!staff1HadPerm) {
        await admin
          .query(
            "DELETE FROM public.user_permissions WHERE user_id = $1 AND permission = 'students:manage'",
            [staff1UserId],
          )
          .catch(() => {});
      }
    }
    await admin
      .query(
        "DELETE FROM public.grade_mutation_idempotency WHERE student_id = ANY($1::uuid[])",
        [[...createdStudentIds]],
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
        "DELETE FROM public.grade_csv_imports WHERE created_by = ANY($1::uuid[])",
        [createdUserIds],
      )
      .catch(() => {});
    await admin
      .query(
        "DELETE FROM public.teaching_assignment_logs WHERE school_year = '2026-2027' AND (new_teacher_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[]))",
        [createdStudentIds, [...createdUserIds, ...(staff1UserId ? [staff1UserId] : [])]],
      )
      .catch(() => {});
    await admin
      .query(
        "DELETE FROM public.teaching_assignments WHERE school_year = '2026-2027' AND is_legacy = false",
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
        .query("DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])", [
          createdUserIds,
        ])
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
