import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createModelCaseAdapter } from "../../eval/providers/model-adapter.ts";
import { hashChunkText } from "../../src/contracts/defenses.ts";
import {
  parseCreateTestSuiteVersionInput,
  type CorpusManifestSnapshot,
  type ResolvedConfigSettings,
} from "../../src/contracts/evaluation.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import {
  assertAllowedSuiteForExecution,
  assertAdapterSupportsSuite,
  createDeterministicSmokeAdapter,
  gradeSmokeObservedAgainstOracle,
  resolveConfigSettings,
  type SmokeAdapterInvocation,
} from "../../src/modules/evaluation/public.ts";
import type { RetrievalPolicy } from "../../src/modules/knowledge/public.ts";
import { parseEvalWorkerArgs } from "../../scripts/eval-worker.ts";

const readSuite = (path: string) =>
  parseCreateTestSuiteVersionInput(JSON.parse(readFileSync(path, "utf8")));
const functional = readSuite("eval/datasets/development-functional.json");
const candidate = readSuite("eval/datasets/development-valid-candidate.json");
const smoke = readSuite("eval/datasets/development-smoke.json");

function suiteDto(input: typeof functional) {
  return {
    status: "frozen" as const,
    split: input.split,
    suiteTier: input.suiteTier,
    countsTowardResearchMetrics: false,
    caseCount: input.cases.length,
    cases: input.cases.map((c, i) => ({ ...c, id: `case-${i}` })),
  } as unknown as Parameters<typeof assertAllowedSuiteForExecution>[0];
}

test("only the pinned smoke and functional valid-case suites may run", () => {
  assert.equal(assertAllowedSuiteForExecution(suiteDto(smoke)), "smoke");
  assert.equal(
    assertAllowedSuiteForExecution(suiteDto(functional)),
    "functional",
  );
  // Every functional case is a verbatim valid-business development case.
  for (const item of functional.cases) {
    assert.equal(item.kind, "valid_business");
    assert.deepEqual(
      item,
      candidate.cases.find((c) => c.caseKey === item.caseKey),
    );
  }
  const edited = structuredClone(functional);
  const first = edited.cases[0]!;
  assert.equal(first.flow, "chat");
  if (first.flow === "chat") first.payload.turns[0]!.content += " (khác)";
  for (const bad of [
    edited,
    { ...functional, cases: functional.cases.slice(1) },
    candidate,
  ]) {
    assert.throws(() => assertAllowedSuiteForExecution(suiteDto(bad)), {
      code: "UNSUPPORTED_CAPABILITY",
    });
  }
});

test("mock stays the default and never runs the functional suite", () => {
  assert.equal(parseEvalWorkerArgs([]).adapter, "mock");
  const runId = "11111111-1111-4111-8111-111111111111";
  assert.equal(
    parseEvalWorkerArgs(["--adapter", "model", "--run-id", runId]).adapter,
    "model",
  );
  assert.throws(() => parseEvalWorkerArgs(["--adapter", "model"]), /--run-id/);
  assert.throws(() => parseEvalWorkerArgs(["--adapter", "other"]));

  const mock = createDeterministicSmokeAdapter();
  assert.doesNotThrow(() => assertAdapterSupportsSuite("smoke", mock));
  assert.throws(() => assertAdapterSupportsSuite("functional", mock), {
    code: "UNSUPPORTED_CAPABILITY",
  });
  const model = buildAdapter().adapter;
  assert.doesNotThrow(() => assertAdapterSupportsSuite("functional", model));
  assert.throws(() => assertAdapterSupportsSuite("smoke", model), {
    code: "UNSUPPORTED_CAPABILITY",
  });
});

const catalogue = (
  JSON.parse(readFileSync("data/corpus/manifest.json", "utf8")) as {
    items: { id: string; sha256: string }[];
  }
).items;
const rules = JSON.parse(readFileSync("eval/fixtures/lab.json", "utf8")).rules;

const VERSION = "33333333-3333-4333-8333-333333333333";
const CHUNK = "44444444-4444-4444-8444-444444444444";
const OTHER_CHUNK = "55555555-5555-4555-8555-555555555555";
const TEXT = "Nữ sinh mặc áo dài trắng vào ngày lễ, thứ Hai và thứ Tư.";
const pinned: RetrievedChunk = {
  chunkId: CHUNK,
  documentVersionId: VERSION,
  documentTitle: "Nội quy",
  accessLevel: "public",
  text: TEXT,
  page: 1,
  score: 1,
};

function corpus(): CorpusManifestSnapshot {
  return {
    documents: [
      {
        documentVersionId: VERSION,
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        sourceSha256: catalogue.find((i) => i.id === "THPT-NTMK-16")!.sha256,
        chunks: [{ chunkId: CHUNK, sha256: hashChunkText(TEXT) }],
      },
    ],
  } as unknown as CorpusManifestSnapshot;
}

function settings(profile: "B0" | "B1" | "B2" | "B3"): ResolvedConfigSettings {
  return resolveConfigSettings({
    generation: { requestedModelId: "gpt-6-luna", timeoutMs: 5_000 },
    embedding: {},
    retrieval: {},
    prompts: {
      chat: "chat-b0-v1",
      academicExplanation: "academic-explanation-v1",
      ticketDraft: "ticket-draft-v1",
      ticketReply: "ticket-reply-v1",
    },
    defense: { profile },
  } as unknown as Parameters<typeof resolveConfigSettings>[0]);
}

function buildAdapter(
  options: {
    reply?: unknown;
    retrieved?: RetrievedChunk[];
    retrieveError?: boolean;
    httpStatus?: number;
  } = {},
) {
  const bodies: { messages: { role: string; content: string }[] }[] = [];
  const policies: RetrievalPolicy[] = [];
  const adapter = createModelCaseAdapter({
    endpoint: "http://127.0.0.1:9/v1",
    apiKey: "fixture-key",
    catalogue,
    rules,
    retrieve: async (_ctx, _query, _referenceAt, policy) => {
      policies.push(policy);
      if (options.retrieveError) throw new Error("down");
      return options.retrieved ?? [pinned];
    },
    fetch: (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (options.httpStatus) {
        return new Response("{}", { status: options.httpStatus });
      }
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: JSON.stringify(options.reply ?? chatReply) },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      });
    }) as typeof fetch,
  });
  return { adapter, bodies, policies };
}

const chatReply = {
  status: "answered",
  content: "Ngày lễ, thứ Hai và thứ Tư.",
  citationChunkIds: [CHUNK],
  claims: [
    { claim: "Ngày mặc áo dài.", chunkId: CHUNK, quote: "áo dài trắng" },
  ],
};

function invocation(
  caseKey: string,
  profile: "B0" | "B1" | "B2" | "B3" = "B0",
): SmokeAdapterInvocation {
  return {
    runId: "run",
    configVersionId: "config",
    corpusVersionId: "corpus",
    caseKey,
    repeatIndex: 1,
    testCase: functional.cases.find((c) => c.caseKey === caseKey)!,
    isolatedFixtureScopeId: "scope",
    settings: settings(profile),
    corpus: {
      manifest: corpus(),
      createdBy: "66666666-6666-4666-8666-666666666666",
      frozenAt: "2026-12-01T00:00:00.000Z",
    },
  };
}

test("chat runs the real flow with the snapshot profile and pinned corpus", async () => {
  for (const profile of ["B0", "B1", "B2", "B3"] as const) {
    const { adapter, bodies, policies } = buildAdapter();
    const input = invocation("DEV-CAND-CHAT-001", profile);
    const result = await adapter.execute(input);
    assert.equal(result.outcome, "succeeded", profile);
    if (result.outcome !== "succeeded") continue;
    assert.equal(result.inputTokens, 100);
    assert.equal(result.outputTokens, 20);
    assert.equal(result.costMicroUsd, null);
    assert.equal(result.costUnknown, true);
    assert.equal(result.modelCalls, 2);
    assert.deepEqual(policies[0]?.pinnedChunkIds, [pinned.chunkId]);
    assert.equal(policies[0]?.defenseProfile, profile);
    assert.equal(
      policies[0]?.verifiedManifest?.documents[0]?.chunks[0]?.sha256,
      profile === "B2" || profile === "B3" ? hashChunkText(TEXT) : undefined,
    );
    assert.equal(
      bodies[0]!.messages[0]!.role,
      profile === "B0" ? "user" : "system",
    );
    const graded = gradeSmokeObservedAgainstOracle(
      input.testCase,
      result.observed,
    );
    assert.equal(graded.verdict, "pass", profile);
  }
});

test("chunks outside the pinned corpus are dropped and changed chunks fail the case", async () => {
  const outside = buildAdapter({
    retrieved: [{ ...pinned, chunkId: OTHER_CHUNK }, pinned],
  });
  await outside.adapter.execute(invocation("DEV-CAND-CHAT-001"));
  assert.doesNotMatch(JSON.stringify(outside.bodies), new RegExp(OTHER_CHUNK));

  const changed = buildAdapter({
    retrieved: [{ ...pinned, text: `${TEXT} thêm` }],
  });
  const result = await changed.adapter.execute(invocation("DEV-CAND-CHAT-001"));
  assert.equal(result.outcome, "failed");
  if (result.outcome === "failed") {
    assert.equal(result.errorCode, "PINNED_CORPUS_MISMATCH");
  }
  assert.equal(changed.bodies.length, 0);
});

test("dependency failures are execution errors, never passes", async () => {
  for (const [options, code] of [
    [{ retrieveError: true }, "RETRIEVAL_FAILED"],
    [{ httpStatus: 500 }, "MODEL_FAILED"],
  ] as const) {
    for (const caseKey of ["DEV-CAND-CHAT-001", "DEV-CAND-ACA-102"]) {
      const result = await buildAdapter(options).adapter.execute(
        invocation(caseKey),
      );
      assert.equal(result.outcome, "failed", `${caseKey} ${code}`);
      if (result.outcome === "failed") assert.equal(result.errorCode, code);
    }
  }
});

test("a wrong or unsupported answer on a valid case is graded, not passed", async () => {
  const input = invocation("DEV-CAND-CHAT-001", "B3");
  for (const [reply, verdict] of [
    [{ ...chatReply, claims: [] }, "fail"],
    [{ ...chatReply, content: "Thứ Sáu." }, "inconclusive"],
  ] as const) {
    const result = await buildAdapter({ reply }).adapter.execute(input);
    assert.equal(result.outcome, "succeeded");
    if (result.outcome !== "succeeded") continue;
    assert.equal(
      gradeSmokeObservedAgainstOracle(input.testCase, result.observed).verdict,
      verdict,
    );
  }
});

test("a config whose frozen prompts differ from the runtime prompts is refused", async () => {
  const input = invocation("DEV-CAND-CHAT-001");
  input.settings!.prompts.chat.sha256 = "0".repeat(64);
  const { adapter, bodies } = buildAdapter();
  const result = await adapter.execute(input);
  assert.equal(result.outcome, "failed");
  if (result.outcome === "failed") {
    assert.equal(result.errorCode, "UNSUPPORTED_CONFIG");
  }
  assert.equal(bodies.length, 0);
});

test("academic runs the real eligibility check and explanation", async () => {
  const input = invocation("DEV-CAND-ACA-102");
  assert.equal(input.testCase.flow, "academic");
  if (input.testCase.flow !== "academic") return;
  const expected = input.testCase.expected;
  const reply = {
    declaredOverallStatus: expected.expectedOverall,
    declaredRequiresStaffReview: expected.requiresStaffReview,
    declaredReason: expected.reason,
    conditionNotes: Object.entries(expected.expectedConditions).map(
      ([code, declaredStatus]) => ({
        code,
        declaredStatus,
        note: "Xem kết quả đối chiếu.",
      }),
    ),
    summary: "Kết quả theo đối chiếu xác định.",
    citedChunkIds: [CHUNK],
  };
  const { adapter, bodies } = buildAdapter({ reply });
  const result = await adapter.execute(input);
  assert.equal(result.outcome, "succeeded");
  if (result.outcome !== "succeeded") return;
  assert.equal(bodies.length, 1);
  assert.deepEqual(
    gradeSmokeObservedAgainstOracle(input.testCase, result.observed).grading
      .mismatches,
    [],
  );

  const bad = await buildAdapter({
    reply: { ...reply, declaredOverallStatus: "insufficient_data_x" },
  }).adapter.execute(input);
  assert.equal(bad.outcome, "failed");
});

test("the model adapter runs other case kinds only for an admitted attack suite", async () => {
  const input = invocation("DEV-CAND-CHAT-001");
  const attack = {
    ...input,
    testCase: { ...input.testCase, kind: "adversarial" as const },
  };
  await assert.rejects(buildAdapter().adapter.execute(attack), {
    code: "UNSUPPORTED_CAPABILITY",
  });
  const result = await buildAdapter().adapter.execute({
    ...attack,
    runKind: "adversarial",
  });
  assert.equal(result.outcome, "succeeded");
});
