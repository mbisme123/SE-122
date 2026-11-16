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
  } finally {
    await service.close();
  }
});
