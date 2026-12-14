import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { GenerationError } from "../../src/contracts/ai.ts";
import {
  answerQuestion,
  createConversation,
  getConversation,
} from "../../src/server/composition/chat.ts";
import { GenerationPermitPool } from "../../src/server/generation-permits.ts";

test("no evidence persists a safe answer without calling generation", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({ connectionString: adminUrl });
  const pool = new Pool({ connectionString: runtimeUrl });
  const issuer = `https://answer.invalid/${randomUUID()}`;
  const now = new Date();
  t.after(async () => {
    await admin.query(
      "DELETE FROM public.chat_citations WHERE message_id IN (SELECT m.id FROM public.chat_messages m JOIN public.chat_conversations c ON c.id=m.conversation_id JOIN public.users u ON u.id=c.owner_id WHERE u.issuer=$1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.chat_messages WHERE conversation_id IN (SELECT id FROM public.chat_conversations WHERE owner_id IN (SELECT id FROM public.users WHERE issuer=$1))",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.chat_turns WHERE conversation_id IN (SELECT id FROM public.chat_conversations WHERE owner_id IN (SELECT id FROM public.users WHERE issuer=$1))",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.chat_conversations WHERE owner_id IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await pool.end();
    await admin.end();
  });
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);
  const user = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.users (issuer,subject,display_name,created_at) VALUES ($1,'a','A',$2) RETURNING id",
      [issuer, now],
    )
  ).rows[0].id;
  const ctx = {
    actor: { id: user, role: "staff" as const },
    sessionBindingHash: "fixture",
    requestId: randomUUID(),
    now,
  };
  const conversation = await createConversation(ctx, {}, { pool });
  let called = 0;
  const services = {
    pool,
    now: () => now,
    permits: new GenerationPermitPool(),
    retrieve: async (
      _ctx: unknown,
      _query: unknown,
      _date: unknown,
      _services: unknown,
      policy: unknown,
    ) => {
      assert.deepEqual(policy, { externalPublicOnly: true });
      return [];
    },
    generator: {
      countTokens: async () => {
        called++;
        return 1;
      },
      generate: async () => {
        called++;
        throw new Error("must not call");
      },
    },
  };
  const answer = await answerQuestion(
    ctx,
    conversation.id,
    { content: "Question" },
    services,
  );
  assert.equal(answer.status, "insufficient_evidence");
  assert.equal(called, 0);
  assert.equal(
    (await getConversation(ctx, conversation.id, { pool })).messages.length,
    2,
  );
  const document = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.documents (title,created_by,created_at) VALUES ('Public',$1,$2) RETURNING id",
      [user, now],
    )
  ).rows[0].id;
  const version = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.document_versions (document_id,version,status,access_level,source_url,original_filename,media_type,byte_length,sha256,storage_key,created_by,created_at,index_model,index_dimensions,index_chunk_count,index_manifest_sha256,indexed_at,published_by,published_at) VALUES ($1,1,'published','public','https://example.test','a.txt','text/plain',1,$2,$3,$4,$5,'gemini-embedding-2',1024,1,$2,$5,$4,$5) RETURNING id`,
      [document, "a".repeat(64), randomUUID(), user, now],
    )
  ).rows[0].id;
  const chunk = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.chunks (document_version_id,chunk_index,text,sha256) VALUES ($1,0,'evidence',$2) RETURNING id",
      [version, "a".repeat(64)],
    )
  ).rows[0].id;
  const source = {
    chunkId: chunk,
    documentVersionId: version,
    documentTitle: "Public",
    accessLevel: "public" as const,
    text: "evidence",
    page: null,
    score: 1,
  };
  const valid = {
    ...services,
    retrieve: async () => [source],
    generator: {
      countTokens: async () => 10,
      generate: async () => ({
        status: "answered" as const,
        content: "Supported answer",
        citationChunkIds: [chunk],
        inputTokens: 10,
        outputTokens: 3,
        modelId: "gemini-3.1-flash-lite",
      }),
    },
  };
  const answered = await answerQuestion(
    ctx,
    conversation.id,
    { content: "Next question" },
    valid,
  );
  assert.equal(answered.status, "answered");
  assert.equal(answered.citations[0].chunkId, chunk);
  const latency = (
    await admin.query<{ latency_ms: number | null }>(
      "SELECT latency_ms FROM public.chat_messages WHERE id=$1",
      [answered.id],
    )
  ).rows[0].latency_ms;
  assert.equal(typeof latency, "number");
  assert.ok(latency !== null && latency >= 0);
  const bad = {
    ...valid,
    generator: {
      ...valid.generator,
      generate: async () => ({
        status: "answered" as const,
        content: "Untrusted",
        citationChunkIds: [randomUUID()],
        inputTokens: 1,
        outputTokens: 1,
        modelId: "gemini-3.1-flash-lite",
      }),
    },
  };
  const rejected = await answerQuestion(
    ctx,
    conversation.id,
    { content: "Invalid" },
    bad,
  );
  assert.equal(rejected.status, "error");
  assert.doesNotMatch(rejected.content, /Untrusted/);
  let providerCalls = 0;
  const staffSource = {
    ...valid,
    retrieve: async () => [{ ...source, accessLevel: "staff" as const }],
    generator: {
      countTokens: async () => {
        providerCalls++;
        return 1;
      },
      generate: async () => {
        providerCalls++;
        return valid.generator.generate();
      },
    },
  };
  assert.equal(
    (
      await answerQuestion(
        ctx,
        conversation.id,
        { content: "Staff source" },
        staffSource,
      )
    ).status,
    "error",
  );
  assert.equal(providerCalls, 0);
  const invalidCount = {
    ...valid,
    generator: {
      countTokens: async () => NaN,
      generate: async () => {
        providerCalls++;
        return valid.generator.generate();
      },
    },
  };
  assert.equal(
    (
      await answerQuestion(
        ctx,
        conversation.id,
        { content: "Invalid count" },
        invalidCount,
      )
    ).status,
    "error",
  );
  assert.equal(providerCalls, 0);
  const hold = services.permits.acquire();
  const hold2 = services.permits.acquire();
  const hold3 = services.permits.acquire();
  await assert.rejects(
    answerQuestion(ctx, conversation.id, { content: "Busy" }, services),
    { code: "CHAT_CAPACITY" },
  );
  hold?.();
  hold2?.();
  hold3?.();
  const blocked = {
    ...valid,
    generator: {
      ...valid.generator,
      generate: async () => {
        throw new GenerationError("GENERATION_BLOCKED");
      },
    },
  };
  assert.equal(
    (
      await answerQuestion(
        ctx,
        conversation.id,
        { content: "Blocked" },
        blocked,
      )
    ).status,
    "blocked",
  );
  let unblock!: () => void;
  let started!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  const wait = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const slow = {
    ...valid,
    generator: {
      ...valid.generator,
      generate: async () => {
        started();
        await wait;
        return {
          status: "answered" as const,
          content: "Answer",
          citationChunkIds: [chunk],
          inputTokens: 1,
          outputTokens: 1,
          modelId: "gemini-3.1-flash-lite",
        };
      },
    },
  };
  const running = answerQuestion(
    ctx,
    conversation.id,
    { content: "First" },
    slow,
  );
  await startedPromise;
  try {
    await assert.rejects(
      answerQuestion(ctx, conversation.id, { content: "Second" }, slow),
      { code: "CHAT_BUSY" },
    );
  } finally {
    unblock();
  }
  assert.equal((await running).status, "answered");
  const old = new Date(now.getTime() - 180000);
  const stale = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.chat_turns (conversation_id,turn_number,status,started_at) VALUES ($1,100,'pending',$2) RETURNING id",
      [conversation.id, old],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO public.chat_messages (turn_id,conversation_id,role,content,created_at) VALUES ($1,$2,'user','Old question',$3)",
    [stale, conversation.id, old],
  );
  assert.equal(
    (
      await answerQuestion(
        ctx,
        conversation.id,
        { content: "After stale" },
        services,
      )
    ).status,
    "insufficient_evidence",
  );
  assert.equal(
    (
      await admin.query("SELECT status FROM public.chat_turns WHERE id=$1", [
        stale,
      ])
    ).rows[0].status,
    "error",
  );
  const secondChunk = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.chunks (document_version_id,chunk_index,text,sha256) VALUES ($1,1,'other',$2) RETURNING id",
      [version, "b".repeat(64)],
    )
  ).rows[0].id;
  const sizes: [number, number][] = [];
  const budget = {
    ...valid,
    retrieve: async () => [
      source,
      { ...source, chunkId: secondChunk, score: 0.5 },
    ],
    generator: {
      countTokens: async (request: {
        history: readonly unknown[];
        sources: readonly unknown[];
      }) => {
        sizes.push([request.history.length, request.sources.length]);
        return request.history.length || request.sources.length > 1
          ? 12001
          : 100;
      },
      generate: valid.generator.generate,
    },
  };
  assert.equal(
    (await answerQuestion(ctx, conversation.id, { content: "Budget" }, budget))
      .status,
    "answered",
  );
  assert.ok(sizes[0][0] > 0);
  assert.deepEqual(sizes.slice(-2), [
    [0, 2],
    [0, 1],
  ]);
  await assert.rejects(
    answerQuestion(
      ctx,
      conversation.id,
      { content: "x".repeat(4001) },
      services,
    ),
    { code: "INVALID_INPUT" },
  );
  const concurrent = await Promise.all(
    Array.from({ length: 4 }, () => createConversation(ctx, {}, { pool })),
  );
  let entered = 0;
  let allEntered!: () => void;
  let finish!: () => void;
  const allReady = new Promise<void>((resolve) => {
    allEntered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const parallel = {
    ...valid,
    generator: {
      ...valid.generator,
      generate: async () => {
        entered++;
        if (entered === 3) allEntered();
        await gate;
        return valid.generator.generate();
      },
    },
  };
  const requests = concurrent
    .slice(0, 3)
    .map((c) => answerQuestion(ctx, c.id, { content: "Parallel" }, parallel));
  await allReady;
  try {
    await assert.rejects(
      answerQuestion(ctx, concurrent[3].id, { content: "Fourth" }, parallel),
      { code: "CHAT_CAPACITY" },
    );
  } finally {
    finish();
  }
  assert.deepEqual(
    (await Promise.all(requests)).map((a) => a.status),
    ["answered", "answered", "answered"],
  );
  const singlePool = new Pool({
    connectionString: runtimeUrl,
    max: 1,
    connectionTimeoutMillis: 1000,
  });
  try {
    const single = { ...valid, pool: singlePool };
    assert.equal(
      (
        await answerQuestion(
          ctx,
          conversation.id,
          { content: "Single connection" },
          single,
        )
      ).status,
      "answered",
    );
  } finally {
    await singlePool.end();
  }
  const oversized = {
    ...valid,
    generator: { ...valid.generator, countTokens: async () => 13000 },
  };
  await assert.rejects(
    answerQuestion(
      ctx,
      conversation.id,
      { content: "Too many tokens" },
      oversized,
    ),
    { code: "INVALID_INPUT" },
  );
  const fresh = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.chat_turns (conversation_id,turn_number,status,started_at) VALUES ($1,200,'pending',$2) RETURNING id",
      [conversation.id, now],
    )
  ).rows[0].id;
  await assert.rejects(
    answerQuestion(ctx, conversation.id, { content: "Pending" }, services),
    { code: "CHAT_BUSY" },
  );
  await admin.query(
    "UPDATE public.chat_turns SET status='error',finished_at=$2 WHERE id=$1",
    [fresh, now],
  );
  const timeout = {
    ...valid,
    generator: {
      ...valid.generator,
      generate: async () => {
        throw new GenerationError("GENERATION_UNAVAILABLE");
      },
    },
  };
  assert.equal(
    (
      await answerQuestion(
        ctx,
        conversation.id,
        { content: "Timeout" },
        timeout,
      )
    ).status,
    "error",
  );

  await t.test(
    "retrieval failure stores one safe error and the next turn can recover",
    async () => {
      const isolated = await createConversation(ctx, {}, { pool });
      let calls = 0;
      const failed = await answerQuestion(
        ctx,
        isolated.id,
        { content: "Lỗi retrieval giả lập" },
        {
          ...valid,
          retrieve: async () => {
            throw new Error("fixture-only-private-diagnostic");
          },
          generator: {
            countTokens: async () => {
              calls++;
              return 1;
            },
            generate: async () => {
              calls++;
              return valid.generator.generate();
            },
          },
        },
      );
      assert.equal(failed.status, "error");
      assert.equal(calls, 0);
      assert.deepEqual(failed.citations, []);
      const persisted = await getConversation(ctx, isolated.id, { pool });
      assert.equal(persisted.messages.length, 2);
      assert.ok(
        !JSON.stringify(persisted).includes("fixture-only-private-diagnostic"),
      );
      const recovered = await answerQuestion(
        ctx,
        isolated.id,
        { content: "Thử lượt mới" },
        valid,
      );
      assert.equal(recovered.status, "answered");
      const turns = await admin.query(
        "SELECT turn_number,status FROM public.chat_turns WHERE conversation_id=$1 ORDER BY turn_number",
        [isolated.id],
      );
      assert.deepEqual(turns.rows, [
        { turn_number: 1, status: "error" },
        { turn_number: 2, status: "completed" },
      ]);
    },
  );

  await t.test(
    "a clarification is persisted without fabricated citations",
    async () => {
      const isolated = await createConversation(ctx, {}, { pool });
      const clarification = await answerQuestion(
        ctx,
        isolated.id,
        { content: "Hỏi chưa rõ" },
        {
          ...valid,
          generator: {
            ...valid.generator,
            generate: async () => ({
              ...(await valid.generator.generate()),
              status: "needs_clarification" as const,
              content: "Bạn hỏi năm học nào?",
              citationChunkIds: [],
            }),
          },
        },
      );
      assert.equal(clarification.status, "needs_clarification");
      assert.equal(clarification.content, "Bạn hỏi năm học nào?");
      assert.deepEqual(clarification.citations, []);
      assert.equal(clarification.redacted, false);
      assert.deepEqual(
        (await getConversation(ctx, isolated.id, { pool })).messages[1],
        clarification,
      );
    },
  );

  await t.test(
    "the 12000-token boundary generates once and caps context at six best sources",
    async () => {
      const isolated = await createConversation(ctx, {}, { pool });
      const sources = Array.from({ length: 7 }, (_, i) => ({
        ...source,
        chunkId: i === 6 ? chunk : randomUUID(),
        score: i / 10,
      }));
      let counted = 0;
      let generated = 0;
      const bounded = await answerQuestion(
        ctx,
        isolated.id,
        { content: "Biên token" },
        {
          ...valid,
          retrieve: async () => sources,
          generator: {
            countTokens: async (request) => {
              counted++;
              assert.deepEqual(
                request.sources.map((s) => s.score),
                [0.6, 0.5, 0.4, 0.3, 0.2, 0.1],
              );
              assert.equal(request.maxOutputTokens, 1024);
              return 12000;
            },
            generate: async () => {
              generated++;
              return {
                ...(await valid.generator.generate()),
                inputTokens: 12000,
              };
            },
          },
        },
      );
      assert.equal(bounded.status, "answered");
      assert.equal(counted, 1);
      assert.equal(generated, 1);
    },
  );

  await t.test(
    "discards replies over the reported token budget without retrying",
    async () => {
      for (const usage of [
        { inputTokens: 12001, outputTokens: 1 },
        { inputTokens: 12000, outputTokens: 1025 },
      ]) {
        const isolated = await createConversation(ctx, {}, { pool });
        let calls = 0;
        const answer = await answerQuestion(
          ctx,
          isolated.id,
          { content: "Biên usage" },
          {
            ...valid,
            generator: {
              countTokens: async () => 218,
              async generate() {
                calls++;
                return {
                  ...(await valid.generator.generate()),
                  ...usage,
                  content: "Unaccepted model text",
                };
              },
            },
          },
        );
        assert.equal(answer.status, "error");
        assert.deepEqual(answer.citations, []);
        assert.notEqual(answer.content, "Unaccepted model text");
        assert.equal(calls, 1);
        const stored = await admin.query(
          "SELECT error_code, input_tokens, output_tokens FROM public.chat_messages WHERE id=$1",
          [answer.id],
        );
        assert.deepEqual(stored.rows[0], {
          error_code: "GENERATION_BUDGET_EXCEEDED",
          input_tokens: usage.inputTokens,
          output_tokens: usage.outputTokens,
        });
      }
    },
  );

  await t.test(
    "question limits count normalized Unicode code points before creating a turn",
    async () => {
      const isolated = await createConversation(ctx, {}, { pool });
      for (const content of ["\u2003\t\n", "text\0text", "😀".repeat(4001)])
        await assert.rejects(
          answerQuestion(ctx, isolated.id, { content }, services),
          { code: "INVALID_INPUT" },
        );
      assert.deepEqual(
        (await getConversation(ctx, isolated.id, { pool })).messages,
        [],
      );
      const question = "😀".repeat(4000);
      const result = await answerQuestion(
        ctx,
        isolated.id,
        { content: ` \n${question}\t ` },
        {
          ...services,
          retrieve: async (_context, normalized) => {
            assert.equal(normalized, question);
            return [];
          },
        },
      );
      assert.equal(result.status, "insufficient_evidence");
      assert.equal(
        (await getConversation(ctx, isolated.id, { pool })).messages[0].content,
        question,
      );
    },
  );

  await t.test(
    "a source restricted during generation hides the returned answer immediately",
    async () => {
      const isolated = await createConversation(ctx, {}, { pool });
      try {
        const redacted = await answerQuestion(
          ctx,
          isolated.id,
          { content: "Quyền thay đổi" },
          {
            ...valid,
            generator: {
              ...valid.generator,
              generate: async () => {
                await admin.query(
                  "UPDATE public.document_versions SET access_level='staff' WHERE id=$1",
                  [version],
                );
                return valid.generator.generate();
              },
            },
          },
        );
        assert.equal(redacted.redacted, true);
        assert.deepEqual(redacted.citations, []);
        assert.ok(!redacted.content.includes("Supported answer"));
        assert.deepEqual(
          (await getConversation(ctx, isolated.id, { pool })).messages[1],
          redacted,
        );
      } finally {
        await admin.query(
          "UPDATE public.document_versions SET access_level='public' WHERE id=$1",
          [version],
        );
      }
    },
  );
});
