import { expect as baseExpect, test, type Locator } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";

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

test("T09 private ticket drafts, AI XSS/error fallback, 409 conflict recovery, isolation and reflow", async ({
  browser,
  baseURL,
}) => {
  if (!baseURL) throw new Error("E2E base URL is required");
  const appOrigin = new URL(baseURL).origin;
  test.setTimeout(120_000);
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();

  const runTag = randomUUID().slice(0, 8);
  const issuer = `https://tickets-e2e.invalid/${randomUUID()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);

  const userIds: string[] = [];
  const docIds: string[] = [];
  const convIds: string[] = [];
  const contexts: Array<Awaited<ReturnType<typeof browser.newContext>>> = [];
  let testError: unknown = null;

  try {
    const actorSpecs = [
      {
        key: "studentA",
        subject: "stu-a",
        name: "Học sinh A E2E",
        role: "student" as const,
      },
      {
        key: "studentB",
        subject: "stu-b",
        name: "Học sinh B E2E",
        role: "student" as const,
      },
      {
        key: "staff",
        subject: "staff-a",
        name: "Cán bộ E2E",
        role: "staff" as const,
      },
    ];
    const actors = new Map<string, { id: string; token: string }>();

    for (const spec of actorSpecs) {
      const token = randomBytes(32).toString("base64url");
      const uid = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [issuer, spec.subject, spec.name, spec.role, now],
        )
      ).rows[0]!.id;
      userIds.push(uid);
      await admin.query(
        `INSERT INTO public.auth_sessions
           (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
         VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
        [sha256Hex(token), uid, now, expiresAt],
      );
      actors.set(spec.key, { id: uid, token });
    }

    const stuA = actors.get("studentA")!;
    const stuB = actors.get("studentB")!;
    const staff = actors.get("staff")!;

    // Seed a public published document with a long unbroken name for reflow testing.
    const longSourceTitle = `TaiLieuCongKhaiTHPT_${"Q".repeat(55)}_${runTag}`;
    const docId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.documents (title, created_by, created_at)
         VALUES ($1, $2, $3) RETURNING id`,
        [longSourceTitle, staff.id, now],
      )
    ).rows[0]!.id;
    docIds.push(docId);

    const docSha = sha256Hex("Quy chế công khai E2E");
    const verId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.document_versions (
           document_id, version, status, access_level,
           source_url, original_filename, media_type, byte_length, sha256, storage_key,
           created_by, created_at, index_model, index_dimensions, index_chunk_count,
           index_manifest_sha256, indexed_at, published_by, published_at
         ) VALUES (
           $1, 1, 'published', 'public',
           'https://example.invalid/pub.txt', 'pub.txt', 'text/plain', 25, $2, $3,
           $4, $5, 'text-embedding-3-small', 1024, 1, $2, $5, $4, $5
         ) RETURNING id`,
        [docId, docSha, randomUUID(), staff.id, now],
      )
    ).rows[0]!.id;

    const chunkId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256)
         VALUES ($1, 0, 'Quy chế công khai E2E', NULL, $2) RETURNING id`,
        [verId, docSha],
      )
    ).rows[0]!.id;

    // Seed a private conversation for Student A containing a secret marker + [fixture:xss] message.
    const convTitle = `Hội thoại riêng ${runTag}`;
    const convId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chat_conversations (owner_id, title, created_at, updated_at)
         VALUES ($1, $2, $3, $3) RETURNING id`,
        [stuA.id, convTitle, now],
      )
    ).rows[0]!.id;
    convIds.push(convId);

    const turnId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chat_turns (conversation_id, turn_number, status, started_at, finished_at)
         VALUES ($1, 1, 'completed', $2, $2) RETURNING id`,
        [convId, now],
      )
    ).rows[0]!.id;

    await admin.query(
      `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, created_at)
       VALUES ($1, $2, 'user', NULL, $3, $4)`,
      [turnId, convId, `SECRET_CHAT_A_${runTag} [fixture:xss]`, now],
    );
    const assistantMsgId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chat_messages (
           turn_id, conversation_id, role, status, content,
           model_id, config_key, input_tokens, output_tokens, latency_ms, created_at
         ) VALUES ($1, $2, 'assistant', 'answered', $3, 'gpt-6-luna', 'b0-test', 20, 10, 50, $4)
         RETURNING id`,
        [turnId, convId, `Trả lời công khai [fixture:xss] ${runTag}`, now],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO public.chat_citations (message_id, ordinal, chunk_id)
       VALUES ($1, 1, $2)`,
      [assistantMsgId, chunkId],
    );

    const openContext = async (token: string) => {
      const ctx = await browser.newContext();
      contexts.push(ctx);
      await ctx.addCookies([
        {
          name: "doan2_session",
          value: token,
          domain: "127.0.0.1",
          path: "/",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      return ctx;
    };

    const ctxA = await openContext(stuA.token);
    const pageA = await ctxA.newPage();

    let dialogFired = false;
    pageA.on("dialog", () => {
      dialogFired = true;
    });

    await pageA.goto("/tickets");
    await expect(
      pageA.getByRole("heading", { name: "Phiếu tư vấn học vụ" }),
    ).toBeVisible();

    // 1. Manual draft creation with long unbroken title + multiline body + source checkbox.
    const manualTitle = `TieuDeDai_${"A".repeat(70)}_${runTag}`;
    const manualBody = `Dòng 1: Em cần tư vấn về số buổi nghỉ.\nDòng 2: Mong thầy cô giải đáp ${runTag}.`;
    await pageA.locator("#ticket-create-title").fill(manualTitle);
    await pageA.locator("#ticket-create-body").fill(manualBody);
    await pageA
      .getByRole("checkbox", { name: new RegExp(longSourceTitle) })
      .first()
      .check();

    const saveManualBtn = pageA.getByRole("button", {
      name: "Lưu nháp thủ công",
    });
    await waitHydratedEnabledButton(saveManualBtn);
    await saveManualBtn.click();

    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(manualTitle);
    await expect(
      pageA.locator(".ticket-detail-heading, #ticket-detail-heading"),
    ).toBeVisible();

    // Edit manual draft v1 -> v2 and verify persistence after reload.
    const updatedTitle = `TieuDeDaSua_${"B".repeat(50)}_${runTag}`;
    await pageA.locator("#ticket-edit-title").fill(updatedTitle);
    const saveEditBtn = pageA.getByRole("button", {
      name: /Lưu chỉnh sửa \(v1\)/,
    });
    await waitHydratedEnabledButton(saveEditBtn);
    await saveEditBtn.click();
    await expect(
      pageA.getByText("Đã lưu chỉnh sửa (phiên bản v2)."),
    ).toBeVisible();

    await pageA.reload();
    const savedItemBtn = pageA.getByRole("button", {
      name: new RegExp(updatedTitle),
    });
    await expect(savedItemBtn).toBeVisible();
    await savedItemBtn.click();
    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(updatedTitle);

    // Grab the saved draft ID via /api/tickets for 409 & isolation checks later.
    const meRes = await ctxA.request.get("/api/me");
    const csrfA = ((await meRes.json()) as { data: { csrfToken: string } }).data
      .csrfToken;
    const listRes = await ctxA.request.get("/api/tickets");
    const listJson = (await listRes.json()) as {
      data: Array<{ id: string; title: string; revision: number }>;
    };
    const manualDraftId = listJson.data.find((d) =>
      d.title.includes(updatedTitle),
    )!.id;

    // 2. AI draft generation from selected chat message with [fixture:xss] -> stays draft + safe text rendering!
    const convBtn = pageA.getByRole("button", { name: convTitle });
    await waitHydratedEnabledButton(convBtn);
    await convBtn.click();
    await pageA
      .getByRole("checkbox", {
        name: new RegExp(`Trả lời công khai \\[fixture:xss\\] ${runTag}`),
      })
      .check();

    const aiDraftBtn = pageA.getByRole("button", {
      name: "Tạo nháp với gợi ý AI",
    });
    await waitHydratedEnabledButton(aiDraftBtn);
    await aiDraftBtn.click();

    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(
      /Bản nháp <script>alert\(1\)<\/script>/,
    );
    await expect(pageA.locator("#ticket-edit-body")).toHaveValue(
      /<img src=x onerror=alert\(1\)>/,
    );
    await expect(pageA.locator("main script")).toHaveCount(0);
    expect(dialogFired).toBe(false);

    // 3. AI error fallback preserves user input and allows immediate manual save!
    const fallbackTitle = `DuPhongThuCong_${runTag}`;
    const fallbackBody = `[fixture:error] Nội dung giữ nguyên khi AI lỗi ${runTag}`;
    await pageA.locator("#ticket-create-title").fill(fallbackTitle);
    await pageA.locator("#ticket-create-body").fill(fallbackBody);
    await aiDraftBtn.click();
    await expect(
      pageA.getByText(/Dịch vụ AI soạn nháp tạm thời không khả dụng/),
    ).toBeVisible();
    await expect(pageA.locator("#ticket-create-title")).toHaveValue(
      fallbackTitle,
    );
    await expect(pageA.locator("#ticket-create-body")).toHaveValue(
      fallbackBody,
    );
    await saveManualBtn.click();
    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(
      fallbackTitle,
    );

    // 4. Stale revision 409 conflict recovery preserves unsaved local edits!
    await pageA.getByRole("button", { name: new RegExp(updatedTitle) }).click();
    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(updatedTitle);

    // Mutate the ticket on server in the background (v2 -> v3).
    const bgPatch = await ctxA.request.patch(`/api/tickets/${manualDraftId}`, {
      headers: {
        origin: appOrigin,
        "x-csrf-token": csrfA,
        "content-type": "application/json",
      },
      data: {
        expectedRevision: 2,
        title: `${updatedTitle}_ServerV3`,
      },
    });
    expect(bgPatch.status()).toBe(200);

    const unsavedLocalBody = `Nội dung cục bộ chưa lưu không được mất ${runTag}`;
    await pageA.locator("#ticket-edit-body").fill(unsavedLocalBody);
    await pageA.getByRole("button", { name: /Lưu chỉnh sửa \(v2\)/ }).click();

    await expect(pageA.getByText(/xung đột phiên bản 409/i)).toBeVisible();
    await expect(pageA.locator("#ticket-edit-body")).toHaveValue(
      unsavedLocalBody,
    );

    await pageA
      .getByRole("button", {
        name: "Giữ nội dung đang sửa để áp dụng lên phiên bản mới",
      })
      .click();
    await expect(pageA.locator("#ticket-edit-title")).toBeFocused();
    await expect(pageA.locator("#ticket-edit-body")).toHaveValue(
      unsavedLocalBody,
    );
    await pageA.getByRole("button", { name: /Lưu chỉnh sửa \(v3\)/ }).click();
    await expect(
      pageA.getByText("Đã lưu chỉnh sửa (phiên bản v4)."),
    ).toBeVisible();

    // Test conflict discard path ("Tải bản mới từ máy chủ") + focus restoration.
    const bgPatchDiscard = await ctxA.request.patch(
      `/api/tickets/${manualDraftId}`,
      {
        headers: {
          origin: appOrigin,
          "x-csrf-token": csrfA,
          "content-type": "application/json",
        },
        data: {
          expectedRevision: 4,
          title: `${updatedTitle}_ServerV5`,
        },
      },
    );
    expect(bgPatchDiscard.status()).toBe(200);
    await pageA.locator("#ticket-edit-body").fill("Bị bỏ sau khi tải máy chủ");
    await pageA.getByRole("button", { name: /Lưu chỉnh sửa \(v4\)/ }).click();
    await expect(pageA.getByText(/xung đột phiên bản 409/i)).toBeVisible();
    await pageA
      .getByRole("button", {
        name: "Tải bản mới từ máy chủ (bỏ thay đổi cục bộ)",
      })
      .click();
    await expect(pageA.locator("#ticket-edit-title")).toBeFocused();
    await expect(pageA.locator("#ticket-edit-title")).toHaveValue(
      `${updatedTitle}_ServerV5`,
    );

    // 5. Initial detail-load failure displays visible alert independently of editor,
    //    and truncated POST 201 enters uncertain recovery state until list refresh succeeds.
    await pageA.route(
      `/api/tickets/${manualDraftId}`,
      (route) =>
        route.fulfill({
          status: 503,
          json: { error: { code: "DEPENDENCY_UNAVAILABLE" } },
        }),
      { times: 1 },
    );
    await pageA
      .getByRole("button", { name: new RegExp(`${updatedTitle}_ServerV5`) })
      .click();
    await expect(
      pageA.getByText("Chưa thể tải chi tiết phiếu. Vui lòng thử lại."),
    ).toBeVisible();

    await pageA.route(
      "**/api/tickets",
      (route) => {
        if (route.request().method() === "POST") {
          return route.fulfill({
            status: 201,
            contentType: "application/json",
            body: "{",
          });
        }
        return route.continue();
      },
      { times: 1 },
    );
    await pageA.locator("#ticket-create-title").fill(`Truncated_${runTag}`);
    await pageA.locator("#ticket-create-body").fill(`Body_${runTag}`);
    await saveManualBtn.click();
    await expect(
      pageA.getByText(/Chưa xác định được yêu cầu lưu phiếu/),
    ).toBeVisible();
    await expect(saveManualBtn).toBeDisabled();
    await pageA
      .getByRole("button", { name: "Tải lại danh sách phiếu" })
      .click();
    await expect(saveManualBtn).toBeEnabled();

    // A real commit followed by a JSON 503 still needs reconciliation.
    const uncertainTitle = `SavedBefore503_${runTag}`;
    await pageA.route(
      "**/api/tickets",
      async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const saved = await route.fetch();
        expect(saved.status()).toBe(201);
        await route.fulfill({
          status: 503,
          json: { error: { code: "DEPENDENCY_UNAVAILABLE" } },
        });
      },
      { times: 1 },
    );
    await pageA.locator("#ticket-create-title").fill(uncertainTitle);
    await pageA
      .locator("#ticket-create-body")
      .fill("Đã lưu trước khi mất phản hồi.");
    await saveManualBtn.click();
    await expect(
      pageA.getByText(/Chưa xác định được yêu cầu lưu phiếu/),
    ).toBeVisible();
    await expect(saveManualBtn).toBeDisabled();
    await pageA
      .getByRole("button", { name: "Tải lại danh sách phiếu" })
      .click();
    await expect(
      pageA.getByRole("button", { name: new RegExp(uncertainTitle) }),
    ).toHaveCount(1);
    await expect(saveManualBtn).toBeEnabled();

    // 6. Reflow & touch target geometry across all 4 widths (1440, 768, 375, 188).
    for (const width of [1440, 768, 375, 188]) {
      await pageA.setViewportSize({ width, height: 900 });
      const layoutMetrics = await pageA.evaluate(() => {
        const overflow = document.documentElement.scrollWidth > innerWidth;
        const buttons = [...document.querySelectorAll("main button")].map((b) =>
          b.getBoundingClientRect(),
        );
        const minHeightOk = buttons.every((r) => r.height >= 44);
        return { overflow, minHeightOk };
      });
      expect(layoutMetrics).toEqual({ overflow: false, minHeightOk: true });
    }

    // 7. Cross-student and staff isolation + populated staff queue detail.
    const ctxB = await openContext(stuB.token);
    const pageB = await ctxB.newPage();
    await pageB.goto("/tickets");
    await expect(pageB.getByText("Chưa có phiếu nào.")).toBeVisible();
    expect(
      (await ctxB.request.get(`/api/tickets/${manualDraftId}`)).status(),
    ).toBe(404);

    // Seed an answered ticket assigned to staff for populated staff UI verification.
    const staffTicketTitle = `PhieuDaPhanHoi_${runTag}`;
    const staffTicketBody = "Nội dung câu hỏi của học sinh B.";
    const staffTicketContent = `${staffTicketTitle}\n\n${staffTicketBody}`;
    const staffTicketSha = sha256Hex(
      JSON.stringify({
        v: 1,
        title: staffTicketTitle,
        body: staffTicketBody,
        sourceRefs: [],
      }),
    );
    await admin.query("BEGIN");
    const staffTicketId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.advisory_tickets (
           owner_id, title, body, revision, status, draft_mode, created_at, updated_at
         ) VALUES ($1, $2, $3, 1, 'draft', 'manual', $4, $4)
         RETURNING id`,
        [stuB.id, staffTicketTitle, staffTicketBody, now],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision, created_at
       ) VALUES ($1, $2, 'draft_created', NULL, 1, $3)`,
      [staffTicketId, stuB.id, now],
    );
    const seedConfId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.action_confirmations (
           actor_id, session_binding_hash, ticket_id, action, expected_revision,
           content, content_sha256, token_sha256, created_at, expires_at
         ) VALUES ($1, $2, $3, 'submit_ticket', 1, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          stuB.id,
          sha256Hex(stuB.token),
          staffTicketId,
          staffTicketContent,
          staffTicketSha,
          sha256Hex(`e2e-conf-${runTag}`),
          now,
          new Date(now.getTime() + 5 * 60_000),
        ],
      )
    ).rows[0]!.id;
    await admin.query("COMMIT");

    await admin.query("BEGIN");
    await admin.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE id = $2`,
      [now, seedConfId],
    );
    await admin.query(
      `UPDATE public.advisory_tickets
       SET status = 'submitted',
           assigned_staff_id = $1,
           submitted_content_sha256 = $2,
           submitted_at = $3,
           updated_at = $3,
           revision = 2
       WHERE id = $4`,
      [staff.id, staffTicketSha, now, staffTicketId],
    );
    await admin.query(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision,
         idempotency_key, request_sha256, created_at
       ) VALUES ($1, $2, 'submitted', $3, 2, 'e2e-sub', $4, $5)`,
      [staffTicketId, stuB.id, staffTicketContent, sha256Hex("sub"), now],
    );
    await admin.query("COMMIT");

    const replyContent = "Phản hồi chính thức từ cán bộ E2E.";
    const replySha = sha256Hex(
      JSON.stringify({
        v: 1,
        action: "publish_reply",
        body: replyContent,
        sourceRefs: [verId],
        dependencyRefs: [verId],
      }),
    );
    await admin.query("BEGIN");
    const pubConfId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.action_confirmations (
           actor_id, session_binding_hash, ticket_id, action, expected_revision,
           content, content_sha256, token_sha256, created_at, expires_at
         ) VALUES ($1, $2, $3, 'publish_reply', 2, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          staff.id,
          sha256Hex(staff.token),
          staffTicketId,
          replyContent,
          replySha,
          sha256Hex(`e2e-pub-conf-${runTag}`),
          now,
          new Date(now.getTime() + 5 * 60_000),
        ],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO public.action_confirmation_sources (confirmation_id, ordinal, document_version_id)
       VALUES ($1, 1, $2)`,
      [pubConfId, verId],
    );
    await admin.query(
      `INSERT INTO public.action_confirmation_dependencies (confirmation_id, document_version_id)
       VALUES ($1, $2)`,
      [pubConfId, verId],
    );
    await admin.query("COMMIT");

    await admin.query("BEGIN");
    await admin.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE id = $2`,
      [now, pubConfId],
    );
    await admin.query(
      `UPDATE public.advisory_tickets
       SET status = 'answered',
           answered_at = $1,
           updated_at = $1,
           revision = 3
       WHERE id = $2`,
      [now, staffTicketId],
    );
    const ansEvId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.ticket_events (
           ticket_id, actor_id, action, content, ticket_revision,
           idempotency_key, request_sha256, created_at
         ) VALUES ($1, $2, 'answered', $3, 3, 'e2e-ans', $4, $5)
         RETURNING id`,
        [staffTicketId, staff.id, replyContent, sha256Hex("ans"), now],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
       VALUES ($1, 1, $2)`,
      [ansEvId, verId],
    );
    await admin.query(
      `INSERT INTO public.ticket_event_dependencies (event_id, document_version_id)
       VALUES ($1, $2)`,
      [ansEvId, verId],
    );
    await admin.query("COMMIT");

    const ctxStaff = await openContext(staff.token);
    const pageStaff = await ctxStaff.newPage();
    const staffResponse = await pageStaff.goto("/tickets");
    const staffHtml = await staffResponse!.text();
    expect(staffHtml).not.toContain(`SECRET_CHAT_A_${runTag}`);
    expect(staffHtml).not.toContain(updatedTitle);
    await expect(
      pageStaff.getByRole("heading", { name: "Phiếu tư vấn được phân công" }),
    ).toBeVisible();
    await pageStaff
      .getByRole("button", { name: new RegExp(staffTicketTitle) })
      .click();
    await expect(
      pageStaff.getByText("Phản hồi chính thức từ cán bộ E2E."),
    ).toBeVisible();
    await expect(
      pageStaff.getByText(new RegExp(longSourceTitle)),
    ).toBeVisible();
    for (const width of [1440, 768, 375, 188]) {
      await pageStaff.setViewportSize({ width, height: 900 });
      expect(
        await pageStaff.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
    }
    expect(
      (await ctxStaff.request.get(`/api/tickets/${manualDraftId}`)).status(),
    ).toBe(404);
    const staffMe = await ctxStaff.request.get("/api/me");
    const csrfStaff = (
      (await staffMe.json()) as { data: { csrfToken: string } }
    ).data.csrfToken;
    expect(
      (
        await ctxStaff.request.post("/api/tickets", {
          headers: {
            origin: appOrigin,
            "x-csrf-token": csrfStaff,
            "content-type": "application/json",
          },
          data: { title: "Staff", body: "Denied", useAi: false },
        })
      ).status(),
    ).toBe(403);
    // Saving only text must retain the anonymous reference after source revocation.
    await admin.query(
      `UPDATE public.document_versions
       SET status = 'revoked', revoked_by = $2, revoked_at = $3
       WHERE id = $1`,
      [verId, staff.id, new Date()],
    );
    await pageA.reload();
    await pageA
      .getByRole("button", { name: new RegExp(`${updatedTitle}_ServerV5`) })
      .click();
    await expect(
      pageA.getByText("Nguồn không còn khả dụng", { exact: true }),
    ).toBeVisible();
    await pageA
      .locator("#ticket-edit-body")
      .fill("Nội dung sửa sau khi nguồn bị thu hồi.");
    await pageA.getByRole("button", { name: /Lưu chỉnh sửa \(v/ }).click();
    await expect(
      pageA.getByText(/Đã lưu chỉnh sửa \(phiên bản v/),
    ).toBeVisible();
    const afterTextSave = await ctxA.request.get(
      `/api/tickets/${manualDraftId}`,
    );
    const afterTextSaveJson = await afterTextSave.json();
    expect(afterTextSaveJson.data.sourceRefs).toEqual([
      {
        documentVersionId: null,
        documentTitle: "Nguồn không còn khả dụng",
        version: null,
        redacted: true,
      },
    ]);
    const retainedSources = await admin.query<{ document_version_id: string }>(
      `SELECT document_version_id FROM public.advisory_ticket_sources WHERE ticket_id = $1`,
      [manualDraftId],
    );
    expect(retainedSources.rows).toEqual([{ document_version_id: verId }]);

    // Explicit source edits still replace the selection; later text saves keep it.
    await admin.query(
      `UPDATE public.document_versions
       SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = $1`,
      [verId],
    );
    await pageA.reload();
    await pageA
      .getByRole("button", { name: new RegExp(`${updatedTitle}_ServerV5`) })
      .click();
    await pageA
      .locator("form")
      .getByRole("checkbox", { name: new RegExp(longSourceTitle) })
      .uncheck();
    await pageA.getByRole("button", { name: /Lưu chỉnh sửa \(v/ }).click();
    await expect(
      pageA.getByText(/Đã lưu chỉnh sửa \(phiên bản v/),
    ).toBeVisible();
    const afterSourceSave = await ctxA.request.get(
      `/api/tickets/${manualDraftId}`,
    );
    expect((await afterSourceSave.json()).data.sourceRefs).toEqual([]);
    await pageA
      .locator("#ticket-edit-body")
      .fill("Nội dung sau khi chủ động bỏ nguồn.");
    const nextPatch = pageA.waitForRequest(
      (request) =>
        request.method() === "PATCH" &&
        request.url().endsWith(`/api/tickets/${manualDraftId}`),
    );
    await pageA.getByRole("button", { name: /Lưu chỉnh sửa \(v/ }).click();
    expect((await nextPatch).postDataJSON()).not.toHaveProperty("sourceRefs");
    await expect(
      pageA.getByText(/Đã lưu chỉnh sửa \(phiên bản v/),
    ).toBeVisible();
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

      if (userIds.length > 0) {
        const ticketRows = (
          await admin.query<{ id: string }>(
            `SELECT id FROM public.advisory_tickets WHERE owner_id = ANY($1::uuid[])`,
            [userIds],
          )
        ).rows.map((r) => r.id);

        if (ticketRows.length > 0) {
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

        if (convIds.length > 0) {
          await admin.query(
            `DELETE FROM public.chat_citations
             WHERE message_id IN (SELECT id FROM public.chat_messages WHERE conversation_id = ANY($1::uuid[]))`,
            [convIds],
          );
          await admin.query(
            `DELETE FROM public.chat_messages WHERE conversation_id = ANY($1::uuid[])`,
            [convIds],
          );
          await admin.query(
            `DELETE FROM public.chat_turns WHERE conversation_id = ANY($1::uuid[])`,
            [convIds],
          );
          await admin.query(
            `DELETE FROM public.chat_conversations WHERE id = ANY($1::uuid[])`,
            [convIds],
          );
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

        await admin.query(
          `DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])`,
          [userIds],
        );
        await admin.query(
          `DELETE FROM public.users WHERE id = ANY($1::uuid[])`,
          [userIds],
        );
      }

      await admin.query("COMMIT");
    } catch (error) {
      cleanupError = error;
      await admin.query("ROLLBACK").catch(() => {});
    } finally {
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
