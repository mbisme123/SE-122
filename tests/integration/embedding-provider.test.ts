import assert from "node:assert/strict";
import test from "node:test";
import { getEmbeddingProvider } from "../../src/modules/knowledge/infrastructure/openai-embeddings.ts";

test("OpenAI composition requires a nonblank key and safe base URL", () => {
  for (const key of [undefined, "", "   "])
    assert.throws(
      () => getEmbeddingProvider({ OPENAI_API_KEY: key }),
      /OPENAI_API_KEY/,
    );
  for (const baseUrl of [
    "http://remote.example.com/v1",
    "https://user:pass@api.shopaikey.com/v1",
    "https://api.shopaikey.com/v1?foo=bar",
    "https://api.shopaikey.com/v2",
  ])
    assert.throws(
      () =>
        getEmbeddingProvider({
          OPENAI_API_KEY: "fixture-key",
          OPENAI_BASE_URL: baseUrl,
        }),
      /OPENAI_BASE_URL/,
    );
});

test("uses default shopaikey endpoint or configured OPENAI_BASE_URL and preserves Bearer key", async () => {
  const original = globalThis.fetch;
  let url = "";
  let auth = "";
  globalThis.fetch = (async (input, init) => {
    url = String(input);
    auth = new Headers(init?.headers).get("Authorization") ?? "";
    return new Response(
      JSON.stringify({
        object: "list",
        data: [{ index: 0, embedding: Array(1024).fill(0) }],
      }),
    );
  }) as typeof fetch;
  try {
    const provider = getEmbeddingProvider({
      OPENAI_API_KEY: "fake-key+special",
      OLLAMA_URL: "http://example.com",
    });
    assert.equal(provider.modelId, "text-embedding-3-small");
    await provider.embed(["test"]);
    assert.equal(url, "https://api.shopaikey.com/v1/embeddings");
    assert.equal(auth, "Bearer fake-key+special");
  } finally {
    globalThis.fetch = original;
  }
});

test("supports OpenAI model override and sanitizes upstream errors", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("fake-secret-marker");
  }) as typeof fetch;
  try {
    const provider = getEmbeddingProvider({
      OPENAI_API_KEY: "fake-secret-marker",
      OPENAI_BASE_URL: "https://api.shopaikey.com/v1/",
      OPENAI_EMBEDDING_MODEL: "custom-model",
    });
    assert.equal(provider.modelId, "custom-model");
    await assert.rejects(
      provider.embed(["test"]),
      (err: Error) => !err.message.includes("fake-secret-marker"),
    );
  } finally {
    globalThis.fetch = original;
  }
});
