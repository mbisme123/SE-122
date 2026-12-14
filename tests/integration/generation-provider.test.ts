import assert from "node:assert/strict";
import test from "node:test";
import { getGenerationProvider } from "../../src/modules/chat/infrastructure/openai-generation.ts";

test("T06 generation composition requires a key, valid OPENAI_BASE_URL and the approved model before I/O", (t) => {
  const fetcher = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected network access");
  });
  for (const key of [undefined, "", " \t\n"])
    assert.throws(
      () => getGenerationProvider({ OPENAI_API_KEY: key }),
      /OPENAI_API_KEY/,
    );
  for (const model of ["latest", "gpt-6-luna-preview", "unapproved-model"])
    assert.throws(
      () =>
        getGenerationProvider({
          OPENAI_API_KEY: "fixture-only-key",
          OPENAI_GENERATION_MODEL: model,
        }),
      /Unsupported generation model/,
    );
  for (const baseUrl of [
    "http://untrusted.remote.invalid/v1",
    "https://user:pass@api.shopaikey.com/v1",
    "https://api.shopaikey.com/v1?x=1",
  ])
    assert.throws(
      () =>
        getGenerationProvider({
          OPENAI_API_KEY: "fixture-only-key",
          OPENAI_BASE_URL: baseUrl,
        }),
      /OPENAI_BASE_URL/,
    );
  assert.equal(fetcher.mock.callCount(), 0);
});

test("T06 composition uses OPENAI_BASE_URL, trims configuration and keeps generation stateless", async (t) => {
  const calls: {
    url: string;
    headers: Headers;
    body: Record<string, unknown>;
  }[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: Parameters<typeof fetch>[0], options?: RequestInit) => {
      calls.push({
        url: String(url),
        headers: new Headers(options?.headers),
        body: JSON.parse(String(options?.body)),
      });
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                status: "needs_clarification",
                content: "Bạn hỏi năm học nào?",
                citationChunkIds: [],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 15, completion_tokens: 5 },
      });
    },
  );
  const provider = getGenerationProvider({
    OPENAI_BASE_URL: "  https://api.shopaikey.com/v1/  ",
    OPENAI_API_KEY: "  fixture-only-key+special  ",
    OPENAI_GENERATION_MODEL: "  gpt-6-luna  ",
  });
  const input = {
    question: "Câu hỏi giả lập",
    history: [],
    sources: [],
    maxOutputTokens: 1024,
  };
  assert.ok((await provider.countTokens(input)) > 0);
  const answer = await provider.generate(input);
  assert.equal(answer.status, "needs_clarification");
  assert.deepEqual(answer.citationChunkIds, []);
  assert.equal(answer.modelId, "gpt-6-luna");
  assert.deepEqual(
    calls.map((call) => call.url),
    ["https://api.shopaikey.com/v1/chat/completions"],
  );
  for (const call of calls) {
    assert.equal(
      call.headers.get("authorization"),
      "Bearer fixture-only-key+special",
    );
    assert.ok(!call.url.includes("fixture-only-key"));
  }
  assert.equal(calls[0].body.store, false);
  for (const key of ["previous_interaction_id", "tools", "background"])
    assert.equal(key in calls[0].body, false);
});

test("T06 composed generation never exposes upstream secrets on request failures", async (t) => {
  const marker = "fixture-only-secret-marker";
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error(marker);
  });
  const provider = getGenerationProvider({ OPENAI_API_KEY: marker });
  const input = {
    question: "Giả lập",
    history: [],
    sources: [],
    maxOutputTokens: 1024,
  };
  await assert.rejects(provider.generate(input), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "GENERATION_UNAVAILABLE");
    assert.ok(!String(error).includes(marker));
    return true;
  });
});
