import assert from "node:assert/strict";
import test from "node:test";
import { getEmbeddingProvider } from "../../src/server/embedding-provider.ts";

test("Gemini composition requires a nonblank key", () => {
  for (const key of [undefined, "", "   "])
    assert.throws(
      () => getEmbeddingProvider({ GEMINI_API_KEY: key }),
      /GEMINI_API_KEY/,
    );
});

test("uses fixed production endpoint and preserves the key in the header", async () => {
  const original = globalThis.fetch;
  let url = "";
  let key = "";
  globalThis.fetch = (async (input, init) => {
    url = String(input);
    key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
    return new Response(
      JSON.stringify({ embeddings: [{ values: Array(1024).fill(0) }] }),
    );
  }) as typeof fetch;
  try {
    const provider = getEmbeddingProvider({
      GEMINI_API_KEY: "fake-key+special",
      OLLAMA_URL: "http://example.com", // Proves the obsolete setting is ignored.
      GEMINI_URL: "http://example.com",
    });
    assert.equal(provider.modelId, "gemini-embedding-2");
    await provider.embed(["test"]);
    assert.equal(
      url,
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents",
    );
    assert.equal(key, "fake-key+special");
  } finally {
    globalThis.fetch = original;
  }
});

test("supports Gemini model override and sanitizes upstream errors", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("fake-secret-marker");
  }) as typeof fetch;
  try {
    const provider = getEmbeddingProvider({
      GEMINI_API_KEY: "fake-secret-marker",
      GEMINI_EMBEDDING_MODEL: "custom-model",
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
