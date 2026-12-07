import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { closePool } from "../../src/server/db/pool.ts";
import {
  beginAuthentication,
  completeAuthentication,
  consumeAuthentication,
  getCurrentUser,
  purgeExpiredSessions,
  requireRole,
  resolveSession,
  revokeSession,
} from "../../src/server/composition/identity.ts";

const digest = (token: string) =>
  createHash("sha256").update(token).digest("hex");

test("PostgreSQL identity/session boundaries (dedicated local database only)", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(
    adminUrl && runtimeUrl,
    "Set TEST_MIGRATION_DATABASE_URL and TEST_DATABASE_URL; PostgreSQL integration tests never skip",
  );
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtime = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  const issuer = `https://identity-test.invalid/${randomUUID()}`;
  const pendingTokens: string[] = [];
  const now = new Date("2026-10-24T03:00:00.000Z");
  const later = (ms: number) => new Date(now.getTime() + ms);
  const request = {
    state: randomUUID(),
    nonce: randomUUID(),
    codeVerifier: "a".repeat(43),
  };
  async function authenticate(
    identity: Parameters<typeof completeAuthentication>[1],
    at = now,
  ) {
    const pending = await beginAuthentication(request, at);
    pendingTokens.push(pending.token);
    assert.ok(await consumeAuthentication(pending.token, at));
    return completeAuthentication(pending.token, identity, at);
  }
  process.env.DATABASE_URL = runtimeUrl;
  try {
    await admin.query("SELECT 1");
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
    await provisionLab(adminUrl, runtimeUrl);
    await migrate(admin);
    await t.test(
      "runtime connection cannot create tables, change roles or read migration records",
      async () => {
        const { rows } = await runtime.query(
          "SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = current_user",
        );
        assert.deepEqual(rows[0], {
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
        });
        await assert.rejects(
          runtime.query("CREATE TABLE public.identity_forbidden (id integer)"),
          { code: "42501" },
        );
        await assert.rejects(
          runtime.query("UPDATE public.users SET role = 'staff'"),
          { code: "42501" },
        );
        await assert.rejects(
          runtime.query("SELECT * FROM public.schema_migrations"),
          { code: "42501" },
        );
      },
    );
    await t.test(
      "pending session is hashed, server-only, one use and expires exactly at five minutes",
      async () => {
        const pending = await beginAuthentication(request, now);
        pendingTokens.push(pending.token);
        const { rows } = await admin.query(
          "SELECT token_hash, status, user_id, oidc_request FROM public.auth_sessions WHERE token_hash = $1",
          [digest(pending.token)],
        );
        assert.equal(rows[0].token_hash, digest(pending.token));
        assert.ok(!JSON.stringify(rows).includes(pending.token));
        assert.equal(rows[0].user_id, null);
        assert.equal(await resolveSession(pending.token, now), null);
        assert.deepEqual(
          await consumeAuthentication(pending.token, later(299999)),
          request,
        );
        assert.equal(
          await consumeAuthentication(pending.token, later(299999)),
          null,
        );
        const expired = await beginAuthentication(request, now);
        pendingTokens.push(expired.token);
        assert.equal(
          await consumeAuthentication(expired.token, later(300000)),
          null,
        );
        assert.equal(await consumeAuthentication(expired.token, now), null);
        const raced = await beginAuthentication(request, now);
        pendingTokens.push(raced.token);
        const results = await Promise.all(
          Array.from({ length: 12 }, () =>
            consumeAuthentication(raced.token, now),
          ),
        );
        assert.equal(results.filter(Boolean).length, 1);
      },
    );
    const identities = ["student-a", "student-b", "staff-a", "staff-b"].map(
      (subject) => ({ issuer, subject, displayName: subject }),
    );
    const sessions: Awaited<ReturnType<typeof completeAuthentication>>[] = [];
    await t.test(
      "completion requires a claimed unexpired proof and rotates the same revocable row once",
      async () => {
        const pending = await beginAuthentication(request, now);
        pendingTokens.push(pending.token);
        await assert.rejects(
          completeAuthentication(pending.token, identities[0], now),
          /claim/,
        );
        assert.ok(await consumeAuthentication(pending.token, now));
        await assert.rejects(
          completeAuthentication(pending.token, identities[0], later(300000)),
          /claim/,
        );
        const session = await completeAuthentication(
          pending.token,
          identities[0],
          now,
        );
        assert.notEqual(session.token, pending.token);
        const row = await admin.query(
          "SELECT token_hash, handshake_hash, auth_claimed, oidc_request FROM public.auth_sessions WHERE handshake_hash = $1",
          [digest(pending.token)],
        );
        assert.equal(row.rowCount, 1);
        assert.equal(row.rows[0].token_hash, digest(session.token));
        assert.equal(row.rows[0].auth_claimed, true);
        assert.equal(row.rows[0].oidc_request, null);
        await assert.rejects(
          completeAuthentication(pending.token, identities[0], now),
          /claim/,
        );
        await revokeSession(pending.token);
        assert.equal(await resolveSession(session.token, now), null);
      },
    );
    await t.test(
      "revocation follows completion through row-lock waits in both orderings",
      async () => {
        for (const first of ["completion", "revocation"]) {
          const pending = await beginAuthentication(request, now);
          pendingTokens.push(pending.token);
          assert.ok(await consumeAuthentication(pending.token, now));
          const blocker = await admin.connect();
          await blocker.query("BEGIN");
          await blocker.query(
            "SELECT 1 FROM public.auth_sessions WHERE token_hash = $1 FOR UPDATE",
            [digest(pending.token)],
          );
          let completing: ReturnType<typeof completeAuthentication> | undefined;
          let revoking: Promise<void> | undefined;
          async function waitForBlocked(count: number) {
            for (let attempt = 0; attempt < 200; attempt++) {
              const waiting = await admin.query(
                "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND usename = 'doan2_app' AND wait_event_type = 'Lock'",
              );
              if (waiting.rows[0].count >= count) return;
              await new Promise((resolve) => setTimeout(resolve, 5));
            }
            throw new Error("Expected authentication row-lock wait");
          }
          try {
            if (first === "completion")
              completing = completeAuthentication(
                pending.token,
                identities[0],
                now,
              );
            else revoking = revokeSession(pending.token);
            await waitForBlocked(1);
            if (first === "completion") revoking = revokeSession(pending.token);
            else
              completing = completeAuthentication(
                pending.token,
                identities[0],
                now,
              );
            const completion = completing!.then(
              (value) => ({ value }),
              (error) => ({ error }),
            );
            await waitForBlocked(2);
            await blocker.query("COMMIT");
            const result = await completion;
            await revoking;
            if (first === "completion") {
              assert.ok("value" in result);
              assert.equal(await resolveSession(result.value.token, now), null);
            } else {
              assert.ok("error" in result);
              assert.match(String(result.error), /claim/);
            }
            assert.equal(
              (
                await admin.query(
                  "SELECT 1 FROM public.auth_sessions WHERE handshake_hash = $1",
                  [digest(pending.token)],
                )
              ).rowCount,
              0,
            );
          } finally {
            await blocker.query("ROLLBACK");
            blocker.release();
          }
        }
      },
    );
    await t.test(
      "four separate identities default to student; only database provisioning grants staff",
      async () => {
        for (const identity of identities)
          sessions.push(
            await authenticate(
              { ...identity, role: "staff" } as typeof identity,
              now,
            ),
          );
        const initial = await admin.query(
          "SELECT role FROM public.users WHERE issuer = $1",
          [issuer],
        );
        assert.ok(initial.rows.every((row) => row.role === "student"));
        await admin.query(
          "UPDATE public.users SET role = 'staff' WHERE issuer = $1 AND subject IN ('staff-a', 'staff-b')",
          [issuer],
        );
        for (const [i, session] of sessions.entries()) {
          const ctx = await resolveSession(session.token, now);
          assert.ok(ctx);
          assert.equal(ctx.actor.role, i < 2 ? "student" : "staff");
          assert.equal(ctx.sessionBindingHash, digest(session.token));
          assert.equal(
            (await getCurrentUser(ctx)).displayName,
            identities[i].displayName,
          );
          requireRole(ctx, i < 2 ? "student" : "staff");
          assert.equal(await consumeAuthentication(session.token, now), null);
        }
        assert.equal(
          new Set(
            (
              await admin.query(
                "SELECT id FROM public.users WHERE issuer = $1",
                [issuer],
              )
            ).rows.map((row) => row.id),
          ).size,
          4,
        );
        const rotated = await authenticate(identities[0], now);
        assert.ok(rotated.token !== sessions[0].token);
        const hashes = await admin.query(
          "SELECT token_hash, oidc_request FROM public.auth_sessions WHERE user_id IN (SELECT id FROM public.users WHERE issuer = $1)",
          [issuer],
        );
        assert.ok(
          hashes.rows.every(
            (row) =>
              /^[a-f0-9]{64}$/.test(row.token_hash) &&
              row.oidc_request === null,
          ),
        );
      },
    );
    await t.test(
      "role changes and inactive users take effect on the next request; inactive login rolls back",
      async () => {
        await admin.query(
          "UPDATE public.users SET role = 'staff' WHERE issuer = $1 AND subject = 'student-a'",
          [issuer],
        );
        assert.equal(
          (await resolveSession(sessions[0].token, now))?.actor.role,
          "staff",
        );
        const ctx = await resolveSession(sessions[1].token, now);
        assert.ok(ctx);
        await admin.query(
          "UPDATE public.users SET active = false WHERE issuer = $1 AND subject = 'student-b'",
          [issuer],
        );
        assert.equal(await resolveSession(sessions[1].token, now), null);
        await assert.rejects(getCurrentUser(ctx), /Unauthenticated/);
        const pending = await beginAuthentication(request, now);
        pendingTokens.push(pending.token);
        assert.ok(await consumeAuthentication(pending.token, now));
        const before = await admin.query(
          "SELECT count(*) FROM public.auth_sessions",
        );
        await assert.rejects(
          completeAuthentication(
            pending.token,
            { ...identities[1], displayName: "Changed" },
            now,
          ),
          /Inactive/,
        );
        assert.deepEqual(
          (await admin.query("SELECT count(*) FROM public.auth_sessions")).rows,
          before.rows,
        );
        assert.equal(
          (
            await admin.query(
              "SELECT display_name FROM public.users WHERE issuer = $1 AND subject = 'student-b'",
              [issuer],
            )
          ).rows[0].display_name,
          "student-b",
        );
        await assert.rejects(
          completeAuthentication(
            pending.token,
            { ...identities[0], subject: "invalid", displayName: "" },
            now,
          ),
          /Invalid/,
        );
        assert.equal(
          (
            await admin.query(
              "SELECT count(*) FROM public.users WHERE issuer = $1 AND subject = 'invalid'",
              [issuer],
            )
          ).rows[0].count,
          "0",
        );
      },
    );
    await t.test(
      "idle and absolute expiry boundaries are strict, and a request refreshes idle time",
      async () => {
        const idle = await authenticate(identities[2], now);
        assert.ok(await resolveSession(idle.token, later(1799999)));
        assert.ok(await resolveSession(idle.token, later(1800000)));
        const idleExact = await authenticate(identities[2], now);
        assert.equal(
          await resolveSession(idleExact.token, later(1800000)),
          null,
        );
        const absolute = await authenticate(identities[2], now);
        for (let minute = 29; minute < 480; minute += 29)
          assert.ok(
            await resolveSession(absolute.token, later(minute * 60000)),
          );
        assert.ok(await resolveSession(absolute.token, later(8 * 3600000 - 1)));
        assert.equal(
          await resolveSession(absolute.token, later(8 * 3600000)),
          null,
        );
        assert.equal(await resolveSession(absolute.token, later(-1)), null);
      },
    );
    await t.test(
      "logout invalidates the old token and remains idempotent",
      async () => {
        const ctx = await resolveSession(sessions[2].token, now);
        assert.ok(ctx);
        await revokeSession(sessions[2].token);
        assert.equal(await resolveSession(sessions[2].token, now), null);
        await assert.rejects(getCurrentUser(ctx), /Unauthenticated/);
        await revokeSession(sessions[2].token);
        assert.equal(await resolveSession("malformed", now), null);
        await revokeSession("malformed");
      },
    );
    await t.test(
      "database rejects inconsistent session status and excessive expiry",
      async () => {
        const user = (
          await admin.query(
            "SELECT id FROM public.users WHERE issuer = $1 LIMIT 1",
            [issuer],
          )
        ).rows[0];
        await assert.rejects(
          admin.query(
            `INSERT INTO public.auth_sessions (token_hash, status, user_id, created_at, last_seen_at, expires_at)
        VALUES ($1, 'pending_auth', $2, $3, $3, $4)`,
            ["a".repeat(64), user.id, now, later(300000)],
          ),
          { code: "23514" },
        );
        await assert.rejects(
          admin.query(
            `INSERT INTO public.auth_sessions (token_hash, status, user_id, created_at, last_seen_at, expires_at)
        VALUES ($1, 'authenticated', $2, $3, $3, $4)`,
            ["a".repeat(64), user.id, now, later(8 * 3600000 + 1)],
          ),
          { code: "23514" },
        );
      },
    );
    await t.test(
      "expired handshake secrets are removed by opportunistic and explicit cleanup",
      async () => {
        const old = await beginAuthentication(request, now);
        pendingTokens.push(old.token);
        const fresh = await beginAuthentication(request, later(300000));
        pendingTokens.push(fresh.token);
        assert.equal(
          (
            await admin.query(
              "SELECT 1 FROM public.auth_sessions WHERE token_hash = $1",
              [digest(old.token)],
            )
          ).rowCount,
          0,
        );
        assert.equal(
          (
            await admin.query(
              "SELECT 1 FROM public.auth_sessions WHERE token_hash = $1",
              [digest(fresh.token)],
            )
          ).rowCount,
          1,
        );
        await purgeExpiredSessions(later(600000));
        assert.equal(
          (
            await admin.query(
              "SELECT 1 FROM public.auth_sessions WHERE token_hash = $1",
              [digest(fresh.token)],
            )
          ).rowCount,
          0,
        );
      },
    );
  } finally {
    // Remove only this run's unique issuer and known pending tokens, preserving unrelated objects/data.
    try {
      const tables = await admin.query(
        "SELECT to_regclass('public.auth_sessions') AS sessions, to_regclass('public.users') AS users",
      );
      if (tables.rows[0].sessions)
        await admin.query(
          "DELETE FROM public.auth_sessions WHERE token_hash = ANY($1::text[])",
          [pendingTokens.map(digest)],
        );
      if (tables.rows[0].users)
        await admin.query("DELETE FROM public.users WHERE issuer = $1", [
          issuer,
        ]);
    } finally {
      await closePool();
      await Promise.all([admin.end(), runtime.end()]);
    }
  }
});
