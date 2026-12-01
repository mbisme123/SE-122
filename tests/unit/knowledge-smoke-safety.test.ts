import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("live OpenAI smoke requires exact confirmation and a key", () => {
  for (const args of [
    [],
    ["--confirm-local-lab"],
    ["--confirm-live-openai", "--extra"],
  ]) {
    const result = spawnSync(
      process.execPath,
      ["--conditions=react-server", "scripts/smoke-knowledge.ts", ...args],
      {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, OPENAI_API_KEY: "" },
      },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Requires --confirm-live-openai/);
  }
  for (const extra of [[], ["--fail-after-index"]]) {
    const missing = spawnSync(
      process.execPath,
      [
        "--conditions=react-server",
        "scripts/smoke-knowledge.ts",
        "--confirm-live-openai",
        ...extra,
      ],
      {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, OPENAI_API_KEY: "" },
      },
    );
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /OPENAI_API_KEY is required/);
  }
});
