import assert from "node:assert/strict";
import { test } from "node:test";
import {
  readAuthConfig,
  validateEndpoint,
  csrfToken,
  validCsrf,
} from "../../src/server/auth-config.ts";
import { authorizationRequest, verifyCallback } from "../../src/server/oidc.ts";
import { testProvider } from "../fixtures/oidc-provider.ts";
import { setupKeycloak } from "../../scripts/setup-keycloak.ts";

const env = {
  APP_URL: "http://127.0.0.1:3000",
  OIDC_ISSUER: "http://127.0.0.1:8080/realms/doan2-lab",
  OIDC_CLIENT_ID: "doan2-web",
  AUTH_ALLOW_LOOPBACK_HTTP: "true",
  AUTH_CSRF_SECRET: "a".repeat(64),
};

test("auth configuration refuses insecure remote URLs and session CSRF is bound", () => {
  const config = readAuthConfig(env);
  for (const url of [
    "http://evil.example/token",
    "http://127.0.0.1.evil/token",
    "https://user:pass@example.com/token",
  ])
    assert.throws(() => validateEndpoint(url, config));
  assert.throws(() =>
    readAuthConfig({ ...env, APP_URL: "http://example.com" }),
  );
  assert.throws(() =>
    readAuthConfig({ ...env, AUTH_ALLOW_LOOPBACK_HTTP: "false" }),
  );
  assert.throws(() =>
    readAuthConfig({ ...env, APP_URL: "https://example.com/path" }),
  );
  const token = csrfToken("session-a", config);
  assert.ok(validCsrf("session-a", token, config));
  assert.equal(validCsrf("session-b", token, config), false);
  assert.equal(validCsrf("session-a", "", config), false);
});

test("Keycloak setup rejects driver URL overrides before opening a database", async () => {
  const previous = {
    admin: process.env.MIGRATION_DATABASE_URL,
    runtime: process.env.DATABASE_URL,
  };
  try {
    process.env.DATABASE_URL =
      "postgresql://doan2_app:1234567890123456@127.0.0.1:5432/doan2_lab";
    for (const source of [
      "postgresql://admin:fake@127.0.0.1:5432/doan2_lab?host=remote.example",
      "postgresql://admin:fake@127.0.0.1:5432/doan2_lab#fragment",
      "https://admin:fake@127.0.0.1:5432/doan2_lab",
    ]) {
      process.env.MIGRATION_DATABASE_URL = source;
      await assert.rejects(setupKeycloak(), /loopback/);
    }
  } finally {
    if (previous.admin === undefined) delete process.env.MIGRATION_DATABASE_URL;
    else process.env.MIGRATION_DATABASE_URL = previous.admin;
    if (previous.runtime === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous.runtime;
  }
});

test("signed test IdP requires state, nonce, issuer, audience, signature, PKCE and ID token", async () => {
  const provider = await testProvider();
  try {
    const config = readAuthConfig({ ...env, OIDC_ISSUER: provider.issuer });
    const started = await authorizationRequest(config);
    assert.equal(started.url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(started.url.searchParams.get("state"), started.request.state);
    assert.equal(started.url.searchParams.get("nonce"), started.request.nonce);
    for (const failure of [
      "state",
      "missing-state",
      "nonce",
      "missing-nonce",
      "issuer",
      "audience",
      "signature",
      "missing-id-token",
      "pkce",
    ]) {
      const callback = provider.callback(
        config.callbackUrl,
        started.request,
        failure,
      );
      await assert.rejects(
        verifyCallback(config, callback, started.request),
        failure,
      );
    }
    const callback = provider.callback(config.callbackUrl, started.request);
    const identity = await verifyCallback(config, callback, started.request);
    assert.deepEqual(identity, {
      issuer: provider.issuer,
      subject: "fake-student",
      displayName: "Học sinh giả lập",
    });
    await assert.rejects(verifyCallback(config, callback, started.request));
  } finally {
    await provider.close();
  }
});
