import assert from "node:assert/strict";
import test from "node:test";
import { getEmbeddingProvider } from "../../src/server/embedding-provider.ts";
import {
  startTestEmbeddingService,
  type TestEmbeddingService,
} from "../fixtures/embedding-service.ts";

test("server-only embedding provider composition suite", async (t) => {
  let service: TestEmbeddingService;

  t.before(async () => {
    service = await startTestEmbeddingService();
  });

  t.after(async () => {
    await service.close();
  });

  await t.test("fails closed when OLLAMA_URL is missing", () => {
    assert.throws(
      () => getEmbeddingProvider({}),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /OLLAMA_URL is required/i);
        return true;
      },
    );
  });

  await t.test("fails closed when OLLAMA_URL is not loopback", () => {
    const remoteUrls = [
      "https://api.openai.com/v1",
      "http://192.168.1.50:11434",
      "http://external-llm.example.edu.vn:11434",
      "https://ollama.cloud.example.org",
    ];

    for (const remoteUrl of remoteUrls) {
      assert.throws(
        () => getEmbeddingProvider({ OLLAMA_URL: remoteUrl }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /Unsafe embedding URL/i);
          return true;
        },
        `Expected ${remoteUrl} to be rejected as unsafe`,
      );
    }
  });

  await t.test("rejects URLs with credentials, search or hash", () => {
    const invalidUrls = [
      "http://user:pass@127.0.0.1:11434",
      "http://127.0.0.1:11434?model=foo",
      "http://127.0.0.1:11434#section",
    ];

    for (const invalidUrl of invalidUrls) {
      assert.throws(
        () => getEmbeddingProvider({ OLLAMA_URL: invalidUrl }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, /Unsafe embedding URL/i);
          assert.doesNotMatch(err.message, /user|pass|model=foo|section/i);
          return true;
        },
      );
    }
  });

  await t.test("creates provider with loopback URL and default model", () => {
    const provider = getEmbeddingProvider({
      OLLAMA_URL: "http://127.0.0.1:11434",
    });

    assert.equal(provider.modelId, "qwen3-embedding:0.6b");
    assert.equal(provider.dimensions, 1024);
  });

  await t.test("supports custom loopback port and model configuration", () => {
    const provider = getEmbeddingProvider({
      OLLAMA_URL: "http://localhost:11434",
      OLLAMA_EMBEDDING_MODEL: "custom-embedding:latest",
    });

    assert.equal(provider.modelId, "custom-embedding:latest");
    assert.equal(provider.dimensions, 1024);
  });

  await t.test("accepts the IPv6 loopback hostname", () => {
    const provider = getEmbeddingProvider({
      OLLAMA_URL: "http://[::1]:11434",
    });

    assert.equal(provider.modelId, "qwen3-embedding:0.6b");
  });

  await t.test(
    "integrates with loopback fixture to generate embeddings",
    async () => {
      const requestCount = service.getRequestCount();
      const provider = getEmbeddingProvider({ OLLAMA_URL: service.url });

      const vectors = await provider.embed(["Văn bản học vụ tích hợp"]);
      assert.equal(vectors.length, 1);
      assert.equal(vectors[0].length, 1024);
      assert.equal(service.getRequestCount(), requestCount + 1);
    },
  );
});
