import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { resolve } from "node:path";

test("E2E interceptor routes Gemini only to loopback with a fixture key", () => {
  const script = `global.fetch = async (url, init) => { console.log(JSON.stringify({ url: String(url), key: new Headers(init.headers).get('x-goog-api-key') })); return new Response('{}'); }; require(${JSON.stringify(resolve("tests/fixtures/gemini-e2e-interceptor.cjs"))}); fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents', { headers: { 'x-goog-api-key': 'not-a-real-key' } });`;
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    url: "http://127.0.0.1:11435/v1beta/models/gemini-embedding-2:batchEmbedContents",
    key: "fixture-key",
  });
});
