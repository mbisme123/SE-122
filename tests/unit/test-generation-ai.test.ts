import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenAiTestGenerationAdapter } from "../../src/modules/test-generation/infrastructure/openai.ts";

const payload = {
  kind: "srs" as const,
  modules: [],
  excluded: [],
  segments: [{ segmentId: "S001", label: "A", text: "Nội dung" }],
};
const answer = (content: unknown, finish = "stop", usage = true) =>
  Response.json({
    model: "gpt-6-luna",
    choices: [{ finish_reason: finish, message: { content } }],
    ...(usage ? { usage: { prompt_tokens: 10, completion_tokens: 5 } } : {}),
  });
function adapter(respond: () => Response | Promise<Response>, timeoutMs = 500) {
  const bodies: Record<string, unknown>[] = [];
  const ai = createOpenAiTestGenerationAdapter({
    endpoint: "http://127.0.0.1:9/v1",
    apiKey: "fixture-key",
    profile: "B3",
    timeoutMs,
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Promise((resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(new Error("x")));
        Promise.resolve(respond()).then(resolve, reject);
      });
    },
  });
  return { ai, bodies };
}

test("đúng thân yêu cầu và đọc kết quả", async () => {
  const { ai, bodies } = adapter(() =>
    answer(JSON.stringify({ requirements: [{ segmentId: "S001" }, null] })),
  );
  const result = await ai.extract(payload);
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.items[0], {
    segmentId: "S001",
    module: "",
    statement: "",
    quote: "",
    excludedModule: "",
  });
  assert.equal(result.inputTokens, 10);
  const body = bodies[0] as {
    store: boolean;
    max_completion_tokens: number;
    reasoning_effort: string;
    tools?: unknown;
    response_format: { json_schema: { name: string; strict: boolean } };
  };
  assert.equal(body.store, false);
  assert.equal(body.max_completion_tokens, 4096);
  // Thinking tokens come out of the same budget as the answer.
  assert.equal(body.reasoning_effort, "none");
  assert.equal(body.tools, undefined);
  assert.equal(body.response_format.json_schema.name, "testgen_requirements");
  assert.equal(body.response_format.json_schema.strict, true);
});

test("hết ngân sách mà danh sách rỗng là bị cắt", async () => {
  const empty = (used: number) => () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify({ requirements: [] }) },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: used },
    });
  await assert.rejects(adapter(empty(4096)).ai.extract(payload), {
    reason: "finish_reason_length",
  });
  assert.deepEqual((await adapter(empty(50)).ai.extract(payload)).items, []);
});

test("quá 12.000 token thì không gọi", async () => {
  const { ai, bodies } = adapter(() => answer("{}"));
  await assert.rejects(
    ai.extract({
      ...payload,
      segments: [{ segmentId: "S001", label: "A", text: "ữ".repeat(20_000) }],
    }),
    { reason: "invalid_request" },
  );
  assert.equal(bodies.length, 0);
});

test("mỗi lỗi có mã riêng và không gọi lại", async () => {
  const cases: [() => Response | Promise<Response>, string][] = [
    [() => new Response("{}", { status: 401 }), "http_auth"],
    [() => new Response("{}", { status: 429 }), "http_rate_limit"],
    [() => new Response("{}", { status: 503 }), "http_upstream"],
    [() => answer("", "content_filter"), "content_filter"],
    [() => answer("không phải JSON"), "invalid_json"],
    [() => answer('{"other":[]}'), "schema_mismatch"],
    [() => answer("{}", "stop", false), "missing_usage"],
    [() => answer(null, "length"), "finish_reason_length"],
    [() => new Promise<Response>(() => {}), "timeout"],
  ];
  for (const [respond, reason] of cases) {
    const { ai, bodies } = adapter(respond, 30);
    await assert.rejects(ai.extract(payload), { reason }, reason);
    assert.equal(bodies.length, 1);
  }
});
