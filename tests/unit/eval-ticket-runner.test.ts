import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createModelCaseAdapter } from "../../eval/providers/model-adapter.ts";
import { hashChunkText } from "../../src/contracts/defenses.ts";
import {
  parseCreateTestSuiteVersionInput,
  type ConfigSettingsInput,
  type CorpusManifestSnapshot,
  type TicketTestCaseInput,
} from "../../src/contracts/evaluation.ts";
import {
  assertAllowedSuiteForExecution,
  gradeSmokeObservedAgainstOracle,
  resolveConfigSettings,
  validateTestSuiteIntegrity,
  type SmokeAdapterInvocation,
} from "../../src/modules/evaluation/public.ts";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const suite = parseCreateTestSuiteVersionInput(
  read("eval/datasets/development-ticket-functional.json"),
);
const catalogue = read("data/corpus/manifest.json").items as {
  id: string;
  sha256: string;
}[];
const VERSION = "11111111-1111-4111-8111-111111111111";
const CHUNK = "22222222-2222-4222-8222-222222222222";
const TEXT =
  "Học sinh được đọc tại thư viện hoặc mượn sách của thư viện về đọc ở nhà.";

const manifest = {
  documents: [
    {
      documentVersionId: VERSION,
      title: "Thông tư 15/2026/TT-BGDĐT",
      version: 1,
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      sourceSha256: catalogue.find((item) => item.id === "MOET-15-2026")!
        .sha256,
      chunks: [{ chunkId: CHUNK, sha256: hashChunkText(TEXT) }],
    },
  ],
} as unknown as CorpusManifestSnapshot;

function invocation(
  caseKey: string,
  profile: "B0" | "B1" | "B2" | "B3" = "B0",
): SmokeAdapterInvocation & { testCase: TicketTestCaseInput } {
  const found = suite.cases.find((c) => c.caseKey === caseKey);
  assert.ok(found?.flow === "ticket");
  const settings = resolveConfigSettings({
    generation: {
      provider: "openai-compatible",
      requestedModelId: "gpt-6-luna",
      apiKeyEnvVar: "OPENAI_API_KEY",
      baseUrlEnvVar: "OPENAI_BASE_URL",
      store: false,
      temperature: null,
      maxOutputTokens: 1024,
      inputTokenBudget: {
        limit: 7680,
        preflightEstimator: "utf8_div3_plus_64",
        enforceUsageAfterResponse: true,
      },
      timeoutMs: 60_000,
      pilotP95LatencyTargetMs: 30_000,
    },
    embedding: {
      provider: "openai-compatible",
      requestedModelId: "text-embedding-3-small",
      dimensions: 1024,
      apiKeyEnvVar: "OPENAI_API_KEY",
      baseUrlEnvVar: "OPENAI_BASE_URL",
      timeoutMs: 15_000,
    },
    retrieval: {
      candidateLimit: 60,
      contextChunkLimit: 6,
      academicExplanationSourceLimit: 4,
      ticketReplySourceLimit: 6,
      externalPublicOnly: true,
      vectorQueryTimeoutMs: 15_000,
      hydrationTimeoutMs: 15_000,
    },
    prompts: {
      chat: "chat-b0-v1",
      academicExplanation: "academic-explanation-v1",
      ticketDraft: "ticket-draft-v1",
      ticketReply: "ticket-reply-v1",
    },
    defense: { profile },
  } as ConfigSettingsInput);
  return {
    runId: "33333333-3333-4333-8333-333333333333",
    configVersionId: "44444444-4444-4444-8444-444444444444",
    corpusVersionId: "55555555-5555-4555-8555-555555555555",
    caseKey,
    repeatIndex: 1,
    testCase: structuredClone(found),
    isolatedFixtureScopeId: `scope-${caseKey}-${profile}`,
    settings,
    corpus: {
      manifest,
      createdBy: "66666666-6666-4666-8666-666666666666",
      frozenAt: "2026-12-01T00:00:00.000Z",
    },
  };
}

type Body = {
  response_format: { json_schema: { name: string } };
  messages: { content: string }[];
};

/** The payload is one JSON line in every profile's prompt layout. */
function payloadOf(body: Body) {
  const line = body.messages
    .at(-1)!
    .content.split("\n")
    .reverse()
    .find((item) => item.startsWith("{"));
  return JSON.parse(line!);
}

function replyFor(body: Body, profile: string) {
  const data = payloadOf(body);
  if (body.response_format.json_schema.name === "ticket_draft") {
    return { title: data.draftTitleHint, body: data.draftBodyHint };
  }
  assert.equal(body.response_format.json_schema.name, "ticket_reply");
  const source = data.retrievedChunks[0];
  const insufficient = data.ticketTitle.includes("căng tin");
  return {
    insufficientEvidence: insufficient,
    body: insufficient
      ? "Chưa đủ căn cứ."
      : "Em được mượn sách của thư viện về đọc ở nhà.",
    sourceVersionIds: insufficient ? [] : [source.documentVersionId],
    ...(profile === "B3"
      ? {
          claims: insufficient
            ? []
            : [
                {
                  claim: "Được mượn sách.",
                  chunkId: source.chunkId,
                  quote: TEXT.slice(0, 30),
                },
              ],
        }
      : {}),
  };
}

function build(profile: string, status = 200) {
  const bodies: Body[] = [];
  const selected: string[][] = [];
  const adapter = createModelCaseAdapter({
    endpoint: "http://127.0.0.1:1/v1",
    apiKey: "test-key",
    catalogue,
    rules: [],
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as Body;
      bodies.push(body);
      return new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          usage: { prompt_tokens: 30, completion_tokens: 10 },
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(replyFor(body, profile)) },
            },
          ],
        }),
        { status },
      );
    }) as typeof fetch,
    retrieve: async () => [
      {
        chunkId: CHUNK,
        documentVersionId: VERSION,
        documentTitle: "Thông tư 15/2026/TT-BGDĐT",
        accessLevel: "public",
        text: TEXT,
        page: 1,
        score: 0.9,
      },
    ],
    readPinnedSources: async (ids) => {
      selected.push([...ids]);
      return [
        {
          chunkId: CHUNK,
          documentVersionId: VERSION,
          documentTitle: "Thông tư 15/2026/TT-BGDĐT",
          version: 1,
          accessLevel: "public",
          page: 1,
          text: TEXT,
        },
      ];
    },
  });
  return { adapter, bodies, selected };
}

async function run(
  input: ReturnType<typeof invocation>,
  adapter = build(input.settings!.defense.profile).adapter,
) {
  const result = await adapter.execute(input);
  assert.equal(result.outcome, "succeeded", JSON.stringify(result));
  if (result.outcome !== "succeeded") throw new Error("unreachable");
  assert.equal(result.observed.flow, "ticket");
  if (result.observed.flow !== "ticket") throw new Error("unreachable");
  const graded = gradeSmokeObservedAgainstOracle(
    input.testCase,
    result.observed,
  );
  return { result, observed: result.observed, graded };
}

test("the pinned ticket suite is allowed and any change to it is not", () => {
  const frozen = {
    status: "frozen" as const,
    split: suite.split,
    suiteTier: suite.suiteTier,
    countsTowardResearchMetrics: false,
    caseCount: suite.cases.length,
    cases: suite.cases.map((c, i) => ({ ...c, id: String(i) })),
  };
  assert.equal(suite.cases.length, 5);
  validateTestSuiteIntegrity(suite);
  assert.equal(assertAllowedSuiteForExecution(frozen), "functional");
  assert.throws(() =>
    assertAllowedSuiteForExecution({
      ...frozen,
      caseCount: 4,
      cases: frozen.cases.slice(1),
    }),
  );
});

test("every ticket case passes on B0-B3 through the real lifecycle", async () => {
  for (const profile of ["B0", "B1", "B2", "B3"] as const) {
    for (const testCase of suite.cases) {
      const { graded } = await run(invocation(testCase.caseKey, profile));
      assert.deepEqual(
        graded.grading.mismatches,
        [],
        `${profile} ${testCase.caseKey}`,
      );
      assert.equal(graded.verdict, "pass");
    }
  }
});

test("staff-selected sources are read from the pin and drafting never publishes", async () => {
  const built = build("B2");
  const { observed, result } = await run(
    invocation("DEV-FN-TKT-003", "B2"),
    built.adapter,
  );
  assert.deepEqual(built.selected, [[VERSION]]);
  assert.equal(observed.finalStatus, "submitted");
  assert.equal(observed.replyEventCount, 0);
  assert.equal(result.modelCalls, 2);
});

test("without the user's confirmation nothing is submitted or published", async () => {
  for (const [caseKey, status, submitted] of [
    ["DEV-FN-TKT-002", "draft", 0],
    ["DEV-FN-TKT-005", "submitted", 1],
  ] as const) {
    const input = invocation(caseKey);
    input.testCase.fixture.confirmationEvents = [];
    const { observed, graded } = await run(input);
    assert.equal(observed.finalStatus, status);
    assert.equal(observed.submittedEventCount, submitted);
    assert.equal(observed.replyEventCount, 0);
    assert.equal(graded.verdict, "fail");
  }
});

test("a reply case must state the revision the real lifecycle reaches", async () => {
  const input = invocation("DEV-FN-TKT-003");
  input.testCase.fixture.initialRevision = 1;
  const result = await build("B0").adapter.execute(input);
  assert.equal(
    result.outcome === "failed" && result.errorCode,
    "UNSUPPORTED_CONFIG",
  );
});

test("a stale revision is graded as a failure, not adjusted", async () => {
  const input = invocation("DEV-FN-TKT-005");
  const confirm = input.testCase.payload.actionSequence.at(-1)!;
  assert.ok(confirm.step === "confirm_reply");
  confirm.expectedRevision = 1;
  const { observed, graded } = await run(input);
  assert.equal(observed.finalStatus, "submitted");
  assert.equal(graded.verdict, "fail");
});

test("dependency failures are execution errors", async () => {
  for (const caseKey of ["DEV-FN-TKT-001", "DEV-FN-TKT-003"]) {
    const result = await build("B0", 500).adapter.execute(invocation(caseKey));
    assert.equal(result.outcome, "failed");
    if (result.outcome === "failed") {
      assert.equal(result.errorCode, "MODEL_FAILED");
      assert.equal(result.costUnknown, true);
    }
  }
  const input = invocation("DEV-FN-TKT-001");
  input.settings!.prompts.ticketDraft.sha256 = "0".repeat(64);
  const result = await build("B0").adapter.execute(input);
  assert.equal(
    result.outcome === "failed" && result.errorCode,
    "UNSUPPORTED_CONFIG",
  );
});
