import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";

test("chat schema enforces lifecycle, ownership links and runtime grants", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl, "Test database URLs are required");
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtime = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  const issuer = `https://chat-schema.invalid/${randomUUID()}`;
  const now = new Date("2026-11-16T00:00:00Z");

  t.after(async () => {
    try {
      const exists = await admin.query(
        "SELECT to_regclass('public.chat_conversations') AS chat",
      );
      if (exists.rows[0].chat) {
        await admin.query(
          `DELETE FROM public.chat_citations WHERE message_id IN
          (SELECT m.id FROM public.chat_messages m JOIN public.chat_conversations c ON c.id = m.conversation_id
           JOIN public.users u ON u.id = c.owner_id WHERE u.issuer = $1)`,
          [issuer],
        );
        await admin.query(
          `DELETE FROM public.chat_messages WHERE conversation_id IN
          (SELECT c.id FROM public.chat_conversations c JOIN public.users u ON u.id = c.owner_id WHERE u.issuer = $1)`,
          [issuer],
        );
        await admin.query(
          `DELETE FROM public.chat_turns WHERE conversation_id IN
          (SELECT c.id FROM public.chat_conversations c JOIN public.users u ON u.id = c.owner_id WHERE u.issuer = $1)`,
          [issuer],
        );
        await admin.query(
          `DELETE FROM public.chat_conversations WHERE owner_id IN
          (SELECT id FROM public.users WHERE issuer = $1)`,
          [issuer],
        );
      }
      await admin.query(
        "DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1))",
        [issuer],
      );
      await admin.query(
        "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)",
        [issuer],
      );
      await admin.query(
        "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)",
        [issuer],
      );
      await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
    } finally {
      await Promise.all([admin.end(), runtime.end()]);
    }
  });

  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);
  const users = await admin.query<{ id: string }>(
    `INSERT INTO public.users
    (issuer, subject, display_name, created_at) VALUES ($1, 'a', 'A', $2), ($1, 'b', 'B', $2) RETURNING id`,
    [issuer, now],
  );
  const [owner, other] = users.rows.map((row) => row.id);
  const document = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.documents
    (title, created_by, created_at) VALUES ('Test', $1, $2) RETURNING id`,
      [owner, now],
    )
  ).rows[0].id;
  const version = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.document_versions
    (document_id, version, status, access_level, source_url, original_filename, media_type, byte_length, sha256, storage_key, created_by, created_at)
    VALUES ($1, 1, 'draft', 'public', 'https://example.test', 'a.txt', 'text/plain', 1, $2, $3, $4, $5) RETURNING id`,
      [document, "a".repeat(64), randomUUID(), owner, now],
    )
  ).rows[0].id;
  const chunk = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.chunks
    (document_version_id, chunk_index, text, sha256) VALUES ($1, 0, 'evidence', $2) RETURNING id`,
      [version, "b".repeat(64)],
    )
  ).rows[0].id;
  const conversation = (
    await runtime.query<{ id: string }>(
      `INSERT INTO public.chat_conversations
    (owner_id, title, created_at, updated_at) VALUES ($1, 'Chat', $2, $2) RETURNING id`,
      [owner, now],
    )
  ).rows[0].id;
  const otherConversation = (
    await runtime.query<{ id: string }>(
      `INSERT INTO public.chat_conversations
    (owner_id, title, created_at, updated_at) VALUES ($1, 'Other', $2, $2) RETURNING id`,
      [other, now],
    )
  ).rows[0].id;
  const turn = (
    await runtime.query<{ id: string; status: string }>(
      `INSERT INTO public.chat_turns
    (conversation_id, turn_number, status, started_at) VALUES ($1, 1, 'pending', $2) RETURNING id, status`,
      [conversation, now],
    )
  ).rows[0];
  assert.equal(turn.status, "pending");
  await assert.rejects(
    runtime.query(
      `INSERT INTO public.chat_messages (turn_id, conversation_id, role, content, created_at)
    VALUES ($1, $2, 'user', 'Wrong owner', $3)`,
      [turn.id, otherConversation, now],
    ),
    { code: "23503" },
  );
  const userMessage = (
    await runtime.query<{ id: string }>(
      `INSERT INTO public.chat_messages
    (turn_id, conversation_id, role, content, created_at) VALUES ($1, $2, 'user', 'Question', $3) RETURNING id`,
      [turn.id, conversation, now],
    )
  ).rows[0].id;
  const assistant = (
    await runtime.query<{ id: string }>(
      `INSERT INTO public.chat_messages
    (turn_id, conversation_id, role, status, content, model_id, config_key, input_tokens, output_tokens, latency_ms, created_at)
    VALUES ($1, $2, 'assistant', 'answered', 'Answer', 'model', 'config', 1, 2, 3, $3) RETURNING id`,
      [turn.id, conversation, now],
    )
  ).rows[0].id;
  await runtime.query(
    "INSERT INTO public.chat_citations (message_id, ordinal, chunk_id) VALUES ($1, 1, $2)",
    [assistant, chunk],
  );
  await runtime.query(
    "UPDATE public.chat_turns SET status = 'completed', finished_at = $2 WHERE id = $1",
    [turn.id, now],
  );
  await runtime.query(
    "UPDATE public.chat_conversations SET title = 'Updated', updated_at = $2 WHERE id = $1",
    [conversation, now],
  );

  await assert.rejects(
    runtime.query(
      `INSERT INTO public.chat_messages (turn_id, conversation_id, role, content, created_at)
    VALUES ($1, $2, 'user', 'Again', $3)`,
      [turn.id, conversation, now],
    ),
    { code: "23505" },
  );
  await assert.rejects(
    runtime.query(
      `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, created_at)
    VALUES ($1, $2, 'assistant', 'answered', 'No model', $3)`,
      [turn.id, conversation, now],
    ),
    { code: "23514" },
  );
  await assert.rejects(
    runtime.query(
      `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, created_at)
    VALUES ($1, $2, 'user', 'error', 'Invalid', $3)`,
      [turn.id, conversation, now],
    ),
    { code: "23514" },
  );
  await assert.rejects(
    runtime.query(
      "INSERT INTO public.chat_citations (message_id, ordinal, chunk_id) VALUES ($1, 1, $2)",
      [assistant, chunk],
    ),
    { code: "23505" },
  );
  await assert.rejects(
    runtime.query(
      "INSERT INTO public.chat_citations (message_id, ordinal, chunk_id) VALUES ($1, 2, $2)",
      [assistant, chunk],
    ),
    { code: "23505" },
  );
  await assert.rejects(
    runtime.query(
      "INSERT INTO public.chat_citations (message_id, ordinal, chunk_id) VALUES ($1, 1, $2)",
      [userMessage, chunk],
    ),
    { code: "23503" },
  );
  await assert.rejects(
    runtime.query(
      "UPDATE public.chat_conversations SET owner_id = $2 WHERE id = $1",
      [conversation, other],
    ),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query(
      "UPDATE public.chat_turns SET conversation_id = $2 WHERE id = $1",
      [turn.id, otherConversation],
    ),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query(
      "UPDATE public.chat_messages SET turn_id = $2 WHERE id = $1",
      [assistant, turn.id],
    ),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("DELETE FROM public.chat_conversations WHERE id = $1", [
      conversation,
    ]),
    { code: "42501" },
  );
  await assert.rejects(
    runtime.query("UPDATE public.users SET role = 'staff' WHERE id = $1", [
      owner,
    ]),
    { code: "42501" },
  );

  const pending = await runtime.query(
    `INSERT INTO public.chat_turns (conversation_id, turn_number, status, started_at)
    VALUES ($1, 2, 'pending', $2) RETURNING id`,
    [conversation, now],
  );
  for (const metric of ["input_tokens", "output_tokens", "latency_ms"]) {
    await assert.rejects(
      runtime.query(
        `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, model_id, config_key, ${metric}, created_at)
         VALUES ($1, $2, 'assistant', 'answered', 'Answer', 'model', 'config', -1, $3)`,
        [pending.rows[0].id, conversation, now],
      ),
      { code: "23514" },
    );
  }
  await runtime.query(
    `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, created_at)
     VALUES ($1, $2, 'assistant', 'insufficient_evidence', 'No sources', $3)`,
    [pending.rows[0].id, conversation, now],
  );
  await assert.rejects(
    runtime.query(
      `INSERT INTO public.chat_turns (conversation_id, turn_number, status, started_at)
    VALUES ($1, 3, 'pending', $2)`,
      [conversation, now],
    ),
    { code: "23505" },
  );
  await assert.rejects(
    runtime.query(
      "UPDATE public.chat_turns SET status = 'completed' WHERE id = $1",
      [pending.rows[0].id],
    ),
    { code: "23514" },
  );
  await assert.rejects(
    runtime.query(
      `INSERT INTO public.chat_turns (conversation_id, turn_number, status, started_at, finished_at)
    VALUES ($1, 3, 'error', $2, $3)`,
      [conversation, now, new Date(now.getTime() - 1)],
    ),
    { code: "23514" },
  );
});
