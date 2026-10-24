import { expect, test } from "@playwright/test";

test("Vietnamese academic shell is usable and honest", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "vi");
  await expect(
    page.getByRole("heading", { name: "Trợ lý học vụ", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Bản nghiên cứu", { exact: true })).toBeVisible();
  await expect(page.getByText(/học sinh và cán bộ/)).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveCount(0);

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
