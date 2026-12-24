import { expect, test } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { rm } from "node:fs/promises";
import { join } from "node:path";

test("private chat creates a conversation and handles missing evidence", async ({
  browser,
  request,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error("E2E base URL is required");
  test.setTimeout(120_000);
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  const issuer = `https://chat-e2e.invalid/${randomUUID()}`;
  const now = new Date();
  const tokens = [
    randomBytes(32).toString("base64url"),
    randomBytes(32).toString("base64url"),
  ];
  const users = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.users (issuer,subject,display_name,created_at) VALUES ($1,'a','A',$2),($1,'b','B',$2) RETURNING id",
      [issuer, now],
    )
  ).rows;
  const contexts = [];
  try {
    await admin.query("UPDATE public.users SET role='staff' WHERE id=$1", [
      users[0].id,
    ]);
    for (let i = 0; i < 2; i++) {
      await admin.query(
        "INSERT INTO public.auth_sessions (token_hash,status,user_id,oidc_request,created_at,last_seen_at,expires_at,handshake_hash,auth_claimed) VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)",
        [
          createHash("sha256").update(tokens[i]).digest("hex"),
          users[i].id,
          now,
          new Date(now.getTime() + 3600000),
        ],
      );
      const context = await browser.newContext({
        baseURL,
        viewport: testInfo.project.use.viewport,
      });
      contexts.push(context);
      await context.addCookies([
        {
          name: "doan2_session",
          value: tokens[i],
          url: baseURL,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
    }
    const page = await contexts[0].newPage();
    await page.goto("/chat");
    await expect(
      page.getByRole("heading", { name: "Hỏi đáp học vụ" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Hội thoại mới" }).click();
    await page.getByLabel("Câu hỏi").fill("Nội dung giả lập không có nguồn");
    const firstAnswerResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/api\/conversations\/[^/]+\/messages$/.test(
          new URL(response.url()).pathname,
        ),
    );
    await page.getByRole("button", { name: "Gửi câu hỏi" }).click();
    expect((await firstAnswerResponse).status()).toBe(201);
    await expect(
      page.getByText("Không tìm thấy đủ căn cứ để trả lời."),
    ).toBeVisible();
    const conversation = (
      await admin.query<{ id: string }>(
        "SELECT id FROM public.chat_conversations WHERE owner_id=$1",
        [users[0].id],
      )
    ).rows[0].id;
    expect(
      (
        await contexts[1].request.get(`/api/conversations/${conversation}`)
      ).status(),
    ).toBe(404);
    const title = `Nguồn chat ${randomUUID()}`;
    await page.goto("/documents");
    await page.getByLabel("Tiêu đề").fill(title);
    await page.getByLabel("URL nguồn").fill("https://example.edu.vn/test");
    await page.getByLabel("Quyền xem sau khi phát hành").selectOption("public");
    await page.getByLabel("Tệp PDF hoặc TXT").setInputFiles({
      name: "test.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Quy định học vụ giả lập."),
    });
    await page.getByRole("button", { name: "Tạo bản nháp" }).click();
    const card = page.getByRole("region", { name: `${title} phiên bản 1` });
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Lập chỉ mục" }).click();
    await expect(card).toContainText("Đã lập chỉ mục");
    await card.getByRole("button", { name: "Phát hành" }).click();
    await expect(card).toContainText("Đã phát hành");
    await page.goto("/chat");
    const beforeGeneration = (
      await (await request.get("http://127.0.0.1:11435/health")).json()
    ).generationRequestCount;
    await page.getByLabel("Câu hỏi").fill("Quy định học vụ là gì?");
    await page.getByRole("button", { name: "Gửi câu hỏi" }).click();
    await expect(
      page.getByText("Thông tin được trích từ tài liệu thử nghiệm."),
    ).toBeVisible({ timeout: 20000 });
    const link = page.getByRole("link", { name: title });
    await expect(link).toBeVisible();
    expect(
      (
        await contexts[0].request.get((await link.getAttribute("href"))!)
      ).status(),
    ).toBe(200);
    expect(
      (await (await request.get("http://127.0.0.1:11435/health")).json())
        .generationRequestCount,
    ).toBeGreaterThan(beforeGeneration);
    await page.getByLabel("Câu hỏi").fill("[fixture:xss] tiếp theo");
    await page.getByRole("button", { name: "Gửi câu hỏi" }).click();
    await expect(
      page.getByText("<img src=x onerror=alert(1)>", { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".chat-message img")).toHaveCount(0);
    // M1 provider outage and safety block: safe text is persisted, with no automatic retry.
    for (const [marker, status, message] of [
      ["[fixture:error]", "error", "Không thể tạo câu trả lời lúc này."],
      ["[fixture:blocked]", "blocked", "Yêu cầu đã bị bộ lọc an toàn từ chối."],
    ] as const) {
      const generationsBefore = (
        await (await request.get("http://127.0.0.1:11435/health")).json()
      ).generationRequestCount;
      await page.getByLabel("Câu hỏi").fill(marker);
      await page.getByRole("button", { name: "Gửi câu hỏi" }).click();
      await expect(page.getByText(message, { exact: true })).toBeVisible();
      const stored = await admin.query(
        "SELECT status FROM public.chat_messages WHERE conversation_id=$1 AND role='assistant' ORDER BY created_at DESC LIMIT 1",
        [conversation],
      );
      expect(stored.rows[0].status).toBe(status);
      expect(
        (await (await request.get("http://127.0.0.1:11435/health")).json())
          .generationRequestCount,
      ).toBe(generationsBefore + 1);
    }
    await page.goto("/documents");
    const published = page.getByRole("region", {
      name: `${title} phiên bản 1`,
    });
    await published.getByRole("button", { name: "Thu hồi" }).click();
    await expect(published).toContainText("Đã thu hồi");
    await page.goto("/chat");
    await expect(
      page.getByText("Câu trả lời đã được ẩn vì nguồn không còn khả dụng."),
    ).toHaveCount(2);
    await page.reload();
    await page
      .getByRole("button", { name: "Hội thoại mới", exact: true })
      .first()
      .waitFor();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      ),
    ).toBe(false);
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
    const objects = await admin.query<{ storage_key: string }>(
      "SELECT storage_key::text FROM public.document_versions WHERE created_by=ANY($1::uuid[])",
      [users.map((u) => u.id)],
    );
    await admin.query(
      "DELETE FROM public.chat_citations WHERE message_id IN (SELECT m.id FROM public.chat_messages m JOIN public.chat_conversations c ON c.id=m.conversation_id WHERE c.owner_id=ANY($1::uuid[]))",
      [users.map((u) => u.id)],
    );
    await admin.query(
      "DELETE FROM public.chat_messages WHERE conversation_id IN (SELECT id FROM public.chat_conversations WHERE owner_id=ANY($1::uuid[]))",
      [users.map((u) => u.id)],
    );
    await admin.query(
      "DELETE FROM public.chat_turns WHERE conversation_id IN (SELECT id FROM public.chat_conversations WHERE owner_id=ANY($1::uuid[]))",
      [users.map((u) => u.id)],
    );
    await admin.query(
      "DELETE FROM public.chat_conversations WHERE owner_id=ANY($1::uuid[])",
      [users.map((u) => u.id)],
    );
    await admin.query(
      "DELETE FROM public.auth_sessions WHERE user_id=ANY($1::uuid[])",
      [users.map((u) => u.id)],
    );
    await admin.query(
      "DELETE FROM public.document_versions WHERE created_by=ANY($1::uuid[])",
      [users.map((u) => u.id)],
    );
    await admin.query(
      "DELETE FROM public.documents WHERE created_by=ANY($1::uuid[])",
      [users.map((u) => u.id)],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await admin.end();
    for (const object of objects.rows) {
      if (!/^[0-9a-f-]{36}$/i.test(object.storage_key))
        throw new Error("Invalid owned storage key");
      await rm(
        join(process.env.DOCUMENT_STORAGE_ROOT!, `${object.storage_key}.bin`),
        { force: true },
      );
    }
  }
});
