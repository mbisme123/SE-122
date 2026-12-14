import assert from "node:assert/strict";
import test from "node:test";
import type { OidcRequest } from "../../src/contracts/identity.ts";
import {
  beginAuthentication,
  completeAuthentication,
  consumeAuthentication,
  csrfToken,
  getCurrentUser,
  hashToken,
  parseAuthConfig,
  purgeExpiredSessions,
  requireRole,
  resolveSession,
  revokeSession,
  validCsrf,
  verifySessionReadOnly,
  type CompleteAuthenticationStatus,
  type IdentityStore,
} from "../../src/modules/identity/public.ts";

type FakeSessionRow = {
  tokenHash: string;
  handshakeHash: string;
  status: "pending_auth" | "authenticated";
  oidcRequest: OidcRequest | null;
  authClaimed: boolean;
  userId: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
};

function createFakeIdentityStore(options?: {
  active?: boolean;
  role?: "student" | "staff";
}): {
  store: IdentityStore;
  sessions: Map<string, FakeSessionRow>;
} {
  const active = options?.active ?? true;
  const role = options?.role ?? "student";
  const sessions = new Map<string, FakeSessionRow>();
  const userId = "11111111-1111-4111-8111-111111111111";

  const findActive = (tokenHash: string, now: Date) => {
    const row = Array.from(sessions.values()).find(
      (s) =>
        s.tokenHash === tokenHash &&
        s.status === "authenticated" &&
        s.userId === userId,
    );
    if (
      !row ||
      !active ||
      row.createdAt > now ||
      row.expiresAt <= now ||
      row.lastSeenAt.getTime() <= now.getTime() - 30 * 60_000
    ) {
      return null;
    }
    return row;
  };

  const store: IdentityStore = {
    async purgeExpiredSessions(now) {
      let removed = 0;
      for (const [key, s] of sessions.entries()) {
        if (
          s.expiresAt <= now ||
          (s.status === "authenticated" &&
            s.lastSeenAt.getTime() <= now.getTime() - 30 * 60_000)
        ) {
          sessions.delete(key);
          removed += 1;
        }
      }
      return removed;
    },

    async insertPendingSession({ tokenHash, request, createdAt, expiresAt }) {
      sessions.set(tokenHash, {
        tokenHash,
        handshakeHash: tokenHash,
        status: "pending_auth",
        oidcRequest: request,
        authClaimed: false,
        userId: null,
        createdAt,
        lastSeenAt: createdAt,
        expiresAt,
      });
    },

    async consumePendingSession(tokenHash, now) {
      const row = sessions.get(tokenHash);
      if (!row || row.status !== "pending_auth" || row.authClaimed) {
        return null;
      }
      row.authClaimed = true;
      return {
        oidcRequest: row.oidcRequest!,
        valid: row.createdAt <= now && row.expiresAt > now,
      };
    },

    async completePendingAuthentication({
      pendingHash,
      sessionHash,
      now,
      expiresAt,
    }): Promise<CompleteAuthenticationStatus> {
      const row = sessions.get(pendingHash);
      if (
        !row ||
        row.tokenHash !== pendingHash ||
        row.handshakeHash !== pendingHash ||
        row.status !== "pending_auth" ||
        !row.authClaimed ||
        row.createdAt > now ||
        row.expiresAt <= now
      ) {
        return "invalid_claim";
      }
      if (!active) {
        return "inactive_identity";
      }
      sessions.delete(pendingHash);
      sessions.set(sessionHash, {
        tokenHash: sessionHash,
        handshakeHash: pendingHash,
        status: "authenticated",
        oidcRequest: null,
        authClaimed: true,
        userId,
        createdAt: now,
        lastSeenAt: now,
        expiresAt,
      });
      return "ok";
    },

    async resolveSession(sessionBindingHash, now) {
      const row = findActive(sessionBindingHash, now);
      if (!row) return null;
      if (now > row.lastSeenAt) row.lastSeenAt = now;
      return { id: userId, role };
    },

    async verifySessionReadOnly(sessionBindingHash, now) {
      const row = findActive(sessionBindingHash, now);
      return row ? { id: userId, role } : null;
    },

    async touchSessionNonBlocking(sessionBindingHash, now) {
      const row = findActive(sessionBindingHash, now);
      if (row && now > row.lastSeenAt) row.lastSeenAt = now;
    },

    async getCurrentUser(actorId, sessionBindingHash, now) {
      const row = findActive(sessionBindingHash, now);
      if (!row || actorId !== userId) return null;
      return { id: userId, displayName: "Học sinh A", role };
    },

    async revokeSessionByHash(tokenHash) {
      for (const [key, s] of sessions.entries()) {
        if (s.tokenHash === tokenHash || s.handshakeHash === tokenHash) {
          sessions.delete(key);
        }
      }
    },
  };

  return { store, sessions };
}

test("identity application completes authentication, resolves/expires sessions, and revokes by handshake or session token", async () => {
  const { store, sessions } = createFakeIdentityStore();
  const t0 = new Date("2026-12-03T10:00:00.000Z");
  const req: OidcRequest = {
    state: "state-1",
    nonce: "nonce-1",
    codeVerifier: "v".repeat(43),
  };

  const pending = await beginAuthentication(req, t0, store);
  assert.equal(sessions.size, 1);

  const consumed = await consumeAuthentication(pending.token, t0, store);
  assert.deepEqual(consumed, req);
  // Single-use claim
  assert.equal(await consumeAuthentication(pending.token, t0, store), null);

  const session = await completeAuthentication(
    pending.token,
    {
      issuer: "https://idp.example/realm",
      subject: "sub-1",
      displayName: "Học sinh A",
    },
    t0,
    store,
  );
  assert.ok(session.token);

  const ctx = await resolveSession(
    session.token,
    new Date(t0.getTime() + 60_000),
    store,
  );
  assert.ok(ctx);
  assert.equal(ctx.sessionBindingHash, hashToken(session.token));
  requireRole(ctx, "student");

  const user = await getCurrentUser(ctx, store);
  assert.equal(user.displayName, "Học sinh A");

  // Past idle window (31 min) fails
  const idleTime = new Date(t0.getTime() + 32 * 60_000);
  assert.equal(
    await verifySessionReadOnly(session.token, idleTime, store),
    null,
  );

  // Revocation removes session and purge counts expired entries cleanly
  await revokeSession(session.token, store);
  assert.equal(sessions.size, 0);
  assert.equal(await purgeExpiredSessions(idleTime, store), 0);
});

test("identity application rejects inactive identities and replay of consumed pending token", async () => {
  const { store } = createFakeIdentityStore({ active: false });
  const t0 = new Date("2026-12-03T10:00:00.000Z");
  const pending = await beginAuthentication(
    { state: "s", nonce: "n", codeVerifier: "v".repeat(43) },
    t0,
    store,
  );
  await consumeAuthentication(pending.token, t0, store);
  await assert.rejects(
    completeAuthentication(
      pending.token,
      { issuer: "https://idp.example", subject: "sub", displayName: "A" },
      t0,
      store,
    ),
    /Inactive identity/,
  );

  const cfg = parseAuthConfig({
    APP_URL: "https://app.example.edu",
    OIDC_ISSUER: "https://idp.example.edu/realms/main",
    OIDC_CLIENT_ID: "client",
    AUTH_CSRF_SECRET: "s".repeat(32),
  });
  const tok = csrfToken("binding-1", cfg);
  assert.equal(validCsrf("binding-1", tok, cfg), true);
  assert.equal(validCsrf("binding-2", tok, cfg), false);
});
