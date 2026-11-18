import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  validateChatSmoke,
  validateSmokeOwnership,
  summarizeTokenObservation,
} from "../../scripts/smoke-chat.ts";

test("chat smoke refuses unsafe configuration before network calls", () => {
  const env = {
    GEMINI_API_KEY: "fixture",
    GEMINI_GENERATION_MODEL: "gemini-3.1-flash-lite",
    TEST_MIGRATION_DATABASE_URL:
      "postgresql://doan2_lab:test@127.0.0.1:5432/doan2_identity_test",
    TEST_DATABASE_URL:
      "postgresql://doan2_app:long-enough-test-password@127.0.0.1:5432/doan2_identity_test",
    CHROMA_URL: "http://127.0.0.1:8000",
  };
  assert.throws(() => validateChatSmoke([], env), /confirm-live-gemini/);
  assert.throws(
    () =>
      validateChatSmoke(["--confirm-live-gemini"], {
        ...env,
        GEMINI_API_KEY: "",
      }),
    /GEMINI_API_KEY/,
  );
  assert.throws(
    () =>
      validateChatSmoke(["--confirm-live-gemini"], {
        ...env,
        GEMINI_GENERATION_MODEL: "other",
      }),
    /model/i,
  );
  assert.throws(() =>
    validateChatSmoke(["--confirm-live-gemini"], {
      ...env,
      TEST_DATABASE_URL:
        "postgresql://doan2_app:password@production.test:5432/doan2_identity_test",
    }),
  );
  const runId = "12345678-1234-4234-8234-123456789abc";
  assert.throws(() =>
    validateSmokeOwnership(runId, "other-collection", "public"),
  );
  assert.throws(() =>
    validateSmokeOwnership(runId, `doan2-chat-smoke-${runId}`, "staff"),
  );
  assert.doesNotThrow(() =>
    validateSmokeOwnership(runId, `doan2-chat-smoke-${runId}`, "public"),
  );
  assert.throws(() =>
    validateChatSmoke(["--confirm-live-gemini"], {
      ...env,
      CHROMA_URL: "http://production.test:8000",
    }),
  );
  const run = spawnSync(
    process.execPath,
    ["--conditions=react-server", "scripts/smoke-chat.ts"],
    { encoding: "utf8", timeout: 5000 },
  );
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /confirm-live-gemini/);
});

test("token observation preserves positive, zero and negative deltas and rejects invalid counts", () => {
  for (const [counted, billed, delta] of [
    [100, 120, 20],
    [100, 100, 0],
    [100, 90, -10],
  ] as const)
    assert.deepEqual(summarizeTokenObservation(counted, billed), {
      countedInputTokens: counted,
      billedInputTokens: billed,
      observedInputTokenDelta: delta,
    });
  for (const invalid of [NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity]) {
    assert.throws(() => summarizeTokenObservation(invalid, 1));
    assert.throws(() => summarizeTokenObservation(1, invalid));
  }
});
