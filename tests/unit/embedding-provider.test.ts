import assert from "node:assert/strict";
import test from "node:test";
import {
  createGeminiEmbeddingAdapter,
  EmbeddingError,
} from "../../src/server/embedding-adapter.ts";
import {
  startTestEmbeddingService,
  type TestEmbeddingService,
} from "../fixtures/embedding-service.ts";

test("Gemini embedding adapter fixture suite", async (t) => {
  let service: TestEmbeddingService;

  t.before(async () => {
    service = await startTestEmbeddingService();
  });

  t.after(async () => {
    await service.close();
  });

  t.beforeEach(() => {
    service.setScenario({ type: "success" });
  });

  await t.test("initializes with default modelId and 1024 dimensions", () => {
    const adapter = createGeminiEmbeddingAdapter({
      endpoint: service.url,
      apiKey: "fixture-key",
    });
    assert.equal(adapter.modelId, "gemini-embedding-2");
    assert.equal(adapter.dimensions, 1024);
  });

  await t.test(
    "rejects timeouts outside the 15-second availability budget",
    () => {
      for (const timeoutMs of [0, -1, 15_001, Number.NaN]) {
        assert.throws(
          () =>
            createGeminiEmbeddingAdapter({
              endpoint: service.url,
              apiKey: "fixture-key",
              timeoutMs,
            }),
          /timeout/i,
        );
      }
    },
  );

  await t.test(
    "empty text array returns empty array with zero network calls",
    async () => {
      const beforeCount = service.getRequestCount();
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });
      const result = await adapter.embed([]);
      assert.deepEqual(result, []);
      assert.equal(service.getRequestCount(), beforeCount);
    },
  );

  await t.test(
    "embeds batch of texts with exact 1024-dimensional vectors",
    async () => {
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });
      const texts = ["Xin chào Việt Nam", "Quy chế học vụ THPT"];
      const vectors = await adapter.embed(texts);

      assert.equal(vectors.length, 2);
      for (const vec of vectors) {
        assert.equal(vec.length, 1024);
        assert.ok(
          vec.every((val) => typeof val === "number" && Number.isFinite(val)),
        );
      }

      const lastBody = service.getLastRequestBody() as {
        requests: Array<{
          model: string;
          content: { parts: Array<{ text: string }> };
        }>;
      };
      assert.deepEqual(
        lastBody.requests.map((request) => request.model),
        texts.map(() => "models/gemini-embedding-2"),
      );
      assert.deepEqual(
        lastBody.requests.map((request) => request.content.parts[0].text),
        texts,
      );
    },
  );

  await t.test(
    "maps HTTP 404 to safe EMBEDDING_UNAVAILABLE error",
    async () => {
      service.setScenario({
        type: "error",
        status: 404,
        body: { error: "model 'gemini-embedding-2' not found" },
      });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });

      await assert.rejects(
        () => adapter.embed(["Test text"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.name, "EmbeddingError");
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          assert.doesNotMatch(err.message, /password|secret/i);
          return true;
        },
      );
    },
  );

  await t.test(
    "maps HTTP 500 to safe EMBEDDING_UNAVAILABLE error",
    async () => {
      service.setScenario({
        type: "error",
        status: 500,
        body: { error: "internal server error" },
      });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });

      await assert.rejects(
        () => adapter.embed(["Test text"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          return true;
        },
      );
    },
  );

  await t.test(
    "maps network failure to safe EMBEDDING_UNAVAILABLE error",
    async () => {
      // Port 1 is not the service port, triggering a real connection refusal.
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: "http://127.0.0.1:1",
        apiKey: "fixture-key",
        timeoutMs: 1000,
      });

      await assert.rejects(
        () => adapter.embed(["Test text"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          assert.equal(err.cause, undefined);
          return true;
        },
      );
    },
  );

  await t.test(
    "aborts on timeout and maps to EMBEDDING_UNAVAILABLE",
    async () => {
      service.setScenario({ type: "delay", delayMs: 200 });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
        timeoutMs: 50,
      });

      await assert.rejects(
        () => adapter.embed(["Test text"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          return true;
        },
      );
    },
  );

  await t.test("aborts when caller signal triggers", async () => {
    service.setScenario({ type: "delay", delayMs: 200 });
    const adapter = createGeminiEmbeddingAdapter({
      endpoint: service.url,
      apiKey: "fixture-key",
      timeoutMs: 5000,
    });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);

    await assert.rejects(
      () => adapter.embed(["Test text"], controller.signal),
      (err: unknown) => {
        assert.ok(err instanceof EmbeddingError);
        assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
        return true;
      },
    );
  });

  await t.test(
    "rejects vector count mismatch as EMBEDDING_UNAVAILABLE",
    async () => {
      service.setScenario({ type: "count-mismatch" });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });

      await assert.rejects(
        () => adapter.embed(["Text 1", "Text 2"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          return true;
        },
      );
    },
  );

  await t.test(
    "rejects vector dimension mismatch as EMBEDDING_UNAVAILABLE",
    async () => {
      service.setScenario({
        type: "dimension-mismatch",
        actualDimensions: 512,
      });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });

      await assert.rejects(
        () => adapter.embed(["Text 1"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          return true;
        },
      );
    },
  );

  await t.test(
    "rejects malformed JSON response as EMBEDDING_UNAVAILABLE",
    async () => {
      service.setScenario({ type: "invalid-json" });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });

      await assert.rejects(
        () => adapter.embed(["Text 1"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          return true;
        },
      );
    },
  );

  await t.test(
    "maps HTTP 503 to safe EMBEDDING_UNAVAILABLE error",
    async () => {
      service.setScenario({ type: "error", status: 503 });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });

      await assert.rejects(
        () => adapter.embed(["Test text"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          return true;
        },
      );
    },
  );

  await t.test(
    "rejects non-numeric vector values as EMBEDDING_UNAVAILABLE",
    async () => {
      service.setScenario({ type: "invalid-vector-value" });
      const adapter = createGeminiEmbeddingAdapter({
        endpoint: service.url,
        apiKey: "fixture-key",
      });

      await assert.rejects(
        () => adapter.embed(["Test text"]),
        (err: unknown) => {
          assert.ok(err instanceof EmbeddingError);
          assert.equal(err.code, "EMBEDDING_UNAVAILABLE");
          return true;
        },
      );
    },
  );
});
