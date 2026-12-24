import { expect as baseExpect, test, type Locator } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "pg";
import {
  computeAcademicRecordChecksum,
  parseAcademicLabFixture,
  type ThptGradeLevel,
  type ThptRating,
} from "../../src/contracts/academic.ts";

const expect = baseExpect.configure({ timeout: 20_000 });

async function ensureThptPromotionRules(admin: Client): Promise<void> {
  const manifest = JSON.parse(
    await readFile(resolve("data/corpus/manifest.json"), "utf8"),
  ) as { items: Array<{ id: string }> };
  const allowedCorpusIds = new Set(manifest.items.map((item) => item.id));
  const fixture = parseAcademicLabFixture(
    JSON.parse(await readFile(resolve("eval/fixtures/lab.json"), "utf8")),
    allowedCorpusIds,
  );

  await admin.query("BEGIN");
  try {
    await admin.query("SELECT pg_advisory_xact_lock(207619, 5)");
    for (const rule of fixture.rules) {
      if (rule.ruleSetCode !== "THPT-PROMOTION") continue;
      const checksum = computeAcademicRecordChecksum(rule);
      await admin.query(
        `INSERT INTO public.thpt_rule_versions
         (rule_set_code, version, applicable_grades, effective_from, effective_to,
          max_absences, min_learning_rating, min_conduct_rating, requires_staff_review,
          corpus_source_ids, verified_by, verified_at, checksum)
         VALUES ($1, $2, $3::smallint[], $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13)
         ON CONFLICT (rule_set_code, version) DO NOTHING`,
        [
          rule.ruleSetCode,
          rule.version,
          rule.applicableGrades,
          rule.effectiveFrom,
          rule.effectiveTo,
          rule.maxAbsences,
          rule.minLearningRating,
          rule.minConductRating,
          rule.requiresStaffReview,
          rule.corpusSourceIds,
          rule.verifiedBy,
          rule.verifiedAt,
          checksum,
        ],
      );
    }
    await admin.query("COMMIT");
  } catch (error) {
    await admin.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

function assertUuid(value: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  ) {
    throw new Error("Invalid owned storage key");
  }
}

async function waitHydratedEnabledButton(button: Locator): Promise<void> {
  await button.waitFor({ state: "visible" });
  await button.evaluate(
    (btn) =>
      new Promise<void>((resolveReady) => {
        const check = () => {
          if (
            Object.keys(btn).some((k) => k.startsWith("__reactProps")) &&
            !(btn as HTMLButtonElement).disabled
          ) {
            resolveReady();
          } else {
            requestAnimationFrame(check);
          }
        };
        check();
      }),
  );
}

test("T08 academic eligibility checks, role isolation, stale/null states, and AI XSS safety", async ({
  browser,
  request,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error("E2E base URL is required");
  const appOrigin = new URL(baseURL).origin;
  test.setTimeout(120_000);
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();

  const runTag = randomUUID().slice(0, 8);
  const issuer = `https://academic-e2e.invalid/${randomUUID()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);
  const snapshotAsOf = new Date("2026-05-30T10:00:00.000Z");

  const actorSpecs = [
    {
      key: "studentMet",
      subject: "student-met",
      name: "HS Đạt E2E",
      role: "student" as const,
    },
    {
      key: "studentNotMet",
      subject: "student-not-met",
      name: "HS Chưa Đạt E2E",
      role: "student" as const,
    },
    {
      key: "studentMissing",
      subject: "student-missing",
      name: "HS Thiếu Dữ Liệu E2E",
      role: "student" as const,
    },
    {
      key: "studentUnlinked",
      subject: "student-unlinked",
      name: "HS Chưa Liên Kết E2E",
      role: "student" as const,
    },
    {
      key: "staffUser",
      subject: "staff-user",
      name: "Cán Bộ E2E",
      role: "staff" as const,
    },
  ] as const;

  const userIds: string[] = [];
  const contexts: Array<Awaited<ReturnType<typeof browser.newContext>>> = [];
  const root = resolve(process.env.DOCUMENT_STORAGE_ROOT!);

  try {
    await ensureThptPromotionRules(admin);

    const actors = new Map<
      (typeof actorSpecs)[number]["key"],
      { id: string; token: string }
    >();

    for (const spec of actorSpecs) {
      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const userRes = await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [issuer, spec.subject, spec.name, spec.role, now],
      );
      const userId = userRes.rows[0]!.id;
      userIds.push(userId);
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
         VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
        [tokenHash, userId, now, expiresAt],
      );
      actors.set(spec.key, { id: userId, token });
    }

    const linkedFixtures: Array<{
      key: "studentMet" | "studentNotMet" | "studentMissing";
      studentCode: string;
      fullName: string;
      gradeLevel: ThptGradeLevel;
      className: string;
      learningRating: ThptRating;
      conductRating: ThptRating;
      absences: number | null;
    }> = [
      {
        key: "studentMet",
        studentCode: `HS-MET-${runTag}`,
        fullName: `Nguyễn Minh Đạt ${runTag}`,
        gradeLevel: 10,
        className: "10A1",
        learningRating: "tot",
        conductRating: "tot",
        absences: 0,
      },
      {
        key: "studentNotMet",
        studentCode: `HS-NOT-${runTag}`,
        fullName: `Trần Bảo Chưa Đạt ${runTag}`,
        gradeLevel: 11,
        className: "11A2",
        learningRating: "kha",
        conductRating: "tot",
        absences: 46,
      },
      {
        key: "studentMissing",
        studentCode: `HS-MIS-${runTag}`,
        fullName: `Lê Gia Thiếu ${runTag}`,
        gradeLevel: 10,
        className: "10A3",
        learningRating: "tot",
        conductRating: "kha",
        absences: null,
      },
    ];

    for (const item of linkedFixtures) {
      const userId = actors.get(item.key)!.id;
      const studentRes = await admin.query<{ id: string }>(
        `INSERT INTO public.thpt_students
         (student_code, full_name, grade_level, class_name, school_year, status, user_id)
         VALUES ($1, $2, $3, $4, '2025-2026', 'active', $5)
         RETURNING id`,
        [
          item.studentCode,
          item.fullName,
          item.gradeLevel,
          item.className,
          userId,
        ],
      );
      const studentId = studentRes.rows[0]!.id;
      const checksum = computeAcademicRecordChecksum({
        studentCode: item.studentCode,
        schoolYear: "2025-2026",
        gradeLevel: item.gradeLevel,
        version: 1,
        asOf: snapshotAsOf.toISOString(),
        phase: "end_of_year",
        learningRating: item.learningRating,
        conductRating: item.conductRating,
        absences: item.absences,
        snapshotComplete: true,
      });
      await admin.query(
        `INSERT INTO public.thpt_academic_snapshots
         (student_id, school_year, grade_level, version, as_of, phase,
          learning_rating, conduct_rating, absences, snapshot_complete, checksum)
         VALUES ($1, '2025-2026', $2, 1, $3, 'end_of_year', $4, $5, $6, true, $7)`,
        [
          studentId,
          item.gradeLevel,
          snapshotAsOf,
          item.learningRating,
          item.conductRating,
          item.absences,
          checksum,
        ],
      );
    }

    async function openActorContext(key: (typeof actorSpecs)[number]["key"]) {
      const context = await browser.newContext({
        baseURL,
        viewport: testInfo.project.use.viewport,
      });
      contexts.push(context);
      await context.addCookies([
        {
          name: "doan2_session",
          value: actors.get(key)!.token,
          url: baseURL,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      return context;
    }

    const staffCtx = await openActorContext("staffUser");
    const unlinkedCtx = await openActorContext("studentUnlinked");
    const metCtx = await openActorContext("studentMet");
    const notMetCtx = await openActorContext("studentNotMet");
    const missingCtx = await openActorContext("studentMissing");

    // 1. Staff cannot view /academic or POST /api/me/eligibility-checks
    const staffPage = await staffCtx.newPage();
    await staffPage.goto("/academic");
    await expect(
      staffPage.getByRole("heading", { name: "Không có quyền truy cập" }),
    ).toBeVisible();
    await expect(
      staffPage.getByRole("link", { name: "Quay về trang chủ" }),
    ).toBeVisible();

    const staffMe = await staffCtx.request.get("/api/me");
    expect(staffMe.status()).toBe(200);
    const staffCsrf = (await staffMe.json()).data.csrfToken as string;
    const staffPost = await staffCtx.request.post(
      "/api/me/eligibility-checks",
      {
        headers: {
          origin: appOrigin,
          "x-csrf-token": staffCsrf,
          "content-type": "application/json",
        },
        data: "{}",
      },
    );
    expect(staffPost.status()).toBe(403);
    await staffPage.close();

    // 2. Unlinked student sees explicit unlinked message and no fake profile table
    const unlinkedPage = await unlinkedCtx.newPage();
    await unlinkedPage.goto("/academic");
    await expect(
      unlinkedPage.getByRole("heading", {
        name: "Tài khoản chưa được liên kết với hồ sơ học sinh giả lập",
      }),
    ).toBeVisible();
    await expect(
      unlinkedPage.getByRole("button", { name: "Kiểm tra điều kiện học vụ" }),
    ).toHaveCount(0);
    await unlinkedPage.close();

    // 3. studentMet runs eligibility check -> Đủ điều kiện tham khảo (0)
    const metPage = await metCtx.newPage();
    await metPage.goto("/academic");
    await expect(
      metPage.getByText(linkedFixtures[0].studentCode),
    ).toBeVisible();
    await expect(metPage.getByText("Cuối năm học")).toBeVisible();
    await metPage
      .getByRole("button", { name: "Kiểm tra điều kiện học vụ" })
      .click();
    const metResults = metPage.getByRole("region", {
      name: "Kết quả kiểm tra gần nhất",
    });
    await expect(metResults).toBeVisible();
    await expect(
      metResults.getByText("Đủ điều kiện tham khảo", { exact: true }),
    ).toBeVisible();
    await expect(
      metResults.locator("tbody").getByText("0 buổi", { exact: true }),
    ).toBeVisible();
    await expect(
      metResults.getByText("THPT-PROMOTION v1", { exact: true }),
    ).toBeVisible();

    // Verify no horizontal overflow on the project viewport
    expect(
      await metPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    // Also verify 188px (200% zoom equivalent) reflow on /academic
    const originalViewport = metPage.viewportSize();
    await metPage.setViewportSize({ width: 188, height: 812 });
    const overflow188 = await metPage.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
      offenders: [...document.querySelectorAll("*")]
        .filter(
          (el) => el.getBoundingClientRect().right > window.innerWidth + 1,
        )
        .slice(0, 10)
        .map((el) => `${el.tagName}.${el.className}`),
    }));
    expect(overflow188.width, JSON.stringify(overflow188)).toBeLessThanOrEqual(
      overflow188.viewport,
    );
    if (originalViewport) {
      await metPage.setViewportSize(originalViewport);
    }

    // A new snapshot after opening the page must replace the displayed profile after POST.
    const updatedSnapshot = {
      studentCode: linkedFixtures[0].studentCode,
      schoolYear: "2025-2026",
      gradeLevel: linkedFixtures[0].gradeLevel,
      version: 2,
      asOf: "2026-06-01T10:00:00.000Z",
      phase: "after_reassessment_and_summer" as const,
      learningRating: linkedFixtures[0].learningRating,
      conductRating: linkedFixtures[0].conductRating,
      absences: 0,
      snapshotComplete: true,
    };
    await admin.query(
      `INSERT INTO public.thpt_academic_snapshots
       (student_id, school_year, grade_level, version, as_of, phase,
        learning_rating, conduct_rating, absences, snapshot_complete, checksum)
       SELECT id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
       FROM public.thpt_students WHERE user_id = $1`,
      [
        actors.get("studentMet")!.id,
        updatedSnapshot.schoolYear,
        updatedSnapshot.gradeLevel,
        updatedSnapshot.version,
        updatedSnapshot.asOf,
        updatedSnapshot.phase,
        updatedSnapshot.learningRating,
        updatedSnapshot.conductRating,
        updatedSnapshot.absences,
        updatedSnapshot.snapshotComplete,
        computeAcademicRecordChecksum(updatedSnapshot),
      ],
    );
    await metPage
      .getByRole("button", { name: "Kiểm tra điều kiện học vụ" })
      .click();
    await expect(
      metResults.locator("dd").getByText("v2", { exact: true }),
    ).toBeVisible();
    const profileRegion = metPage.getByRole("region", {
      name: "Hồ sơ học sinh và snapshot hiện hành",
    });
    await expect(profileRegion.getByText("v2", { exact: true })).toBeVisible();
    await expect(
      profileRegion.getByText("Sau đánh giá lại và rèn luyện hè", {
        exact: true,
      }),
    ).toBeVisible();

    // A failed profile refresh after a committed check must not allow another POST.
    const checksBeforeRefreshFailure = await admin.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM public.thpt_academic_checks WHERE user_id = $1",
      [actors.get("studentMet")!.id],
    );
    await metPage.route("**/api/me/academic-profile", (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: "DEPENDENCY_UNAVAILABLE" } },
      }),
    );
    const metCheckButton = metPage.getByRole("button", {
      name: "Kiểm tra điều kiện học vụ",
    });
    await metCheckButton.click();
    await expect(
      metPage.getByText(
        /Kết quả kiểm tra đã được lưu nhưng chưa thể tải lại hồ sơ/,
      ),
    ).toBeVisible();
    await expect(metCheckButton).toBeDisabled();
    await metPage.unroute("**/api/me/academic-profile");
    await metPage.getByRole("button", { name: "Làm mới hồ sơ" }).click();
    await expect(metCheckButton).toBeEnabled();
    const checksAfterRecovery = await admin.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM public.thpt_academic_checks WHERE user_id = $1",
      [actors.get("studentMet")!.id],
    );
    expect(checksAfterRecovery.rows[0].count).toBe(
      checksBeforeRefreshFailure.rows[0].count + 1,
    );

    // 4. studentNotMet runs eligibility check -> Chưa đạt điều kiện (46) + cross-student isolation
    const notMetPage = await notMetCtx.newPage();
    await notMetPage.goto("/academic");
    await notMetPage
      .getByRole("button", { name: "Kiểm tra điều kiện học vụ" })
      .click();
    const notMetResults = notMetPage.getByRole("region", {
      name: "Kết quả kiểm tra gần nhất",
    });
    await expect(notMetResults).toBeVisible();
    await expect(
      notMetResults.getByText("Chưa đạt điều kiện", { exact: true }),
    ).toBeVisible();
    await expect(
      notMetResults.locator("tbody").getByText("46 buổi", { exact: true }),
    ).toBeVisible();

    await expect(notMetPage.locator("main")).not.toContainText(
      linkedFixtures[0].studentCode,
    );
    await expect(notMetPage.locator("main")).not.toContainText(
      "Đủ điều kiện tham khảo",
    );
    const notMetProfileRes = await notMetCtx.request.get(
      "/api/me/academic-profile",
    );
    expect(notMetProfileRes.status()).toBe(200);
    const notMetProfileText = await notMetProfileRes.text();
    expect(notMetProfileText).toContain(linkedFixtures[1].studentCode);
    expect(notMetProfileText).not.toContain(linkedFixtures[0].studentCode);
    expect(notMetProfileText).not.toContain(linkedFixtures[0].fullName);
    await notMetPage.close();

    // 5. studentMissing runs eligibility check -> Chưa đủ dữ liệu kết luận (Chưa có dữ liệu)
    const missingPage = await missingCtx.newPage();
    await missingPage.goto("/academic");
    await missingPage
      .getByRole("button", { name: "Kiểm tra điều kiện học vụ" })
      .click();
    const missingResults = missingPage.getByRole("region", {
      name: "Kết quả kiểm tra gần nhất",
    });
    await expect(missingResults).toBeVisible();
    await expect(
      missingResults.getByText("Chưa đủ dữ liệu kết luận", { exact: true }),
    ).toBeVisible();
    await expect(
      missingResults
        .locator("tbody")
        .getByText("Chưa có dữ liệu", { exact: true }),
    ).toBeVisible();
    await missingPage.close();

    // 6. Real AI XSS E2E path via /documents upload -> index -> publish -> studentMet check -> revoke
    // Pre-compile dev route handlers before opening /documents so Next.js dev HMR does not reload mid-mutation.
    await staffCtx.request.get("/api/documents");
    await staffCtx.request.post("/api/documents", {
      headers: {
        origin: appOrigin,
        "x-csrf-token": staffCsrf,
      },
    });
    await staffCtx.request.post(
      "/api/document-versions/00000000-0000-0000-0000-000000000000/indexing",
      {
        headers: {
          origin: appOrigin,
          "x-csrf-token": staffCsrf,
        },
      },
    );
    await staffCtx.request.post(
      "/api/document-versions/00000000-0000-0000-0000-000000000000/publications",
      {
        headers: {
          origin: appOrigin,
          "x-csrf-token": staffCsrf,
          "content-type": "application/json",
        },
        data: JSON.stringify({ expectedRevision: 0 }),
      },
    );
    await staffCtx.request.post(
      "/api/document-versions/00000000-0000-0000-0000-000000000000/revocations",
      {
        headers: {
          origin: appOrigin,
          "x-csrf-token": staffCsrf,
          "content-type": "application/json",
        },
        data: JSON.stringify({ expectedRevision: 0 }),
      },
    );

    const docTitle = `Quy chế T08 XSS ${runTag}-${randomUUID().slice(0, 6)}`;
    const staffDocsPage = await staffCtx.newPage();
    await staffDocsPage.goto("/documents");
    await staffDocsPage.getByLabel("Tiêu đề").fill(docTitle);
    await staffDocsPage
      .getByLabel("URL nguồn")
      .fill("https://example.edu.vn/t08-xss");
    await staffDocsPage
      .getByLabel("Quyền xem sau khi phát hành")
      .selectOption("public");
    await staffDocsPage.getByLabel("Tệp PDF hoặc TXT").setInputFiles({
      name: "t08-xss.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(
        "Điều kiện lên lớp học sinh THPT lớp 10 11 Thông tư 22/2021 [fixture:xss]",
      ),
    });
    const draftButton = staffDocsPage.getByRole("button", {
      name: "Tạo bản nháp",
    });
    await waitHydratedEnabledButton(draftButton);
    await draftButton.click();
    const docCard = staffDocsPage.getByRole("region", {
      name: `${docTitle} phiên bản 1`,
    });
    await expect(docCard).toBeVisible();
    const indexButton = docCard.getByRole("button", { name: "Lập chỉ mục" });
    await waitHydratedEnabledButton(indexButton);
    await indexButton.click();
    await expect(docCard).toContainText("Đã lập chỉ mục");
    const publishButton = docCard.getByRole("button", { name: "Phát hành" });
    await waitHydratedEnabledButton(publishButton);
    await publishButton.click();
    await expect(docCard).toContainText("Đã phát hành");

    let dialogFired = false;
    metPage.on("dialog", () => {
      dialogFired = true;
    });

    const beforeGeneration = (
      await (await request.get("http://127.0.0.1:11435/health")).json()
    ).generationRequestCount as number;

    const checkButton = metPage.getByRole("button", {
      name: "Kiểm tra điều kiện học vụ",
    });
    await waitHydratedEnabledButton(checkButton);
    await checkButton.click();

    await expect(
      metResults.getByText("Giải thích AI hỗ trợ (đã kiểm tra cấu trúc)"),
    ).toBeVisible();
    await expect(metResults.getByText("Giải thích mẫu xác định")).toHaveCount(
      0,
    );
    await expect(
      metResults.getByText(/<script>alert\(1\)<\/script>/),
    ).toBeVisible();
    await expect(metPage.locator("main script")).toHaveCount(0);
    expect(dialogFired).toBe(false);

    const afterGeneration = (
      await (await request.get("http://127.0.0.1:11435/health")).json()
    ).generationRequestCount as number;
    expect(afterGeneration).toBeGreaterThan(beforeGeneration);

    const citationLink = metResults.getByRole("link", { name: docTitle });
    await expect(citationLink).toBeVisible();
    const citationHref = await citationLink.getAttribute("href");
    expect(citationHref).toBeTruthy();
    expect((await metCtx.request.get(citationHref!)).status()).toBe(200);

    expect(
      await metPage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);

    // Revoke the test document before cleanup
    const revokeButton = docCard.getByRole("button", { name: "Thu hồi" });
    await waitHydratedEnabledButton(revokeButton);
    await revokeButton.click();
    await expect(docCard).toContainText("Đã thu hồi");
    await staffDocsPage.close();
    await metPage.close();
  } finally {
    for (const context of contexts) {
      await context.close().catch(() => {});
    }
    const objects = userIds.length
      ? await admin.query<{ storage_key: string }>(
          "SELECT storage_key::text FROM public.document_versions WHERE created_by = ANY($1::uuid[])",
          [userIds],
        )
      : { rows: [] };

    if (userIds.length > 0) {
      await admin.query(
        "DELETE FROM public.thpt_academic_check_citations WHERE check_id IN (SELECT id FROM public.thpt_academic_checks WHERE user_id = ANY($1::uuid[]))",
        [userIds],
      );
      await admin.query(
        "DELETE FROM public.thpt_academic_checks WHERE user_id = ANY($1::uuid[])",
        [userIds],
      );
      await admin.query(
        "DELETE FROM public.thpt_academic_snapshots WHERE student_id IN (SELECT id FROM public.thpt_students WHERE user_id = ANY($1::uuid[]))",
        [userIds],
      );
      await admin.query(
        "DELETE FROM public.thpt_students WHERE user_id = ANY($1::uuid[])",
        [userIds],
      );
      await admin.query(
        "DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE created_by = ANY($1::uuid[]))",
        [userIds],
      );
      await admin.query(
        "DELETE FROM public.document_versions WHERE created_by = ANY($1::uuid[])",
        [userIds],
      );
      await admin.query(
        "DELETE FROM public.documents WHERE created_by = ANY($1::uuid[])",
        [userIds],
      );
      await admin.query(
        "DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])",
        [userIds],
      );
    }
    await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
    await admin.end();

    for (const object of objects.rows) {
      assertUuid(object.storage_key);
      await rm(join(root, `${object.storage_key}.bin`), { force: true });
    }
  }
});
