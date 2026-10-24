import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { NextRequest } from "next/server.js";
import { validateLabUrls, provisionLab } from "../../scripts/provision-lab.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { testProvider } from "../fixtures/oidc-provider.ts";

// Native Node needs the package's explicit file extension; Next resolves this in the app.
registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});
const { login, callback, logout, me } =
  await import("../../src/server/next-adapter.ts");
const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

test("real adapter cancels in-flight login in both logout orderings and maps provider outages", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL ?? "";
  const runtimeUrl = process.env.TEST_DATABASE_URL ?? "";
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  process.env.DATABASE_URL = runtimeUrl;
  process.env.APP_URL = "http://127.0.0.1:3000";
  process.env.OIDC_CLIENT_ID = "doan2-web";
  process.env.AUTH_ALLOW_LOOPBACK_HTTP = "true";
  process.env.AUTH_CSRF_SECRET = "adapter-test-secret-".repeat(4);
  const provider = await testProvider();
  process.env.OIDC_ISSUER = provider.issuer;
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const pending: string[] = [];
  const request = (path: string, cookie = "", method = "GET") =>
    new NextRequest(new URL(path, process.env.APP_URL), {
      method,
      headers: { cookie, origin: process.env.APP_URL! },
    });
  async function started(failure?: string) {
    const result = await login(request("/auth/login"));
    const token = result.cookies.get("doan2_pending")?.value;
    assert.ok(token);
    pending.push(token);
    assert.equal(result.status, 302);
    const row = await admin.query(
      "SELECT oidc_request FROM public.auth_sessions WHERE token_hash = $1",
      [digest(token)],
    );
    return {
      cookie: `doan2_pending=${token}`,
      url: provider.callback(
        "http://127.0.0.1:3000/auth/callback",
        row.rows[0].oidc_request,
        failure,
      ),
    };
  }
  try {
    await provisionLab(adminUrl, runtimeUrl);
    await t.test(
      "logout during paused token exchange prevents callback from establishing a session",
      async () => {
        const start = await started();
        const gate = provider.pauseTokenExchange();
        const completing = callback(request(start.url.href, start.cookie));
        await gate.reached;
        try {
          assert.equal(
            (await logout(request("/auth/logout", start.cookie, "POST")))
              .status,
            200,
          );
        } finally {
          gate.release();
        }
        const result = await completing;
        assert.equal(result.status, 400);
        assert.equal(result.cookies.has("doan2_session"), false);
        assert.equal((await me(request("/api/me"))).status, 401);
        assert.equal(
          (
            await admin.query("SELECT 1 FROM public.users WHERE issuer = $1", [
              provider.issuer,
            ])
          ).rowCount,
          0,
        );
      },
    );
    await t.test(
      "completion winning first remains revocable by the original pending proof",
      async () => {
        const start = await started();
        const completed = await callback(request(start.url.href, start.cookie));
        assert.equal(completed.status, 302);
        const token = completed.cookies.get("doan2_session")?.value;
        assert.ok(token);
        assert.equal(
          (await logout(request("/auth/logout", start.cookie, "POST"))).status,
          200,
        );
        assert.equal(
          (await me(request("/api/me", `doan2_session=${token}`))).status,
          401,
        );
      },
    );
    for (const path of ["/.well-known/openid-configuration", "/token", "/jwks"])
      await t.test(
        `provider ${path} 503 remains a dependency failure`,
        async () => {
          const start = await started();
          provider.failEndpoint(path);
          try {
            const result = await callback(
              request(start.url.href, start.cookie),
            );
            assert.equal(result.status, 503);
            const body = await result.json();
            assert.equal(body.error.code, "AUTH_UNAVAILABLE");
            assert.equal(
              result.headers.get("cache-control"),
              "private, no-store",
            );
            assert.ok(!JSON.stringify(body).includes(provider.issuer));
          } finally {
            provider.failEndpoint("");
          }
        },
      );
    for (const failure of ["state", "nonce", "signature"])
      await t.test(`invalid ${failure} remains a rejected login`, async () => {
        const start = await started(failure);
        const result = await callback(request(start.url.href, start.cookie));
        assert.equal(result.status, 400);
        assert.equal((await result.json()).error.code, "LOGIN_FAILED");
        assert.equal(result.cookies.has("doan2_session"), false);
      });
    await t.test(
      "inactive identity receives a generic login denial and its claimed row is removed",
      async () => {
        const disabled = await admin.query(
          `INSERT INTO public.users (issuer, subject, display_name, active, created_at)
         VALUES ($1, $2, 'Inactive test identity', false, now())
         ON CONFLICT (issuer, subject) DO UPDATE SET active = false`,
          [provider.issuer, "fake-student"],
        );
        assert.equal(disabled.rowCount, 1);
        const start = await started();
        const result = await callback(request(start.url.href, start.cookie));
        assert.equal(result.status, 400);
        assert.deepEqual((await result.json()).error, {
          code: "LOGIN_FAILED",
          message:
            "Đăng nhập không thành công. Vui lòng quay lại tài khoản và thử lại.",
        });
        assert.equal(result.cookies.has("doan2_session"), false);
        assert.equal(result.cookies.get("doan2_pending")?.value, "");
        assert.equal(
          (
            await admin.query(
              "SELECT 1 FROM public.auth_sessions WHERE handshake_hash = $1",
              [digest(start.cookie.slice("doan2_pending=".length))],
            )
          ).rowCount,
          0,
        );
      },
    );
  } finally {
    await admin.query(
      "DELETE FROM public.auth_sessions WHERE token_hash = ANY($1::text[])",
      [pending.map(digest)],
    );
    await admin.query("DELETE FROM public.users WHERE issuer = $1", [
      provider.issuer,
    ]);
    await closePool();
    await admin.end();
    await provider.close();
  }
});
