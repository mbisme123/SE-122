import { expect as baseExpect, test, type Locator } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";

// Finding #14: keep Playwright traces off so confirmation tokens & session cookies are never written to failure zips.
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

test("T10 submission preview, cancel, stale guard, uncertain retry idempotency, staff queue and reflow", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();

  const runTag = randomUUID().slice(0, 8);
  const stuIssuer = `https://tickets-sub-e2e.invalid/${runTag}`;
  const defaultStaffIssuer = "https://tickets-e2e-default-staff.invalid";
  const defaultStaffSubject = "default-staff";
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);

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
      "Học sinh Gửi Phiếu E2E",
      "student",
    );
    const defaultStaff = await createActor(
      defaultStaffIssuer,
      defaultStaffSubject,
      "Cán bộ Mặc định E2E",
      "staff",
    );
    const unassignedStaff = await createActor(
      stuIssuer,
      "staff-unassigned",
      "Cán bộ Không Phân Công E2E",
      "staff",
    );

    const docTitle = `TaiLieuT10_${"P".repeat(25)}_${runTag}`;
    const docId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.documents (title, created_by, created_at)
         VALUES ($1, $2, $3) RETURNING id`,
        [docTitle, defaultStaff.id, now],
      )
    ).rows[0]!.id;
    docIds.push(docId);

    const docSha = sha256Hex("Tài liệu quy định T10");
    await admin.query(
      `INSERT INTO public.document_versions (
         document_id, version, status, access_level,
         source_url, original_filename, media_type, byte_length, sha256, storage_key,
         created_by, created_at, index_model, index_dimensions, index_chunk_count,
         index_manifest_sha256, indexed_at, published_by, published_at
       ) VALUES (
         $1, 1, 'published', 'public',
         'https://example.invalid/t10.txt', 't10.txt', 'text/plain', 20, $2, $3,
         $4, $5, 'text-embedding-3-small', 1024, 1, $2, $5, $4, $5
       )`,
      [docId, docSha, randomUUID(), defaultStaff.id, now],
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

    const ctxA = await openContext(stuA.token);
    const pageA = await ctxA.newPage();
    await pageA.goto("/tickets");

    const titleMain = `PhieuGui_${runTag}`;
    const bodyMain = `Nội dung cần gửi chính thức ${runTag}`;
    const titleSecond = `PhieuPhu_${runTag}`;
    const bodySecond = `Nội dung phiếu thứ hai ${runTag}`;

    const saveManualBtn = pageA.getByRole("button", {
      name: "Lưu nháp thủ công",
    });
    await waitHydratedEnabledButton(saveManualBtn);

    await pageA.locator("#ticket-create-title").fill(titleSecond);
    await pageA.locator("#ticket-create-body").fill(bodySecond);
    await saveManualBtn.click();
    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(titleSecond);

    await pageA.locator("#ticket-create-title").fill(titleMain);
    await pageA.locator("#ticket-create-body").fill(bodyMain);
    await pageA
      .getByRole("group", { name: /Tài liệu công khai đính kèm/ })
      .getByRole("checkbox", { name: new RegExp(docTitle) })
      .check();
    await saveManualBtn.click();
    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(titleMain);

    const previewBtn = pageA.getByRole("button", {
      name: "Xem trước trước khi gửi",
    });
    await expect(previewBtn).toBeEnabled();

    // Unsaved edit disables preview and explains why.
    await pageA.locator("#ticket-edit-body").fill(`${bodyMain} (chưa lưu)`);
    await expect(previewBtn).toBeDisabled();
    await expect(
      pageA.getByText(/Bạn có thay đổi cục bộ chưa lưu/),
    ).toBeVisible();

    // Revert back to saved text -> preview re-enabled.
    await pageA.locator("#ticket-edit-body").fill(bodyMain);
    await expect(previewBtn).toBeEnabled();

    // Preview -> Cancel keeps draft; ensure confirmationToken is NEVER rendered in DOM.
    let interceptedPreviewToken = "";
    await pageA.route(
      "**/api/tickets/*/submission-previews",
      async (route) => {
        const response = await route.fetch();
        const json = (await response.json()) as {
          data?: { confirmationToken?: string };
        };
        interceptedPreviewToken = json?.data?.confirmationToken ?? "";
        await route.fulfill({ response, json });
      },
      { times: 1 },
    );
    await previewBtn.click();
    await expect(
      pageA.getByRole("heading", {
        name: "Xem trước trước khi xác nhận gửi phiếu",
      }),
    ).toBeVisible();
    expect(interceptedPreviewToken.length).toBe(43);
    expect(await pageA.content()).not.toContain(interceptedPreviewToken);

    await pageA.getByRole("button", { name: "Hủy xem trước" }).click();
    await expect(
      pageA.getByRole("heading", {
        name: "Xem trước trước khi xác nhận gửi phiếu",
      }),
    ).toBeHidden();
    await expect(pageA.locator("#ticket-edit-title")).toBeVisible();

    // Delayed preview response after editing must NOT reopen obsolete preview (#11).
    await pageA.route(
      "**/api/tickets/*/submission-previews",
      async (route) => {
        const response = await route.fetch();
        await new Promise((r) => setTimeout(r, 400));
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await previewBtn.click();
    await pageA.locator("#ticket-edit-title").fill(`${titleMain}_Edited`);
    await pageA.waitForTimeout(550);
    await expect(
      pageA.getByRole("heading", {
        name: "Xem trước trước khi xác nhận gửi phiếu",
      }),
    ).toBeHidden();
    await pageA.locator("#ticket-edit-title").fill(titleMain);

    // Preview -> Confirm with dropped 201 response AFTER real DB commit, switch tickets, switch back, retry same Idempotency-Key (#12).
    await previewBtn.click();
    await expect(
      pageA.getByRole("heading", {
        name: "Xem trước trước khi xác nhận gửi phiếu",
      }),
    ).toBeVisible();

    // Stalled submission request times out (~8s), aborts cleanly, and preserves key (#5).
    let firstSubmitKey = "";
    let releaseStall: (() => void) | null = null;
    await pageA.route(
      "**/api/tickets/*/submissions",
      async (route) => {
        firstSubmitKey = route.request().headers()["idempotency-key"] ?? "";
        await new Promise<void>((resolve) => {
          releaseStall = resolve;
          setTimeout(resolve, 10_000);
        });
        await route.abort("timedout").catch(() => {});
      },
      { times: 1 },
    );

    await pageA.getByRole("button", { name: "Xác nhận gửi phiếu" }).click();
    await expect(
      pageA.getByText(/Hết thời gian chờ phản hồi từ máy chủ/),
    ).toBeVisible();
    await expect(
      pageA.getByRole("button", { name: "Thử gửi lại (cùng mã xác nhận)" }),
    ).toBeEnabled();
    (releaseStall as (() => void) | null)?.();

    await pageA.getByRole("button", { name: new RegExp(titleSecond) }).click();
    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(titleSecond);
    await pageA.getByRole("button", { name: new RegExp(titleMain) }).click();
    await expect(
      pageA.getByText(/Chưa xác định được kết quả gửi phiếu/),
    ).toBeVisible();

    // Retry returning 409 TICKET_BUSY preserves pending intent & same key (#3).
    let retryKeyBusy = "";
    await pageA.route(
      "**/api/tickets/*/submissions",
      async (route) => {
        retryKeyBusy = route.request().headers()["idempotency-key"] ?? "";
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          json: { error: { code: "TICKET_BUSY", message: "Busy" } },
        });
      },
      { times: 1 },
    );
    await pageA
      .getByRole("button", { name: "Thử gửi lại (cùng mã xác nhận)" })
      .click();
    expect(retryKeyBusy).toBe(firstSubmitKey);
    await expect(
      pageA.getByText(/Phiếu đang được xử lý ở một yêu cầu khác/),
    ).toBeVisible();
    await expect(
      pageA.getByRole("button", { name: "Thử gửi lại (cùng mã xác nhận)" }),
    ).toBeEnabled();

    // Retry commits on server then truncates client response ("{").
    let retryKey1 = "";
    await pageA.route(
      "**/api/tickets/*/submissions",
      async (route) => {
        retryKey1 = route.request().headers()["idempotency-key"] ?? "";
        const realRes = await route.fetch();
        expect(realRes.status()).toBe(201);
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: "{",
        });
      },
      { times: 1 },
    );
    await pageA
      .getByRole("button", { name: "Thử gửi lại (cùng mã xác nhận)" })
      .click();
    expect(retryKey1).toBe(firstSubmitKey);
    await expect(
      pageA.getByText(/Chưa xác định được kết quả gửi phiếu/),
    ).toBeVisible();

    // Trigger a stale delayed GET response racing with final replay -> submitted v2 is NOT overwritten (#4).
    const ticketIdForMain = (
      await admin.query<{ id: string }>(
        `SELECT id FROM public.advisory_tickets WHERE owner_id = $1 AND title = $2`,
        [stuA.id, titleMain],
      )
    ).rows[0]!.id;
    await pageA.route(
      `/api/tickets/${ticketIdForMain}`,
      async (route) => {
        if (route.request().method() === "GET") {
          await new Promise((r) => setTimeout(r, 700));
          try {
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              json: {
                data: {
                  id: ticketIdForMain,
                  title: titleMain,
                  body: bodyMain,
                  status: "draft",
                  revision: 1,
                  draftMode: "manual",
                  sourceRefCount: 1,
                  contentRedacted: false,
                  hasRedactedSources: false,
                  createdAt: now.toISOString(),
                  updatedAt: now.toISOString(),
                  submittedAt: null,
                  answeredAt: null,
                  closedAt: null,
                  sourceRefs: [],
                  events: [],
                },
              },
            });
          } catch (err) {
            if (
              !(err instanceof Error) ||
              !/already handled|Target closed|aborted/i.test(err.message)
            ) {
              throw err;
            }
          }
          return;
        }
        await route.continue();
      },
      { times: 1 },
    );
    await pageA
      .getByRole("button", { name: "Kiểm tra trạng thái phiếu" })
      .click();

    let retryKey2 = "";
    await pageA.route(
      "**/api/tickets/*/submissions",
      async (route) => {
        retryKey2 = route.request().headers()["idempotency-key"] ?? "";
        await route.continue();
      },
      { times: 1 },
    );
    await pageA
      .getByRole("button", { name: "Thử gửi lại (cùng mã xác nhận)" })
      .click();
    await expect(
      pageA.getByText(/Đã xác nhận gửi phiếu thành công/),
    ).toBeVisible();
    await pageA.waitForTimeout(850);
    expect(retryKey2).toBe(firstSubmitKey);
    await expect(pageA.locator("#ticket-edit-title")).toBeHidden();
    await expect(
      pageA.getByText(/Trạng thái: Đã gửi · Phiên bản hiện tại: v2/),
    ).toBeVisible();

    // Verify strictly 1 'submitted' event in DB for titleMain.
    const submittedCountRes = await admin.query<{ cnt: number; id: string }>(
      `SELECT t.id,
              (SELECT count(*)::integer FROM public.ticket_events e WHERE e.ticket_id = t.id AND e.action = 'submitted') AS cnt
       FROM public.advisory_tickets t
       WHERE t.owner_id = $1 AND t.title = $2`,
      [stuA.id, titleMain],
    );
    expect(submittedCountRes.rows[0]?.cnt).toBe(1);
    const submittedTicketId = submittedCountRes.rows[0]!.id;

    // Assigned default staff sees submitted ticket; unassigned staff sees empty queue & gets 404.
    const ctxDefaultStaff = await openContext(defaultStaff.token);
    const pageStaff = await ctxDefaultStaff.newPage();
    await pageStaff.goto("/tickets");
    await pageStaff
      .getByRole("button", { name: new RegExp(titleMain) })
      .click();
    await expect(pageStaff.getByText(bodyMain, { exact: true })).toBeVisible();
    await expect(
      pageStaff.getByText(new RegExp(docTitle)).first(),
    ).toBeVisible();

    const ctxUnassigned = await openContext(unassignedStaff.token);
    const pageUnassigned = await ctxUnassigned.newPage();
    await pageUnassigned.goto("/tickets");
    await expect(
      pageUnassigned.getByText(
        "Hiện chưa có phiếu đã gửi nào được phân công cho bạn.",
      ),
    ).toBeVisible();
    expect(
      (
        await ctxUnassigned.request.get(`/api/tickets/${submittedTicketId}`)
      ).status(),
    ).toBe(404);

    // Expired/revoked confirmation clears preview AND leaves visible recovery alert (#6).
    await pageA.getByRole("button", { name: new RegExp(titleSecond) }).click();
    await previewBtn.click();
    await expect(
      pageA.getByRole("heading", {
        name: "Xem trước trước khi xác nhận gửi phiếu",
      }),
    ).toBeVisible();
    await pageA.route(
      "**/api/tickets/*/submissions",
      async (route) => {
        await route.fulfill({
          status: 403,
          contentType: "application/json",
          json: {
            error: {
              code: "CONFIRMATION_INVALID",
              message: "Expired or revoked",
            },
          },
        });
      },
      { times: 1 },
    );
    await pageA.getByRole("button", { name: "Xác nhận gửi phiếu" }).click();
    await expect(
      pageA.getByRole("heading", {
        name: "Xem trước trước khi xác nhận gửi phiếu",
      }),
    ).toBeHidden();
    await expect(
      pageA.getByText(
        /Mã xác nhận đã hết hạn, bị thu hồi hoặc không còn hợp lệ/,
      ),
    ).toBeVisible();

    // Default staff inactive -> 503 safe error, draft preserved.
    await admin.query(`UPDATE public.users SET active = false WHERE id = $1`, [
      defaultStaff.id,
    ]);
    await previewBtn.click();
    await expect(
      pageA.getByText(/Hiện chưa có cán bộ phụ trách mặc định đang hoạt động/),
    ).toBeVisible();
    await expect(pageA.locator("#ticket-edit-title")).toBeVisible();

    // Geometry & reflow check on current viewport (desktop or mobile).
    const overflow = await pageA.evaluate(() => {
      const doc = document.documentElement;
      return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
    });
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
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

test("a delayed post-save focus never steals typing from the draft body", async ({
  browser,
}) => {
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256Hex(token);
  const now = new Date();
  const context = await browser.newContext();
  let userId: string | null = null;
  try {
    userId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
         VALUES ($1, 'stu-focus', 'Học sinh Focus E2E', 'student', true, $2)
         RETURNING id`,
        [`https://tickets-focus-e2e.invalid/${randomUUID()}`, now],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
      [tokenHash, userId, now, new Date(now.getTime() + 600_000)],
    );
    await context.addCookies([
      {
        name: "doan2_session",
        value: token,
        domain: "127.0.0.1",
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    // Lets the test decide when queued animation frames run, as a loaded
    // phone would: after the user has already moved on to another field.
    await page.addInitScript(() => {
      const scope = window as unknown as {
        holdFrames: boolean;
        releaseFrames: () => void;
      };
      const real = window.requestAnimationFrame.bind(window);
      const held: FrameRequestCallback[] = [];
      scope.holdFrames = false;
      window.requestAnimationFrame = (callback) =>
        scope.holdFrames ? held.push(callback) : real(callback);
      scope.releaseFrames = () => {
        scope.holdFrames = false;
        for (const callback of held.splice(0)) callback(performance.now());
      };
    });
    await page.goto("/tickets");

    const save = page.getByRole("button", { name: "Lưu nháp thủ công" });
    await waitHydratedEnabledButton(save);
    const editTitle = page.locator("#ticket-edit-title");
    const editBody = page.locator("#ticket-edit-body");

    await page.locator("#ticket-create-title").fill("Tiêu đề thứ nhất");
    await page.locator("#ticket-create-body").fill("Nội dung thứ nhất");
    await page.evaluate(() => {
      (window as unknown as { holdFrames: boolean }).holdFrames = true;
    });
    await save.click();
    await expect(editTitle).toHaveValue("Tiêu đề thứ nhất");

    await editBody.focus();
    await page.evaluate(() =>
      (window as unknown as { releaseFrames: () => void }).releaseFrames(),
    );
    await page.keyboard.insertText(" bổ sung");
    await expect(editTitle).toHaveValue("Tiêu đề thứ nhất");
    await expect(editBody).toHaveValue(/ bổ sung/);

    // Without a competing interaction the new draft still receives focus.
    // Unsaved edits keep the old draft open, so put its saved text back first.
    await editBody.fill("Nội dung thứ nhất");
    await page.locator("#ticket-create-title").fill("Tiêu đề thứ hai");
    await page.locator("#ticket-create-body").fill("Nội dung thứ hai");
    await save.click();
    await expect(editTitle).toHaveValue("Tiêu đề thứ hai");
    await expect(editTitle).toBeFocused();
  } finally {
    await context.close();
    if (userId) {
      await admin.query("BEGIN");
      await admin.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      for (const table of [
        "ticket_event_sources",
        "ticket_event_dependencies",
        "ticket_events",
        "advisory_ticket_sources",
        "advisory_ticket_dependencies",
        "advisory_tickets",
      ]) {
        await admin.query(
          `DELETE FROM public.${table} WHERE ${
            table === "advisory_tickets"
              ? "id IN (SELECT id FROM public.advisory_tickets WHERE owner_id = $1)"
              : table === "ticket_event_sources" ||
                  table === "ticket_event_dependencies"
                ? "event_id IN (SELECT e.id FROM public.ticket_events e JOIN public.advisory_tickets t ON t.id = e.ticket_id WHERE t.owner_id = $1)"
                : "ticket_id IN (SELECT id FROM public.advisory_tickets WHERE owner_id = $1)"
          }`,
          [userId],
        );
      }
      await admin.query("DELETE FROM public.auth_sessions WHERE user_id = $1", [
        userId,
      ]);
      await admin.query("DELETE FROM public.users WHERE id = $1", [userId]);
      await admin.query("COMMIT");
    }
    await admin.end();
  }
});
