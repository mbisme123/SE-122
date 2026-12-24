import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { Client } from "pg";

process.loadEnvFile(".env");
test.use({ trace: "off" }); // Authentication traces would record credentials and cookies.

test("guest account renders without fetching /api/me", async ({
  page,
  request,
}) => {
  let calls = 0;
  await page.route("**/api/me", (route) => {
    calls++;
    return route.fulfill({ status: 500, body: "" });
  });
  await page.goto("/account");
  await expect(
    page.getByRole("link", { name: "Đăng nhập", exact: true }),
  ).toBeVisible();
  expect(calls).toBe(0);
  const responses = await Promise.all(
    Array.from({ length: 4 }, () => request.get("/api/me")),
  );
  for (const response of responses) {
    expect(response.status()).toBe(401);
    expect((await response.json()).error.code).toBe("UNAUTHENTICATED");
  }
});

test("real Keycloak identities, database roles, CSRF, rotation, replay and logout", async ({
  browser,
}, testInfo) => {
  test.setTimeout(180_000);
  const admin = new Client({
    connectionString: process.env.MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  await admin.connect();
  const contexts = [];
  const originalRoles = new Map<string, string>();
  try {
    for (const [index, username] of [
      "student1",
      "student2",
      "staff1",
      "staff2",
    ].entries()) {
      const context = await browser.newContext({
        viewport: testInfo.project.use.viewport,
      });
      contexts.push(context);
      const page = await context.newPage();
      await page.goto("/account");
      await expect(
        page.getByRole("link", { name: "Đăng nhập", exact: true }),
      ).toBeVisible();
      let callbackUrl = "";
      let accountRequests = 0;
      page.on("request", (request) => {
        if (new URL(request.url()).pathname === "/api/me") accountRequests++;
        if (new URL(request.url()).pathname === "/auth/callback")
          callbackUrl = request.url();
      });
      await page.getByRole("link", { name: "Đăng nhập", exact: true }).click();
      await expect(page.locator("#username")).toBeVisible({ timeout: 15_000 });
      await page.locator("#username").fill(username);
      const password = process.env[`LAB_${username.toUpperCase()}_PASSWORD`];
      if (!password)
        throw new Error("Run npm run lab:keycloak before auth E2E");
      try {
        await page.locator("#password").fill(password);
      } catch {
        throw new Error("Unable to fill local test credential");
      }
      await page.locator("#kc-login").click();
      await page.waitForURL("http://127.0.0.1:3000/account").catch(() => {
        throw new Error("Keycloak login did not return to the account page");
      });
      await expect(
        page.getByRole("button", { name: "Đăng xuất" }),
      ).toBeVisible();
      const cookies = await context.cookies();
      const session = cookies.find((value) => value.name === "doan2_session");
      expect(Boolean(session?.httpOnly && session.sameSite === "Lax")).toBe(
        true,
      );
      expect(cookies.some((value) => value.name === "doan2_pending")).toBe(
        false,
      );
      if (!session) throw new Error("No authenticated cookie");
      const me = await context.request.get("/api/me");
      expect(me.status()).toBe(200);
      expect(me.headers()["cache-control"]).toBe("private, no-store");
      const user = (await me.json()).data;
      expect(Object.keys(user).sort()).toEqual([
        "csrfToken",
        "displayName",
        "id",
        "role",
      ]);
      const row = await admin.query(
        "SELECT subject, role FROM public.users WHERE id = $1",
        [user.id],
      );
      expect(row.rows[0].subject).toBe(
        `58e56aef-bf9e-464f-bf19-f8588045270${index + 1}`,
      );
      if (username.startsWith("staff")) {
        // Restrict role changes to the dedicated E2E test database.
        originalRoles.set(user.id, user.role);
        await admin.query("UPDATE public.users SET role='staff' WHERE id=$1", [
          user.id,
        ]);
        expect(
          (await (await context.request.get("/api/me")).json()).data.role,
        ).toBe("staff");
      } else expect(user.role).toBe("student");
      const deniedHeaders: Record<string, string>[] = [
        {},
        { origin: "https://evil.example", "x-csrf-token": user.csrfToken },
        { origin: "http://127.0.0.1:3000" },
        { origin: "http://127.0.0.1:3000", "x-csrf-token": "wrong" },
      ];
      for (const headers of deniedHeaders) {
        expect(
          (await context.request.post("/auth/logout", { headers })).status(),
        ).toBe(403);
      }
      expect((await context.request.get(callbackUrl)).status()).toBe(400);
      const before = session.value;
      await page.goto("/auth/login?role=staff");
      await page.getByRole("button", { name: "Restart login" }).click();
      await expect(page.locator("#username")).toBeVisible();
      await page.locator("#username").fill(username);
      try {
        await page.locator("#password").fill(password);
      } catch {
        throw new Error("Unable to fill local test credential");
      }
      await page.locator("#kc-login").click();
      await page.waitForURL("http://127.0.0.1:3000/account").catch(() => {
        throw new Error(
          "Keycloak reauthentication did not return to the account page",
        );
      });
      const rotated = (await context.cookies()).find(
        (value) => value.name === "doan2_session",
      );
      expect(Boolean(rotated && rotated.value !== before)).toBe(true);
      const old = await browser.newContext({
        extraHTTPHeaders: { cookie: `doan2_session=${before}` },
      });
      try {
        expect(
          (await old.request.get("http://127.0.0.1:3000/api/me")).status(),
        ).toBe(401);
      } finally {
        await old.close();
      }
      const current = (
        await (await context.request.get("/api/me?role=staff")).json()
      ).data;
      expect(
        (
          await context.request.post("/auth/logout", {
            headers: {
              origin: "http://127.0.0.1:3000",
              "x-csrf-token": user.csrfToken,
            },
          })
        ).status(),
      ).toBe(403);
      expect(current.role).toBe(
        username.startsWith("staff") ? "staff" : "student",
      );
      await expect(
        page.getByRole("button", { name: "Đăng xuất" }),
      ).toBeVisible();
      if (index === 0)
        await page.screenshot({ path: testInfo.outputPath("account.png") });
      const startedAgain = await context.request.get("/auth/login", {
        maxRedirects: 0,
      });
      expect(startedAgain.status()).toBe(302);
      const waiting = (await context.cookies()).find(
        (value) => value.name === "doan2_pending",
      );
      if (!waiting) throw new Error("Expected a pending login before logout");
      await page.reload();
      await page.getByRole("button", { name: "Đăng xuất" }).click();
      expect(accountRequests).toBe(0);
      await expect(
        page.getByRole("link", { name: "Đăng nhập", exact: true }),
      ).toBeVisible();
      expect(
        (await context.cookies()).some(
          (value) => value.name === "doan2_pending",
        ),
      ).toBe(false);
      expect(
        (
          await admin.query(
            "SELECT 1 FROM public.auth_sessions WHERE token_hash = $1",
            [createHash("sha256").update(waiting.value).digest("hex")],
          )
        ).rowCount,
      ).toBe(0);
      const interrupted = new URL("http://127.0.0.1:3000/auth/callback");
      interrupted.searchParams.set(
        "state",
        new URL(startedAgain.headers()["location"]).searchParams.get("state")!,
      );
      interrupted.searchParams.set("code", "unused-after-logout");
      expect((await context.request.get(interrupted.href)).status()).toBe(400);
      expect((await context.request.get("/api/me")).status()).toBe(401);
      const stale = await browser.newContext({
        extraHTTPHeaders: { cookie: `doan2_session=${rotated!.value}` },
      });
      try {
        expect(
          (await stale.request.get("http://127.0.0.1:3000/api/me")).status(),
        ).toBe(401);
      } finally {
        await stale.close();
      }
      expect(
        (
          await context.request.post("/auth/logout", {
            headers: { origin: "http://127.0.0.1:3000" },
          })
        ).status(),
      ).toBe(200);
      expect(
        (
          await admin.query(
            "SELECT 1 FROM public.auth_sessions WHERE token_hash = $1",
            [createHash("sha256").update(rotated!.value).digest("hex")],
          )
        ).rowCount,
      ).toBe(0);
      if (index === 0) {
        await page.goto("/account");
        await page
          .getByRole("link", { name: "Đăng nhập", exact: true })
          .click();
        await page.getByRole("button", { name: "Restart login" }).click();
        await expect(page.locator("#username")).toBeEditable();
        await page.locator("#username").fill("student2");
        const otherPassword = process.env.LAB_STUDENT2_PASSWORD;
        if (!otherPassword) throw new Error("Missing second lab credential");
        try {
          await page.locator("#password").fill(otherPassword);
        } catch {
          throw new Error("Unable to fill local test credential");
        }
        await page.locator("#kc-login").click();
        await page.waitForURL("http://127.0.0.1:3000/account");
        const switched = (await (await context.request.get("/api/me")).json())
          .data;
        expect(switched.id).not.toBe(user.id);
        const switchedIdentity = await admin.query(
          "SELECT subject FROM public.users WHERE id = $1",
          [switched.id],
        );
        expect(switchedIdentity.rows[0].subject).toBe(
          "58e56aef-bf9e-464f-bf19-f85880452702",
        );
        await page
          .getByRole("button", { name: "Đăng xuất", exact: true })
          .click();
        await expect(
          page.getByRole("link", { name: "Đăng nhập", exact: true }),
        ).toBeVisible();
      }
    }
  } finally {
    for (const context of contexts) await context.close();
    for (const [id, role] of originalRoles)
      await admin.query("UPDATE public.users SET role=$2 WHERE id=$1", [
        id,
        role,
      ]);
    await admin.end();
  }
});
