import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  validateChatSmoke,
  validateSmokeOwnership,
  summarizeTokenObservation,
  summarizeChatPilot,
} from "../../scripts/smoke-chat.ts";

test("chat smoke refuses unsafe configuration before network calls", () => {
  const env = {
    OPENAI_BASE_URL: "https://api.shopaikey.com/v1",
    OPENAI_API_KEY: "fixture",
    OPENAI_GENERATION_MODEL: "gpt-6-luna",
    OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
    TEST_MIGRATION_DATABASE_URL:
      "postgresql://doan2_lab:test@127.0.0.1:5432/doan2_identity_test",
    TEST_DATABASE_URL:
      "postgresql://doan2_app:long-enough-test-password@127.0.0.1:5432/doan2_identity_test",
    CHROMA_URL: "http://127.0.0.1:8000",
  };
  assert.throws(() => validateChatSmoke([], env), /confirm-live-openai/);
  assert.throws(
    () =>
      validateChatSmoke(["--confirm-live-openai"], {
        ...env,
        OPENAI_API_KEY: "",
      }),
    /OPENAI_API_KEY/,
  );
  assert.throws(
    () =>
      validateChatSmoke(["--confirm-live-openai"], {
        ...env,
        OPENAI_GENERATION_MODEL: "other",
      }),
    /model/i,
  );
  assert.throws(
    () =>
      validateChatSmoke(["--confirm-live-openai"], {
        ...env,
        OPENAI_BASE_URL: "http://insecure.remote.invalid/v1",
      }),
    /OPENAI_BASE_URL/,
  );
  assert.throws(() =>
    validateChatSmoke(["--confirm-live-openai"], {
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
    validateChatSmoke(["--confirm-live-openai"], {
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
  assert.match(run.stderr, /confirm-live-openai/);
});

test("pilot reports nearest-rank p95 and accounts for token underestimates", () => {
  const samples = Array.from({ length: 20 }, (_, index) => ({
    elapsedMs: (index + 1) * 1000,
    ...summarizeTokenObservation(100, index === 19 ? 120 : 90),
  }));
  assert.deepEqual(summarizeChatPilot(samples), {
    sampleCount: 20,
    p95Ms: 19000,
    estimatedInputUnderCount: 1,
    maxUnderestimate: 20,
    budgetOverruns: 0,
  });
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
