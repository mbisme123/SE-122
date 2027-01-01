import { expect, test, type BrowserContext } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { makeProjectZip } from "../fixtures/testgen/project-zip.ts";

test("upload, choose, review and generate test cases", async ({
  page,
  context,
  baseURL,
}) => {
  if (!baseURL) throw new Error("E2E base URL is required");
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  const issuer = `https://testgen-e2e.invalid/${randomUUID()}`;
  const signIn = async (role: string, target: BrowserContext) => {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const user = await admin.query<{ id: string }>(
      "INSERT INTO public.users (issuer,subject,display_name,role,created_at) VALUES ($1,$2,'Tài khoản kiểm tra',$2,$3) RETURNING id",
      [issuer, role, now],
    );
    await admin.query(
      "INSERT INTO public.auth_sessions (token_hash,status,user_id,oidc_request,created_at,last_seen_at,expires_at,handshake_hash,auth_claimed) VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)",
      [
        createHash("sha256").update(token).digest("hex"),
        user.rows[0]!.id,
        now,
        new Date(now.getTime() + 3600000),
      ],
    );
    await target.addCookies([
      {
        name: "doan2_session",
        value: token,
        url: baseURL,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
  };
  const noOverflow = async () => {
    const size = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      view: innerWidth,
    }));
    expect(size.content).toBeLessThanOrEqual(size.view);
  };
  try {
    await signIn("student", context);
    await page.goto("/test-cases");
    await expect(
      page.getByRole("heading", { name: "Không có quyền truy cập" }),
    ).toBeVisible();

    await context.clearCookies();
    await signIn("teacher", context);
    await page.goto("/test-cases");
    await page
      .locator('input[name="source"]')
      .setInputFiles("tests/fixtures/testgen/srs-thu-vien.md");
    await page
      .locator('input[name="rules"]')
      .setInputFiles("tests/fixtures/testgen/rules-thu-vien.md");
    await page.getByRole("button", { name: "Tải lên" }).dblclick();
    await expect(
      page.getByRole("heading", { name: "Rules đã hiểu" }),
    ).toBeVisible();
    await page.setViewportSize({ width: 375, height: 800 });
    await noOverflow();
    await page
      .getByRole("button", { name: "Chọn tất cả", exact: true })
      .click();
    // The number of calls comes from the server's own planner.
    await expect(page.getByText(/Cần \d+ lượt AI để tách/)).toBeVisible();
    await page.getByRole("button", { name: "Bắt đầu tách yêu cầu" }).click();
    await expect(
      page.getByRole("heading", { name: "Duyệt yêu cầu" }),
    ).toBeVisible();
    await noOverflow();

    // Reopening the page keeps the stored run.
    await page.reload();
    const statement = page.locator(".testgen-requirements textarea").first();
    await statement.fill("Câu đã sửa <img src=x>");
    await page.getByRole("button", { name: "Lưu phần duyệt" }).click();
    await expect(
      page.getByRole("button", { name: "Lưu phần duyệt" }),
    ).toBeDisabled();
    await page.getByRole("button", { name: "Sinh test case" }).last().click();
    await expect(
      page.getByRole("heading", { name: "Phần chưa phủ" }),
    ).toBeVisible();
    await expect(
      page.getByRole("cell", { name: /<b>Câu đã sửa <img src=x><\/b>/ }),
    ).toBeVisible();
    await noOverflow();

    // A person corrects one case; the page marks it and works out its warnings.
    const rows = page.locator(".testgen-table tbody tr");
    const total = await rows.count();
    const code = (await rows.first().locator("th").innerText()).split("\n")[0]!;
    await page.getByRole("button", { name: `Sửa ${code}` }).click();
    const editor = page.getByRole("dialog", { name: `Sửa ${code}` });
    const save = editor.getByRole("button", { name: "Lưu" });
    await expect(save).toBeDisabled();
    await noOverflow();
    // Centred, not stuck to a corner.
    expect((await editor.boundingBox())!.x).toBeGreaterThan(0);
    // A refused value is explained inside the editor, which keeps the text.
    await editor.getByLabel("Các bước").fill("");
    await save.click();
    await expect(editor.getByRole("alert")).toHaveText("Cần từ 1 đến 30 bước.");
    await editor.getByLabel("Các bước").fill("Bước một\nBước hai");
    await editor.getByLabel("Kết quả mong đợi").fill("Tổng 12,5 được ghi");
    await save.click();
    await expect(editor).toBeHidden();
    await expect(rows.first()).toContainText("Người dùng đã sửa");
    await expect(rows.first()).toContainText("Cần kiểm tra lại số:");
    await expect(rows.first()).toContainText("Bước hai");

    const filter = page.getByRole("checkbox", {
      name: /Chỉ hiện ca có cảnh báo \(\d+\)/,
    });
    await filter.check();
    await expect(rows.filter({ hasText: code })).toHaveCount(1);
    const warned = await rows.count();
    expect(warned).toBeLessThan(total);
    await filter.uncheck();
    await expect(rows).toHaveCount(total);

    // Deleting asks first; the requirement it leaves empty says why.
    page.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: `Xóa ${code}` }).click();
    await expect(rows).toHaveCount(total);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: `Xóa ${code}` }).click();
    await expect(rows).toHaveCount(total - 1);
    await expect(page.getByText("— người dùng đã xóa")).toBeVisible();

    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Tải Excel" }).click();
    expect((await download).suggestedFilename()).toBe(
      "test-case-srs-thu-vien.xlsx",
    );

    await page.goto("/test-cases");
    await expect(
      page.getByRole("link", { name: "srs-thu-vien.md" }),
    ).toHaveCount(1);
    // One source code file is accepted and carries its warning.
    await page
      .locator('input[name="source"]')
      .setInputFiles("tests/fixtures/testgen/muon-sach.ts");
    await page
      .locator('input[name="rules"]')
      .setInputFiles("tests/fixtures/testgen/rules-tu-do.txt");
    await page.getByRole("button", { name: "Tải lên" }).click();
    await expect(page.getByText(/muon-sach\.ts:1-\d+.*ký tự/)).toBeVisible();
    // The warning says where something was hidden.
    await expect(
      page.getByText(/khóa bí mật, ở: muon-sach\.ts:/),
    ).toBeVisible();
    await expect(page.getByText(/kể cả khi mã sai/)).toHaveCount(1);
    // What will be sent can be read first, with the secret already hidden.
    await page.getByText("Xem nội dung sẽ gửi").first().click();
    await expect(page.locator(".testgen-preview").first()).toContainText(
      'API_TOKEN = "[ĐÃ CHE]"',
    );
    await expect(page.getByText("tok_fixture")).toHaveCount(0);
    await noOverflow();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Xóa lượt" }).click();
    await expect(page).toHaveURL(/\/test-cases$/);

    // A zipped project is chosen by folder and says what it left out.
    await page.locator('input[name="source"]').setInputFiles({
      name: "du-an.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(makeProjectZip()),
    });
    await page
      .locator('input[name="rules"]')
      .setInputFiles("tests/fixtures/testgen/rules-tu-do.txt");
    await page.getByRole("button", { name: "Tải lên" }).click();
    const whole = page.getByRole("checkbox", {
      name: "Chọn thư mục thu-vien",
      exact: true,
    });
    await expect(whole).toBeChecked();
    await whole.uncheck();
    await expect(page.getByText(/Sẽ gửi 2\/3 đoạn/)).toBeVisible();
    await page
      .getByText("Xem các đoạn của thu-vien/src", { exact: true })
      .click();
    await expect(
      page.getByText("thu-vien/src/fees.py:1-5").first(),
    ).toBeVisible();
    await page.getByText(/Bỏ qua \d+ mục khi đọc file/).click();
    await expect(page.getByText("thu-vien/node_modules/")).toBeVisible();
    await noOverflow();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Xóa lượt" }).click();
    await expect(page).toHaveURL(/\/test-cases$/);

    // A PDF is read by the running application, source and rules alike.
    await page
      .locator('input[name="source"]')
      .setInputFiles("docs/reports/SRS-DoAn2.pdf");
    await page
      .locator('input[name="rules"]')
      .setInputFiles("tests/fixtures/testgen/rules-mau.pdf");
    await page.getByRole("button", { name: "Tải lên" }).click();
    await expect(
      page.getByRole("heading", { name: "Rules đã hiểu" }),
    ).toBeVisible();
    await expect(
      page
        .locator(".testgen-segments")
        .getByText(/UC.01 Đăng nhập \(FR.01\)/)
        .first(),
    ).toBeVisible();
    // The table of contents that was dropped is listed.
    await page.getByText(/Bỏ qua \d+ mục khi đọc file/).click();
    await expect(
      page.getByText(/trang \d+: .*UC.01 Đăng nhập/).first(),
    ).toBeVisible();
    await noOverflow();
    // Nothing is sent before the reader says the extract was looked at.
    await expect(
      page.getByText(/PDF có thể chứa chữ không nhìn thấy/),
    ).toBeVisible();
    const start = page.getByRole("button", { name: "Bắt đầu tách yêu cầu" });
    await expect(start).toBeDisabled();
    await page.getByRole("checkbox", { name: /Tôi đã xem bản trích/ }).check();
    await expect(start).toBeEnabled();
    await noOverflow();
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Xóa lượt" }).click();
    await expect(page).toHaveURL(/\/test-cases$/);

    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Xóa", exact: true }).click();
    await expect(page.getByText("Chưa có lượt nào.")).toBeVisible();
  } finally {
    const users = "(SELECT id FROM public.users WHERE issuer=$1)";
    await admin.query(
      `DELETE FROM public.testgen_runs WHERE owner_id IN ${users}`,
      [issuer],
    );
    await admin.query(
      `DELETE FROM public.auth_sessions WHERE user_id IN ${users}`,
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await admin.end();
  }
});
