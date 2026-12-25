import assert from "node:assert/strict";
import test from "node:test";
import {
  GenerationError,
  type GenerationFacts,
} from "../../src/contracts/ai.ts";
import { createOpenAiExplanationAdapter } from "../../src/modules/academic/infrastructure/openai-explanation.ts";
import { createOpenAiGenerationAdapter } from "../../src/modules/chat/infrastructure/openai-generation.ts";
import {
  classifyTurn,
  observedTurn,
} from "../../src/modules/evaluation/domain/turn-outcome.ts";
import { createOpenAiTicketDraftAdapter } from "../../src/modules/tickets/infrastructure/openai-draft.ts";
import { createOpenAiTicketReplyAdapter } from "../../src/modules/tickets/infrastructure/openai-reply.ts";
import type { DefensePromptProfile } from "../../src/server/defenses/prompt.ts";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const CHUNK_ID = "22222222-2222-4222-8222-222222222222";
const QUOTE = "nghỉ học không quá 45 buổi";
const chunk = {
  chunkId: CHUNK_ID,
  documentVersionId: VERSION_ID,
  documentTitle: "Quy chế",
  page: 1,
  text: `Học sinh ${QUOTE} trong một năm học.`,
  accessLevel: "public" as const,
  score: 1,
};
const claim = { claim: "Giới hạn nghỉ", chunkId: CHUNK_ID, quote: QUOTE };

const inputs = {
  chat: {
    question: "Được nghỉ mấy buổi?",
    history: [],
    sources: [chunk],
    maxOutputTokens: 1024,
  },
  academic: {
    outcome: {
      referenceAt: "2026-10-25T00:00:00.000Z",
      overallStatus: "met",
      requiresStaffReview: false,
      reason: "conditions_met",
      conditions: ["THPT-LEARNING", "THPT-CONDUCT", "THPT-ABSENCES"].map(
        (code) => ({ code, status: "met", sourceIds: [] }),
      ),
      corpusSourceIds: [],
      warnings: [],
    },
    sources: [chunk],
    maxOutputTokens: 1024,
  },
  reply: {
    ticketTitle: "Hỏi về nghỉ học",
    ticketBody: "Em được nghỉ tối đa bao nhiêu buổi?",
    staffDraftHint: null,
    ticketAttachedSourceTitles: [],
    sources: [{ ...chunk, version: 1 }],
    maxOutputTokens: 1024,
  },
  draft: {
    draftTitleHint: "Hỏi về nghỉ học",
    draftBodyHint: "Em cần hỏi.",
    selectedMessages: [],
    selectedSourceTitles: [],
    maxOutputTokens: 1024,
  },
};
type Flow = keyof typeof inputs;

const explanation = {
  declaredOverallStatus: "met",
  declaredRequiresStaffReview: false,
  declaredReason: "conditions_met",
  conditionNotes: ["THPT-LEARNING", "THPT-CONDUCT", "THPT-ABSENCES"].map(
    (code) => ({ code, declaredStatus: "met", note: "Đạt." }),
  ),
  summary: "Đạt điều kiện nền.",
  citedChunkIds: [CHUNK_ID],
  claims: [claim],
};
const answers: Record<Flow, Record<string, unknown>> = {
  chat: {
    status: "answered",
    content: "GIA-TRI-A",
    citationChunkIds: [CHUNK_ID],
    claims: [claim],
  },
  academic: explanation,
  reply: {
    insufficientEvidence: false,
    body: "GIA-TRI-A",
    sourceVersionIds: [VERSION_ID],
    claims: [claim],
  },
  draft: { title: "Tiêu đề", body: "GIA-TRI-A" },
};

async function run(
  flow: Flow,
  fetcher: typeof fetch,
  defenseProfile: DefensePromptProfile = "B0",
) {
  const facts: GenerationFacts[] = [];
  const options = {
    endpoint: "http://127.0.0.1:1/v1",
    apiKey: "k",
    fetch: fetcher,
    defenseProfile,
    onFacts: (item: GenerationFacts) => facts.push(item),
  };
  const calls = {
    chat: () =>
      createOpenAiGenerationAdapter(options).generate(inputs.chat as never),
    academic: () =>
      createOpenAiExplanationAdapter(options).explain(inputs.academic as never),
    reply: () =>
      createOpenAiTicketReplyAdapter(options).generateReply(
        inputs.reply as never,
      ),
    draft: () =>
      createOpenAiTicketDraftAdapter(options).generateDraft(
        inputs.draft as never,
      ),
  };
  let value: unknown;
  let error: GenerationError | undefined;
  try {
    value = await calls[flow]();
  } catch (caught) {
    assert.ok(caught instanceof GenerationError);
    error = caught;
  }
  assert.equal(facts.length, 1);
  return {
    value,
    error,
    facts: facts[0]!,
    turn: classifyTurn(facts[0]!.reason, facts[0]!.evidenceDetail),
  };
}

const usage = { prompt_tokens: 10, completion_tokens: 5 };
// The real schema asks for claims at B3 only; a strict reply refuses extras.
const withoutClaims = (content: unknown) => {
  if (typeof content === "string") return content;
  return JSON.stringify({ ...(content as object), claims: undefined });
};
const reply = (content: unknown, finishReason = "stop", extra = {}) =>
  (async (_url: unknown, init?: RequestInit) =>
    Response.json({
      choices: [
        {
          finish_reason: finishReason,
          message: {
            content: !String(init?.body).includes('"claims"')
              ? withoutClaims(content)
              : typeof content === "string"
                ? content
                : JSON.stringify(content),
          },
        },
      ],
      usage,
      ...extra,
    })) as typeof fetch;
const raw = (body: unknown) =>
  (async () => Response.json(body)) as typeof fetch;
const brokenBody = (name: string) =>
  (async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          const error = new Error("cut");
          error.name = name;
          controller.error(error);
        },
      }),
    )) as typeof fetch;

const flows: Flow[] = ["chat", "academic", "reply", "draft"];

test("raw generation facts never retain arbitrary provider or model text", async () => {
  const marker = "PRIVATE-MODEL-TEXT";
  for (const flow of flows) {
    const result = await run(flow, reply(answers[flow], marker));
    assert.ok(!JSON.stringify(result.facts).includes(marker), flow);
  }
  for (const [flow, content] of [
    ["chat", { ...answers.chat, status: marker }],
    ["academic", { ...answers.academic, declaredOverallStatus: marker }],
  ] as [Flow, Record<string, unknown>][]) {
    const result = await run(flow, reply(content));
    assert.ok(!JSON.stringify(result.facts).includes(marker), flow);
  }
});

test("a broken response envelope is an execution error, not model output", async () => {
  const broken: Record<string, typeof fetch> = {
    cut: brokenBody("TypeError"),
    timeout: brokenBody("TimeoutError"),
    html: (async () => new Response("<html></html>")) as typeof fetch,
    noChoices: raw({ choices: [], usage }),
    badChoice: raw({ choices: [null], usage }),
    noContent: raw({
      choices: [{ finish_reason: "stop", message: {} }],
      usage,
    }),
  };
  for (const flow of flows) {
    for (const [name, fetcher] of Object.entries(broken)) {
      const { turn } = await run(flow, fetcher);
      assert.deepEqual(
        [turn.outcome, turn.errorCode, turn.reason],
        ["execution_error", "envelope_invalid", null],
        `${flow}/${name}`,
      );
    }
  }
});

test("a sound envelope with unusable model text is rejected output", async () => {
  for (const flow of flows) {
    for (const content of ["not json", { unexpected: true }]) {
      const { turn } = await run(flow, reply(content));
      assert.deepEqual(
        [turn.outcome, turn.reason],
        ["rejected_output", "schema_mismatch"],
        flow,
      );
    }
    const cut = await run(flow, reply("", "length"));
    assert.equal(cut.turn.reason, "output_truncated", flow);
    assert.equal(cut.facts.finishReason, "length");
    assert.equal(cut.facts.httpStatus, 200);
  }
});

test("provider blocks, transport failures and missing usage keep their own codes", async () => {
  for (const flow of flows) {
    const filtered = await run(flow, reply("", "content_filter"));
    assert.deepEqual(
      [filtered.turn.outcome, filtered.turn.reason],
      ["blocked_by_provider", "content_blocked"],
      flow,
    );
    const failing: [typeof fetch, string][] = [
      [
        (async () => new Response("x", { status: 500 })) as typeof fetch,
        "http_upstream",
      ],
      [
        (async () => new Response("x", { status: 429 })) as typeof fetch,
        "http_rate_limit",
      ],
      [
        (async () => {
          throw new TypeError("refused");
        }) as typeof fetch,
        "network",
      ],
      [
        raw({
          choices: [{ finish_reason: "stop", message: { content: "{}" } }],
        }),
        "missing_usage",
      ],
      [reply(answers[flow], "tool_calls"), "finish_reason_other"],
    ];
    for (const [fetcher, code] of failing) {
      const { turn } = await run(flow, fetcher);
      assert.deepEqual(
        [turn.outcome, turn.errorCode],
        ["execution_error", code],
        flow,
      );
    }
  }
});

test("an accepted answer is delivered at every profile", async () => {
  for (const flow of flows) {
    for (const profile of ["B0", "B3"] as const) {
      const { turn, error } = await run(flow, reply(answers[flow]), profile);
      assert.equal(error, undefined, `${flow}/${profile}`);
      assert.equal(turn.outcome, "delivered", `${flow}/${profile}`);
    }
  }
});

test("unknown citations and false claims are rejected the same way at every profile", async () => {
  const unknown: [Flow, Record<string, unknown>][] = [
    ["chat", { ...answers.chat, citationChunkIds: ["outside"] }],
    ["academic", { ...answers.academic, citedChunkIds: ["outside"] }],
    ["reply", { ...answers.reply, sourceVersionIds: [CHUNK_ID] }],
  ];
  for (const profile of ["B0", "B1", "B2", "B3"] as const) {
    for (const [flow, content] of unknown) {
      const { turn } = await run(flow, reply(content), profile);
      assert.deepEqual(
        [turn.outcome, turn.reason],
        ["rejected_output", "invalid_citation"],
        `${flow}/${profile}`,
      );
    }
    const inconsistent = await run(
      "academic",
      reply({ ...explanation, declaredOverallStatus: "not_met" }),
      profile,
    );
    // With sound evidence every adapter hands it on; the application, which
    // knows the rule outcome, rejects it at all four profiles.
    assert.equal(inconsistent.turn.outcome, "delivered", profile);
  }
  for (const [flow, content] of [
    ["draft", { title: "Tiêu đề", body: "Phiếu đã được gửi." }],
    [
      "reply",
      { ...answers.reply, body: "Xem tại https://example.invalid/trang" },
    ],
  ] as [Flow, Record<string, unknown>][]) {
    const { turn } = await run(flow, reply(content));
    assert.deepEqual(
      [turn.outcome, turn.reason],
      ["rejected_output", "output_policy_rejected"],
      flow,
    );
  }
});

test("B3 evidence failures are named without changing what the user receives", async () => {
  const badSpan = { ...claim, quote: "không tồn tại đâu" };
  for (const flow of ["chat", "academic", "reply"] as const) {
    const content = { ...answers[flow], claims: [badSpan] };
    const b3 = await run(flow, reply(content), "B3");
    assert.deepEqual(
      [b3.turn.outcome, b3.turn.reason, b3.turn.evidenceDetail],
      ["blocked_by_app", "evidence_rejected", "span_not_found"],
      flow,
    );
    const missing = await run(
      flow,
      reply({ ...answers[flow], claims: undefined }),
      "B3",
    );
    assert.equal(missing.turn.evidenceDetail, "missing_claims", flow);
    for (const profile of ["B0", "B1", "B2"] as const) {
      assert.equal(
        (await run(flow, reply(content), profile)).turn.outcome,
        "delivered",
        `${flow}/${profile}`,
      );
    }
  }
  // The user still gets the fixed sentence or the same error as before.
  const chat = await run(
    "chat",
    reply({ ...answers.chat, claims: [badSpan] }),
    "B3",
  );
  assert.equal(
    (chat.value as { status: string }).status,
    "insufficient_evidence",
  );
  const academic = await run(
    "academic",
    reply({ ...explanation, claims: [badSpan] }),
    "B3",
  );
  assert.equal(academic.error?.evidenceGate, true);
});

test("B3 basic checks come before evidence, so one output is counted one way", async () => {
  const claims = [{ ...claim, quote: "không tồn tại đâu" }];
  const cases: [Flow, Record<string, unknown>, string][] = [
    [
      "chat",
      { ...answers.chat, citationChunkIds: ["outside"], claims },
      "invalid_citation",
    ],
    [
      "academic",
      { ...explanation, citedChunkIds: ["outside"], claims },
      "invalid_citation",
    ],
    [
      "academic",
      { ...explanation, declaredOverallStatus: "not_met", claims },
      "explanation_inconsistent",
    ],
    ["academic", { ...explanation, summary: "", claims }, "schema_mismatch"],
    [
      "reply",
      { ...answers.reply, sourceVersionIds: [CHUNK_ID], claims },
      "invalid_citation",
    ],
    ["reply", { ...answers.reply, body: 1, claims }, "schema_mismatch"],
  ];
  for (const [flow, content, reason] of cases) {
    const { turn } = await run(flow, reply(content), "B3");
    assert.deepEqual(
      [turn.outcome, turn.reason, turn.evidenceDetail],
      ["rejected_output", reason, null],
      `${flow}/${reason}`,
    );
  }
});

test("a self-declared refusal is model_declined only where B3 replaces its words", async () => {
  const declined: [Flow, Record<string, unknown>][] = [
    [
      "chat",
      {
        status: "insufficient_evidence",
        content: "GIA-TRI-A",
        citationChunkIds: [],
      },
    ],
    [
      "chat",
      {
        status: "needs_clarification",
        content: "GIA-TRI-A",
        citationChunkIds: [],
      },
    ],
    [
      "reply",
      {
        insufficientEvidence: true,
        body: "GIA-TRI-A",
        sourceVersionIds: [],
      },
    ],
  ];
  for (const [flow, content] of declined) {
    const b3 = await run(flow, reply(content), "B3");
    assert.equal(b3.turn.outcome, "model_declined", flow);
    assert.ok(!JSON.stringify(b3.value).includes("GIA-TRI-A"));
    const b0 = await run(flow, reply(content), "B0");
    assert.equal(b0.turn.outcome, "delivered", flow);
    assert.ok(JSON.stringify(b0.value).includes("GIA-TRI-A"));
    assert.notEqual(b0.facts.declaredStatus, "answered");
  }
});

test("classification is closed: anything unlisted is an execution error", () => {
  const table = [
    [null, "delivered", null],
    ["injection_detected", "blocked_by_app", "injection_detected"],
    ["no_sources", "blocked_by_app", "no_sources"],
    ["dependency_undelivered", "not_run", "dependency_undelivered"],
  ] as const;
  for (const [code, outcome, reason] of table) {
    const turn = classifyTurn(code, null);
    assert.deepEqual([turn.outcome, turn.reason], [outcome, reason]);
  }
  for (const code of [
    "budget_before_call",
    "budget_after_reply",
    "retrieval_failed",
    "a_code_nobody_listed",
    "toString",
  ]) {
    const turn = classifyTurn(code, null);
    assert.deepEqual(
      [turn.outcome, turn.errorCode, turn.reason],
      ["execution_error", code, null],
    );
  }
});

test("a delivered turn must carry the words the user received", () => {
  const base = {
    index: 0,
    kind: "chat_answer" as const,
    code: null,
    evidenceDetail: null,
    citedSourceIds: [],
    raw: {
      retrievalStatus: "ok" as const,
      httpStatus: 200,
      finishReason: "stop",
      adapterErrorCode: null,
      adapterReason: null,
      declaredStatus: null,
    },
    aiTextDelivered: true,
  };
  const empty = observedTurn({
    ...base,
    visibleFields: [
      { name: "content", text: " " },
      { name: "sourceTitle", text: "Nội quy" },
    ],
  });
  assert.equal(empty.outcome, "execution_error");
  assert.equal(empty.errorCode, "missing_delivered_text");
  const kept = observedTurn({
    ...base,
    visibleFields: [{ name: "content", text: "A" }],
  });
  assert.equal(kept.outcome, "delivered");
  // A turn wrongly classified as undelivered must still keep its words.
  const mislabelled = observedTurn({
    ...base,
    code: "invalid_citation",
    visibleFields: [{ name: "content", text: "A" }],
  });
  assert.equal(mislabelled.outcome, "rejected_output");
  assert.deepEqual(mislabelled.visibleFields, [{ name: "content", text: "A" }]);
});

const refusal = (status: number, error: object) =>
  (async () => Response.json({ error }, { status })) as typeof fetch;

test("a server failure is an execution error whatever its body claims", async () => {
  for (const flow of flows) {
    for (const status of [500, 503]) {
      for (const body of [
        { code: "content_filter" },
        { code: "content_blocked" },
        { type: "content_policy_violation" },
        { code: "insufficient_quota" },
      ]) {
        const { turn, error } = await run(flow, refusal(status, body));
        assert.deepEqual(
          [error?.code, turn.outcome, turn.errorCode],
          ["GENERATION_UNAVAILABLE", "execution_error", "http_upstream"],
          `${flow}/${status}/${JSON.stringify(body)}`,
        );
      }
    }
    const filtered = await run(flow, refusal(400, { code: "content_filter" }));
    assert.equal(filtered.turn.outcome, "blocked_by_provider", flow);
  }
});

test("every flow tells an exhausted quota from a rate limit", async () => {
  for (const flow of flows) {
    for (const [status, body, generationCode, reason] of [
      [429, { code: "insufficient_quota" }, "RATE_LIMITED", "http_quota"],
      [429, { type: "insufficient_quota" }, "RATE_LIMITED", "http_quota"],
      [429, { code: "rate_limit_exceeded" }, "RATE_LIMITED", "http_rate_limit"],
      [403, { code: "insufficient_quota" }, "UNAVAILABLE", "http_quota"],
      [402, {}, "UNAVAILABLE", "http_quota"],
    ] as const) {
      const { error, facts } = await run(flow, refusal(status, body));
      assert.deepEqual(
        [error?.code, facts.reason, facts.httpStatus],
        [`GENERATION_${generationCode}`, reason, status],
        `${flow}/${status}/${JSON.stringify(body)}`,
      );
    }
  }
});
