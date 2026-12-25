import {
  expect as baseExpect,
  test,
  type Locator,
  type Page,
} from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";

// Keep Playwright traces off so confirmation tokens & session cookies are never written to failure zips.
test.use({ trace: "off" });

const expect = baseExpect.configure({ timeout: 20_000 });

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

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function expectTicketReflow(page: Page) {
  for (const width of [1440, 768, 375, 188]) {
    await page.setViewportSize({ width, height: 900 });
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth > innerWidth;
      const buttons = [...document.querySelectorAll("main button")].map(
        (button) => button.getBoundingClientRect(),
      );
      const minHeightOk = buttons.every((rect) => rect.height >= 44);
      return { overflow, minHeightOk };
    });
    expect(metrics, `ticket layout at ${width}px`).toEqual({
      overflow: false,
      minHeightOk: true,
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test("T11 full ticket lifecycle: staff AI/manual reply, preview/publish idempotency, student closure, redaction and reflow", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();

  const runTag = randomUUID().slice(0, 8);
  const stuIssuer = `https://tickets-t11-e2e.invalid/${runTag}`;
  const defaultStaffIssuer = "https://tickets-e2e-default-staff.invalid";
  const defaultStaffSubject = "default-staff";
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);

  const userIds: string[] = [];
  const deletableUserIds: string[] = [];
  const sessionTokenHashes: string[] = [];
  const docIds: string[] = [];
  const contexts: Array<Awaited<ReturnType<typeof browser.newContext>>> = [];
  let testError: unknown = null;

  try {
    await admin.query("SELECT pg_advisory_lock(207619, 10)");

    const createActor = async (
      issuer: string,
      subject: string,
      name: string,
      role: "student" | "staff",
    ) => {
      const token = randomBytes(32).toString("base64url");
      const tokenHash = sha256Hex(token);
      const uid = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
           VALUES ($1, $2, $3, $4, true, $5)
           ON CONFLICT (issuer, subject)
           DO UPDATE SET role = EXCLUDED.role, active = true, display_name = EXCLUDED.display_name
           RETURNING id`,
          [issuer, subject, name, role, now],
        )
      ).rows[0]!.id;
      userIds.push(uid);
      if (issuer !== defaultStaffIssuer) {
        deletableUserIds.push(uid);
      }
      sessionTokenHashes.push(tokenHash);
      await admin.query(
        `INSERT INTO public.auth_sessions
           (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
         VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
        [tokenHash, uid, now, expiresAt],
      );
      return { id: uid, token };
    };

    const stuA = await createActor(
      stuIssuer,
      "stu-a",
      "Học sinh T11 E2E",
      "student",
    );
    const defaultStaff = await createActor(
      defaultStaffIssuer,
      defaultStaffSubject,
      "Cán bộ Mặc định T11",
      "staff",
    );
    const unassignedStaff = await createActor(
      stuIssuer,
      "staff-unassigned",
      "Cán bộ Không Phân Công T11",
      "staff",
    );

    const seedPublicDoc = async (title: string, chunkText: string) => {
      const docId = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.documents (title, created_by, created_at)
           VALUES ($1, $2, $3) RETURNING id`,
          [title, defaultStaff.id, now],
        )
      ).rows[0]!.id;
      docIds.push(docId);

      const sha = sha256Hex(chunkText);
      const verId = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.document_versions (
             document_id, version, status, access_level,
             source_url, original_filename, media_type, byte_length, sha256, storage_key,
             created_by, created_at, index_model, index_dimensions, index_chunk_count,
             index_manifest_sha256, indexed_at, published_by, published_at
           ) VALUES (
             $1, 1, 'published', 'public',
             'https://example.invalid/t11.txt', 't11.txt', 'text/plain', 40, $2, $3,
             $4, $5, 'text-embedding-3-small', 1024, 1, $2, $5, $4, $5
           ) RETURNING id`,
          [docId, sha, randomUUID(), defaultStaff.id, now],
        )
      ).rows[0]!.id;
      await admin.query(
        `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256)
         VALUES ($1, 0, $2, 1, $3)`,
        [verId, chunkText, sha],
      );
      return { docId, verId };
    };

    const docMainTitle = `QuyCheT11_${runTag}`;
    const docMain = await seedPublicDoc(
      docMainTitle,
      "Theo Thông tư 22/2021, tổng số buổi nghỉ không quá 45 buổi trong cả năm học.",
    );

    async function openContext(sessionToken: string) {
      const ctx = await browser.newContext();
      contexts.push(ctx);
      await ctx.addCookies([
        {
          name: "doan2_session",
          value: sessionToken,
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      return ctx;
    }

    // 1. Student A creates and submits two tickets.
    const ctxA = await openContext(stuA.token);
    const pageA = await ctxA.newPage();
    await pageA.goto("/tickets");

    const titleMain = `PhieuChinhT11_${runTag}`;
    const bodyMain = `Em xin hỏi về quy định tối đa số buổi nghỉ cả năm ${runTag}.`;
    const titleSecond = `PhieuPhuT11_${runTag}`;
    const bodySecond = `Câu hỏi phụ thứ hai ${runTag}.`;

    const submitViaUi = async (title: string, body: string) => {
      const saveManualBtn = pageA.getByRole("button", {
        name: "Lưu nháp thủ công",
      });
      await waitHydratedEnabledButton(saveManualBtn);
      await pageA.locator("#ticket-create-title").fill(title);
      await pageA.locator("#ticket-create-body").fill(body);
      await saveManualBtn.click();
      await expect(pageA.locator("#ticket-edit-title")).toHaveValue(title);

      const previewBtn = pageA.getByRole("button", {
        name: "Xem trước trước khi gửi",
      });
      await previewBtn.click();
      await expect(
        pageA.getByRole("heading", {
          name: "Xem trước trước khi xác nhận gửi phiếu",
        }),
      ).toBeVisible();
      await pageA.getByRole("button", { name: "Xác nhận gửi phiếu" }).click();
      await expect(
        pageA.getByText(/Đã xác nhận gửi phiếu thành công/),
      ).toBeVisible();
    };

    await submitViaUi(titleSecond, bodySecond);
    await submitViaUi(titleMain, bodyMain);

    const ticketIds = (
      await admin.query<{ id: string; title: string }>(
        `SELECT id, title FROM public.advisory_tickets WHERE owner_id = $1 AND title = ANY($2::text[])`,
        [stuA.id, [titleMain, titleSecond]],
      )
    ).rows;
    const ticketMainId = ticketIds.find(({ title }) => title === titleMain)!.id;
    const ticketSecondId = ticketIds.find(
      ({ title }) => title === titleSecond,
    )!.id;

    // 2. Unassigned staff cannot see or reply to the tickets.
    const ctxUnassigned = await openContext(unassignedStaff.token);
    expect(
      (
        await ctxUnassigned.request.get(`/api/tickets/${ticketMainId}`)
      ).status(),
    ).toBe(404);

    // 3. Assigned default staff opens /tickets, tests filter, source refresh preserving text, AI fallback/XSS, preview & publish idempotency.
    const ctxStaff = await openContext(defaultStaff.token);
    const pageStaff = await ctxStaff.newPage();
    let staffDialogFired = false;
    pageStaff.on("dialog", () => {
      staffDialogFired = true;
    });

    await pageStaff.goto("/tickets");
    await expect(
      pageStaff.getByRole("heading", { name: "Phiếu tư vấn được phân công" }),
    ).toBeVisible();
    await waitHydratedEnabledButton(
      pageStaff.getByRole("button", { name: "Tải lại" }),
    );

    // Filter by answered (empty), then back to submitted.
    await pageStaff.locator("#staff-status-filter").selectOption("answered");
    await expect(
      pageStaff.getByText(
        "Hiện chưa có phiếu đã gửi nào được phân công cho bạn.",
      ),
    ).toBeVisible();
    await pageStaff.locator("#staff-status-filter").selectOption("submitted");
    await expect(
      pageStaff.getByRole("button", { name: new RegExp(titleMain) }),
    ).toBeVisible();

    await pageStaff
      .getByRole("button", { name: new RegExp(titleMain) })
      .click();
    await expect(pageStaff.getByText(bodyMain)).toBeVisible();
    await waitHydratedEnabledButton(
      pageStaff.getByRole("button", { name: "Làm mới danh sách tài liệu" }),
    );

    // Type draft text, seed a new public doc in DB, refresh source list -> text preserved AND new doc appears!
    const typedBeforeRefresh = `Nội dung đang gõ trước làm mới ${runTag}`;
    await pageStaff.locator("#staff-reply-body").fill(typedBeforeRefresh);
    const docRefreshedTitle = `TaiLieuMoiLamMoi_${runTag}`;
    const refreshedDoc = await seedPublicDoc(
      docRefreshedTitle,
      "Tài liệu mới bổ sung sau khi mở trang.",
    );
    await pageStaff
      .getByRole("button", { name: "Làm mới danh sách tài liệu" })
      .click();
    await expect(
      pageStaff.getByText(/Đã làm mới danh sách tài liệu công khai/),
    ).toBeVisible();
    await expect(pageStaff.locator("#staff-reply-body")).toHaveValue(
      typedBeforeRefresh,
    );
    await expect(
      pageStaff.getByRole("checkbox", { name: new RegExp(docRefreshedTitle) }),
    ).toBeVisible();

    const previewReplyBtn = pageStaff.getByRole("button", {
      name: "Xem trước phản hồi",
    });
    const confirmPublishBtn = pageStaff.getByRole("button", {
      name: "Xác nhận công bố phản hồi",
    });
    const previewHeading = pageStaff.getByRole("heading", {
      name: "Xem trước trước khi xác nhận công bố phản hồi",
    });

    await pageStaff
      .getByRole("checkbox", { name: new RegExp(docRefreshedTitle) })
      .check();
    await previewReplyBtn.click();
    await expect(confirmPublishBtn).toBeEnabled();
    await admin.query(
      `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
      [defaultStaff.id, new Date(), refreshedDoc.verId],
    );
    await pageStaff
      .getByRole("button", { name: "Làm mới danh sách tài liệu" })
      .click();
    const unavailableSource = pageStaff.getByRole("checkbox", {
      name: `Nguồn ngoài danh sách hiện tại (${refreshedDoc.verId})`,
    });
    await expect(unavailableSource).toBeChecked();
    await expect(confirmPublishBtn).toBeHidden();
    await expect(pageStaff.locator("#staff-reply-body")).toHaveValue(
      typedBeforeRefresh,
    );
    await unavailableSource.click();
    await expect(unavailableSource).toBeHidden();
    await previewReplyBtn.click();
    await expect(confirmPublishBtn).toBeEnabled();

    const switchingGet = Promise.withResolvers<void>();
    const resumeSwitch = Promise.withResolvers<void>();
    await pageStaff.route(
      `**/api/tickets/${ticketSecondId}`,
      async (route) => {
        switchingGet.resolve();
        await resumeSwitch.promise;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await pageStaff
        .getByRole("button", { name: new RegExp(titleSecond) })
        .click();
      await switchingGet.promise;
      await expect(
        pageStaff.getByRole("heading", { name: titleMain }),
      ).toBeVisible();
      await expect(pageStaff.locator("#staff-reply-body")).toBeDisabled();
      await expect(previewReplyBtn).toBeDisabled();
      await expect(confirmPublishBtn).toBeDisabled();
    } finally {
      resumeSwitch.resolve();
    }
    await expect(
      pageStaff.getByRole("heading", { name: titleSecond }),
    ).toBeVisible();
    await pageStaff
      .getByRole("button", { name: new RegExp(titleMain) })
      .click();
    await expect(
      pageStaff.getByRole("heading", { name: titleMain }),
    ).toBeVisible();

    // Select docMainTitle and test AI error fallback ([fixture:error]) preserves typed text.
    await pageStaff
      .getByRole("checkbox", { name: new RegExp(docMainTitle) })
      .check();
    const errorPrompt = `[fixture:error] ${typedBeforeRefresh}`;
    await pageStaff.locator("#staff-reply-body").fill(errorPrompt);
    const aiReplyBtn = pageStaff.getByRole("button", {
      name: "Nhờ AI gợi ý phản hồi",
    });
    await aiReplyBtn.click();
    await expect(
      pageStaff.getByText(/Dịch vụ AI gợi ý phản hồi tạm thời không khả dụng/),
    ).toBeVisible();
    await expect(pageStaff.locator("#staff-reply-body")).toHaveValue(
      errorPrompt,
    );

    // Test AI XSS safety ([fixture:xss]) -> safe text in textarea, no script execution.
    await pageStaff
      .locator("#staff-reply-body")
      .fill(`[fixture:xss] ${runTag}`);
    await aiReplyBtn.click();
    await expect(pageStaff.locator("#staff-reply-body")).toHaveValue(
      /Gợi ý phản hồi <script>alert\(1\)<\/script>/,
    );
    await expect(pageStaff.locator("main script")).toHaveCount(0);
    expect(staffDialogFired).toBe(false);

    // A revoked AI source must not block a new reply written after clearing the composer.
    await admin.query(
      `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
      [defaultStaff.id, new Date(), docMain.verId],
    );
    try {
      await pageStaff
        .getByRole("button", { name: "Xóa nháp AI để soạn thủ công" })
        .click();
      const manualBody = `Phản hồi mới viết thủ công ${runTag}.`;
      await pageStaff.locator("#staff-reply-body").fill(manualBody);
      await previewReplyBtn.click();
      await expect(confirmPublishBtn).toBeEnabled();
      await expect(previewHeading).toBeVisible();
    } finally {
      await admin.query(
        `UPDATE public.document_versions SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = $1`,
        [docMain.verId],
      );
    }

    // Normal AI draft + manual refinement.
    await pageStaff
      .getByRole("checkbox", { name: new RegExp(docMainTitle) })
      .check();
    await pageStaff.locator("#staff-reply-body").fill("Gợi ý chuẩn");
    await aiReplyBtn.click();
    await expect(pageStaff.locator("#staff-reply-body")).toHaveValue(
      /Theo quy chế công khai hiện hành/,
    );

    const markup =
      '<script type="application/json" data-ticket-fixture>{"inert":true}</script>';
    const finalReplyText = `Phản hồi chính thức cho học sinh: tổng số buổi nghỉ tối đa là 45 buổi (${runTag}). ${markup}`;
    await pageStaff
      .locator("#staff-reply-body")
      .fill(`${finalReplyText} (bản cũ)`);

    // Forward the older preview only after the newer confirmation reaches the server.
    const oldPreviewStarted = Promise.withResolvers<number>();
    const forwardOldPreview = Promise.withResolvers<void>();
    const obsoleteResult = Promise.withResolvers<{
      status: number;
      code?: string;
    }>();
    const replyPreviewPath = `/api/tickets/${ticketMainId}/reply-previews`;
    await pageStaff.route(
      `**${replyPreviewPath}`,
      async (route) => {
        const request = route.request();
        const body = request.postDataJSON() as { composerGeneration: number };
        oldPreviewStarted.resolve(body.composerGeneration);
        await forwardOldPreview.promise;
        try {
          const response = await ctxStaff.request.post(replyPreviewPath, {
            headers: {
              origin: request.headers().origin,
              "x-csrf-token": request.headers()["x-csrf-token"],
            },
            data: body,
          });
          const result = (await response.json()) as {
            error?: { code?: string };
          };
          obsoleteResult.resolve({
            status: response.status(),
            code: result.error?.code,
          });
        } catch (error) {
          obsoleteResult.reject(error);
        } finally {
          await route.abort().catch(() => {});
        }
      },
      { times: 1 },
    );
    await previewReplyBtn.click();
    const oldGeneration = await oldPreviewStarted.promise;
    expect(Number.isSafeInteger(oldGeneration)).toBe(true);
    await pageStaff.locator("#staff-reply-body").fill(finalReplyText);

    // Real preview: verify confirmationToken (43 chars) NEVER appears in DOM.
    let interceptedReplyToken = "";
    let newerGeneration = 0;
    await pageStaff.route(
      "**/api/tickets/*/reply-previews",
      async (route) => {
        newerGeneration = (
          route.request().postDataJSON() as { composerGeneration: number }
        ).composerGeneration;
        const response = await route.fetch();
        const json = (await response.json()) as {
          data?: { confirmationToken?: string };
        };
        interceptedReplyToken = json?.data?.confirmationToken ?? "";
        await route.fulfill({ response, json });
      },
      { times: 1 },
    );
    try {
      await previewReplyBtn.click();
      await expect(previewHeading).toBeVisible();
      expect(newerGeneration).toBeGreaterThan(oldGeneration);
      expect(interceptedReplyToken.length).toBe(43);
      expect(await pageStaff.content()).not.toContain(interceptedReplyToken);
    } finally {
      forwardOldPreview.resolve();
    }
    expect(await obsoleteResult.promise).toEqual({
      status: 409,
      code: "TICKET_CONFLICT",
    });
    await expect(confirmPublishBtn).toBeEnabled();
    await expect(
      pageStaff
        .getByRole("region", {
          name: "Xem trước trước khi xác nhận công bố phản hồi",
        })
        .getByText(finalReplyText, { exact: true }),
    ).toBeVisible();
    await expect(pageStaff.locator("script[data-ticket-fixture]")).toHaveCount(
      0,
    );

    // Stalled publish timeout (~8s) -> switch tickets & back -> 409 TICKET_BUSY -> truncated 201 -> final idempotent retry!
    let firstPublishKey = "";
    let releasePublishStall: (() => void) | null = null;
    await pageStaff.route(
      "**/api/tickets/*/replies",
      async (route) => {
        firstPublishKey = route.request().headers()["idempotency-key"] ?? "";
        await new Promise<void>((resolve) => {
          releasePublishStall = resolve;
          setTimeout(resolve, 10_000);
        });
        await route.abort("timedout").catch(() => {});
      },
      { times: 1 },
    );
    await pageStaff
      .getByRole("button", { name: "Xác nhận công bố phản hồi" })
      .click();
    await expect(
      pageStaff.getByText(/Hết thời gian chờ phản hồi từ máy chủ/),
    ).toBeVisible();
    (releasePublishStall as (() => void) | null)?.();

    await expect(pageStaff.locator("#staff-reply-body")).toBeVisible();
    await expect(previewHeading).toBeVisible();
    await expect(
      pageStaff.getByRole("button", {
        name: "Thử công bố lại (cùng mã xác nhận)",
      }),
    ).toBeVisible();
    await expectTicketReflow(pageStaff);

    // Switch to titleSecond and back to titleMain -> pendingReplies state preserved.
    await pageStaff
      .getByRole("button", { name: new RegExp(titleSecond) })
      .click();
    await expect(
      pageStaff.getByRole("heading", { name: titleSecond }),
    ).toBeVisible();
    await pageStaff
      .getByRole("button", { name: new RegExp(titleMain) })
      .click();
    await expect(
      pageStaff.getByText(/Chưa xác định được kết quả công bố phản hồi/),
    ).toBeVisible();

    let busyPublishKey = "";
    await pageStaff.route(
      "**/api/tickets/*/replies",
      async (route) => {
        busyPublishKey = route.request().headers()["idempotency-key"] ?? "";
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          json: { error: { code: "TICKET_BUSY", message: "Busy" } },
        });
      },
      { times: 1 },
    );
    await pageStaff
      .getByRole("button", { name: "Thử công bố lại (cùng mã xác nhận)" })
      .click();
    await expect(
      pageStaff.getByText(/Phiếu đang được xử lý ở yêu cầu khác/),
    ).toBeVisible();
    expect(busyPublishKey).toBe(firstPublishKey);

    for (const response of [
      { status: 409, body: "Gateway conflict" },
      { status: 503, json: { error: { code: "TICKET_CONFLICT" } } },
    ]) {
      await pageStaff.route(
        "**/api/tickets/*/replies",
        async (route) => {
          expect(route.request().headers()["idempotency-key"]).toBe(
            firstPublishKey,
          );
          await route.fulfill(response);
        },
        { times: 1 },
      );
      // The message from the previous round may still be on screen, so wait for
      // this round's own response first.
      const replied = pageStaff.waitForResponse(
        (res) =>
          res.url().endsWith("/replies") && res.status() === response.status,
      );
      await pageStaff
        .getByRole("button", { name: "Thử công bố lại (cùng mã xác nhận)" })
        .click();
      await replied;
      await expect(
        pageStaff.getByText(
          /Không nhận được phản hồi xác nhận đầy đủ từ máy chủ/,
        ),
      ).toBeVisible();
    }

    // An incomplete DTO after real server commit keeps the replay key.
    let truncPublishKey = "";
    await pageStaff.route(
      "**/api/tickets/*/replies",
      async (route) => {
        truncPublishKey = route.request().headers()["idempotency-key"] ?? "";
        const realRes = await route.fetch();
        expect(realRes.status()).toBe(201);
        await route.fulfill({
          status: 201,
          json: { data: { id: ticketMainId } },
        });
      },
      { times: 1 },
    );
    await pageStaff
      .getByRole("button", { name: "Thử công bố lại (cùng mã xác nhận)" })
      .click();
    await expect(
      pageStaff.getByText(/Chưa xác định được kết quả công bố phản hồi/),
    ).toBeVisible();
    expect(truncPublishKey).toBe(firstPublishKey);

    await pageStaff
      .getByRole("button", { name: "Kiểm tra trạng thái phiếu" })
      .click();
    await expect(
      pageStaff.getByText(/Trạng thái: Đã phản hồi · Phiên bản v3/),
    ).toBeVisible();
    await expect(
      pageStaff.getByRole("button", {
        name: "Thử công bố lại (cùng mã xác nhận)",
      }),
    ).toBeVisible();

    // Verify strictly 1 answered event in DB.
    const ansCount = (
      await admin.query<{ c: number }>(
        `SELECT count(*)::integer AS c FROM public.ticket_events WHERE ticket_id = $1 AND action = 'answered'`,
        [ticketMainId],
      )
    ).rows[0]!.c;
    expect(ansCount).toBe(1);

    // 4. Student A reads dedicated official reply, verifies concise timeline, closes ticket with retry idempotency!
    await pageA.reload();
    await waitHydratedEnabledButton(
      pageA.getByRole("button", { name: "Lưu nháp thủ công" }),
    );
    await pageA.getByRole("button", { name: new RegExp(titleMain) }).click();
    const officialReplySection = pageA.getByRole("region", {
      name: "Phản hồi chính thức từ cán bộ",
    });
    await expect(officialReplySection).toBeVisible();
    await expect(officialReplySection.getByText(finalReplyText)).toBeVisible();
    await expect(
      officialReplySection.locator("script[data-ticket-fixture]"),
    ).toHaveCount(0);
    await expect(
      officialReplySection.getByText(new RegExp(docMainTitle)),
    ).toBeVisible();

    // Concise timeline should NOT duplicate the full reply text.
    const timelineList = pageA
      .locator(".ticket-subsection")
      .filter({ has: pageA.getByRole("heading", { name: "Lịch sử sự kiện" }) });
    await expect(timelineList).not.toContainText(finalReplyText);

    // Student closes ticket with stalled timeout (~8s) -> retry preserving Idempotency-Key -> closed read-only!
    let firstCloseKey = "";
    let releaseCloseStall: (() => void) | null = null;
    await pageA.route(
      "**/api/tickets/*/closures",
      async (route) => {
        firstCloseKey = route.request().headers()["idempotency-key"] ?? "";
        expect((await route.fetch()).status()).toBe(201);
        await new Promise<void>((resolve) => {
          releaseCloseStall = resolve;
          setTimeout(resolve, 10_000);
        });
        await route.abort("timedout").catch(() => {});
      },
      { times: 1 },
    );
    await pageA.getByRole("button", { name: "Đóng phiếu tư vấn" }).click();
    await expect(
      pageA.getByText(/Hết thời gian chờ phản hồi từ máy chủ/),
    ).toBeVisible();
    (releaseCloseStall as (() => void) | null)?.();

    await pageA
      .getByRole("button", { name: "Kiểm tra trạng thái phiếu" })
      .click();
    await expect(
      pageA.getByText(/Phiếu tư vấn đã được đóng \(chỉ đọc\)/),
    ).toBeVisible();
    await expect(
      pageA.getByRole("button", {
        name: "Thử đóng phiếu lại (cùng mã đối chiếu)",
      }),
    ).toBeEnabled();

    let retryCloseKey = "";
    await pageA.route(
      "**/api/tickets/*/closures",
      async (route) => {
        retryCloseKey = route.request().headers()["idempotency-key"] ?? "";
        await route.continue();
      },
      { times: 1 },
    );
    await pageA
      .getByRole("button", { name: "Thử đóng phiếu lại (cùng mã đối chiếu)" })
      .click();
    await expect(
      pageA.getByText(/Đã đóng phiếu tư vấn thành công/),
    ).toBeVisible();
    expect(retryCloseKey).toBe(firstCloseKey);
    await expect(
      pageA.getByText(/Phiếu tư vấn đã được đóng \(chỉ đọc\)/),
    ).toBeVisible();
    await expect(
      pageA.getByRole("button", { name: "Đóng phiếu tư vấn" }),
    ).toBeHidden();

    await pageStaff
      .getByRole("button", { name: "Kiểm tra trạng thái phiếu" })
      .click();
    const closedStaffStatus = pageStaff.getByText(
      /Trạng thái: Đã đóng · Phiên bản v4/,
    );
    await expect(closedStaffStatus).toBeVisible();
    let finalPublishKey = "";
    await pageStaff.route(
      "**/api/tickets/*/replies",
      async (route) => {
        finalPublishKey = route.request().headers()["idempotency-key"] ?? "";
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        expect((await response.json()).data.status).toBe("answered");
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    const refreshAfterHistoricalReplay = pageStaff.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.url().endsWith(`/api/tickets/${ticketMainId}`),
    );
    await pageStaff
      .getByRole("button", { name: "Thử công bố lại (cùng mã xác nhận)" })
      .click();
    expect((await refreshAfterHistoricalReplay).status()).toBe(200);
    await expect(
      pageStaff.getByRole("button", {
        name: "Thử công bố lại (cùng mã xác nhận)",
      }),
    ).toBeHidden();
    await expect(closedStaffStatus).toBeVisible();
    expect(finalPublishKey).toBe(firstPublishKey);

    // 5. Revoke cited docMain -> official reply text is redacted for Student A!
    await admin.query(
      `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
      [defaultStaff.id, new Date(), docMain.verId],
    );
    await pageA.reload();
    await waitHydratedEnabledButton(
      pageA.getByRole("button", { name: "Lưu nháp thủ công" }),
    );
    await pageA.getByRole("button", { name: new RegExp(titleMain) }).click();
    await expect(
      officialReplySection.getByText(
        "Nội dung đã được ẩn vì nguồn tham chiếu không còn khả dụng.",
      ),
    ).toBeVisible();
    await expect(officialReplySection).not.toContainText(finalReplyText);

    // 6. Reflow & 44px touch target geometry across 1440, 768, 375, 188 on both staff & student views.
    await expectTicketReflow(pageStaff);
    await expectTicketReflow(pageA);
  } catch (error) {
    testError = error;
    throw error;
  } finally {
    for (const ctx of contexts) {
      await ctx.close().catch(() => {});
    }
    let cleanupError: unknown = null;
    try {
      await admin.query("BEGIN");
      await admin.query("SET LOCAL doan2.allow_test_cleanup = 'on'");

      if (deletableUserIds.length > 0) {
        const ticketRows = (
          await admin.query<{ id: string }>(
            `SELECT id FROM public.advisory_tickets WHERE owner_id = ANY($1::uuid[])`,
            [deletableUserIds],
          )
        ).rows.map((r) => r.id);

        if (ticketRows.length > 0) {
          await admin.query(
            `DELETE FROM public.ticket_reply_draft_provenance
             WHERE draft_id IN (SELECT id FROM public.ticket_reply_drafts WHERE ticket_id = ANY($1::uuid[]))`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.ticket_reply_drafts WHERE ticket_id = ANY($1::uuid[])`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.ticket_reply_draft_dependencies WHERE ticket_id = ANY($1::uuid[])`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.action_confirmation_dependencies
             WHERE confirmation_id IN (SELECT id FROM public.action_confirmations WHERE ticket_id = ANY($1::uuid[]))`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.action_confirmation_sources
             WHERE confirmation_id IN (SELECT id FROM public.action_confirmations WHERE ticket_id = ANY($1::uuid[]))`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.action_confirmations WHERE ticket_id = ANY($1::uuid[])`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.ticket_event_dependencies
             WHERE event_id IN (SELECT id FROM public.ticket_events WHERE ticket_id = ANY($1::uuid[]))`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.ticket_event_sources
             WHERE event_id IN (SELECT id FROM public.ticket_events WHERE ticket_id = ANY($1::uuid[]))`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.ticket_events WHERE ticket_id = ANY($1::uuid[])`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.advisory_ticket_sources WHERE ticket_id = ANY($1::uuid[])`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.advisory_ticket_dependencies WHERE ticket_id = ANY($1::uuid[])`,
            [ticketRows],
          );
          await admin.query(
            `DELETE FROM public.advisory_tickets WHERE id = ANY($1::uuid[])`,
            [ticketRows],
          );
        }
      }

      if (docIds.length > 0) {
        await admin.query(
          `DELETE FROM public.chunks
           WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE document_id = ANY($1::uuid[]))`,
          [docIds],
        );
        await admin.query(
          `DELETE FROM public.document_versions WHERE document_id = ANY($1::uuid[])`,
          [docIds],
        );
        await admin.query(
          `DELETE FROM public.documents WHERE id = ANY($1::uuid[])`,
          [docIds],
        );
      }

      if (sessionTokenHashes.length > 0) {
        await admin.query(
          `DELETE FROM public.auth_sessions WHERE token_hash = ANY($1::text[])`,
          [sessionTokenHashes],
        );
      }
      if (deletableUserIds.length > 0) {
        await admin.query(
          `DELETE FROM public.users WHERE id = ANY($1::uuid[])`,
          [deletableUserIds],
        );
      }

      await admin.query("COMMIT");
    } catch (error) {
      cleanupError = error;
      await admin.query("ROLLBACK").catch(() => {});
    } finally {
      await admin
        .query("SELECT pg_advisory_unlock(207619, 10)")
        .catch(() => {});
      await admin.end().catch(() => {});
    }
    if (cleanupError && !testError) {
      throw cleanupError;
    }
    if (cleanupError && testError) {
      throw new AggregateError(
        [testError, cleanupError],
        "Test and cleanup failed",
      );
    }
  }
});
