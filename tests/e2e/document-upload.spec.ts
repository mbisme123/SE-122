import { expect, test } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "pg";

process.loadEnvFile(".env");
test.use({ trace: "off" });

test("staff imports TXT/PDF drafts while students remain denied", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const admin = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  const issuer = `https://document-e2e.invalid/${randomUUID()}`;
  const now = new Date();
  const createdAt = new Date(now.getTime() - 60_000);
  const expiresAt = new Date(now.getTime() + 60 * 60_000);
  const tokens = {
    student: randomBytes(32).toString("base64url"),
    staff: randomBytes(32).toString("base64url"),
  };
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  const contexts = [];
  const storageRoot = resolve(
    process.env.DOCUMENT_STORAGE_ROOT ?? ".data/documents-e2e",
  );
  try {
    const users = await admin.query<{ id: string; role: "student" | "staff" }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES ($1, 'student', 'E2E student', 'student', $2),
              ($1, 'staff', 'E2E staff', 'staff', $2)
       RETURNING id, role`,
      [issuer, createdAt],
    );
    for (const user of users.rows)
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at,
          handshake_hash, auth_claimed)
         VALUES ($1, 'authenticated', $2, NULL, $3, $4, $5, NULL, false)`,
        [digest(tokens[user.role]), user.id, createdAt, now, expiresAt],
      );

    const student = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(student);
    await student.addCookies([
      {
        name: "doan2_session",
        value: tokens.student,
        url: "http://127.0.0.1:3000",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const studentPage = await student.newPage();
    await studentPage.goto("/documents");
    await expect(
      studentPage.getByText("Chỉ cán bộ được quản lý tài liệu."),
    ).toBeVisible();

    const staff = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(staff);
    await staff.addCookies([
      {
        name: "doan2_session",
        value: tokens.staff,
        url: "http://127.0.0.1:3000",
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await staff.newPage();
    await page.goto("/documents");
    await expect(
      page.getByRole("heading", { name: "Nhập tài liệu" }),
    ).toBeVisible();
    await expect(
      page.getByText(/lập chỉ mục gửi nội dung.*nhà cung cấp AI bên ngoài/i),
    ).toBeVisible();
    for (const label of [
      "Tiêu đề",
      "URL nguồn",
      "Quyền xem sau khi phát hành",
      "Hiệu lực từ (không bắt buộc)",
      "Hiệu lực đến (không bắt buộc)",
      "Tệp PDF hoặc TXT",
    ])
      await expect(page.getByLabel(label)).toBeVisible();
    await page.getByLabel("Tiêu đề").focus();
    const submit = page.getByRole("button", { name: "Tạo bản nháp" });
    for (
      let i = 0;
      i < 50 && !(await submit.evaluate((el) => el === document.activeElement));
      i++
    )
      await page.keyboard.press("Tab");
    await expect(submit).toBeFocused();
    expect(
      await submit.evaluate((el) => {
        const style = getComputedStyle(el);
        return style.outlineStyle !== "none" || style.boxShadow !== "none";
      }),
    ).toBe(true);

    const txtTitle = `Hướng dẫn thử nghiệm TXT · ${testInfo.project.name}`;
    const pdfTitle = `Hướng dẫn thử nghiệm PDF · ${testInfo.project.name}`;
    for (const source of [
      {
        title: txtTitle,
        url: "https://example.edu.vn/huong-dan-txt",
        name: "huong-dan.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("Nội dung UTF-8 thử nghiệm"),
      },
      {
        title: pdfTitle,
        url: "https://example.edu.vn/huong-dan-pdf",
        name: "huong-dan.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.4\n%%EOF"),
      },
    ]) {
      await page.getByLabel("Tiêu đề").fill(source.title);
      await page.getByLabel("URL nguồn").fill(source.url);
      await page.getByLabel("Tệp PDF hoặc TXT").setInputFiles(source);
      await page.getByRole("button", { name: "Tạo bản nháp" }).click();
      await expect(page.getByRole("status")).toContainText("Đã tạo bản nháp");
      await expect(page.getByText(source.title, { exact: true })).toBeVisible();
    }

    await page.reload();
    await expect(page.getByText(txtTitle, { exact: true })).toBeVisible();
    await expect(page.getByText(pdfTitle, { exact: true })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      ),
    ).toBe(false);
  } finally {
    for (const context of contexts) await context.close();
    const objects = await admin.query<{ storage_key: string }>(
      `SELECT v.storage_key::text
       FROM public.document_versions v
       JOIN public.users u ON u.id = v.created_by
       WHERE u.issuer = $1`,
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.chunks WHERE document_version_id IN (SELECT v.id FROM public.document_versions v JOIN public.users u ON u.id = v.created_by WHERE u.issuer = $1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
    await admin.end();
    for (const object of objects.rows)
      await rm(join(storageRoot, `${object.storage_key}.bin`), { force: true });
  }
});
