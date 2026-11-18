import assert from "node:assert/strict";
import test from "node:test";
import { startTestEmbeddingService } from "../fixtures/embedding-service.ts";

test("embedding fixture health reports actual embedding request count", async () => {
  const service = await startTestEmbeddingService({ port: 0 });
  try {
    const health = async () => (await fetch(`${service.url}/health`)).json();
    assert.deepEqual(await health(), {
      model: "gemini-embedding-2",
      dimensions: 1024,
      requestCount: 0,
      embeddingRequestCount: 0,
      tokenCountRequestCount: 0,
      generationRequestCount: 0,
    });
    await fetch(
      `${service.url}/v1beta/models/gemini-embedding-2:batchEmbedContents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": "fixture-key",
        },
        body: JSON.stringify({
          requests: [
            {
              model: "models/gemini-embedding-2",
              content: { parts: [{ text: "test" }] },
              outputDimensionality: 1024,
            },
          ],
        }),
      },
    );
    assert.equal((await health()).requestCount, 1);
    const headers = {
      "content-type": "application/json",
      "x-goog-api-key": "fixture-key",
    };
    const count = await fetch(
      `${service.url}/v1beta/models/gemini-3.1-flash-lite:countTokens`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          contents: [{ parts: [{ text: "private-prompt" }] }],
        }),
      },
    );
    assert.equal(count.status, 200);
    const generation = await fetch(`${service.url}/v1/interactions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "gemini-3.1-flash-lite",
        input: "private-prompt",
        store: false,
        generation_config: { max_output_tokens: 1024 },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {},
        },
      }),
    });
    assert.equal(generation.status, 200);
    const malformed = await fetch(`${service.url}/v1/interactions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "gemini-3.1-flash-lite",
        input: "private-prompt",
        store: true,
      }),
    });
    assert.equal(malformed.status, 400);
    const result = await health();
    assert.equal(result.embeddingRequestCount, 1);
    assert.equal(result.tokenCountRequestCount, 1);
    assert.equal(result.generationRequestCount, 1);
    assert.doesNotMatch(JSON.stringify(result), /private-prompt|fixture-key/);
  } finally {
    await service.close();
  }
});
