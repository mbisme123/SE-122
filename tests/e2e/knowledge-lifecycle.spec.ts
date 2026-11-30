import { expect as baseExpect, test } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Client } from "pg";

test.use({ trace: "off" });
const expect = baseExpect.configure({ timeout: 20_000 });

test("staff manages versions and published source follows access and revocation", async ({
  browser,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  const issuer = `https://knowledge-e2e.invalid/${randomUUID()}`;
  const now = new Date();
  const tokens = {
    student: randomBytes(32).toString("base64url"),
    staff: randomBytes(32).toString("base64url"),
  };
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  const contexts = [];
  const root = resolve(process.env.DOCUMENT_STORAGE_ROOT!);
  try {
    const users = await admin.query<{ id: string; role: "staff" | "student" }>(
      "INSERT INTO public.users (issuer,subject,display_name,role,created_at) VALUES ($1,'staff','Staff','staff',$2),($1,'student','Student','student',$2) RETURNING id,role",
      [issuer, now],
    );
    for (const user of users.rows)
      await admin.query(
        "INSERT INTO public.auth_sessions (token_hash,status,user_id,oidc_request,created_at,last_seen_at,expires_at,handshake_hash,auth_claimed) VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)",
        [
          digest(tokens[user.role]),
          user.id,
          now,
          new Date(now.getTime() + 3600000),
        ],
      );
    const staff = await browser.newContext({
      viewport: testInfo.project.use.viewport,
      baseURL: "http://127.0.0.1:3000",
    });
    const student = await browser.newContext({
      viewport: testInfo.project.use.viewport,
      baseURL: "http://127.0.0.1:3000",
    });
    contexts.push(staff, student);
    for (const [context, token] of [
      [staff, tokens.staff],
      [student, tokens.student],
    ] as const)
      await context.addCookies([
        {
          name: "doan2_session",
          value: token,
          url: "http://127.0.0.1:3000",
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
    const page = await staff.newPage();
    await page.goto("/documents");
    const beforeUpload = (
      await (await request.get("http://127.0.0.1:11435/health")).json()
    ).requestCount;
    const title = `Quy chế E2E ${randomUUID()}`;
    await page.getByLabel("Tiêu đề").fill(title);
    await page.getByLabel("URL nguồn").fill("https://example.edu.vn/guide");
    await page.getByLabel("Quyền xem sau khi phát hành").selectOption("public");
    await page.getByLabel("Tệp PDF hoặc TXT").setInputFiles({
      name: "source.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Nội dung nguồn kiểm thử"),
    });
    await page.getByRole("button", { name: "Tạo bản nháp" }).click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    const documentGroup = page.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: title, exact: true }),
    });
    await documentGroup.getByRole("button", { name: "Thêm phiên bản" }).click();
    await page.getByLabel("URL nguồn").fill("https://example.edu.vn/guide-v2");
    await page.getByLabel("Quyền xem sau khi phát hành").selectOption("public");
    await page.getByLabel("Tệp PDF hoặc TXT").setInputFiles({
      name: "v2.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Nội dung phiên bản hai"),
    });
    await page
      .getByRole("button", { name: "Tạo phiên bản", exact: true })
      .click();
    const versionCard = page.getByRole("region", {
      name: `${title} phiên bản 2`,
    });
    await expect(versionCard).toBeVisible();
    const version = (
      await admin.query<{ versionId: string }>(
        `SELECT v.id AS "versionId" FROM public.document_versions v JOIN public.documents d ON d.id=v.document_id WHERE d.title=$1 AND v.version=2`,
        [title],
      )
    ).rows[0];
    expect(version).toBeDefined();
    const before = (
      await (await request.get("http://127.0.0.1:11435/health")).json()
    ).requestCount;
    expect(before).toBe(beforeUpload);
    await versionCard.getByRole("button", { name: "Lập chỉ mục" }).click();
    await expect(versionCard).toContainText("Đã lập chỉ mục");
    expect(
      (await (await request.get("http://127.0.0.1:11435/health")).json())
        .requestCount,
    ).toBeGreaterThan(before);
    await versionCard.getByRole("button", { name: "Phát hành" }).click();
    await expect(versionCard).toContainText("Đã phát hành");
    expect(
      (await student.request.get(`/api/sources/${version.versionId}`)).status(),
    ).toBe(200);
    expect(
      await (
        await staff.request.get(`/api/sources/${version.versionId}`)
      ).text(),
    ).toBe("Nội dung phiên bản hai");
    await page.reload();
    await expect(
      versionCard.getByRole("link", { name: "Xem nguồn" }),
    ).toBeVisible();
    await versionCard.getByRole("button", { name: "Thu hồi" }).click();
    await expect(versionCard).toContainText("Đã thu hồi");
    expect(
      (await student.request.get(`/api/sources/${version.versionId}`)).status(),
    ).toBe(404);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      ),
    ).toBe(false);
  } finally {
    for (const context of contexts) await context.close();
    const objects = await admin.query<{ storage_key: string }>(
      "SELECT storage_key::text FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1))",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await admin.end();
    for (const object of objects.rows) {
      assertUuid(object.storage_key);
      await rm(join(root, `${object.storage_key}.bin`), { force: true });
    }
  }
});

function assertUuid(value: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new Error("Invalid owned storage key");
}
