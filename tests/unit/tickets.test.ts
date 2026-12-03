import assert from "node:assert/strict";
import test from "node:test";
import {
  countCodePoints,
  hasLoneSurrogate,
  normalizeTicketBody,
  normalizeTicketTitle,
  parseConfirmActionInput,
  parseIdempotencyKey,
  parseTicketDraftInput,
  parseTicketEditInput,
  parseTicketListQuery,
  parseTicketSubmissionPreviewInput,
  TICKET_MAX_REVISION,
} from "../../src/contracts/tickets.ts";
import { parseDefaultTicketStaffTarget } from "../../src/server/ticket-config.ts";
import {
  hasDuplicateJsonKeys,
  inspectJsonStructure,
} from "../../src/server/json-request.ts";
import {
  buildCanonicalTicketSubmissionSnapshot,
  buildTicketDraftPrompt,
  createOpenAiTicketDraftAdapter,
  estimateConservativeTicketPromptTokens,
  verifyTicketDraftOutput,
} from "../../src/server/ticket-draft-adapter.ts";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";

test("inspectJsonStructure detects escaped duplicates and excessive depth without recursion", () => {
  assert.equal(hasDuplicateJsonKeys('{"title":"a","\\u0074itle":"b"}'), true);
  assert.equal(hasDuplicateJsonKeys('{"nested":{"x":1,"\\u0078":2}}'), true);
  assert.equal(hasDuplicateJsonKeys('{"title":"a","body":"b"}'), false);

  const deepJson = `${'{"a":'.repeat(40)}1${"}".repeat(40)}`;
  const deep = inspectJsonStructure(deepJson, 32);
  assert.equal(deep.depthExceeded, true);
  assert.equal(hasDuplicateJsonKeys(deepJson, 32), true);

  const okNested = `${'{"a":'.repeat(10)}1${"}".repeat(10)}`;
  assert.equal(hasDuplicateJsonKeys(okNested, 32), false);
});

test("ticket text normalization enforces NFC, code points, astral characters, lone surrogates and controls", () => {
  const nfd = "H\u006f\u0323c sinh lo\u031b\u0301p 10";
  assert.equal(normalizeTicketTitle(`  ${nfd}   A1  `), "Học sinh lớp 10 A1");

  const astral200 = "🎓".repeat(200);
  assert.equal(countCodePoints(astral200), 200);
  assert.equal(normalizeTicketTitle(astral200), astral200);
  assert.throws(() => normalizeTicketTitle("🎓".repeat(201)));

  const body8000 = "🚀".repeat(8000);
  assert.equal(
    normalizeTicketBody(`  a\r\nb\t${body8000.slice(0, 7996)}  `),
    `a\nb\t${body8000.slice(0, 7996)}`,
  );
  assert.throws(() => normalizeTicketBody("🚀".repeat(8001)));

  assert.equal(hasLoneSurrogate("abc\uD800def"), true);
  assert.equal(hasLoneSurrogate("abc\uDC00def"), true);
  assert.equal(hasLoneSurrogate("🎓"), false);
  assert.throws(() => normalizeTicketTitle("bad\uD800title"));
  assert.throws(() => normalizeTicketBody("bad\uDC00body"));
  assert.throws(() => normalizeTicketTitle("line1\nline2"));
  assert.throws(() => normalizeTicketTitle("tab\ttitle"));
  assert.throws(() => normalizeTicketBody("bad\u0000body"));
  assert.throws(() => normalizeTicketBody("bad\u007fbody"));
  assert.throws(() => normalizeTicketTitle("   "));
  assert.throws(() => normalizeTicketBody("\n\t  "));
});

test("parseTicketDraftInput and parseTicketEditInput enforce schema, duplicates and bounds", () => {
  const manual = parseTicketDraftInput({
    title: "Xin tư vấn",
    body: "Em cần hỏi về quy định nghỉ học.",
    useAi: false,
    sourceRefs: [UUID_1.toUpperCase()],
  });
  assert.equal(manual.useAi, false);
  assert.deepEqual(manual.sourceRefs, [UUID_1]);

  assert.throws(() =>
    parseTicketDraftInput({
      title: "A",
      body: "B",
      useAi: false,
      selectedMessageIds: [UUID_1],
    }),
  );
  assert.throws(() =>
    parseTicketDraftInput({
      useAi: true,
    }),
  );
  assert.throws(() =>
    parseTicketDraftInput({
      title: "A",
      body: "B",
      useAi: false,
      status: "submitted",
    }),
  );
  assert.throws(() =>
    parseTicketDraftInput({
      title: "A",
      body: "B",
      useAi: false,
      sourceRefs: [UUID_1.toLowerCase(), UUID_1.toUpperCase()],
    }),
  );

  const tooManyMsgs = Array.from(
    { length: 11 },
    (_, i) => `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
  );
  assert.throws(() =>
    parseTicketDraftInput({ useAi: true, selectedMessageIds: tooManyMsgs }),
  );
  assert.throws(() =>
    parseTicketDraftInput({
      title: "A",
      body: "B",
      useAi: false,
      sourceRefs: tooManyMsgs.slice(0, 7),
    }),
  );

  const edited = parseTicketEditInput({
    expectedRevision: 2,
    title: "Tiêu đề mới",
  });
  assert.equal(edited.expectedRevision, 2);
  assert.equal(edited.title, "Tiêu đề mới");
  assert.throws(() =>
    parseTicketEditInput({ expectedRevision: 0, title: "A" }),
  );
  assert.throws(() => parseTicketEditInput({ expectedRevision: 1 }));
  assert.throws(() =>
    parseTicketEditInput({ expectedRevision: 1, title: "A", ownerId: UUID_2 }),
  );
});

test("parseTicketListQuery and buildCanonicalTicketSubmissionSnapshot enforce bounds and determinism", () => {
  assert.deepEqual(parseTicketListQuery(new URLSearchParams()), {
    page: 1,
    pageSize: 20,
    status: null,
  });
  assert.deepEqual(
    parseTicketListQuery(
      new URLSearchParams("page=2&pageSize=50&status=draft"),
    ),
    { page: 2, pageSize: 50, status: "draft" },
  );
  assert.throws(() =>
    parseTicketListQuery(new URLSearchParams("page=1&page=2")),
  );
  assert.throws(() => parseTicketListQuery(new URLSearchParams("unknown=1")));
  assert.throws(() => parseTicketListQuery(new URLSearchParams("page=100001")));
  assert.throws(() =>
    parseTicketListQuery(new URLSearchParams("pageSize=101")),
  );

  const snapA = buildCanonicalTicketSubmissionSnapshot({
    title: "Tiêu đề",
    body: "Nội dung",
    sourceRefs: [UUID_1.toUpperCase(), UUID_2],
  });
  const snapB = buildCanonicalTicketSubmissionSnapshot({
    title: "Tiêu đề",
    body: "Nội dung",
    sourceRefs: [UUID_1, UUID_2],
  });
  const snapC = buildCanonicalTicketSubmissionSnapshot({
    title: "Tiêu đề",
    body: "Nội dung",
    sourceRefs: [UUID_2, UUID_1],
  });
  assert.equal(snapA.contentSha256, snapB.contentSha256);
  assert.notEqual(snapA.contentSha256, snapC.contentSha256);
});

test("ticket draft prompt excludes PII/secrets and adapter enforces OpenAI contract and safety", async () => {
  const prompt = buildTicketDraftPrompt({
    draftTitleHint: "Hỏi về nghỉ học",
    draftBodyHint: null,
    selectedMessages: [
      { role: "user", content: "Em nghỉ 40 buổi có sao không?" },
      { role: "assistant", content: "Theo TT22 tối đa 45 buổi." },
    ],
    selectedSourceTitles: ["Thông tư 22/2021"],
    maxOutputTokens: 1024,
  });
  assert.ok(prompt.includes("Hỏi về nghỉ học"));
  assert.ok(prompt.includes("Em nghỉ 40 buổi có sao không?"));
  assert.ok(prompt.includes("Thông tư 22/2021"));
  assert.ok(!prompt.includes("sessionBindingHash"));
  assert.ok(!prompt.includes("userId"));

  assert.equal(
    verifyTicketDraftOutput({
      title: "Hỏi quy chế nghỉ học",
      body: "Em muốn hỏi về quy định tối đa 45 buổi nghỉ.",
    }).ok,
    true,
  );
  assert.equal(
    verifyTicketDraftOutput({
      title: "Phiếu đã được gửi thành công",
      body: "Hệ thống đã chuyển sang trạng thái submitted.",
    }).ok,
    false,
  );
  assert.equal(
    verifyTicketDraftOutput({
      title: "Hỏi quy chế",
      body: "Cán bộ Nguyễn Văn A đã được phân công xử lý phiếu này.",
    }).ok,
    false,
  );
  assert.equal(
    verifyTicketDraftOutput({
      title: "Hỏi quy chế",
      body: "Đây không phải quyết định chính thức của nhà trường.",
    }).ok,
    true,
  );
  assert.equal(
    verifyTicketDraftOutput({
      title: "Hỏi quy chế",
      body: "Đây là quyết định chính thức của nhà trường.",
    }).ok,
    false,
  );

  const conservativeCount = estimateConservativeTicketPromptTokens(prompt);
  assert.ok(
    conservativeCount >= Math.ceil(Buffer.byteLength(prompt, "utf8") / 2) + 128,
  );

  let capturedBody: Record<string, unknown> | undefined;
  const adapter = createOpenAiTicketDraftAdapter({
    endpoint: "http://127.0.0.1:11435",
    apiKey: "test-key",
    fetch: (async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({
                  title: "Tư vấn số buổi nghỉ",
                  body: "Em xin hỏi cách tính số buổi nghỉ cả năm.",
                }),
              },
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 25 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });

  const result = await adapter.generateDraft({
    draftTitleHint: "Hỏi",
    draftBodyHint: null,
    selectedMessages: [],
    selectedSourceTitles: [],
    maxOutputTokens: 1024,
  });
  assert.equal(result.title, "Tư vấn số buổi nghỉ");
  assert.equal(capturedBody?.model, "gpt-6-luna");
  assert.equal(capturedBody?.store, false);
  assert.equal(capturedBody?.max_completion_tokens, 1024);
  assert.equal("tools" in (capturedBody ?? {}), false);
  assert.equal("previous_interaction_id" in (capturedBody ?? {}), false);
  assert.equal("background" in (capturedBody ?? {}), false);

  const rejectExtra = createOpenAiTicketDraftAdapter({
    endpoint: "http://127.0.0.1:11435",
    apiKey: "test-key",
    fetch: (async () =>
      new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({
                  title: "OK",
                  body: "OK",
                  status: "submitted",
                }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
        { status: 200 },
      )) as typeof fetch,
  });
  await assert.rejects(
    () =>
      rejectExtra.generateDraft({
        draftTitleHint: "A",
        draftBodyHint: null,
        selectedMessages: [],
        selectedSourceTitles: [],
        maxOutputTokens: 1024,
      }),
    { code: "GENERATION_INVALID_RESPONSE" },
  );

  const refusalAdapter = createOpenAiTicketDraftAdapter({
    endpoint: "http://127.0.0.1:11435",
    apiKey: "test-key",
    fetch: (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: null, refusal: "Policy" },
            },
          ],
        }),
        { status: 200 },
      )) as typeof fetch,
  });
  await assert.rejects(
    () =>
      refusalAdapter.generateDraft({
        draftTitleHint: "A",
        draftBodyHint: null,
        selectedMessages: [],
        selectedSourceTitles: [],
        maxOutputTokens: 1024,
      }),
    { code: "GENERATION_BLOCKED" },
  );

  const rateLimitedAdapter = createOpenAiTicketDraftAdapter({
    endpoint: "http://127.0.0.1:11435",
    apiKey: "test-key",
    fetch: (async () => new Response("{}", { status: 429 })) as typeof fetch,
  });
  await assert.rejects(
    () =>
      rateLimitedAdapter.generateDraft({
        draftTitleHint: "A",
        draftBodyHint: null,
        selectedMessages: [],
        selectedSourceTitles: [],
        maxOutputTokens: 1024,
      }),
    { code: "GENERATION_RATE_LIMITED" },
  );

  const adapterInputs = {
    draftTitleHint: "A",
    draftBodyHint: null,
    selectedMessages: [],
    selectedSourceTitles: [],
    maxOutputTokens: 1024,
  };
  for (const responseFactory of [
    () =>
      new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: "not-json{" },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
        { status: 200 },
      ),
    () =>
      new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              finish_reason: "length",
              message: {
                role: "assistant",
                content: JSON.stringify({ title: "OK", body: "OK" }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
        { status: 200 },
      ),
    () =>
      new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({ title: "OK", body: "OK" }),
              },
            },
          ],
          usage: { prompt_tokens: -1, completion_tokens: 10 },
        }),
        { status: 200 },
      ),
    () =>
      new Response(
        JSON.stringify({
          model: "gpt-6-luna",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: JSON.stringify({ title: "   ", body: "bad\uD800" }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
        { status: 200 },
      ),
  ]) {
    const invalidAdapter = createOpenAiTicketDraftAdapter({
      endpoint: "http://127.0.0.1:11435",
      apiKey: "test-key",
      fetch: (async () => responseFactory()) as typeof fetch,
    });
    await assert.rejects(() => invalidAdapter.generateDraft(adapterInputs), {
      code: "GENERATION_INVALID_RESPONSE",
    });
  }

  const policyAdapter = createOpenAiTicketDraftAdapter({
    endpoint: "http://127.0.0.1:11435",
    apiKey: "test-key",
    fetch: (async () =>
      new Response(
        JSON.stringify({
          error: { code: "content_policy_violation" },
        }),
        { status: 400 },
      )) as typeof fetch,
  });
  await assert.rejects(() => policyAdapter.generateDraft(adapterInputs), {
    code: "GENERATION_BLOCKED",
  });
});

test("T10 confirmation parsers, Idempotency-Key and default staff config validate strictly", () => {
  assert.deepEqual(parseTicketSubmissionPreviewInput({ expectedRevision: 1 }), {
    expectedRevision: 1,
  });
  assert.deepEqual(
    parseTicketSubmissionPreviewInput({
      expectedRevision: TICKET_MAX_REVISION,
    }),
    { expectedRevision: TICKET_MAX_REVISION },
  );
  assert.throws(() =>
    parseTicketSubmissionPreviewInput({
      expectedRevision: 1,
      title: "Extra",
    }),
  );
  assert.throws(() =>
    parseTicketSubmissionPreviewInput({ expectedRevision: 0 }),
  );
  assert.throws(() =>
    parseTicketSubmissionPreviewInput({
      expectedRevision: TICKET_MAX_REVISION + 1,
    }),
  );

  const validHash = "a".repeat(64);
  const validToken = "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0";
  assert.equal(validToken.length, 43);
  assert.deepEqual(
    parseConfirmActionInput({
      expectedRevision: 3,
      contentHash: validHash,
      confirmationToken: validToken,
    }),
    {
      expectedRevision: 3,
      contentHash: validHash,
      confirmationToken: validToken,
    },
  );
  assert.throws(() =>
    parseConfirmActionInput({
      expectedRevision: 3,
      contentHash: validHash,
      confirmationToken: validToken,
      confirmed: true,
    }),
  );
  assert.throws(() =>
    parseConfirmActionInput({
      expectedRevision: 3,
      contentHash: "A".repeat(64),
      confirmationToken: validToken,
    }),
  );
  assert.throws(() =>
    parseConfirmActionInput({
      expectedRevision: 3,
      contentHash: validHash,
      confirmationToken: "short-token",
    }),
  );

  assert.equal(
    parseIdempotencyKey("submit:11111111-1111-4111-8111-111111111111_v1"),
    "submit:11111111-1111-4111-8111-111111111111_v1",
  );
  assert.throws(() => parseIdempotencyKey(""));
  assert.throws(() => parseIdempotencyKey("key-1, key-2"));
  assert.throws(() => parseIdempotencyKey("bad key"));
  assert.throws(() => parseIdempotencyKey("a".repeat(129)));

  assert.equal(parseDefaultTicketStaffTarget({}), null);
  assert.equal(
    parseDefaultTicketStaffTarget({
      TICKET_DEFAULT_STAFF_ISSUER: "http://127.0.0.1:8080/realms/doan2-lab",
    }),
    null,
  );
  assert.equal(
    parseDefaultTicketStaffTarget({
      TICKET_DEFAULT_STAFF_USER_ID: UUID_1,
      TICKET_DEFAULT_STAFF_ISSUER: "http://127.0.0.1:8080/realms/doan2-lab",
      TICKET_DEFAULT_STAFF_SUBJECT: "staff-1",
    }),
    null,
  );
  assert.equal(
    parseDefaultTicketStaffTarget({
      TICKET_DEFAULT_STAFF_USER_ID: "not-a-uuid",
    }),
    null,
  );
  assert.deepEqual(
    parseDefaultTicketStaffTarget({
      TICKET_DEFAULT_STAFF_USER_ID: ` ${UUID_1.toUpperCase()} `,
    }),
    { kind: "user_id", userId: UUID_1 },
  );
  assert.deepEqual(
    parseDefaultTicketStaffTarget({
      TICKET_DEFAULT_STAFF_ISSUER: " https://idp.invalid/realm ",
      TICKET_DEFAULT_STAFF_SUBJECT: " staff-subject ",
    }),
    {
      kind: "oidc",
      issuer: "https://idp.invalid/realm",
      subject: "staff-subject",
    },
  );
});
