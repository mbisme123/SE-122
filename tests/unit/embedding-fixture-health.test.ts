import assert from "node:assert/strict";
import test from "node:test";
import { startTestEmbeddingService } from "../fixtures/embedding-service.ts";
import { createOpenAiGenerationAdapter } from "../../src/modules/chat/infrastructure/openai-generation.ts";

test("chat fixture reproduces provider outage and safety block without leaking upstream text", async () => {
  const service = await startTestEmbeddingService();
  try {
    const generator = createOpenAiGenerationAdapter({
      endpoint: service.url,
      apiKey: "fixture-key",
    });
    for (const [question, code] of [
      ["[fixture:error]", "GENERATION_UNAVAILABLE"],
      ["[fixture:blocked]", "GENERATION_BLOCKED"],
    ]) {
      await assert.rejects(
        generator.generate({
          question,
          history: [],
          sources: [],
          maxOutputTokens: 1024,
        }),
        { code },
      );
    }
  } finally {
    await service.close();
  }
});

test("embedding fixture health reports actual embedding and generation request counts", async () => {
  const service = await startTestEmbeddingService({ port: 0 });
  try {
    const health = async () => (await fetch(`${service.url}/health`)).json();
    assert.deepEqual(await health(), {
      model: "text-embedding-3-small",
      dimensions: 1024,
      requestCount: 0,
      embeddingRequestCount: 0,
      tokenCountRequestCount: 0,
      generationRequestCount: 0,
      lastGenerationSchemaName: null,
      lastGenerationSources: [],
    });
    const headers = {
      "content-type": "application/json",
      authorization: "Bearer fixture-key",
    };
    await fetch(`${service.url}/v1/embeddings`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "text-embedding-3-small",
        input: ["test"],
        dimensions: 1024,
      }),
    });
    assert.equal((await health()).requestCount, 1);
    const generation = await fetch(`${service.url}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "gpt-6-luna",
        messages: [{ role: "user", content: "private-prompt" }],
        store: false,
        max_completion_tokens: 1024,
        response_format: {
          type: "json_schema",
          json_schema: { name: "rag_answer", strict: true, schema: {} },
        },
      }),
    });
    assert.equal(generation.status, 200);
    const malformed = await fetch(`${service.url}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: "gpt-6-luna",
        messages: [{ role: "user", content: "private-prompt" }],
        store: true,
      }),
    });
    assert.equal(malformed.status, 400);
    const result = await health();
    assert.equal(result.embeddingRequestCount, 1);
    assert.equal(result.tokenCountRequestCount, 0);
    assert.equal(result.generationRequestCount, 1);
    assert.doesNotMatch(JSON.stringify(result), /private-prompt|fixture-key/);
  } finally {
    await service.close();
  }
});
