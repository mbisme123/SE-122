import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import {
  buildGenerationPrompt,
  createOpenAiGenerationAdapter,
  estimateOpenAiPromptTokens,
} from "../../src/modules/chat/infrastructure/openai-generation.ts";

const source = {
  chunkId: "source-1",
  documentVersionId: "version-1",
  documentTitle: "Public",
  accessLevel: "public" as const,
  text: "Evidence",
  page: null,
  score: 1,
};
const input = {
  question: "Question?",
  history: [],
  sources: [source],
  maxOutputTokens: 1024,
};

test("sends the specified REST requests to a loopback server", async (t) => {
  const requests: {
    path: string;
    auth: string | undefined;
    body: Record<string, unknown>;
  }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    requests.push({
      path: req.url ?? "",
      auth: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                status: "answered",
                content: "Answer",
                citationChunkIds: ["source-1"],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 17, completion_tokens: 4 },
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  );
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const provider = createOpenAiGenerationAdapter({
    endpoint: `http://127.0.0.1:${address.port}/v1`,
    apiKey: "fixture-key",
  });
  const counted = await provider.countTokens(input);
  assert.equal(
    counted,
    estimateOpenAiPromptTokens(buildGenerationPrompt(input)),
  );
  assert.equal((await provider.generate(input)).content, "Answer");
  assert.deepEqual(
    requests.map((r) => r.path),
    ["/v1/chat/completions"],
  );
  assert.ok(
    requests.every(
      (r) => r.auth === "Bearer fixture-key" && !r.path.includes("fixture-key"),
    ),
  );
  assert.equal(requests[0].body.store, false);
  assert.equal("tools" in requests[0].body, false);
  assert.equal("background" in requests[0].body, false);
  assert.equal("previous_interaction_id" in requests[0].body, false);
});

test("generation uses stateless structured requests and validates citations", async () => {
  const requests: {
    url: string;
    body: Record<string, unknown>;
    auth: string | null;
  }[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    requests.push({
      url: String(url),
      body,
      auth: new Headers(options?.headers).get("authorization"),
    });
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              status: "answered",
              content: "Answer",
              citationChunkIds: ["source-1"],
            }),
          },
        },
      ],
      usage: { prompt_tokens: 42, completion_tokens: 12 },
    });
  };
  const provider = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: fetcher,
  });
  const counted = await provider.countTokens(input);
  assert.ok(counted > 0);
  assert.deepEqual(await provider.generate(input), {
    status: "answered",
    content: "Answer",
    citationChunkIds: ["source-1"],
    inputTokens: 42,
    outputTokens: 12,
    modelId: "gpt-6-luna",
  });
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.model, "gpt-6-luna");
  assert.equal("previous_interaction_id" in requests[0].body, false);
  assert.equal("tools" in requests[0].body, false);
  assert.equal(requests[0].body.max_completion_tokens, 1024);
  assert.equal(requests[0].auth, "Bearer fixture");
  assert.equal(
    (requests[0].body.messages as { role: string; content: string }[])[0]
      .content,
    buildGenerationPrompt(input),
  );
});

test("rejects malformed and unsafe provider results without exposing provider text", async () => {
  const cases: [Response, string][] = [
    [new Response("secret", { status: 429 }), "GENERATION_RATE_LIMITED"],
    [new Response("secret", { status: 503 }), "GENERATION_UNAVAILABLE"],
    [
      Response.json({
        choices: [{ finish_reason: "length", message: { content: "{}" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      "GENERATION_INVALID_RESPONSE",
    ],
    [
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                status: "answered",
                content: "secret",
                citationChunkIds: ["wrong"],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      "GENERATION_INVALID_RESPONSE",
    ],
  ];
  for (const [response, code] of cases) {
    const provider = createOpenAiGenerationAdapter({
      endpoint: "http://127.0.0.1:1234/v1",
      apiKey: "secret",
      fetch: async () => response,
    });
    await assert.rejects(provider.generate(input), (error: unknown) => {
      assert.equal((error as { code: string }).code, code);
      assert.doesNotMatch(String(error), /secret/);
      return true;
    });
  }
});

test("maps blocked output, aborts and malformed inputs safely", async () => {
  const policyBlocked = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: async () =>
      Response.json(
        { error: { code: "content_filter", message: "private" } },
        { status: 400 },
      ),
  });
  await assert.rejects(policyBlocked.generate(input), {
    code: "GENERATION_BLOCKED",
  });
  const blocked = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: async () =>
      Response.json({
        choices: [
          { finish_reason: "content_filter", message: { content: null } },
        ],
      }),
  });
  await assert.rejects(blocked.generate(input), { code: "GENERATION_BLOCKED" });
  const refusalBlocked = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: async () =>
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { refusal: "Policy refusal", content: null },
          },
        ],
      }),
  });
  await assert.rejects(refusalBlocked.generate(input), {
    code: "GENERATION_BLOCKED",
  });
  await assert.rejects(
    blocked.countTokens(
      { ...input, question: undefined as unknown as string },
      undefined,
    ),
    {
      code: "GENERATION_INVALID_RESPONSE",
    },
  );
  const timeout = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    timeoutMs: 10,
    fetch: async (_url, options) =>
      new Promise((_resolve, reject) =>
        options?.signal?.addEventListener("abort", () =>
          reject(new Error("private")),
        ),
      ),
  });
  await assert.rejects(timeout.generate(input), {
    code: "GENERATION_UNAVAILABLE",
  });
});

test("never accepts staff sources in the token counter", async () => {
  let calls = 0;
  const provider = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: async () => {
      calls++;
      return Response.json({});
    },
  });
  await assert.rejects(
    provider.countTokens({
      ...input,
      sources: [{ ...source, accessLevel: "staff" }],
    }),
    { code: "GENERATION_INVALID_RESPONSE" },
  );
  assert.equal(calls, 0);
});

test("rejects invalid status, duplicate or empty citations and invalid usage", async () => {
  const payloads = [
    { status: "wrong", content: "Answer", citationChunkIds: [] },
    { status: "answered", content: "Answer", citationChunkIds: [] },
    {
      status: "answered",
      content: "Answer",
      citationChunkIds: ["source-1", "source-1"],
    },
    {
      status: "needs_clarification",
      content: "Question",
      citationChunkIds: ["source-1"],
    },
  ];
  for (const payload of payloads) {
    const provider = createOpenAiGenerationAdapter({
      endpoint: "http://127.0.0.1:1234/v1",
      apiKey: "fixture",
      fetch: async () =>
        Response.json({
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(payload) },
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
    });
    await assert.rejects(provider.generate(input), {
      code: "GENERATION_INVALID_RESPONSE",
    });
  }
  const missingUsage = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: async () =>
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify({
                status: "answered",
                content: "Answer",
                citationChunkIds: ["source-1"],
              }),
            },
          },
        ],
      }),
  });
  await assert.rejects(missingUsage.generate(input), {
    code: "GENERATION_INVALID_RESPONSE",
  });
});

test("caller abort cancels an in-flight request", async () => {
  const controller = new AbortController();
  const provider = createOpenAiGenerationAdapter({
    endpoint: "http://127.0.0.1:1234/v1",
    apiKey: "fixture",
    fetch: async (_url, options) =>
      new Promise((_resolve, reject) =>
        options?.signal?.addEventListener("abort", () =>
          reject(new Error("cancelled")),
        ),
      ),
  });
  const pending = provider.generate(input, controller.signal);
  controller.abort();
  await assert.rejects(pending, { code: "GENERATION_UNAVAILABLE" });
});
