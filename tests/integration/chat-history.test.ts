import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  createConversation,
  getConversation,
  getSafeHistory,
  listConversations,
} from "../../src/server/composition/chat.ts";

test("conversation history is private and paginates deterministically", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({ connectionString: adminUrl });
  const pool = new Pool({ connectionString: runtimeUrl });
  const issuer = `https://history.invalid/${randomUUID()}`;
  const now = new Date("2026-11-16T00:00:00Z");
  t.after(async () => {
    await admin.query(
      `DELETE FROM public.chat_citations WHERE message_id IN (SELECT m.id FROM public.chat_messages m JOIN public.chat_conversations c ON c.id=m.conversation_id JOIN public.users u ON u.id=c.owner_id WHERE u.issuer=$1)`,
      [issuer],
    );
    await admin.query(
      `DELETE FROM public.chat_messages WHERE conversation_id IN (SELECT c.id FROM public.chat_conversations c JOIN public.users u ON u.id=c.owner_id WHERE u.issuer=$1)`,
      [issuer],
    );
    await admin.query(
      `DELETE FROM public.chat_turns WHERE conversation_id IN (SELECT c.id FROM public.chat_conversations c JOIN public.users u ON u.id=c.owner_id WHERE u.issuer=$1)`,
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
  const users = await admin.query<{ id: string }>(
    "INSERT INTO public.users (issuer,subject,display_name,created_at) VALUES ($1,'a','A',$2),($1,'b','B',$2) RETURNING id",
    [issuer, now],
  );
  const ctx = (id: string) => ({
    actor: { id, role: "student" as const },
    sessionBindingHash: "fixture",
    requestId: randomUUID(),
    now,
  });
  const owner = ctx(users.rows[0].id);
  const other = ctx(users.rows[1].id);
  const created = await createConversation(owner, {}, { pool });
  assert.equal(created.title, "Hội thoại mới");
  assert.equal(
    (
      await createConversation(
        other,
        { title: "  ho\u0300a   bình  " },
        { pool },
      )
    ).title,
    "hòa bình",
  );
  await assert.rejects(
    createConversation(owner, { title: "x".repeat(201) }, { pool }),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(createConversation(owner, { title: "   " }, { pool }), {
    code: "INVALID_INPUT",
  });
  assert.equal(
    (await getConversation(owner, created.id, { pool })).id,
    created.id,
  );
  await assert.rejects(getConversation(other, created.id, { pool }), {
    code: "NOT_FOUND",
  });
  for (let i = 0; i < 21; i++)
    await createConversation(owner, { title: `  Name ${i}  ` }, { pool });
  await admin.query(
    `UPDATE public.chat_conversations c SET updated_at = $2::timestamptz + (ranked.n * interval '1 microsecond') FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM public.chat_conversations WHERE owner_id=$1) ranked WHERE c.id=ranked.id`,
    [owner.actor.id, now],
  );
  const first = await listConversations(owner, undefined, { pool });
  assert.equal(first.items.length, 20);
  assert.ok(first.nextCursor);
  const second = await listConversations(owner, first.nextCursor, { pool });
  assert.equal(second.items.length, 2);
  assert.equal(
    new Set([...first.items, ...second.items].map((x) => x.id)).size,
    22,
  );
  await assert.rejects(listConversations(owner, "invalid", { pool }), {
    code: "INVALID_INPUT",
  });

  const document = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.documents (title,created_by,created_at) VALUES ('Public source',$1,$2) RETURNING id",
      [owner.actor.id, now],
    )
  ).rows[0].id;
  const version = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.document_versions (document_id,version,status,access_level,source_url,original_filename,media_type,byte_length,sha256,storage_key,created_by,created_at,index_model,index_dimensions,index_chunk_count,index_manifest_sha256,indexed_at,published_by,published_at) VALUES ($1,1,'published','public','https://example.test','a.txt','text/plain',1,$2,$3,$4,$5,'gemini-embedding-2',1024,1,$2,$5,$4,$5) RETURNING id`,
      [document, "a".repeat(64), randomUUID(), owner.actor.id, now],
    )
  ).rows[0].id;
  const chunk = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.chunks (document_version_id,chunk_index,text,sha256) VALUES ($1,0,'source',$2) RETURNING id",
      [version, "a".repeat(64)],
    )
  ).rows[0].id;
  const turn = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.chat_turns (conversation_id,turn_number,status,started_at,finished_at) VALUES ($1,1,'completed',$2,$2) RETURNING id",
      [created.id, now],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO public.chat_messages (turn_id,conversation_id,role,content,created_at) VALUES ($1,$2,'user','Question',$3)",
    [turn, created.id, now],
  );
  const message = (
    await admin.query<{ id: string }>(
      "INSERT INTO public.chat_messages (turn_id,conversation_id,role,status,content,model_id,config_key,created_at) VALUES ($1,$2,'assistant','answered','Secret answer','model','config',$3) RETURNING id",
      [turn, created.id, now],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO public.chat_citations (message_id,ordinal,chunk_id) VALUES ($1,1,$2)",
    [message, chunk],
  );
  let history = await getConversation(owner, created.id, { pool });
  assert.equal(history.messages[1].content, "Secret answer");
  assert.equal(history.messages[1].citations[0].documentTitle, "Public source");
  assert.deepEqual(
    (await getSafeHistory(owner, created.id, { pool })).map((m) => m.content),
    ["Question", "Secret answer"],
  );
  await t.test(
    "a source not yet effective hides the whole answer until its start boundary",
    async () => {
      const starts = new Date(now.getTime() + 1);
      await admin.query(
        "UPDATE public.document_versions SET effective_from=$2 WHERE id=$1",
        [version, starts],
      );
      const hidden = await getConversation(owner, created.id, { pool });
      assert.equal(hidden.messages[0].content, "Question");
      assert.equal(hidden.messages[1].redacted, true);
      assert.deepEqual(hidden.messages[1].citations, []);
      assert.ok(!JSON.stringify(hidden).includes("Secret answer"));
      assert.deepEqual(await getSafeHistory(owner, created.id, { pool }), []);
      const effective = await getConversation(
        { ...owner, now: starts },
        created.id,
        { pool },
      );
      assert.equal(effective.messages[1].redacted, false);
      assert.equal(effective.messages[1].content, "Secret answer");
      await admin.query(
        "UPDATE public.document_versions SET effective_from=NULL WHERE id=$1",
        [version],
      );
    },
  );
  for (const [access, status, expires] of [
    ["staff", "published", null],
    ["public", "published", now],
    ["public", "revoked", null],
  ] as const) {
    await admin.query(
      "UPDATE public.document_versions SET access_level=$2,status=$3,effective_to=$4,revoked_by=CASE WHEN $3='revoked' THEN $5::uuid ELSE NULL END,revoked_at=CASE WHEN $3='revoked' THEN $6::timestamptz ELSE NULL END WHERE id=$1",
      [version, access, status, expires, owner.actor.id, now],
    );
    history = await getConversation(owner, created.id, { pool });
    assert.equal(history.messages[1].redacted, true);
    assert.deepEqual(history.messages[1].citations, []);
    assert.doesNotMatch(history.messages[1].content, /Secret answer/);
    assert.deepEqual(await getSafeHistory(owner, created.id, { pool }), []);
  }
  await admin.query("DELETE FROM public.chat_citations WHERE message_id=$1", [
    message,
  ]);
  history = await getConversation(owner, created.id, { pool });
  assert.equal(history.messages[1].redacted, true);
  assert.deepEqual(await getSafeHistory(owner, created.id, { pool }), []);
  for (let n = 2; n <= 13; n++) {
    const next = (
      await admin.query<{ id: string }>(
        "INSERT INTO public.chat_turns (conversation_id,turn_number,status,started_at,finished_at) VALUES ($1,$2,'completed',$3,$3) RETURNING id",
        [created.id, n, now],
      )
    ).rows[0].id;
    await admin.query(
      "INSERT INTO public.chat_messages (turn_id,conversation_id,role,content,created_at) VALUES ($1,$2,'user',$3,$4)",
      [next, created.id, `Q${n}`, now],
    );
    await admin.query(
      "INSERT INTO public.chat_messages (turn_id,conversation_id,role,status,content,model_id,config_key,created_at) VALUES ($1,$2,'assistant','needs_clarification',$3,'model','config',$4)",
      [next, created.id, `A${n}`, now],
    );
  }
  const safeHistory = await getSafeHistory(owner, created.id, { pool });
  assert.equal(safeHistory.length, 20);
  assert.equal(safeHistory[0].content, "Q4");
  assert.equal(safeHistory.at(-1)?.content, "A13");
  await t.test(
    "recent failed and blocked turns never displace valid history pairs",
    async () => {
      for (const [n, status] of [
        [14, "error"],
        [15, "blocked"],
      ] as const) {
        const turn = (
          await admin.query<{ id: string }>(
            "INSERT INTO public.chat_turns (conversation_id,turn_number,status,started_at,finished_at) VALUES ($1,$2,$3,$4,$4) RETURNING id",
            [created.id, n, status === "error" ? "error" : "completed", now],
          )
        ).rows[0].id;
        await admin.query(
          "INSERT INTO public.chat_messages (turn_id,conversation_id,role,content,created_at) VALUES ($1,$2,'user',$3,$4)",
          [turn, created.id, `Rejected Q${n}`, now],
        );
        await admin.query(
          "INSERT INTO public.chat_messages (turn_id,conversation_id,role,status,content,error_code,created_at) VALUES ($1,$2,'assistant',$3,$4,'GENERATION_FAILED',$5)",
          [turn, created.id, status, `Rejected A${n}`, now],
        );
      }
      assert.deepEqual(
        await getSafeHistory(owner, created.id, { pool }),
        safeHistory,
      );
      assert.equal(
        (await getConversation(owner, created.id, { pool })).messages.length,
        30,
      );
    },
  );
});
