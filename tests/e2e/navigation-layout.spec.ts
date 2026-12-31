import { expect, test } from "@playwright/test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";

test("account actions stay separated and navigation reflows for both roles", async ({
  page,
  baseURL,
}) => {
  if (!baseURL) throw new Error("E2E base URL is required");
  const admin = new Client({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  const issuer = `https://layout-e2e.invalid/${randomUUID()}`;
  try {
    for (const role of ["student", "staff"]) {
      // /account renders from the server session, so each role needs a real one.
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
          user.rows[0].id,
          now,
          new Date(now.getTime() + 3600000),
        ],
      );
      await page.context().addCookies([
        {
          name: "doan2_session",
          value: token,
          url: baseURL,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      for (const width of [1440, 768, 375, 188]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/account");
        await expect(
          page.getByRole("button", { name: "Đăng xuất", exact: true }),
        ).toBeVisible();
        await expect(page.getByRole("link", { name: /Hỏi đáp/ })).toHaveCount(
          0,
        );
        await expect(
          page
            .locator(".action-group")
            .getByRole("link", { name: "Sinh test case", exact: true }),
        ).toHaveCount(role === "student" ? 0 : 1);
        const geometry = await page
          .locator(".action-group")
          .evaluate((group) => {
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
    }
  } finally {
    await admin.query(
      "DELETE FROM public.auth_sessions WHERE user_id IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await admin.end();
  }
});
