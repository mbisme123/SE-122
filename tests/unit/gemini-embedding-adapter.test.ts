import assert from "node:assert/strict";
import test from "node:test";
import {
  createOpenAiEmbeddingAdapter,
  EmbeddingError,
} from "../../src/modules/knowledge/infrastructure/openai-embeddings.ts";

test("rejects oversized batches before network access", async () => {
  const original = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("unexpected");
  };
  try {
    const adapter = createOpenAiEmbeddingAdapter({
      endpoint: "http://127.0.0.1:1234/v1",
      apiKey: "fixture-key",
    });
    await assert.rejects(adapter.embed(Array(101).fill("text")), /batch/i);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = original;
  }
});

test("OpenAI batch request keeps the key in the Authorization header and validates vectors", async () => {
  const original = globalThis.fetch;
  const requests: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), init: init! });
    return Response.json({
      object: "list",
      data: [
        { object: "embedding", index: 1, embedding: [3, 4] },
        { object: "embedding", index: 0, embedding: [1, 2] },
      ],
    });
  };
  try {
    const adapter = createOpenAiEmbeddingAdapter({
      endpoint: "http://127.0.0.1:1234/v1",
      apiKey: "fake-key+marker",
      dimensions: 2,
    });
    assert.deepEqual(await adapter.embed([]), []);
    assert.equal(requests.length, 0);
    assert.deepEqual(await adapter.embed(["first", "second"]), [
      [1, 2],
      [3, 4],
    ]);
    assert.equal(requests[0].url, "http://127.0.0.1:1234/v1/embeddings");
    assert.equal(
      (requests[0].init.headers as Record<string, string>)["Authorization"],
      "Bearer fake-key+marker",
    );
    assert.deepEqual(JSON.parse(String(requests[0].init.body)), {
      model: "text-embedding-3-small",
      input: ["first", "second"],
      dimensions: 2,
      encoding_format: "float",
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("OpenAI adapter rejects malformed and unsafe responses without exposing upstream content", async () => {
  const original = globalThis.fetch;
  try {
    for (const response of [
      Response.json({ error: "fake-key+marker" }, { status: 403 }),
      Response.json({ data: [{ embedding: [1] }] }),
      Response.json({ data: [{ embedding: [1, null] }] }),
      Response.json({
        data: [
          { index: 0, embedding: [1, 2] },
          { index: 0, embedding: [3, 4] },
        ],
      }),
      new Response("bad json"),
    ]) {
      globalThis.fetch = async () => response;
      const adapter = createOpenAiEmbeddingAdapter({
        endpoint: "http://127.0.0.1:1234/v1",
        apiKey: "fake-key+marker",
        dimensions: 2,
      });
      await assert.rejects(
        adapter.embed(["text"]),
        (error: unknown) =>
          error instanceof EmbeddingError &&
          !error.message.includes("fake-key+marker"),
      );
    }
  } finally {
    globalThis.fetch = original;
  }
});

test("OpenAI adapter enforces the timeout budget and maps request failures safely", async () => {
  for (const timeoutMs of [0, -1, 1.5, 15001, Number.NaN]) {
    assert.throws(
      () =>
        createOpenAiEmbeddingAdapter({
          endpoint: "http://127.0.0.1/v1",
          apiKey: "test",
          timeoutMs,
        }),
      RangeError,
    );
  }
  const original = globalThis.fetch;
  try {
    for (const status of [401, 403, 429, 500, 503]) {
      globalThis.fetch = async () =>
        new Response("private upstream message", { status });
      const adapter = createOpenAiEmbeddingAdapter({
        endpoint: "http://127.0.0.1/v1",
        apiKey: "test",
      });
      await assert.rejects(
        adapter.embed(["text"]),
        (error: unknown) =>
          error instanceof EmbeddingError &&
          error.code === "EMBEDDING_UNAVAILABLE" &&
          !error.message.includes("private"),
      );
    }
    globalThis.fetch = async () => {
      throw new Error("private upstream message");
    };
    const adapter = createOpenAiEmbeddingAdapter({
      endpoint: "http://127.0.0.1/v1",
      apiKey: "test",
    });
    await assert.rejects(
      adapter.embed(["text"], AbortSignal.abort()),
      (error: unknown) =>
        error instanceof EmbeddingError && error.cause === undefined,
    );
  } finally {
    globalThis.fetch = original;
  }
});
