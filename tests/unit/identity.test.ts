import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "pg";
import {
  beginAuthentication,
  completeAuthentication,
  requireRole,
  type IdentityStore,
} from "../../src/modules/identity/public.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  main as provisionMain,
  validateLabUrls,
} from "../../scripts/provision-lab.ts";

test("test database creation rejects source URL overrides before connecting", async (t) => {
  const keys = [
    "MIGRATION_DATABASE_URL",
    "TEST_MIGRATION_DATABASE_URL",
    "TEST_DATABASE_URL",
  ] as const;
  const savedEnv = keys.map((key) => process.env[key]);
  const savedArgv = process.argv;
  t.mock.method(Client.prototype, "connect", async () => {
    throw new Error("Database connection attempted before source validation");
  });
  process.argv = [process.execPath, "scripts/provision-lab.ts", "--test"];
  process.env.TEST_MIGRATION_DATABASE_URL =
    "postgresql://lab:password@127.0.0.1:5432/doan2_identity_test";
  process.env.TEST_DATABASE_URL =
    "postgresql://doan2_app:long-test-password@127.0.0.1:5432/doan2_identity_test";
  try {
    for (const source of [
      "postgresql://lab:password@127.0.0.1:5432/doan2_lab?host=db.example",
      "postgresql://lab:password@127.0.0.1:5432/doan2_lab#fragment",
      "https://lab:password@127.0.0.1:5432/doan2_lab",
    ]) {
      process.env.MIGRATION_DATABASE_URL = source;
      await assert.rejects(provisionMain(), /loopback/);
    }
  } finally {
    process.argv = savedArgv;
    keys.forEach((key, index) => {
      if (savedEnv[index] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[index];
    });
  }
});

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
  const failingStore = new Proxy(
    {},
    {
      get() {
        return () => {
          throw new Error("Database accessed before validation");
        };
      },
    },
  ) as unknown as IdentityStore;
  await assert.rejects(
    completeAuthentication(
      "a".repeat(43),
      { issuer: "", subject: "subject", displayName: "Name" },
      new Date(),
      failingStore,
    ),
    /Invalid/,
  );
  await assert.rejects(
    beginAuthentication(
      { state: "", nonce: "nonce", codeVerifier: "x".repeat(43) },
      new Date(),
      failingStore,
    ),
    /Invalid/,
  );
  await assert.rejects(
    completeAuthentication(
      "a".repeat(43),
      { issuer: "https://id.example", subject: "subject", displayName: "Name" },
      new Date("invalid"),
      failingStore,
    ),
    /Invalid/,
  );
});
