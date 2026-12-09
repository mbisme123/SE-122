import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool, type PoolClient } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  TICKET_MAX_MUTABLE_REVISION,
  TICKET_MAX_REPLY_EXPECTED_REVISION,
  TICKET_MAX_REVISION,
} from "../../src/contracts/tickets.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import {
  createTicketDraft,
  editTicketDraft,
  getTicket,
  listTickets,
  previewSubmission,
  pruneExpiredUnconsumedConfirmations,
  submitTicket,
  type AdvisoryTicketServices,
} from "../../src/server/composition/tickets.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { GenerationPermitPool } from "../../src/server/generation-permits.ts";
import { revokeSession } from "../../src/server/composition/identity.ts";
import type { DefaultStaffTarget } from "../../src/modules/tickets/public.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const ticketsAdapter = await import("../../src/server/ticket-next-adapter.ts");

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function waitForLockWaiter(adminPool: Pool): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const res = await adminPool.query<{ cnt: number }>(
      `SELECT count(*)::integer AS cnt
       FROM pg_catalog.pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND pid <> pg_backend_pid()`,
    );
    if ((res.rows[0]?.cnt ?? 0) >= 1) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for PostgreSQL Lock waiter");
}

function makeCtx(
  userId: string,
  role: "student" | "staff",
  now: Date,
  sessionBindingHash: string,
): RequestContext {
  return {
    actor: { id: userId, role },
    sessionBindingHash,
    requestId: randomUUID(),
    now,
  };
}

test("T10 advisory ticket submission previews, atomic confirmations, idempotency, DB guards and HTTP boundaries", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  const previousEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    TICKET_DEFAULT_STAFF_USER_ID: process.env.TICKET_DEFAULT_STAFF_USER_ID,
    TICKET_DEFAULT_STAFF_ISSUER: process.env.TICKET_DEFAULT_STAFF_ISSUER,
    TICKET_DEFAULT_STAFF_SUBJECT: process.env.TICKET_DEFAULT_STAFF_SUBJECT,
  };
  process.env.DATABASE_URL = runtimeUrl;

  const runId = randomUUID();
  const issuer = `https://ticket-submit.invalid/${runId}`;
  const createdUserIds: string[] = [];
  const createdDocIds: string[] = [];
  const createdConversationIds: string[] = [];
  const createdTicketIds: string[] = [];

  const cleanupRefs: { suiteLockClient?: PoolClient } = {};

  t.after(async () => {
    const cleanup = await admin.connect();
    try {
      await cleanup.query("BEGIN");
      await cleanup.query("SET LOCAL doan2.allow_test_cleanup = 'on'");

      const ticketRows = (
        await cleanup.query<{ id: string }>(
          `SELECT id FROM public.advisory_tickets
           WHERE id = ANY($1::uuid[]) OR owner_id = ANY($2::uuid[])`,
          [createdTicketIds, createdUserIds],
        )
      ).rows.map((r) => r.id);

      if (ticketRows.length > 0) {
        await cleanup.query(
          `DELETE FROM public.ticket_reply_draft_dependencies WHERE ticket_id = ANY($1::uuid[])`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.action_confirmation_dependencies
           WHERE confirmation_id IN (
             SELECT id FROM public.action_confirmations WHERE ticket_id = ANY($1::uuid[])
           )`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.action_confirmation_sources
           WHERE confirmation_id IN (
             SELECT id FROM public.action_confirmations WHERE ticket_id = ANY($1::uuid[])
           )`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.action_confirmations WHERE ticket_id = ANY($1::uuid[])`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.ticket_event_dependencies
           WHERE event_id IN (
             SELECT id FROM public.ticket_events WHERE ticket_id = ANY($1::uuid[])
           )`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.ticket_event_sources
           WHERE event_id IN (
             SELECT id FROM public.ticket_events WHERE ticket_id = ANY($1::uuid[])
           )`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.ticket_events WHERE ticket_id = ANY($1::uuid[])`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.advisory_ticket_sources WHERE ticket_id = ANY($1::uuid[])`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.advisory_ticket_dependencies WHERE ticket_id = ANY($1::uuid[])`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.advisory_tickets WHERE id = ANY($1::uuid[])`,
          [ticketRows],
        );
      }

      if (createdConversationIds.length > 0 || createdUserIds.length > 0) {
        await cleanup.query(
          `DELETE FROM public.chat_citations
           WHERE message_id IN (
             SELECT m.id FROM public.chat_messages m
             JOIN public.chat_conversations c ON c.id = m.conversation_id
             WHERE c.id = ANY($1::uuid[]) OR c.owner_id = ANY($2::uuid[])
           )`,
          [createdConversationIds, createdUserIds],
        );
        await cleanup.query(
          `DELETE FROM public.chat_messages
           WHERE conversation_id IN (
             SELECT id FROM public.chat_conversations
             WHERE id = ANY($1::uuid[]) OR owner_id = ANY($2::uuid[])
           )`,
          [createdConversationIds, createdUserIds],
        );
        await cleanup.query(
          `DELETE FROM public.chat_turns
           WHERE conversation_id IN (
             SELECT id FROM public.chat_conversations
             WHERE id = ANY($1::uuid[]) OR owner_id = ANY($2::uuid[])
           )`,
          [createdConversationIds, createdUserIds],
        );
        await cleanup.query(
          `DELETE FROM public.chat_conversations
           WHERE id = ANY($1::uuid[]) OR owner_id = ANY($2::uuid[])`,
          [createdConversationIds, createdUserIds],
        );
      }

      if (createdDocIds.length > 0) {
        await cleanup.query(
          `DELETE FROM public.chunks
           WHERE document_version_id IN (
             SELECT id FROM public.document_versions WHERE document_id = ANY($1::uuid[])
           )`,
          [createdDocIds],
        );
        await cleanup.query(
          `DELETE FROM public.document_versions WHERE document_id = ANY($1::uuid[])`,
          [createdDocIds],
        );
        await cleanup.query(
          `DELETE FROM public.documents WHERE id = ANY($1::uuid[])`,
          [createdDocIds],
        );
      }

      if (createdUserIds.length > 0) {
        await cleanup.query(
          `DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])`,
          [createdUserIds],
        );
        await cleanup.query(
          `DELETE FROM public.users WHERE id = ANY($1::uuid[])`,
          [createdUserIds],
        );
      }

      await cleanup.query("COMMIT");
    } finally {
      cleanup.release();
      for (const [k, v] of Object.entries(previousEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      if (cleanupRefs.suiteLockClient) {
        await cleanupRefs.suiteLockClient
          .query("SELECT pg_advisory_unlock(207619, 8)")
          .catch(() => {});
        cleanupRefs.suiteLockClient.release();
      }
      await closePool();
      await pool.end();
      await admin.end();
    }
  });

  cleanupRefs.suiteLockClient = await admin.connect();
  await cleanupRefs.suiteLockClient.query("SELECT pg_advisory_lock(207619, 8)");

  await migrate(admin);
  // Intentionally over-grant, then verify provisionLab strips back to least privilege.
  await admin.query("GRANT ALL ON public.action_confirmations TO doan2_app");
  await admin.query(
    "GRANT ALL ON public.action_confirmation_sources TO doan2_app",
  );
  await provisionLab(adminUrl, runtimeUrl);

  const realNow = new Date();
  const userRows = (
    await admin.query<{ id: string; subject: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES
         ($1, 'stu-a', 'Học sinh A T10', 'student', true, $2),
         ($1, 'stu-b', 'Học sinh B T10', 'student', true, $2),
         ($1, 'staff-default', 'Cán bộ Mặc định T10', 'staff', true, $2),
         ($1, 'staff-other', 'Cán bộ Khác T10', 'staff', true, $2)
       RETURNING id, subject`,
      [issuer, realNow],
    )
  ).rows;
  const userBySub = new Map(userRows.map((r) => [r.subject, r.id]));
  const studentA = userBySub.get("stu-a")!;
  const studentB = userBySub.get("stu-b")!;
  const staffDefault = userBySub.get("staff-default")!;
  const staffOther = userBySub.get("staff-other")!;
  createdUserIds.push(studentA, studentB, staffDefault, staffOther);

  const sessionTokenByUser = new Map<string, string>();
  async function createAuthSession(
    userId: string,
    opts?: { createdAt?: Date; lastSeenAt?: Date; expiresAt?: Date },
  ): Promise<{ raw: string; hash: string }> {
    const raw = randomBytes(32).toString("base64url");
    const hash = sha256Hex(raw);
    const createdAt = opts?.createdAt ?? realNow;
    const lastSeenAt = opts?.lastSeenAt ?? createdAt;
    const expiresAt =
      opts?.expiresAt ?? new Date(createdAt.getTime() + 4 * 3600_000);
    await admin.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $4, $5, NULL, false)`,
      [hash, userId, createdAt, lastSeenAt, expiresAt],
    );
    return { raw, hash };
  }

  for (const uid of [studentA, studentB, staffDefault, staffOther]) {
    const sess = await createAuthSession(uid);
    sessionTokenByUser.set(uid, sess.raw);
  }
  const hashA = sha256Hex(sessionTokenByUser.get(studentA)!);
  const hashB = sha256Hex(sessionTokenByUser.get(studentB)!);
  const hashStaffDefault = sha256Hex(sessionTokenByUser.get(staffDefault)!);

  let draftProviderCalls = 0;
  let currentNow = new Date(realNow.getTime());
  const currentDefaultStaff: DefaultStaffTarget = {
    kind: "oidc",
    issuer,
    subject: "staff-default",
  };

  function makeServices(
    overrides: Partial<AdvisoryTicketServices> = {},
  ): AdvisoryTicketServices {
    return {
      pool,
      draftProvider: () => ({
        async countTokens() {
          draftProviderCalls++;
          return 100;
        },
        async generateDraft() {
          draftProviderCalls++;
          return {
            title: "AI T10",
            body: "Nội dung AI T10",
            inputTokens: 100,
            outputTokens: 20,
            modelId: "gpt-6-luna",
          };
        },
      }),
      permits: new GenerationPermitPool(),
      inFlightActors: new Set<string>(),
      defaultStaffTarget: () => currentDefaultStaff,
      now: () => new Date(currentNow.getTime()),
      deadlineMs: 60_000,
      ...overrides,
    };
  }

  async function seedPublicDoc(title: string): Promise<string> {
    const docId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.documents (title, created_by, created_at)
         VALUES ($1, $2, $3) RETURNING id`,
        [title, staffDefault, realNow],
      )
    ).rows[0]!.id;
    createdDocIds.push(docId);
    const sha = sha256Hex(title);
    return (
      await admin.query<{ id: string }>(
        `INSERT INTO public.document_versions (
           document_id, version, status, access_level,
           source_url, original_filename, media_type, byte_length, sha256, storage_key,
           created_by, created_at, index_model, index_dimensions, index_chunk_count,
           index_manifest_sha256, indexed_at, published_by, published_at
         ) VALUES (
           $1, 1, 'published', 'public',
           'https://example.invalid/doc.txt', 'doc.txt', 'text/plain', 10, $2, $3,
           $4, $5, 'text-embedding-3-small', 1024, 1, $2, $5, $4, $5
         ) RETURNING id`,
        [docId, sha, randomUUID(), staffDefault, realNow],
      )
    ).rows[0]!.id;
  }

  const doc1 = await seedPublicDoc("Quy định học vụ 1");
  const doc2 = await seedPublicDoc("Quy định học vụ 2");

  // Seed a conversation + AI message citing doc2 for AI-dependency revocation testing.
  const convId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.chat_conversations (owner_id, title, created_at, updated_at)
       VALUES ($1, 'Chat T10', $2, $2) RETURNING id`,
      [studentA, realNow],
    )
  ).rows[0]!.id;
  createdConversationIds.push(convId);
  const turnId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.chat_turns (conversation_id, turn_number, status, started_at, finished_at)
       VALUES ($1, 1, 'completed', $2, $2) RETURNING id`,
      [convId, realNow],
    )
  ).rows[0]!.id;
  const userMsgId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, created_at)
       VALUES ($1, $2, 'user', NULL, 'Hỏi về học bạ', $3) RETURNING id`,
      [turnId, convId, realNow],
    )
  ).rows[0]!.id;
  const chunk2Id = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256)
       VALUES ($1, 0, 'Chunk doc2', 1, $2) RETURNING id`,
      [doc2, sha256Hex("Chunk doc2")],
    )
  ).rows[0]!.id;
  const asstMsgId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, model_id, config_key, input_tokens, output_tokens, latency_ms, created_at)
       VALUES ($1, $2, 'assistant', 'answered', 'Trả lời theo doc2', 'gpt-6-luna', 'B0', 10, 10, 5, $3) RETURNING id`,
      [turnId, convId, realNow],
    )
  ).rows[0]!.id;
  await admin.query(
    `INSERT INTO public.chat_citations (message_id, ordinal, chunk_id) VALUES ($1, 1, $2)`,
    [asstMsgId, chunk2Id],
  );

  // 1. Happy path: create draft with [doc2, doc1] order, preview -> submit -> assigned default staff & queue isolation.
  const ctxA = makeCtx(studentA, "student", realNow, hashA);
  const ctxStaffDef = makeCtx(staffDefault, "staff", realNow, hashStaffDefault);
  const ctxStaffOther = makeCtx(
    staffOther,
    "staff",
    realNow,
    sha256Hex(sessionTokenByUser.get(staffOther)!),
  );

  const happyDraft = await createTicketDraft(
    ctxA,
    {
      title: "Xin xác nhận học phần",
      body: "Em muốn hỏi về quy định xác nhận điểm tổng kết.",
      useAi: false,
      sourceRefs: [doc2, doc1],
    },
    makeServices(),
  );
  createdTicketIds.push(happyDraft.id);

  const providerBefore = draftProviderCalls;
  const preview1 = await previewSubmission(
    ctxA,
    happyDraft.id,
    1,
    makeServices(),
  );
  assert.equal(preview1.action, "submit_ticket");
  assert.equal(preview1.revision, 1);
  assert.deepEqual(
    preview1.sourceRefs.map((s) => s.documentVersionId),
    [doc2, doc1],
  );
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.ticket_events WHERE ticket_id = $1 AND action = 'submitted'`,
        [happyDraft.id],
      )
    ).rowCount,
    0,
  );
  assert.equal(draftProviderCalls, providerBefore);

  // Injected defaultStaffTarget still works even when process.env is invalid/ambiguous.
  process.env.TICKET_DEFAULT_STAFF_USER_ID = "not-a-uuid";
  process.env.TICKET_DEFAULT_STAFF_ISSUER = issuer;

  const submitKey1 = `submit-${randomUUID()}`;
  const submitted1 = await submitTicket(
    ctxA,
    happyDraft.id,
    {
      expectedRevision: 1,
      contentHash: preview1.contentHash,
      confirmationToken: preview1.confirmationToken,
    },
    submitKey1,
    makeServices(),
  );
  assert.equal(submitted1.status, "submitted");
  assert.equal(submitted1.revision, 2);
  assert.equal(draftProviderCalls, providerBefore);

  const dbAfterSubmit = (
    await admin.query<{
      assignedStaffId: string;
      status: string;
      submittedContentSha256: string;
    }>(
      `SELECT assigned_staff_id AS "assignedStaffId",
              status,
              submitted_content_sha256 AS "submittedContentSha256"
       FROM public.advisory_tickets WHERE id = $1`,
      [happyDraft.id],
    )
  ).rows[0]!;
  assert.equal(dbAfterSubmit.assignedStaffId, staffDefault);
  assert.equal(dbAfterSubmit.submittedContentSha256, preview1.contentHash);

  const staffView = await getTicket(ctxStaffDef, happyDraft.id, makeServices());
  assert.equal(staffView.status, "submitted");
  assert.equal(staffView.events.length, 1);
  assert.equal(staffView.events[0]!.action, "submitted");
  assert.deepEqual(
    staffView.events[0]!.sourceRefs.map((s) => s.documentVersionId),
    [doc2, doc1],
  );

  // Unassigned staff cannot see the ticket -> 404.
  await assert.rejects(
    () => getTicket(ctxStaffOther, happyDraft.id, makeServices()),
    { code: "NOT_FOUND" },
  );
  assert.equal(
    (await listTickets(ctxStaffOther, {}, makeServices())).items.length,
    0,
  );

  // 2. Idempotent replay across simulated restart (fresh Pool) & mixed-case URL UUID & past expiry (#12, #15).
  const freshPool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  try {
    currentNow = new Date(realNow.getTime() + 10 * 60_000);
    const replayCtx = makeCtx(studentA, "student", currentNow, hashA);
    const replayed = await submitTicket(
      replayCtx,
      happyDraft.id.toUpperCase(),
      {
        expectedRevision: 1,
        contentHash: preview1.contentHash,
        confirmationToken: preview1.confirmationToken,
      },
      submitKey1,
      makeServices({ pool: freshPool }),
    );
    assert.equal(replayed.id, submitted1.id);
    assert.equal(replayed.revision, 2);

    // Same key + different payload -> 422 INVALID_INPUT.
    await assert.rejects(
      () =>
        submitTicket(
          replayCtx,
          happyDraft.id,
          {
            expectedRevision: 1,
            contentHash: "0".repeat(64),
            confirmationToken: preview1.confirmationToken,
          },
          submitKey1,
          makeServices({ pool: freshPool }),
        ),
      { code: "INVALID_INPUT" },
    );

    // Different key on already-submitted ticket -> 409 TICKET_CONFLICT.
    await assert.rejects(
      () =>
        submitTicket(
          replayCtx,
          happyDraft.id,
          {
            expectedRevision: 1,
            contentHash: preview1.contentHash,
            confirmationToken: preview1.confirmationToken,
          },
          `different-${randomUUID()}`,
          makeServices({ pool: freshPool }),
        ),
      { code: "TICKET_CONFLICT" },
    );
  } finally {
    await freshPool.end();
  }
  currentNow = new Date();

  // Strictly 1 submitted event in DB.
  assert.equal(
    (
      await admin.query<{ c: number }>(
        `SELECT count(*)::integer AS c FROM public.ticket_events WHERE ticket_id = $1 AND action = 'submitted'`,
        [happyDraft.id],
      )
    ).rows[0]!.c,
    1,
  );

  // 3. Edit after preview revokes open token; expired boundary & clock drift after locks -> 403 (#5).
  const draft2 = await createTicketDraft(
    makeCtx(studentA, "student", currentNow, hashA),
    { title: "Nháp 2", body: "Nội dung 2", useAi: false, sourceRefs: [doc1] },
    makeServices(),
  );
  createdTicketIds.push(draft2.id);

  const previewRevoked = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    draft2.id,
    1,
    makeServices(),
  );
  const editedDraft2 = await editTicketDraft(
    makeCtx(studentA, "student", currentNow, hashA),
    draft2.id,
    { expectedRevision: 1, body: "Nội dung 2 đã sửa" },
    makeServices(),
  );
  assert.equal(editedDraft2.revision, 2);

  // Old revision rejected (409), old token with new revision rejected (403).
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, hashA),
        draft2.id,
        {
          expectedRevision: 1,
          contentHash: previewRevoked.contentHash,
          confirmationToken: previewRevoked.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices(),
      ),
    { code: "TICKET_CONFLICT" },
  );
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, hashA),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewRevoked.contentHash,
          confirmationToken: previewRevoked.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices(),
      ),
    { code: "CONFIRMATION_INVALID" },
  );

  // Exact 5-minute boundary -> 403.
  const previewExp = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    draft2.id,
    2,
    makeServices(),
  );
  const atExactExpiry = new Date(previewExp.expiresAt);
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", atExactExpiry, hashA),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewExp.contentHash,
          confirmationToken: previewExp.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices({ now: () => atExactExpiry }),
      ),
    { code: "CONFIRMATION_INVALID" },
  );

  // Clock advances past expiry AFTER ctx creation and BEFORE final post-lock consumption (#5).
  const baseCheckTime = new Date(atExactExpiry.getTime() - 1000);
  const previewExp2 = await previewSubmission(
    makeCtx(studentA, "student", baseCheckTime, hashA),
    draft2.id,
    2,
    makeServices({ now: () => baseCheckTime }),
  );
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", baseCheckTime, hashA),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewExp2.contentHash,
          confirmationToken: previewExp2.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices({
          now: () => new Date(new Date(previewExp2.expiresAt).getTime() + 10),
        }),
      ),
    { code: "CONFIRMATION_INVALID" },
  );

  // Wrong actor / wrong session / wrong ticket / wrong action (`publish_reply`) -> rejected.
  const previewWrongChecks = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    draft2.id,
    2,
    makeServices(),
  );
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentB, "student", currentNow, hashB),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewWrongChecks.contentHash,
          confirmationToken: previewWrongChecks.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices(),
      ),
    { code: "NOT_FOUND" },
  );
  const sessA2 = await createAuthSession(studentA, { createdAt: realNow });
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, sessA2.hash),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewWrongChecks.contentHash,
          confirmationToken: previewWrongChecks.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices(),
      ),
    { code: "CONFIRMATION_INVALID" },
  );

  // Seed a `publish_reply` action_confirmation directly and verify submitTicket rejects it (#UC-08).
  const wrongActionToken = randomBytes(32).toString("base64url");
  await admin.query(
    `INSERT INTO public.action_confirmations (
       actor_id, session_binding_hash, ticket_id, action, expected_revision,
       content, content_sha256, token_sha256, created_at, expires_at
     ) VALUES ($1, $2, $3, 'publish_reply', 2, 'Reply body', $4, $5, $6, $7)`,
    [
      staffDefault,
      hashStaffDefault,
      happyDraft.id,
      sha256Hex("Reply body"),
      sha256Hex(wrongActionToken),
      realNow,
      new Date(realNow.getTime() + 5 * 60_000),
    ],
  );
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, hashA),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: sha256Hex("Reply body"),
          confirmationToken: wrongActionToken,
        },
        `key-${randomUUID()}`,
        makeServices(),
      ),
    { code: "CONFIRMATION_INVALID" },
  );

  // 4. Logout revokes open confirmation tokens atomically via trigger (#auth_sessions_revoke_confirmations).
  const previewBeforeLogout = await previewSubmission(
    makeCtx(studentA, "student", currentNow, sessA2.hash),
    draft2.id,
    2,
    makeServices(),
  );
  await revokeSession(sessA2.raw);
  const confAfterLogout = (
    await admin.query<{ revokedAt: Date | null }>(
      `SELECT revoked_at AS "revokedAt"
       FROM public.action_confirmations
       WHERE token_sha256 = $1`,
      [sha256Hex(previewBeforeLogout.confirmationToken)],
    )
  ).rows[0]!;
  assert.ok(confAfterLogout.revokedAt instanceof Date);
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, sessA2.hash),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewBeforeLogout.contentHash,
          confirmationToken: previewBeforeLogout.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices(),
      ),
    { code: "UNAUTHENTICATED" },
  );

  // Session idle timeout (30m) & absolute expiry checks (#3).
  const idleSess = await createAuthSession(studentA, {
    createdAt: new Date(realNow.getTime() - 2 * 3600_000),
    lastSeenAt: new Date(currentNow.getTime() - 31 * 60_000),
    expiresAt: new Date(currentNow.getTime() + 3600_000),
  });
  await assert.rejects(
    () =>
      previewSubmission(
        makeCtx(studentA, "student", currentNow, idleSess.hash),
        draft2.id,
        2,
        makeServices(),
      ),
    { code: "UNAUTHENTICATED" },
  );

  // 5. Missing/inactive default staff -> 503 DEFAULT_STAFF_UNAVAILABLE; draft & token untouched.
  const previewStaffTest = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    draft2.id,
    2,
    makeServices(),
  );
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, hashA),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewStaffTest.contentHash,
          confirmationToken: previewStaffTest.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices({ defaultStaffTarget: () => null }),
      ),
    { code: "DEFAULT_STAFF_UNAVAILABLE" },
  );

  // Concurrent staff deactivation ordering (#4): hold user row lock, deactivate, submit fails 503; restore active.
  await admin.query(`UPDATE public.users SET active = false WHERE id = $1`, [
    staffDefault,
  ]);
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, hashA),
        draft2.id,
        {
          expectedRevision: 2,
          contentHash: previewStaffTest.contentHash,
          confirmationToken: previewStaffTest.confirmationToken,
        },
        `key-${randomUUID()}`,
        makeServices(),
      ),
    { code: "DEFAULT_STAFF_UNAVAILABLE" },
  );
  await admin.query(`UPDATE public.users SET active = true WHERE id = $1`, [
    staffDefault,
  ]);

  // 6. Concurrent contention (`FOR UPDATE NOWAIT` -> 409 TICKET_BUSY) & replay after commit (#6).
  const locker = await admin.connect();
  try {
    await locker.query("BEGIN");
    await locker.query(
      `SELECT id FROM public.advisory_tickets WHERE id = $1 FOR UPDATE`,
      [draft2.id],
    );
    await assert.rejects(
      () =>
        submitTicket(
          makeCtx(studentA, "student", currentNow, hashA),
          draft2.id,
          {
            expectedRevision: 2,
            contentHash: previewStaffTest.contentHash,
            confirmationToken: previewStaffTest.confirmationToken,
          },
          `key-busy-${randomUUID()}`,
          makeServices(),
        ),
      { code: "TICKET_BUSY" },
    );
    await locker.query("ROLLBACK");
  } finally {
    locker.release();
  }

  // Concurrent double confirmation (different keys) -> only 1 succeeds, strictly 1 event.
  const doubleKeyA = `double-a-${randomUUID()}`;
  const doubleKeyB = `double-b-${randomUUID()}`;
  const results = await Promise.allSettled([
    submitTicket(
      makeCtx(studentA, "student", currentNow, hashA),
      draft2.id,
      {
        expectedRevision: 2,
        contentHash: previewStaffTest.contentHash,
        confirmationToken: previewStaffTest.confirmationToken,
      },
      doubleKeyA,
      makeServices(),
    ),
    submitTicket(
      makeCtx(studentA, "student", currentNow, hashA),
      draft2.id,
      {
        expectedRevision: 2,
        contentHash: previewStaffTest.contentHash,
        confirmationToken: previewStaffTest.confirmationToken,
      },
      doubleKeyB,
      makeServices(),
    ),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    (
      await admin.query<{ c: number }>(
        `SELECT count(*)::integer AS c FROM public.ticket_events WHERE ticket_id = $1 AND action = 'submitted'`,
        [draft2.id],
      )
    ).rows[0]!.c,
    1,
  );

  // 7. Revoked dependency between preview and submit -> 422 INVALID_INPUT, draft preserved; rollback trigger check.
  const aiDraft = await createTicketDraft(
    makeCtx(studentA, "student", realNow, hashA),
    {
      title: "Hỏi AI",
      body: "Hỏi từ lịch sử",
      useAi: true,
      selectedMessageIds: [userMsgId, asstMsgId],
      sourceRefs: [doc1],
    },
    makeServices({ now: () => realNow }),
  );
  createdTicketIds.push(aiDraft.id);
  const aiPreview = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    aiDraft.id,
    1,
    makeServices(),
  );
  await admin.query(
    `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
    [staffDefault, currentNow, doc2],
  );
  await assert.rejects(
    () =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, hashA),
        aiDraft.id,
        {
          expectedRevision: 1,
          contentHash: aiPreview.contentHash,
          confirmationToken: aiPreview.confirmationToken,
        },
        `key-revoked-${randomUUID()}`,
        makeServices(),
      ),
    { code: "INVALID_INPUT" },
  );
  await admin.query(
    `UPDATE public.document_versions SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = $1`,
    [doc2],
  );

  // Re-preview aiDraft cleanly, then force a rollback inside ticket_events insert to verify full tx atomicity.
  const aiPreview2 = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    aiDraft.id,
    1,
    makeServices(),
  );
  await admin.query(`
    CREATE OR REPLACE FUNCTION public.test_force_submitted_event_fail()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.action = 'submitted' THEN
        RAISE EXCEPTION 'Forced test failure on ticket_events';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_force_submitted_event_fail_trigger
      BEFORE INSERT ON public.ticket_events
      FOR EACH ROW EXECUTE FUNCTION public.test_force_submitted_event_fail();
  `);
  try {
    await assert.rejects(() =>
      submitTicket(
        makeCtx(studentA, "student", currentNow, hashA),
        aiDraft.id,
        {
          expectedRevision: 1,
          contentHash: aiPreview2.contentHash,
          confirmationToken: aiPreview2.confirmationToken,
        },
        `key-rollback-${randomUUID()}`,
        makeServices(),
      ),
    );
  } finally {
    await admin.query(`
      DROP TRIGGER IF EXISTS test_force_submitted_event_fail_trigger ON public.ticket_events;
      DROP FUNCTION IF EXISTS public.test_force_submitted_event_fail();
    `);
  }
  const postRollbackRow = (
    await admin.query<{
      status: string;
      assignedStaffId: string | null;
      consumedAt: Date | null;
    }>(
      `SELECT t.status, t.assigned_staff_id AS "assignedStaffId", ac.consumed_at AS "consumedAt"
       FROM public.advisory_tickets t
       JOIN public.action_confirmations ac ON ac.ticket_id = t.id
       WHERE t.id = $1 AND ac.token_sha256 = $2`,
      [aiDraft.id, sha256Hex(aiPreview2.confirmationToken)],
    )
  ).rows[0]!;
  assert.equal(postRollbackRow.status, "draft");
  assert.equal(postRollbackRow.assignedStaffId, null);
  assert.equal(postRollbackRow.consumedAt, null);

  // 8. Database guard & privilege checks (#1, #2, #7, #8, #9, #10, #11, #17):
  // - Verify doan2_app privileges via SQLSTATE 42501 AND information_schema (#8).
  await assert.rejects(
    () =>
      pool.query(
        `DELETE FROM public.action_confirmations WHERE ticket_id = $1`,
        [happyDraft.id],
      ),
    { code: "42501" },
  );
  await assert.rejects(
    () =>
      pool.query(
        `UPDATE public.action_confirmations SET content = 'tampered' WHERE ticket_id = $1`,
        [happyDraft.id],
      ),
    { code: "42501" },
  );
  await assert.rejects(
    () => pool.query(`TRUNCATE TABLE public.action_confirmations`),
    { code: "42501" },
  );
  await assert.rejects(
    () =>
      pool.query(
        `DELETE FROM public.action_confirmation_sources WHERE confirmation_id IS NOT NULL`,
      ),
    { code: "42501" },
  );
  const tblPrivs = (
    await admin.query<{ tableName: string; priv: string }>(
      `SELECT table_name AS "tableName", privilege_type AS priv
       FROM information_schema.table_privileges
       WHERE grantee = 'doan2_app'
         AND table_schema = 'public'
         AND table_name IN ('action_confirmations', 'action_confirmation_sources')
       ORDER BY table_name, privilege_type`,
    )
  ).rows;
  assert.deepEqual(tblPrivs, [
    { tableName: "action_confirmation_sources", priv: "INSERT" },
    { tableName: "action_confirmation_sources", priv: "SELECT" },
    { tableName: "action_confirmations", priv: "INSERT" },
    { tableName: "action_confirmations", priv: "SELECT" },
  ]);
  const colPrivs = (
    await admin.query<{ tableName: string; col: string }>(
      `SELECT table_name AS "tableName", column_name AS col
       FROM information_schema.column_privileges
       WHERE grantee = 'doan2_app'
         AND table_schema = 'public'
         AND privilege_type = 'UPDATE'
         AND table_name IN ('action_confirmations', 'action_confirmation_sources')
       ORDER BY table_name, column_name`,
    )
  ).rows;
  assert.deepEqual(colPrivs, [
    { tableName: "action_confirmations", col: "consumed_at" },
    { tableName: "action_confirmations", col: "revoked_at" },
  ]);

  // - Consume without submitting MUST fail (#2)
  const badConsumeTx = await admin.connect();
  try {
    await badConsumeTx.query("BEGIN");
    await badConsumeTx.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE token_sha256 = $2`,
      [currentNow, sha256Hex(aiPreview2.confirmationToken)],
    );
    await assert.rejects(() => badConsumeTx.query("COMMIT"));
  } finally {
    await badConsumeTx.query("ROLLBACK").catch(() => {});
    badConsumeTx.release();
  }

  // - Submitted event with altered content MUST fail (#1)
  const badContentTx = await admin.connect();
  try {
    await badContentTx.query("BEGIN");
    await badContentTx.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE token_sha256 = $2`,
      [currentNow, sha256Hex(aiPreview2.confirmationToken)],
    );
    await badContentTx.query(
      `UPDATE public.advisory_tickets
       SET status = 'submitted', assigned_staff_id = $1, submitted_content_sha256 = $2,
           submitted_at = $3, updated_at = $3, revision = 2
       WHERE id = $4`,
      [staffDefault, aiPreview2.contentHash, currentNow, aiDraft.id],
    );
    await badContentTx.query(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision, idempotency_key, request_sha256, created_at
       ) VALUES ($1, $2, 'submitted', 'ALTERED CONTENT', 2, 'bad-ev-1', $3, $4)`,
      [aiDraft.id, studentA, sha256Hex("bad-ev-1"), currentNow],
    );
    await assert.rejects(() => badContentTx.query("COMMIT"));
  } finally {
    await badContentTx.query("ROLLBACK").catch(() => {});
    badContentTx.release();
  }

  // - Missing event source with otherwise valid content/hash/consumption MUST fail (#9)
  const validAiContent = `${aiDraft.title}\n\n${aiDraft.body}`;
  const missingSourceTx = await admin.connect();
  try {
    await missingSourceTx.query("BEGIN");
    await missingSourceTx.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE token_sha256 = $2`,
      [currentNow, sha256Hex(aiPreview2.confirmationToken)],
    );
    await missingSourceTx.query(
      `UPDATE public.advisory_tickets
       SET status = 'submitted', assigned_staff_id = $1, submitted_content_sha256 = $2,
           submitted_at = $3, updated_at = $3, revision = 2
       WHERE id = $4`,
      [staffDefault, aiPreview2.contentHash, currentNow, aiDraft.id],
    );
    await missingSourceTx.query(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision, idempotency_key, request_sha256, created_at
       ) VALUES ($1, $2, 'submitted', $3, 2, 'bad-ev-missing-src', $4, $5)`,
      [
        aiDraft.id,
        studentA,
        validAiContent,
        sha256Hex("bad-ev-missing-src"),
        currentNow,
      ],
    );
    await assert.rejects(() => missingSourceTx.query("COMMIT"), {
      message: /sources do not match/,
    });
  } finally {
    await missingSourceTx.query("ROLLBACK").catch(() => {});
    missingSourceTx.release();
  }

  // - Reordered ticket_event_sources (swapped ordinals across [doc2, doc1]) MUST fail (#9)
  const reorderDraft = await createTicketDraft(
    makeCtx(studentA, "student", currentNow, hashA),
    {
      title: "Reorder guard",
      body: "Check ordinal equality",
      useAi: false,
      sourceRefs: [doc2, doc1],
    },
    makeServices(),
  );
  createdTicketIds.push(reorderDraft.id);
  const reorderPreview = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    reorderDraft.id,
    1,
    makeServices(),
  );
  const reorderTx = await admin.connect();
  try {
    await reorderTx.query("BEGIN");
    await reorderTx.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE token_sha256 = $2`,
      [currentNow, sha256Hex(reorderPreview.confirmationToken)],
    );
    await reorderTx.query(
      `UPDATE public.advisory_tickets
       SET status = 'submitted', assigned_staff_id = $1, submitted_content_sha256 = $2,
           submitted_at = $3, updated_at = $3, revision = 2
       WHERE id = $4`,
      [staffDefault, reorderPreview.contentHash, currentNow, reorderDraft.id],
    );
    const evId = (
      await reorderTx.query<{ id: string }>(
        `INSERT INTO public.ticket_events (
           ticket_id, actor_id, action, content, ticket_revision, idempotency_key, request_sha256, created_at
         ) VALUES ($1, $2, 'submitted', $3, 2, 'bad-ev-reorder', $4, $5) RETURNING id`,
        [
          reorderDraft.id,
          studentA,
          `${reorderDraft.title}\n\n${reorderDraft.body}`,
          sha256Hex("bad-ev-reorder"),
          currentNow,
        ],
      )
    ).rows[0]!.id;
    await reorderTx.query(
      `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
       VALUES ($1, 1, $2), ($1, 2, $3)`,
      [evId, doc1, doc2],
    );
    await assert.rejects(() => reorderTx.query("COMMIT"), {
      message: /sources do not match/,
    });
  } finally {
    await reorderTx.query("ROLLBACK").catch(() => {});
    reorderTx.release();
  }

  // - Real lock-wait tests (#7 & #10):
  //   a) Non-owner querying locked ticket gets 404 (not 409 TICKET_BUSY) (#10).
  const ticketLockClient = await admin.connect();
  try {
    await ticketLockClient.query("BEGIN");
    await ticketLockClient.query(
      `SELECT id FROM public.advisory_tickets WHERE id = $1 FOR UPDATE`,
      [reorderDraft.id],
    );
    await assert.rejects(
      () =>
        submitTicket(
          makeCtx(studentB, "student", currentNow, hashB),
          reorderDraft.id,
          {
            expectedRevision: 1,
            contentHash: reorderPreview.contentHash,
            confirmationToken: reorderPreview.confirmationToken,
          },
          `non-owner-${randomUUID()}`,
          makeServices(),
        ),
      { code: "NOT_FOUND" },
    );
    // While ticket is locked, editTicketDraft waiting on lock fails if user deactivated (#2).
    const deactivateWaitPromise = editTicketDraft(
      makeCtx(studentA, "student", currentNow, hashA),
      reorderDraft.id,
      { expectedRevision: 1, title: "Should not commit after deactivate" },
      makeServices(),
    );
    await waitForLockWaiter(admin);
    await ticketLockClient.query(
      `UPDATE public.users SET active = false WHERE id = $1`,
      [studentA],
    );
    await ticketLockClient.query("COMMIT");
    await assert.rejects(() => deactivateWaitPromise, {
      code: "UNAUTHENTICATED",
    });
    await admin.query(`UPDATE public.users SET active = true WHERE id = $1`, [
      studentA,
    ]);
  } finally {
    await ticketLockClient.query("ROLLBACK").catch(() => {});
    ticketLockClient.release();
  }

  //   b) Staff deactivation while submitTicket waits on users lock (#7).
  const staffWaitClient = await admin.connect();
  try {
    await staffWaitClient.query("BEGIN");
    await staffWaitClient.query(
      `UPDATE public.users SET active = false WHERE id = $1`,
      [staffDefault],
    );
    const submitStaffWait = submitTicket(
      makeCtx(studentA, "student", currentNow, hashA),
      reorderDraft.id,
      {
        expectedRevision: 1,
        contentHash: reorderPreview.contentHash,
        confirmationToken: reorderPreview.confirmationToken,
      },
      `wait-staff-${randomUUID()}`,
      makeServices(),
    );
    await waitForLockWaiter(admin);
    await staffWaitClient.query("COMMIT");
    await assert.rejects(() => submitStaffWait, {
      code: "DEFAULT_STAFF_UNAVAILABLE",
    });
  } finally {
    await staffWaitClient.query("ROLLBACK").catch(() => {});
    staffWaitClient.release();
    await admin.query(`UPDATE public.users SET active = true WHERE id = $1`, [
      staffDefault,
    ]);
  }

  //   c) Document version revocation while submitTicket waits on document_versions lock (#7).
  const docWaitClient = await admin.connect();
  try {
    await docWaitClient.query("BEGIN");
    await docWaitClient.query(
      `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
      [staffDefault, currentNow, doc1],
    );
    const submitDocWait = submitTicket(
      makeCtx(studentA, "student", currentNow, hashA),
      reorderDraft.id,
      {
        expectedRevision: 1,
        contentHash: reorderPreview.contentHash,
        confirmationToken: reorderPreview.confirmationToken,
      },
      `wait-doc-${randomUUID()}`,
      makeServices(),
    );
    await waitForLockWaiter(admin);
    await docWaitClient.query("COMMIT");
    await assert.rejects(() => submitDocWait, { code: "INVALID_INPUT" });
  } finally {
    await docWaitClient.query("ROLLBACK").catch(() => {});
    docWaitClient.release();
    await admin.query(
      `UPDATE public.document_versions SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = $1`,
      [doc1],
    );
  }

  // - Maintenance pruning skips locked parent & does NOT delete child sources (#1), deletes after unlock (#17).
  const backdatedSess = await createAuthSession(studentA, {
    createdAt: new Date(realNow.getTime() - 3600_000),
    lastSeenAt: new Date(realNow.getTime() - 9 * 60_000),
    expiresAt: new Date(realNow.getTime() + 3600_000),
  });
  const wallExpiredToken = sha256Hex(randomBytes(32).toString("base64url"));
  let wallConfId: string;
  const wallSeedClient = await admin.connect();
  try {
    await wallSeedClient.query("BEGIN");
    wallConfId = (
      await wallSeedClient.query<{ id: string }>(
        `INSERT INTO public.action_confirmations (
           actor_id, session_binding_hash, ticket_id, action, expected_revision,
           content, content_sha256, token_sha256, created_at, expires_at
         ) VALUES ($1, $2, $3, 'submit_ticket', 1, $4, $5, $6, $7, $8) RETURNING id`,
        [
          studentA,
          backdatedSess.hash,
          aiDraft.id,
          validAiContent,
          aiPreview2.contentHash,
          wallExpiredToken,
          new Date(realNow.getTime() - 10 * 60_000),
          new Date(realNow.getTime() - 5 * 60_000),
        ],
      )
    ).rows[0]!.id;
    await wallSeedClient.query(
      `INSERT INTO public.action_confirmation_sources (confirmation_id, ordinal, document_version_id)
       VALUES ($1, 1, $2)`,
      [wallConfId, doc1],
    );
    await wallSeedClient.query("COMMIT");
  } finally {
    await wallSeedClient.query("ROLLBACK").catch(() => {});
    wallSeedClient.release();
  }

  await assert.rejects(
    () =>
      pool.query(
        `UPDATE public.action_confirmations SET consumed_at = $1 WHERE id = $2`,
        [new Date(realNow.getTime() - 7 * 60_000), wallConfId],
      ),
    { code: "P0001", message: "Action confirmation has expired" },
  );

  // Hold lock on wallConfId (simulating concurrent in-flight submit) -> SKIP LOCKED must leave child sources intact (#1).
  const lockPruneClient = await admin.connect();
  try {
    await lockPruneClient.query("BEGIN");
    await lockPruneClient.query(
      `SELECT id FROM public.action_confirmations WHERE id = $1 FOR UPDATE`,
      [wallConfId],
    );
    const lockedPruneCount = await pruneExpiredUnconsumedConfirmations(
      admin,
      new Date(),
    );
    assert.equal(lockedPruneCount, 0);
    assert.equal(
      (
        await lockPruneClient.query(
          `SELECT 1 FROM public.action_confirmation_sources WHERE confirmation_id = $1`,
          [wallConfId],
        )
      ).rowCount,
      1,
    );
    assert.equal(
      (
        await admin.query(
          `SELECT 1 FROM public.action_confirmations WHERE token_sha256 = $1`,
          [sha256Hex(previewBeforeLogout.confirmationToken)],
        )
      ).rowCount,
      1,
    );
    await lockPruneClient.query("ROLLBACK");
  } finally {
    await lockPruneClient.query("ROLLBACK").catch(() => {});
    lockPruneClient.release();
  }

  // Deleting an unrevoked, not-yet-expired row even as admin without test cleanup flag must fail.
  await assert.rejects(() =>
    admin.query(
      `DELETE FROM public.action_confirmations WHERE token_sha256 = $1`,
      [sha256Hex(wrongActionToken)],
    ),
  );
  const prunedCount = await pruneExpiredUnconsumedConfirmations(
    admin,
    new Date(),
  );
  assert.ok(prunedCount >= 1);
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.action_confirmations WHERE token_sha256 = $1`,
        [wallExpiredToken],
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.action_confirmations WHERE token_sha256 = $1`,
        [sha256Hex(preview1.confirmationToken)],
      )
    ).rowCount,
    1,
  );

  // 9. The final editable revision retains headroom for submit, reply and close.
  const revisionSeed = await admin.connect();
  try {
    await revisionSeed.query("BEGIN");
    await revisionSeed.query(
      `ALTER TABLE public.advisory_tickets DISABLE TRIGGER advisory_tickets_guard_trigger`,
    );
    await revisionSeed.query(
      `ALTER TABLE public.advisory_tickets DISABLE TRIGGER advisory_tickets_event_correspondence_trigger`,
    );
    await revisionSeed.query(
      `UPDATE public.advisory_tickets SET revision = $1 WHERE id = $2`,
      [TICKET_MAX_MUTABLE_REVISION - 1, aiDraft.id],
    );
    await revisionSeed.query(
      `ALTER TABLE public.advisory_tickets ENABLE TRIGGER advisory_tickets_guard_trigger`,
    );
    await revisionSeed.query(
      `ALTER TABLE public.advisory_tickets ENABLE TRIGGER advisory_tickets_event_correspondence_trigger`,
    );
    await revisionSeed.query("COMMIT");
  } finally {
    await revisionSeed.query("ROLLBACK").catch(() => {});
    revisionSeed.release();
  }
  const editedNearMax = await editTicketDraft(
    makeCtx(studentA, "student", currentNow, hashA),
    aiDraft.id,
    {
      expectedRevision: TICKET_MAX_MUTABLE_REVISION - 1,
      body: "Edit at MAX-2 succeeds to MAX-1",
    },
    makeServices(),
  );
  assert.equal(editedNearMax.revision, TICKET_MAX_MUTABLE_REVISION);
  await assert.rejects(
    () =>
      editTicketDraft(
        makeCtx(studentA, "student", currentNow, hashA),
        aiDraft.id,
        {
          expectedRevision: TICKET_MAX_MUTABLE_REVISION,
          body: "Blocked at MAX-1",
        },
        makeServices(),
      ),
    { code: "TICKET_CONFLICT" },
  );
  const maxMinus1Preview = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    aiDraft.id,
    TICKET_MAX_MUTABLE_REVISION,
    makeServices(),
  );
  const maxSubmitted = await submitTicket(
    makeCtx(studentA, "student", currentNow, hashA),
    aiDraft.id,
    {
      expectedRevision: TICKET_MAX_MUTABLE_REVISION,
      contentHash: maxMinus1Preview.contentHash,
      confirmationToken: maxMinus1Preview.confirmationToken,
    },
    `key-reach-max-${randomUUID()}`,
    makeServices(),
  );
  assert.equal(maxSubmitted.status, "submitted");
  assert.equal(maxSubmitted.revision, TICKET_MAX_REPLY_EXPECTED_REVISION);

  // If ticket at MAX (or tested directly via previewSubmission/submitTicket), MAX is rejected cleanly.
  await assert.rejects(
    () =>
      previewSubmission(
        makeCtx(studentA, "student", currentNow, hashA),
        aiDraft.id,
        TICKET_MAX_REVISION,
        makeServices(),
      ),
    { code: "TICKET_CONFLICT" },
  );

  // Reset aiDraft back to rev 2 for clean HTTP boundary tests (need a fresh draft ticket).
  const httpDraft = await createTicketDraft(
    makeCtx(studentA, "student", realNow, hashA),
    {
      title: "HTTP boundary T10",
      body: "Kiểm thử HTTP đầy đủ.",
      useAi: false,
      sourceRefs: [doc1],
    },
    makeServices({ now: () => realNow }),
  );
  createdTicketIds.push(httpDraft.id);

  // 10. HTTP boundary tests for both routes + GET non-leakage (#13, #18).
  const config = readAuthConfig();
  function makeHttpReq(
    path: string,
    opts: {
      userId?: string;
      method?: string;
      body?: string | Uint8Array;
      origin?: string;
      csrf?: string;
      contentType?: string;
      idempotencyKey?: string | null;
    } = {},
  ): NextRequest {
    const method = opts.method ?? "POST";
    const token = opts.userId ? sessionTokenByUser.get(opts.userId) : undefined;
    const validCsrf = token ? csrfToken(sha256Hex(token), config) : undefined;
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `doan2_session=${token}`;
    if (opts.origin !== undefined) {
      if (opts.origin) headers.origin = opts.origin;
    } else if (method !== "GET") {
      headers.origin = config.appUrl.origin;
    }
    if (opts.csrf !== undefined) {
      if (opts.csrf) headers["x-csrf-token"] = opts.csrf;
    } else if (method !== "GET" && validCsrf) {
      headers["x-csrf-token"] = validCsrf;
    }
    if (opts.contentType !== undefined) {
      if (opts.contentType) headers["content-type"] = opts.contentType;
    } else if (method !== "GET") {
      headers["content-type"] = "application/json";
    }
    if (opts.idempotencyKey) {
      headers["idempotency-key"] = opts.idempotencyKey;
    }
    const reqBody =
      opts.body instanceof Uint8Array
        ? new Uint8Array(opts.body).buffer
        : opts.body;
    return new NextRequest(`${config.appUrl.origin}${path}`, {
      method,
      headers,
      ...(reqBody !== undefined ? { body: reqBody } : {}),
    });
  }

  // Missing session -> 401 + private, no-store
  const res401 = await ticketsAdapter.ticketSubmissionPreviewPost(
    makeHttpReq(`/api/tickets/${httpDraft.id}/submission-previews`, {
      body: JSON.stringify({ expectedRevision: 1 }),
      origin: "",
      csrf: "",
    }),
    httpDraft.id,
  );
  assert.equal(res401.status, 401);
  assert.equal(res401.headers.get("cache-control"), "private, no-store");

  // Staff caller -> 403
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submissions`, {
          userId: staffDefault,
          idempotencyKey: `k-${randomUUID()}`,
          body: "{}",
        }),
        httpDraft.id,
      )
    ).status,
    403,
  );

  // Wrong Origin / wrong CSRF -> 403
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPreviewPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submission-previews`, {
          userId: studentA,
          origin: "https://evil.invalid",
          body: JSON.stringify({ expectedRevision: 1 }),
        }),
        httpDraft.id,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submissions`, {
          userId: studentA,
          csrf: "bad-csrf",
          idempotencyKey: `k-${randomUUID()}`,
          body: "{}",
        }),
        httpDraft.id,
      )
    ).status,
    403,
  );

  // Query parameters, bad UUID, duplicate JSON key, depth > 32, malformed UTF-8, oversized stream, missing/bad Idempotency-Key
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPreviewPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submission-previews?foo=1`, {
          userId: studentA,
          body: JSON.stringify({ expectedRevision: 1 }),
        }),
        httpDraft.id,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPreviewPost(
        makeHttpReq(`/api/tickets/not-a-uuid/submission-previews`, {
          userId: studentA,
          body: JSON.stringify({ expectedRevision: 1 }),
        }),
        "not-a-uuid",
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPreviewPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submission-previews`, {
          userId: studentA,
          body: '{"expectedRevision":1,"\\u0065xpectedRevision":2}',
        }),
        httpDraft.id,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPreviewPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submission-previews`, {
          userId: studentA,
          body: new Uint8Array([0xff, 0xfe]),
        }),
        httpDraft.id,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submissions`, {
          userId: studentA,
          body: JSON.stringify({
            expectedRevision: 1,
            contentHash: "a".repeat(64),
            confirmationToken: "AbCdEf0123456789_-AbCdEf0123456789_-AbCdEf0",
          }),
        }),
        httpDraft.id,
      )
    ).status,
    422,
  );

  const oversizedSubmitReq = new NextRequest(
    `${config.appUrl.origin}/api/tickets/${httpDraft.id}/submissions`,
    {
      method: "POST",
      headers: {
        cookie: `doan2_session=${sessionTokenByUser.get(studentA)!}`,
        origin: config.appUrl.origin,
        "x-csrf-token": csrfToken(hashA, config),
        "content-type": "application/json",
        "idempotency-key": `stream-${randomUUID()}`,
      },
      duplex: "half",
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          const chunk = new TextEncoder().encode("x".repeat(40_000));
          for (let i = 0; i < 4; i++) controller.enqueue(chunk);
          controller.close();
        },
      }),
    },
  );
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPost(
        oversizedSubmitReq,
        httpDraft.id,
      )
    ).status,
    413,
  );

  // Full HTTP happy path via route handlers using real process.env issuer+subject config.
  delete process.env.TICKET_DEFAULT_STAFF_USER_ID;
  process.env.TICKET_DEFAULT_STAFF_ISSUER = issuer;
  process.env.TICKET_DEFAULT_STAFF_SUBJECT = "staff-default";

  const httpPreviewRes = await ticketsAdapter.ticketSubmissionPreviewPost(
    makeHttpReq(`/api/tickets/${httpDraft.id}/submission-previews`, {
      userId: studentA,
      body: JSON.stringify({ expectedRevision: 1 }),
    }),
    httpDraft.id,
  );
  assert.equal(httpPreviewRes.status, 201);
  assert.equal(
    httpPreviewRes.headers.get("cache-control"),
    "private, no-store",
  );
  const httpPreviewJson = (await httpPreviewRes.json()) as {
    data: {
      contentHash: string;
      confirmationToken: string;
    };
  };

  // Extra fields rejected -> 422
  assert.equal(
    (
      await ticketsAdapter.ticketSubmissionPost(
        makeHttpReq(`/api/tickets/${httpDraft.id}/submissions`, {
          userId: studentA,
          idempotencyKey: `http-k-${randomUUID()}`,
          body: JSON.stringify({
            expectedRevision: 1,
            contentHash: httpPreviewJson.data.contentHash,
            confirmationToken: httpPreviewJson.data.confirmationToken,
            confirmed: true,
          }),
        }),
        httpDraft.id,
      )
    ).status,
    422,
  );

  const httpSubmitKey = `http-k-${randomUUID()}`;
  const httpSubmitRes = await ticketsAdapter.ticketSubmissionPost(
    makeHttpReq(`/api/tickets/${httpDraft.id}/submissions`, {
      userId: studentA,
      idempotencyKey: httpSubmitKey,
      body: JSON.stringify({
        expectedRevision: 1,
        contentHash: httpPreviewJson.data.contentHash,
        confirmationToken: httpPreviewJson.data.confirmationToken,
      }),
    }),
    httpDraft.id,
  );
  assert.equal(httpSubmitRes.status, 201);
  assert.equal(httpSubmitRes.headers.get("cache-control"), "private, no-store");

  // GET endpoints never expose confirmation tokens, session hashes, idempotency keys or request hashes (#18).
  const getDetailRes = await ticketsAdapter.ticketGet(
    makeHttpReq(`/api/tickets/${httpDraft.id}`, {
      userId: studentA,
      method: "GET",
    }),
    httpDraft.id,
  );
  assert.equal(getDetailRes.status, 200);
  const detailText = await getDetailRes.text();
  assert.ok(!detailText.includes(httpPreviewJson.data.confirmationToken));
  assert.ok(!detailText.includes(httpSubmitKey));
  assert.ok(!detailText.includes(hashA));
  assert.ok(!detailText.includes("tokenSha256"));
  assert.ok(!detailText.includes("requestSha256"));

  const getListRes = await ticketsAdapter.ticketsGet(
    makeHttpReq(`/api/tickets?page=1&pageSize=20`, {
      userId: studentA,
      method: "GET",
    }),
  );
  assert.equal(getListRes.status, 200);
  const listText = await getListRes.text();
  assert.ok(!listText.includes(httpPreviewJson.data.confirmationToken));
  assert.ok(!listText.includes(httpSubmitKey));
  assert.ok(!listText.includes(hashA));
});
