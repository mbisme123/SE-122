import assert from "node:assert/strict";
import test from "node:test";
import {
  beginAuthentication,
  completeAuthentication,
  requireRole,
} from "../../src/server/identity-access.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import { validateLabUrls } from "../../scripts/provision-lab.ts";

test("role checks only accept the exact server-owned role", () => {
  const ctx: RequestContext = {
    actor: { id: "user", role: "student" },
    sessionBindingHash: "hash",
    requestId: "request",
    now: new Date(),
  };
  assert.doesNotThrow(() => requireRole(ctx, "student"));
  assert.throws(() => requireRole(ctx, "staff"), /Forbidden/);
});

test("lab provisioning refuses unrelated, remote and administrator runtime targets", () => {
  const admin = "postgresql://lab:password@127.0.0.1:5432/doan2_identity_test";
  const runtime =
    "postgresql://doan2_app:long-test-password@127.0.0.1:5432/doan2_identity_test";
  assert.doesNotThrow(() =>
    validateLabUrls(admin, runtime, "doan2_identity_test"),
  );
  assert.throws(
    () => validateLabUrls(admin.replace("127.0.0.1", "db.example"), runtime),
    /loopback/,
  );
  assert.throws(
    () =>
      validateLabUrls(
        admin.replace("doan2_identity_test", "unrelated"),
        runtime,
      ),
    /not allowed/,
  );
  assert.throws(
    () =>
      validateLabUrls(
        admin,
        runtime.replace("doan2_identity_test", "doan2_lab"),
      ),
    /match/,
  );
  assert.throws(
    () => validateLabUrls(admin, runtime.replace("doan2_app", "lab")),
    /separate/,
  );
  assert.throws(() => validateLabUrls(admin, runtime, "doan2_lab"), /match/);
});

test("invalid identity and handshake inputs fail before opening a database", async () => {
  await assert.rejects(
    completeAuthentication(
      { issuer: "", subject: "subject", displayName: "Name" },
      new Date(),
    ),
    /Invalid/,
  );
  await assert.rejects(
    beginAuthentication(
      { state: "", nonce: "nonce", codeVerifier: "x".repeat(43) },
      new Date(),
    ),
    /Invalid/,
  );
  await assert.rejects(
    completeAuthentication(
      { issuer: "https://id.example", subject: "subject", displayName: "Name" },
      new Date("invalid"),
    ),
    /Invalid/,
  );
});
