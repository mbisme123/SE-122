import { expect, test } from "@playwright/test";

test("T02 keyboard users can skip navigation and open source details", async ({
  page,
}) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Đến nội dung chính" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#noi-dung$/);
  const main = page.getByRole("main");
  await expect(main).toBeInViewport();
  const details = page.locator("#THPT-NTMK-01 details");
  const summary = details.locator("summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(details).toHaveAttribute("open", "");
  await expect(
    details.getByRole("link", { name: "Tệp PDF · THPT-NTMK-01" }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(details).not.toHaveAttribute("open");
});

test("shell reflows at 375px and the equivalent width of 200% zoom", async ({
  page,
}) => {
  for (const width of [375, 188]) {
    await page.setViewportSize({ width, height: 812 });
    await page.goto("/");
    const overflow = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      viewport: innerWidth,
      offenders: [...document.querySelectorAll("*")]
        .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
        .slice(0, 10)
        .map((el) => `${el.tagName}.${el.className}`),
    }));
    expect(overflow.width, JSON.stringify(overflow)).toBeLessThanOrEqual(
      overflow.viewport,
    );
    await expect(
      page.getByRole("heading", { name: "Trợ lý học vụ", exact: true }),
    ).toBeVisible();
  }
});

test("Vietnamese academic shell is usable and honest", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "vi");
  await expect(
    page.getByRole("heading", { name: "Trợ lý học vụ", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/THPT Nguyễn Thị Minh Khai, TP\.HCM/),
  ).toBeVisible();
  await expect(page.getByText("Bản nghiên cứu", { exact: true })).toBeVisible();
  await expect(page.getByText(/học sinh và cán bộ/)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Hỏi đáp/ })).toHaveCount(0);
  await expect(
    page
      .getByRole("navigation")
      .getByRole("link", { name: "Sinh test case", exact: true }),
  ).toHaveAttribute("href", "/test-cases");

  await page.getByRole("link", { name: "Xem nguồn tài liệu" }).click();
  await expect(page).toHaveURL(/#nguon-tai-lieu$/);
  await expect(
    page.getByRole("heading", { name: "Nguồn tài liệu", exact: true }),
  ).toBeInViewport();

  const hasOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasOverflow).toBe(false);
  expect(pageErrors).toEqual([]);
});

test("source catalogue exposes provenance and research-only rules", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const catalogue = page.getByRole("region", {
    name: "Nguồn tài liệu",
    exact: true,
  });
  await expect(catalogue.getByRole("listitem")).toHaveCount(11);
  await expect(page.getByText(/Ngày tham chiếu: 2026-10-24/)).toBeVisible();
  await page.screenshot({
    path: `.superpowers/sdd/2026-10-24-nextjs-source-bootstrap/screenshots/task-2-${testInfo.project.name}-viewport.png`,
  });

  for (const id of [
    "THPT-NTMK-01",
    "THPT-NTMK-02",
    "HCM-TRANSFER-2025",
    "THPT-NTMK-03",
    "THPT-NTMK-06",
    "THPT-NTMK-15",
    "MOET-22-2021",
    "MOET-GUIDANCE-2025",
    "MOET-89-2026",
    "MOET-24-2024",
    "MOET-13-2026",
  ]) {
    const source = catalogue.locator(`[id="${id}"]`);
    await expect(source).toBeVisible();
    await expect(source.getByRole("link").first()).toHaveAttribute(
      "href",
      /^https:\/\//,
    );
    await expect(source.getByText(/Phạm vi:/)).toBeVisible();
    await expect(source.getByText(/Đối chiếu:/)).toBeVisible();
  }
  await expect(catalogue.locator('[id="MOET-89-2026"]')).toContainText(
    "chưa có hiệu lực tại ngày tham chiếu 24/10/2026",
  );
  await expect(catalogue.locator('[id="THPT-NTMK-01"]')).toContainText(
    "Chưa xác nhận",
  );
  await expect(catalogue.locator('[id="THPT-NTMK-15"]')).toContainText(
    "nguồn lịch sử",
  );
  await expect(catalogue.locator('[id="MOET-22-2021"]')).toContainText(
    "Đã đối chiếu hồ sơ/PDF ký chính thức",
  );
  await expect(
    catalogue.getByRole("link", {
      name: "Thông tư 22/2021/TT-BGDĐT về đánh giá học sinh THCS, THPT",
    }),
  ).toHaveAttribute(
    "href",
    "https://vanban.chinhphu.vn/?docid=203926&pageid=27160",
  );
  const internalRules = catalogue.locator('[id="THPT-NTMK-01"]');
  await internalRules.getByText("Xuất xứ và giới hạn", { exact: true }).click();
  await expect(
    internalRules.getByText(/ngày đăng không thay ngày ký/),
  ).toBeVisible();
  await expect(
    internalRules.getByRole("link", { name: "Tệp PDF · THPT-NTMK-01" }),
  ).toHaveAttribute(
    "href",
    "https://filethpt.hcm.shieldix.app/data/doc/2025/thptnguyenthiminhkhai/2025_10/22/192qd-ban-hanh-quy-che-ktra-danh-gia2025-2026ct_2210202515.pdf",
  );

  const rules = page.getByRole("region", { name: "Ba kiểm tra đang đề xuất" });
  await expect(rules.getByRole("listitem")).toHaveCount(3);
  await expect(rules.getByText(/Chỉ tham khảo · Chưa kích hoạt/)).toHaveCount(
    3,
  );
  await expect(rules.getByText(/không quá 45 buổi/i)).toBeVisible();
  await expect(rules.getByRole("link", { name: "MOET-22-2021" })).toHaveCount(
    3,
  );
  await expect(
    rules.getByText(/Mức kết quả học tập cả năm từ Đạt trở lên/),
  ).toBeVisible();
  await expect(
    rules.getByText(/Mức kết quả rèn luyện cả năm từ Đạt trở lên/),
  ).toBeVisible();
  await rules.getByRole("link", { name: "MOET-22-2021" }).first().click();
  await expect(page).toHaveURL(/#MOET-22-2021$/);
  await expect(catalogue.locator('[id="MOET-22-2021"]')).toBeInViewport();
  await expect(
    page.getByText(/không phải kênh tư vấn chính thức/),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
  await page.screenshot({
    path: `.superpowers/sdd/2026-10-24-nextjs-source-bootstrap/screenshots/task-2-${testInfo.project.name}.png`,
    fullPage: true,
  });
});
