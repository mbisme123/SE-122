import { expect, test } from "@playwright/test";

test("account actions stay separated and navigation reflows for both roles", async ({
  page,
}) => {
  for (const role of ["student", "staff"]) {
    await page.route("**/api/me", (route) =>
      route.fulfill({
        json: {
          data: {
            id: "layout-check",
            displayName: "Tài khoản kiểm tra",
            role,
            csrfToken: "fixture",
          },
        },
      }),
    );
    for (const width of [1440, 768, 375, 188]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/account");
      await expect(
        page.getByRole("button", { name: "Đăng xuất", exact: true }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Hỏi đáp học vụ", exact: true }),
      ).toBeVisible();
      const geometry = await page.locator(".action-group").evaluate((group) => {
        const rects = [...group.children].map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            x: rect.x,
            y: rect.y,
            right: rect.right,
            bottom: rect.bottom,
            height: rect.height,
          };
        });
        const navItems = [
          ...document.querySelectorAll(".site-navigation a"),
        ].map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            x: rect.x,
            y: rect.y,
            right: rect.right,
            bottom: rect.bottom,
            height: rect.height,
          };
        });
        const navSeparated = navItems.every((rect, index) =>
          navItems
            .slice(index + 1)
            .every(
              (next) =>
                next.x >= rect.right + 8 ||
                next.y >= rect.bottom + 8 ||
                rect.x >= next.right + 8 ||
                rect.y >= next.bottom + 8,
            ),
        );
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          targets: rects.every((rect) => rect.height >= 44),
          separated: rects.every((rect, index) =>
            rects
              .slice(index + 1)
              .every(
                (next) =>
                  next.x >= rect.right + 8 ||
                  next.y >= rect.bottom + 8 ||
                  rect.x >= next.right + 8 ||
                  rect.y >= next.bottom + 8,
              ),
          ),
          navTargets:
            navItems.length >= 4 && navItems.every((r) => r.height >= 44),
          navSeparated,
        };
      });
      expect(geometry).toEqual({
        overflow: false,
        targets: true,
        separated: true,
        navTargets: true,
        navSeparated: true,
      });
      await expect(
        page.getByRole("navigation", { name: "Điều hướng", exact: true }),
      ).toBeVisible();
    }
    await page.unroute("**/api/me");
  }
});
