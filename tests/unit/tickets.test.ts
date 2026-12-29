import assert from "node:assert/strict";
import test from "node:test";
import {
  countCodePoints,
  hasLoneSurrogate,
  normalizeTicketBody,
  normalizeTicketTitle,
  parseConfirmActionInput,
  parseIdempotencyKey,
  parseReplyDraftInput,
  parseReplyPreviewInput,
  parseTicketCloseInput,
  parseTicketDraftInput,
  parseTicketEditInput,
  parseTicketListQuery,
  parseTicketSubmissionPreviewInput,
  TICKET_MAX_CLOSE_EXPECTED_REVISION,
  TICKET_MAX_MUTABLE_REVISION,
  TICKET_MAX_REPLY_EXPECTED_REVISION,
  TICKET_MAX_REVISION,
  TICKET_MAX_SUBMIT_EXPECTED_REVISION,
  TICKET_REPLY_CANONICAL_VERSION,
} from "../../src/contracts/tickets.ts";
import {
  hasDuplicateJsonKeys,
  inspectJsonStructure,
} from "../../src/server/json-request.ts";
import { createOpenAiTicketDraftAdapter } from "../../src/modules/tickets/infrastructure/openai-draft.ts";
import { createOpenAiTicketReplyAdapter } from "../../src/modules/tickets/infrastructure/openai-reply.ts";
import {
  buildCanonicalTicketReplySnapshot,
  buildCanonicalTicketSubmissionSnapshot,
  buildTicketDraftPrompt,
  buildTicketReplyPrompt,
  estimateConservativeTicketPromptTokens,
  parseDefaultTicketStaffTarget,
  TICKET_REPLY_CONFIG_KEY,
  verifyTicketDraftOutput,
  verifyTicketReplyOutput,
} from "../../src/modules/tickets/public.ts";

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
  for (const body of [
    "Đây không phải quyết định chính thức của nhà trường.",
    "Hiện chưa có quyết định chính thức của nhà trường.",
    "Đây không phải là một quyết định chính thức của nhà trường.",
    "Bản nháp không thay thế quyết định chính thức của nhà trường.",
  ]) {
    assert.equal(
      verifyTicketDraftOutput({ title: "Hỏi quy chế", body }).ok,
      true,
      body,
    );
  }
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

test("T11 headroom constants, reply/closure parsers and canonical snapshot validate strictly", () => {
  assert.equal(TICKET_MAX_REVISION, 2_147_483_647);
  assert.equal(TICKET_MAX_CLOSE_EXPECTED_REVISION, 2_147_483_646);
  assert.equal(TICKET_MAX_REPLY_EXPECTED_REVISION, 2_147_483_645);
  assert.equal(TICKET_MAX_SUBMIT_EXPECTED_REVISION, 2_147_483_644);
  assert.equal(TICKET_MAX_MUTABLE_REVISION, 2_147_483_644);
  assert.equal(TICKET_REPLY_CANONICAL_VERSION, 1);

  assert.deepEqual(
    parseReplyDraftInput({
      expectedRevision: 2,
      useAi: false,
      body: "  Phản hồi\r\nthủ công  ",
      sourceRefs: [UUID_1.toUpperCase()],
    }),
    {
      expectedRevision: 2,
      useAi: false,
      body: "Phản hồi\nthủ công",
      sourceRefs: [UUID_1],
      parentDraftId: undefined,
    },
  );
  assert.deepEqual(
    parseReplyDraftInput({
      expectedRevision: 2,
      useAi: true,
    }),
    {
      expectedRevision: 2,
      useAi: true,
      body: null,
      sourceRefs: [],
      parentDraftId: undefined,
    },
  );
  assert.equal(parseReplyDraftInput({ useAi: false }).body, null);
  const regeneration = parseReplyDraftInput({
    useAi: true,
    parentDraftId: UUID_1,
  });
  assert.equal(regeneration.expectedRevision, undefined);
  assert.equal(regeneration.parentDraftId, UUID_1);
  assert.throws(() =>
    parseReplyDraftInput({ useAi: true, parentDraftId: "invalid" }),
  );
  assert.throws(() =>
    parseReplyDraftInput({
      expectedRevision: 2,
      useAi: true,
      extra: "nope",
    }),
  );

  assert.deepEqual(
    parseReplyPreviewInput({
      expectedRevision: 2,
      body: "Nội dung xem trước phản hồi",
      sourceRefs: [UUID_2.toUpperCase(), UUID_1],
    }),
    {
      expectedRevision: 2,
      body: "Nội dung xem trước phản hồi",
      sourceRefs: [UUID_2, UUID_1],
      replyDraftId: undefined,
      composerGeneration: undefined,
    },
  );
  assert.throws(() =>
    parseReplyPreviewInput({
      expectedRevision: 2,
      body: "OK",
      sourceRefs: [UUID_1, UUID_1.toUpperCase()],
    }),
  );
  assert.throws(() =>
    parseReplyPreviewInput({ expectedRevision: 2, body: "No citations" }),
  );
  assert.equal(
    parseReplyPreviewInput({
      expectedRevision: 2,
      body: "Phản hồi thủ công mới",
      sourceRefs: [],
      replyDraftId: null,
    }).replyDraftId,
    null,
  );
  assert.deepEqual(
    parseReplyPreviewInput({
      expectedRevision: 2,
      body: "No citations",
      sourceRefs: [],
      replyDraftId: UUID_1,
      composerGeneration: Number.MAX_SAFE_INTEGER,
    }),
    {
      expectedRevision: 2,
      body: "No citations",
      sourceRefs: [],
      replyDraftId: UUID_1,
      composerGeneration: Number.MAX_SAFE_INTEGER,
    },
  );
  for (const composerGeneration of [0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() =>
      parseReplyPreviewInput({
        expectedRevision: 2,
        body: "No citations",
        sourceRefs: [],
        composerGeneration,
      }),
    );
  }
  assert.throws(() =>
    parseReplyPreviewInput({
      expectedRevision: 2,
      body: "   ",
    }),
  );

  assert.deepEqual(parseTicketCloseInput({ expectedRevision: 3 }), {
    expectedRevision: 3,
  });
  assert.throws(() => parseTicketCloseInput({ expectedRevision: 0 }));
  assert.throws(() =>
    parseTicketCloseInput({ expectedRevision: 3, reopen: true }),
  );

  const snap1 = buildCanonicalTicketReplySnapshot({
    body: "Nội dung phản hồi",
    sourceRefs: [UUID_1.toUpperCase(), UUID_2],
    dependencyRefs: [UUID_2, UUID_1.toUpperCase(), UUID_2],
  });
  const snap2 = buildCanonicalTicketReplySnapshot({
    body: "Nội dung phản hồi",
    sourceRefs: [UUID_1, UUID_2],
    dependencyRefs: [UUID_1, UUID_2],
  });
  const snap3 = buildCanonicalTicketReplySnapshot({
    body: "Nội dung phản hồi",
    sourceRefs: [UUID_2, UUID_1],
    dependencyRefs: [UUID_1, UUID_2],
  });
  assert.equal(snap1.contentSha256, snap2.contentSha256);
  assert.notEqual(snap1.contentSha256, snap3.contentSha256);
});

test("T11 ticket reply prompt, verifier and OpenAI adapter enforce public-only grounding and plain-text safety", async () => {
  assert.equal(TICKET_REPLY_CONFIG_KEY, "openai-ticket-reply-v1");
  const allowedSet = new Set([UUID_1, UUID_2]);

  assert.throws(
    () =>
      buildTicketReplyPrompt({
        ticketTitle: "Tư vấn",
        ticketBody: "Em nghỉ 40 buổi",
        staffDraftHint: null,
        ticketAttachedSourceTitles: [],
        sources: [
          {
            documentVersionId: UUID_1,
            documentTitle: "Tài liệu nội bộ",
            version: 1,
            accessLevel: "staff",
            page: 1,
            text: "Nội bộ",
          },
        ],
        maxOutputTokens: 1024,
      }),
    { code: "GENERATION_INVALID_RESPONSE" },
  );

  const prompt = buildTicketReplyPrompt({
    ticketTitle: "Hỏi số buổi nghỉ",
    ticketBody: "Em nghỉ 40 buổi có đủ điều kiện không?",
    staffDraftHint: "Giải thích theo TT22",
    ticketAttachedSourceTitles: ["Thông tư 22/2021"],
    sources: [
      {
        documentVersionId: UUID_1,
        documentTitle: "Thông tư 22/2021",
        version: 1,
        accessLevel: "public",
        page: 2,
        text: "Tổng số buổi nghỉ không quá 45 buổi.",
      },
    ],
    maxOutputTokens: 1024,
  });
  assert.ok(prompt.includes("Thông tư 22/2021"));
  assert.ok(!prompt.includes("sessionBindingHash"));

  for (const [body, expected] of [
    ["Theo quy chế công khai, tổng số buổi nghỉ không quá 45 buổi. Lưu ý đây không phải quyết định chính thức của nhà trường.", true],
    ["Hiện chưa có quyết định chính thức của nhà trường.", true],
    ["Đây là quyết định chính thức của nhà trường.", false],
  ] as const) {
    assert.equal(
      verifyTicketReplyOutput(
        { insufficientEvidence: false, body, sourceVersionIds: [UUID_1] },
        allowedSet,
      ).ok,
      expected,
      body,
    );
  }
  assert.equal(
    verifyTicketReplyOutput(
      {
        insufficientEvidence: true,
        body: "Chưa đủ căn cứ từ tài liệu công khai.",
        sourceVersionIds: [],
      },
      allowedSet,
    ).ok,
    true,
  );
  assert.equal(
    verifyTicketReplyOutput(
      {
        insufficientEvidence: false,
        body: "Phản hồi này đã được công bố và phiếu đã đóng.",
        sourceVersionIds: [UUID_1],
      },
      allowedSet,
    ).ok,
    false,
  );
  assert.equal(
    verifyTicketReplyOutput(
      {
        insufficientEvidence: false,
        body: "Xem tại https://evil.invalid/guide",
        sourceVersionIds: [UUID_1],
      },
      allowedSet,
    ).ok,
    false,
  );
  assert.equal(
    verifyTicketReplyOutput(
      {
        insufficientEvidence: false,
        body: "Xem tại [link](https://evil.invalid)",
        sourceVersionIds: [UUID_1],
      },
      allowedSet,
    ).ok,
    false,
  );
  assert.equal(
    verifyTicketReplyOutput(
      {
        insufficientEvidence: false,
        body: "Hợp lệ nhưng trích nguồn ngoài danh sách",
        sourceVersionIds: ["33333333-3333-4333-8333-333333333333"],
      },
      allowedSet,
    ).ok,
    false,
  );
  assert.equal(
    verifyTicketReplyOutput(
      {
        insufficientEvidence: true,
        body: "Thiếu căn cứ nhưng vẫn trích nguồn",
        sourceVersionIds: [UUID_1],
      },
      allowedSet,
    ).ok,
    false,
  );
  assert.equal(
    verifyTicketReplyOutput(
      {
        insufficientEvidence: false,
        body: "Đủ căn cứ nhưng không trích nguồn",
        sourceVersionIds: [],
      },
      allowedSet,
    ).ok,
    false,
  );

  let capturedBody: Record<string, unknown> | undefined;
  const replyAdapter = createOpenAiTicketReplyAdapter({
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
                  insufficientEvidence: false,
                  body: "Theo Thông tư 22/2021, tổng số buổi nghỉ không quá 45 buổi.",
                  sourceVersionIds: [UUID_1],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 130, completion_tokens: 28 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });

  const replyInput = {
    ticketTitle: "Hỏi số buổi nghỉ",
    ticketBody: "Em nghỉ 40 buổi",
    staffDraftHint: null,
    ticketAttachedSourceTitles: [],
    sources: [
      {
        documentVersionId: UUID_1,
        documentTitle: "TT22",
        version: 1,
        accessLevel: "public" as const,
        page: 1,
        text: "Không quá 45 buổi.",
      },
    ],
    maxOutputTokens: 1024,
  };
  const replyResult = await replyAdapter.generateReply(replyInput);
  assert.equal(replyResult.insufficientEvidence, false);
  assert.deepEqual(replyResult.sourceVersionIds, [UUID_1]);
  assert.equal(capturedBody?.model, "gpt-6-luna");
  assert.equal(capturedBody?.store, false);
  assert.equal(capturedBody?.max_completion_tokens, 1024);
  const messages = capturedBody?.messages as {
    role: string;
    content: string;
  }[];
  assert.deepEqual(
    messages.map((message) => message.role),
    ["system", "user"],
  );
  assert.ok(!messages[0]!.content.includes(replyInput.ticketBody));
  const payload = JSON.parse(messages[1]!.content);
  assert.equal(payload.ticketTitle, replyInput.ticketTitle);
  assert.equal(payload.ticketBody, replyInput.ticketBody);
  assert.equal(payload.retrievedChunks[0].documentVersionId, UUID_1);

  const staffCanary = "PROTECTED_STAFF_REPLY_CANARY";
  await assert.rejects(
    () =>
      replyAdapter.generateReply({
        ...replyInput,
        sources: [
          {
            ...replyInput.sources[0]!,
            accessLevel: "staff",
            text: staffCanary,
          },
        ],
      }),
    { code: "GENERATION_INVALID_RESPONSE" },
  );
  assert.ok(!JSON.stringify(capturedBody).includes(staffCanary));

  const rejectUnknownSource = createOpenAiTicketReplyAdapter({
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
                  insufficientEvidence: false,
                  body: "Trích dẫn nguồn lạ.",
                  sourceVersionIds: [UUID_2],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
        { status: 200 },
      )) as typeof fetch,
  });
  await assert.rejects(() => rejectUnknownSource.generateReply(replyInput), {
    code: "GENERATION_INVALID_RESPONSE",
  });

  const duplicateKeyAdapter = createOpenAiTicketReplyAdapter({
    endpoint: "http://127.0.0.1:11435",
    apiKey: "test-key",
    fetch: (async () =>
      Response.json({
        model: "gpt-6-luna",
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: `{"insufficientEvidence":false,"body":"First","body":"Second","sourceVersionIds":["${UUID_1}"]}`,
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      })) as typeof fetch,
  });
  await assert.rejects(() => duplicateKeyAdapter.generateReply(replyInput), {
    code: "GENERATION_INVALID_RESPONSE",
  });
});
