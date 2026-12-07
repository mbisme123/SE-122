import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool, type PoolClient } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_SOURCE_TITLE,
} from "../../src/contracts/tickets.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { GenerationError } from "../../src/server/gemini-generation-adapter.ts";
import { GenerationPermitPool } from "../../src/server/generation-permits.ts";
import {
  createTicketDraft,
  editTicketDraft,
  getTicket,
  listSelectablePublicSources,
  listTickets,
  type AdvisoryTicketServices,
} from "../../src/server/advisory-tickets.ts";
import {
  buildCanonicalTicketSubmissionSnapshot,
  type TicketDraftAiInput,
} from "../../src/server/ticket-draft-adapter.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const ticketsAdapter = await import("../../src/server/ticket-next-adapter.ts");

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const originalGlobalFetch = globalThis.fetch;
globalThis.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => {
  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Blocked non-URL outbound fetch: ${rawUrl}`);
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(`Blocked outbound non-loopback fetch: ${parsed.hostname}`);
  }
  return originalGlobalFetch(input, init);
}) as typeof fetch;

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function makeCtx(
  userId: string,
  role: "student" | "staff",
  now: Date,
  sessionBindingHash = "a".repeat(64),
): RequestContext {
  return {
    actor: { id: userId, role },
    sessionBindingHash,
    requestId: randomUUID(),
    now,
  };
}

function makeServices(
  pool: Pool,
  overrides: Partial<AdvisoryTicketServices> = {},
): AdvisoryTicketServices {
  return {
    pool,
    draftProvider: () => ({
      async countTokens() {
        return 120;
      },
      async generateDraft() {
        return {
          title: "Bản nháp AI mặc định",
          body: "Nội dung bản nháp từ provider giả lập.",
          inputTokens: 120,
          outputTokens: 35,
          modelId: "gpt-6-luna",
        };
      },
    }),
    permits: new GenerationPermitPool(),
    inFlightActors: new Set<string>(),
    defaultStaffTarget: () => null,
    now: () => new Date("2026-10-25T08:00:00.000Z"),
    deadlineMs: 60_000,
    ...overrides,
  };
}

test("T09 advisory ticket drafts: DB guards, privacy, TOCTOU, redaction, concurrency and HTTP security", async (t) => {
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
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    OPENAI_GENERATION_MODEL: process.env.OPENAI_GENERATION_MODEL,
  };
  process.env.DATABASE_URL = runtimeUrl;

  const runId = randomUUID();
  const issuer = `https://ticket-drafts.invalid/${runId}`;
  const createdUserIds: string[] = [];
  const createdDocIds: string[] = [];
  const createdConversationIds: string[] = [];
  const createdTicketIds: string[] = [];
  const cleanupRefs: { suiteLockClient?: PoolClient } = {};

  t.after(async () => {
    const cleanup = await admin.connect();
    try {
      await cleanup.query("BEGIN");
      await cleanup.query("SELECT pg_advisory_xact_lock(207619, 5)");
      await cleanup.query("SET LOCAL doan2.allow_test_cleanup = 'on'");

      if (createdTicketIds.length > 0 || createdUserIds.length > 0) {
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
          .query("SELECT pg_advisory_unlock(207619, 7)")
          .catch(() => {});
        cleanupRefs.suiteLockClient.release();
      }
      globalThis.fetch = originalGlobalFetch;
      await closePool();
      await pool.end();
      await admin.end();
    }
  });

  cleanupRefs.suiteLockClient = await admin.connect();
  await cleanupRefs.suiteLockClient.query("SELECT pg_advisory_lock(207619, 7)");

  await migrate(admin);
  // Deliberately grant excessive privileges, then verify provisionLab strips them.
  await admin.query("GRANT ALL ON public.advisory_tickets TO doan2_app");
  await admin.query("GRANT ALL ON public.ticket_events TO doan2_app");
  await provisionLab(adminUrl, runtimeUrl);

  const baseNow = new Date("2026-10-25T08:00:00.000Z");

  // Seed users: 2 active students, 2 active staff, 1 inactive student, 1 inactive staff.
  const userRows = (
    await admin.query<{ id: string; subject: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES
         ($1, 'stu-a', 'Học sinh A', 'student', true, $2),
         ($1, 'stu-b', 'Học sinh B', 'student', true, $2),
         ($1, 'staff-a', 'Cán bộ A', 'staff', true, $2),
         ($1, 'staff-b', 'Cán bộ B', 'staff', true, $2),
         ($1, 'stu-inactive', 'Học sinh khóa', 'student', false, $2),
         ($1, 'staff-inactive', 'Cán bộ khóa', 'staff', false, $2)
       RETURNING id, subject`,
      [issuer, baseNow],
    )
  ).rows;
  const userBySub = new Map(userRows.map((u) => [u.subject, u.id]));
  for (const r of userRows) createdUserIds.push(r.id);

  const studentA = userBySub.get("stu-a")!;
  const studentB = userBySub.get("stu-b")!;
  const staffA = userBySub.get("staff-a")!;
  const staffB = userBySub.get("staff-b")!;
  const inactiveStudent = userBySub.get("stu-inactive")!;
  const inactiveStaff = userBySub.get("staff-inactive")!;

  const sessionTokenByUser = new Map<string, string>();
  const config = readAuthConfig();
  const realNow = new Date();
  for (const uid of [studentA, studentB, staffA, staffB]) {
    const rawToken = randomBytes(32).toString("base64url");
    sessionTokenByUser.set(uid, rawToken);
    await admin.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
      [
        sha256Hex(rawToken),
        uid,
        realNow,
        new Date(realNow.getTime() + 4 * 3600_000),
      ],
    );
  }

  // Helper to create documents + versions + chunks.
  async function seedDocVersion(opts: {
    title: string;
    accessLevel: "public" | "staff";
    status: "draft" | "indexed" | "published" | "revoked";
    effectiveFrom?: Date | null;
    effectiveTo?: Date | null;
    chunkText?: string;
  }): Promise<{ docId: string; versionId: string; chunkId: string }> {
    const docId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.documents (title, created_by, created_at)
         VALUES ($1, $2, $3) RETURNING id`,
        [opts.title, staffA, baseNow],
      )
    ).rows[0]!.id;
    createdDocIds.push(docId);

    const contentBytes = Buffer.from(opts.chunkText ?? opts.title, "utf8");
    const contentSha = sha256Hex(contentBytes.toString("utf8"));
    const versionId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.document_versions (
           document_id, version, status, access_level, effective_from, effective_to,
           source_url, original_filename, media_type, byte_length, sha256, storage_key,
           created_by, created_at, page_count, index_model, index_dimensions,
           index_chunk_count, index_manifest_sha256, indexed_at, published_by, published_at,
           revoked_by, revoked_at
         ) VALUES (
           $1, 1, $2, $3, $4, $5,
           'https://example.invalid/doc.txt', 'doc.txt', 'text/plain', $6, $7, $8,
           $9::uuid, $10::timestamptz, NULL,
           CASE WHEN $2 <> 'draft' THEN 'text-embedding-3-small' ELSE NULL END,
           CASE WHEN $2 <> 'draft' THEN 1024 ELSE NULL END,
           CASE WHEN $2 <> 'draft' THEN 1 ELSE NULL END,
           CASE WHEN $2 <> 'draft' THEN $7::text ELSE NULL END,
           CASE WHEN $2 <> 'draft' THEN $10::timestamptz ELSE NULL END,
           CASE WHEN $2 IN ('published', 'revoked') THEN $9::uuid ELSE NULL END,
           CASE WHEN $2 IN ('published', 'revoked') THEN $10::timestamptz ELSE NULL END,
           CASE WHEN $2 = 'revoked' THEN $9::uuid ELSE NULL END,
           CASE WHEN $2 = 'revoked' THEN $10::timestamptz ELSE NULL END
         ) RETURNING id`,
        [
          docId,
          opts.status,
          opts.accessLevel,
          opts.effectiveFrom ?? null,
          opts.effectiveTo ?? null,
          contentBytes.byteLength,
          contentSha,
          randomUUID(),
          staffA,
          baseNow,
        ],
      )
    ).rows[0]!.id;

    const chunkId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256)
         VALUES ($1, 0, $2, 1, $3) RETURNING id`,
        [versionId, opts.chunkText ?? opts.title, contentSha],
      )
    ).rows[0]!.id;

    return { docId, versionId, chunkId };
  }

  const pubDoc1 = await seedDocVersion({
    title: "Thông tư 22/2021 về đánh giá học sinh THPT",
    accessLevel: "public",
    status: "published",
  });
  const pubDoc2 = await seedDocVersion({
    title: "Hướng dẫn xét lên lớp lớp 10-11",
    accessLevel: "public",
    status: "published",
  });
  const staffDoc = await seedDocVersion({
    title: "Tài liệu nội bộ cán bộ",
    accessLevel: "staff",
    status: "published",
  });
  const draftDoc = await seedDocVersion({
    title: "Tài liệu nháp chưa phát hành",
    accessLevel: "public",
    status: "draft",
  });
  const revokedDoc = await seedDocVersion({
    title: "Tài liệu đã thu hồi",
    accessLevel: "public",
    status: "revoked",
  });
  const expiringDoc = await seedDocVersion({
    title: "Tài liệu sắp hết hiệu lực",
    accessLevel: "public",
    status: "published",
    effectiveTo: new Date("2026-10-25T08:05:00.000Z"),
  });

  // Seed chat conversations & messages for Student A and Student B.
  async function seedConversation(
    ownerId: string,
    title: string,
    createdAt: Date,
  ): Promise<string> {
    const cid = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chat_conversations (owner_id, title, created_at, updated_at)
         VALUES ($1, $2, $3, $3) RETURNING id`,
        [ownerId, title, createdAt],
      )
    ).rows[0]!.id;
    createdConversationIds.push(cid);
    return cid;
  }

  async function seedChatTurn(opts: {
    conversationId: string;
    turnNumber: number;
    userContent: string;
    assistantStatus:
      | "answered"
      | "needs_clarification"
      | "insufficient_evidence"
      | "blocked"
      | "error";
    assistantContent: string;
    citationChunkIds?: string[];
    timestamp?: Date;
  }): Promise<{ userMsgId: string; assistantMsgId: string }> {
    const ts = opts.timestamp ?? baseNow;
    const turnStatus = opts.assistantStatus === "error" ? "error" : "completed";
    const turnId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chat_turns (conversation_id, turn_number, status, started_at, finished_at)
         VALUES ($1, $2, $3, $4, $4) RETURNING id`,
        [opts.conversationId, opts.turnNumber, turnStatus, ts],
      )
    ).rows[0]!.id;

    const userMsgId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chat_messages (turn_id, conversation_id, role, status, content, created_at)
         VALUES ($1, $2, 'user', NULL, $3, $4) RETURNING id`,
        [turnId, opts.conversationId, opts.userContent, ts],
      )
    ).rows[0]!.id;

    const needsModel =
      opts.assistantStatus === "answered" ||
      opts.assistantStatus === "needs_clarification";
    const needsErr =
      opts.assistantStatus === "blocked" || opts.assistantStatus === "error";

    const assistantMsgId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chat_messages (
           turn_id, conversation_id, role, status, content,
           model_id, config_key, input_tokens, output_tokens, latency_ms, error_code, created_at
         ) VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id`,
        [
          turnId,
          opts.conversationId,
          opts.assistantStatus,
          opts.assistantContent,
          needsModel ? "gpt-6-luna" : null,
          needsModel ? "b0-test" : null,
          needsModel ? 50 : null,
          needsModel ? 20 : null,
          needsModel ? 100 : null,
          needsErr ? "TEST_ERR" : null,
          ts,
        ],
      )
    ).rows[0]!.id;

    for (const [idx, chunkId] of (opts.citationChunkIds ?? []).entries()) {
      await admin.query(
        `INSERT INTO public.chat_citations (message_id, ordinal, chunk_id)
         VALUES ($1, $2, $3)`,
        [assistantMsgId, idx + 1, chunkId],
      );
    }

    return { userMsgId, assistantMsgId };
  }

  const convA1 = await seedConversation(
    studentA,
    "Hội thoại 1 của A",
    new Date("2026-10-25T07:00:00.000Z"),
  );
  const convA2 = await seedConversation(
    studentA,
    "Hội thoại 2 của A",
    new Date("2026-10-25T07:30:00.000Z"),
  );
  const convB1 = await seedConversation(
    studentB,
    "Hội thoại riêng của B",
    new Date("2026-10-25T07:10:00.000Z"),
  );

  const turnA1 = await seedChatTurn({
    conversationId: convA1,
    turnNumber: 1,
    userContent: "A1_TURN1_USER: Em nghỉ 46 buổi có sao không?",
    assistantStatus: "answered",
    assistantContent: "A1_TURN1_ASSISTANT: Theo TT22 tối đa 45 buổi.",
    citationChunkIds: [pubDoc1.chunkId],
    timestamp: new Date("2026-10-25T07:01:00.000Z"), // identical timestamp for user & assistant!
  });
  await seedChatTurn({
    conversationId: convA1,
    turnNumber: 2,
    userContent: "A1_TURN2_UNSELECTED_SECRET_USER",
    assistantStatus: "answered",
    assistantContent: "A1_TURN2_UNSELECTED_SECRET_ASSISTANT",
    citationChunkIds: [pubDoc1.chunkId],
  });
  const turnA1Blocked = await seedChatTurn({
    conversationId: convA1,
    turnNumber: 3,
    userContent: "Câu hỏi bị chặn",
    assistantStatus: "blocked",
    assistantContent: "Nội dung bị chặn.",
  });
  const turnA1Redacted = await seedChatTurn({
    conversationId: convA1,
    turnNumber: 4,
    userContent: "Câu hỏi nguồn thu hồi",
    assistantStatus: "answered",
    assistantContent: "Câu trả lời trích nguồn đã thu hồi.",
    citationChunkIds: [revokedDoc.chunkId],
  });
  const turnA1NoCiteAnswered = await seedChatTurn({
    conversationId: convA1,
    turnNumber: 5,
    userContent: "Câu hỏi thiếu citation",
    assistantStatus: "answered",
    assistantContent: "Trả lời không có citation.",
    citationChunkIds: [],
  });
  const turnA2 = await seedChatTurn({
    conversationId: convA2,
    turnNumber: 1,
    userContent: "A2_TURN1_USER: Hỏi thêm về rèn luyện hè.",
    assistantStatus: "needs_clarification",
    assistantContent: "A2_TURN1_ASSISTANT: Bạn đang học lớp mấy?",
  });
  const turnB1 = await seedChatTurn({
    conversationId: convB1,
    turnNumber: 1,
    userContent: "B1_PRIVATE_SECRET_TEXT",
    assistantStatus: "answered",
    assistantContent: "B1_PRIVATE_ASSISTANT_TEXT",
    citationChunkIds: [pubDoc1.chunkId],
  });

  // 1. Verify least-privilege grants & database triggers directly on doan2_app pool.
  await assert.rejects(() =>
    pool.query(
      `INSERT INTO public.advisory_tickets (
         owner_id, assigned_staff_id, title, body, revision, status, draft_mode,
         submitted_content_sha256, created_at, updated_at, submitted_at
       ) VALUES ($1, $2, 'Bypass', 'Bypass body', 1, 'submitted', 'manual', $3, $4, $4, $4)`,
      [studentA, staffA, "c".repeat(64), baseNow],
    ),
  );
  await assert.rejects(() =>
    pool.query(
      `INSERT INTO public.advisory_tickets (
         owner_id, title, body, revision, status, draft_mode, created_at, updated_at
       ) VALUES ($1, 'Inactive', 'Body', 1, 'draft', 'manual', $2, $2)`,
      [inactiveStudent, baseNow],
    ),
  );

  // 2. Manual draft creation succeeds even when OPENAI_API_KEY is unset!
  delete process.env.OPENAI_API_KEY;
  const historicalSessionHashes = new Map<string, string>();
  for (const userId of [studentA, studentB, staffA, staffB]) {
    const hash = randomBytes(32).toString("hex");
    historicalSessionHashes.set(userId, hash);
    await admin.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
      [hash, userId, baseNow, new Date(baseNow.getTime() + 4 * 3600_000)],
    );
  }
  const ctxA = makeCtx(
    studentA,
    "student",
    baseNow,
    historicalSessionHashes.get(studentA),
  );
  const ctxB = makeCtx(
    studentB,
    "student",
    baseNow,
    historicalSessionHashes.get(studentB),
  );
  const ctxStaffA = makeCtx(
    staffA,
    "staff",
    baseNow,
    historicalSessionHashes.get(staffA),
  );
  const ctxStaffB = makeCtx(
    staffB,
    "staff",
    baseNow,
    historicalSessionHashes.get(staffB),
  );

  const manualDraft = await createTicketDraft(
    ctxA,
    {
      title: "  Xin   tư vấn\u0020lịch học  ",
      body: "Em cần hỏi về quy định\r\nnghỉ học lớp 10.",
      useAi: false,
      sourceRefs: [pubDoc1.versionId],
    },
    makeServices(pool, {
      draftProvider: () => {
        throw new Error("Should not call draftProvider for manual draft");
      },
    }),
  );
  createdTicketIds.push(manualDraft.id);
  assert.equal(manualDraft.status, "draft");
  assert.equal(manualDraft.revision, 1);
  assert.equal(manualDraft.draftMode, "manual");
  assert.equal(manualDraft.title, "Xin tư vấn lịch học");
  assert.equal(manualDraft.body, "Em cần hỏi về quy định\nnghỉ học lớp 10.");
  assert.equal(manualDraft.events.length, 1);
  assert.equal(manualDraft.events[0]!.action, "draft_created");
  assert.equal(manualDraft.events[0]!.content, null);

  // Runtime role cannot DELETE ticket, dependencies, or events.
  await assert.rejects(() =>
    pool.query(`DELETE FROM public.advisory_tickets WHERE id = $1`, [
      manualDraft.id,
    ]),
  );
  await assert.rejects(() =>
    pool.query(`DELETE FROM public.ticket_events WHERE ticket_id = $1`, [
      manualDraft.id,
    ]),
  );
  await assert.rejects(() =>
    pool.query(
      `UPDATE public.ticket_events SET action = 'submitted' WHERE ticket_id = $1`,
      [manualDraft.id],
    ),
  );
  // Cannot update immutable columns via doan2_app.
  await assert.rejects(() =>
    pool.query(
      `UPDATE public.advisory_tickets SET owner_id = $1 WHERE id = $2`,
      [studentB, manualDraft.id],
    ),
  );
  // Cannot insert mismatched event (e.g., answered on draft or wrong actor).
  await assert.rejects(() =>
    pool.query(
      `INSERT INTO public.ticket_events (ticket_id, actor_id, action, content, ticket_revision, idempotency_key, request_sha256, created_at)
       VALUES ($1, $2, 'answered', 'Fake', 1, 'k1', $3, $4)`,
      [manualDraft.id, staffA, "d".repeat(64), baseNow],
    ),
  );

  // 3. AI-assisted draft: prompt capture, deterministic ordering, AT-08 injection defense, false claim rejection, failure recovery.
  let capturedAiInput: TicketDraftAiInput | undefined;
  const aiDraft = await createTicketDraft(
    ctxA,
    {
      title: "Gợi ý tiêu đề",
      useAi: true,
      // Provide out-of-order IDs across 2 conversations + same-timestamp turn!
      selectedMessageIds: [
        turnA2.assistantMsgId,
        turnA1.assistantMsgId,
        turnA1.userMsgId,
        turnA2.userMsgId,
      ],
      sourceRefs: [pubDoc2.versionId],
    },
    makeServices(pool, {
      draftProvider: () => ({
        async countTokens(aiInput) {
          capturedAiInput = aiInput;
          return 180;
        },
        async generateDraft() {
          return {
            title: "Phiếu nháp về số buổi nghỉ và rèn luyện hè",
            body: "Em muốn hỏi về quy định 45 buổi nghỉ và rèn luyện hè.",
            inputTokens: 180,
            outputTokens: 40,
            modelId: "gpt-6-luna",
          };
        },
      }),
    }),
  );
  createdTicketIds.push(aiDraft.id);
  assert.equal(aiDraft.status, "draft");
  assert.equal(aiDraft.draftMode, "ai_assisted");
  assert.deepEqual(
    capturedAiInput?.selectedMessages.map((m) => m.content),
    [
      "A1_TURN1_USER: Em nghỉ 46 buổi có sao không?",
      "A1_TURN1_ASSISTANT: Theo TT22 tối đa 45 buổi.",
      "A2_TURN1_USER: Hỏi thêm về rèn luyện hè.",
      "A2_TURN1_ASSISTANT: Bạn đang học lớp mấy?",
    ],
  );
  const serializedAiInput = JSON.stringify(capturedAiInput);
  assert.ok(!serializedAiInput.includes("A1_TURN2_UNSELECTED_SECRET"));
  assert.ok(!serializedAiInput.includes("B1_PRIVATE_SECRET_TEXT"));
  assert.ok(!serializedAiInput.includes(studentA));

  // Verify advisory_ticket_dependencies recorded BOTH pubDoc1 (from turnA1 citation) AND pubDoc2 (from sourceRefs).
  const recordedDeps = (
    await admin.query<{ document_version_id: string }>(
      `SELECT document_version_id FROM public.advisory_ticket_dependencies WHERE ticket_id = $1`,
      [aiDraft.id],
    )
  ).rows.map((r) => r.document_version_id);
  assert.deepEqual(
    recordedDeps.sort(),
    [pubDoc1.versionId, pubDoc2.versionId].sort(),
  );

  // Mixed owned + foreign + nonexistent message IDs must fail uniformly with NOT_FOUND and never call LLM.
  let llmCalledOnForbidden = false;
  for (const badIds of [
    [turnA1.userMsgId, turnB1.userMsgId],
    [turnA1.userMsgId, randomUUID()],
  ]) {
    await assert.rejects(
      () =>
        createTicketDraft(
          ctxA,
          { useAi: true, selectedMessageIds: badIds },
          makeServices(pool, {
            draftProvider: () => ({
              async countTokens() {
                llmCalledOnForbidden = true;
                return 10;
              },
              async generateDraft() {
                llmCalledOnForbidden = true;
                return {
                  title: "x",
                  body: "y",
                  inputTokens: 1,
                  outputTokens: 1,
                  modelId: "gpt-6-luna",
                };
              },
            }),
          }),
        ),
      { code: "NOT_FOUND" },
    );
  }
  assert.equal(llmCalledOnForbidden, false);

  // Blocked, redacted-citation, and 0-citation answered messages are rejected with INVALID_INPUT.
  for (const badMsgId of [
    turnA1Blocked.assistantMsgId,
    turnA1Redacted.assistantMsgId,
    turnA1NoCiteAnswered.assistantMsgId,
  ]) {
    await assert.rejects(
      () =>
        createTicketDraft(
          ctxA,
          { useAi: true, selectedMessageIds: [badMsgId] },
          makeServices(pool),
        ),
      { code: "INVALID_INPUT" },
    );
  }
  // Staff / draft / revoked sourceRefs are rejected with INVALID_INPUT.
  for (const badSource of [
    staffDoc.versionId,
    draftDoc.versionId,
    revokedDoc.versionId,
  ]) {
    await assert.rejects(
      () =>
        createTicketDraft(
          ctxA,
          {
            title: "Test",
            body: "Body",
            useAi: false,
            sourceRefs: [badSource],
          },
          makeServices(pool),
        ),
      { code: "INVALID_INPUT" },
    );
  }

  // AI failures (blocked, rate limit, timeout, factory error) release actor lock & permit and leave DB clean.
  const sharedActors = new Set<string>();
  const sharedPermits = new GenerationPermitPool(1);
  const countBeforeFailures = (
    await admin.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM public.advisory_tickets WHERE owner_id = $1`,
      [studentA],
    )
  ).rows[0]!.count;

  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        { title: "Hỏi", useAi: true },
        makeServices(pool, {
          inFlightActors: sharedActors,
          permits: sharedPermits,
          draftProvider: () => ({
            async countTokens() {
              return 50;
            },
            async generateDraft() {
              throw new GenerationError("GENERATION_BLOCKED");
            },
          }),
        }),
      ),
    { code: "AI_DRAFT_BLOCKED" },
  );
  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        { title: "Hỏi", useAi: true },
        makeServices(pool, {
          inFlightActors: sharedActors,
          permits: sharedPermits,
          deadlineMs: 25,
          draftProvider: () => ({
            async countTokens() {
              return 50;
            },
            async generateDraft() {
              // Ignore AbortSignal intentionally to test awaitWithSignal deadline enforcement.
              await new Promise((r) => setTimeout(r, 200));
              return {
                title: "Late",
                body: "Late",
                inputTokens: 1,
                outputTokens: 1,
                modelId: "gpt-6-luna",
              };
            },
          }),
        }),
      ),
    { code: "AI_DRAFT_UNAVAILABLE" },
  );
  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        { title: "Hỏi", useAi: true },
        makeServices(pool, {
          inFlightActors: sharedActors,
          permits: sharedPermits,
          draftProvider: () => {
            throw new Error("Missing key");
          },
        }),
      ),
    { code: "AI_DRAFT_UNAVAILABLE" },
  );
  assert.equal(sharedActors.size, 0);
  const afterFailurePermit = sharedPermits.acquire();
  assert.ok(afterFailurePermit);
  afterFailurePermit();

  const countAfterFailures = (
    await admin.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM public.advisory_tickets WHERE owner_id = $1`,
      [studentA],
    )
  ).rows[0]!.count;
  assert.equal(countAfterFailures, countBeforeFailures);

  // 4. Atomicity: force ticket_events INSERT failure and verify zero partial ticket/source/dependency rows remain.
  const failingPool = {
    async connect() {
      const realClient = await pool.connect();
      return new Proxy(realClient, {
        get(target, prop) {
          if (prop === "query") {
            return async (text: unknown, values?: unknown[]) => {
              if (
                typeof text === "string" &&
                text.includes("INSERT INTO public.ticket_events")
              ) {
                throw new Error("Injected event insert failure");
              }
              return target.query(text as string, values);
            };
          }
          const val = Reflect.get(target, prop, target);
          return typeof val === "function" ? val.bind(target) : val;
        },
      });
    },
    query: pool.query.bind(pool),
  } as unknown as Pool;

  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        {
          title: "Atomic rollback test",
          body: "Should rollback everything",
          useAi: false,
          sourceRefs: [pubDoc1.versionId],
        },
        makeServices(failingPool),
      ),
    { code: "DEPENDENCY_UNAVAILABLE" },
  );
  const leakedAtomic = await admin.query(
    `SELECT id FROM public.advisory_tickets WHERE owner_id = $1 AND title = 'Atomic rollback test'`,
    [studentA],
  );
  assert.equal(leakedAtomic.rowCount, 0);

  // 5. TOCTOU during AI generation:
  // (a) Cited doc from selected assistant message gets revoked while AI call runs (even when sourceRefs: []!).
  const tempCitedDoc = await seedDocVersion({
    title: "Nguồn tạm trong citation",
    accessLevel: "public",
    status: "published",
  });
  const tempTurn = await seedChatTurn({
    conversationId: convA2,
    turnNumber: 2,
    userContent: "Câu hỏi dùng nguồn tạm",
    assistantStatus: "answered",
    assistantContent: "Trả lời từ nguồn tạm.",
    citationChunkIds: [tempCitedDoc.chunkId],
  });
  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        {
          useAi: true,
          selectedMessageIds: [tempTurn.assistantMsgId],
          sourceRefs: [],
        },
        makeServices(pool, {
          draftProvider: () => ({
            async countTokens() {
              return 50;
            },
            async generateDraft() {
              await admin.query(
                `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
                [staffA, baseNow, tempCitedDoc.versionId],
              );
              return {
                title: "Nháp sau khi citation bị thu hồi",
                body: "Không được phép lưu.",
                inputTokens: 50,
                outputTokens: 20,
                modelId: "gpt-6-luna",
              };
            },
          }),
        }),
      ),
    { code: "INVALID_INPUT" },
  );

  // (b) Explicit expiring source expires during delayed AI call.
  let clockNow = new Date("2026-10-25T08:04:00.000Z");
  await assert.rejects(
    () =>
      createTicketDraft(
        makeCtx(studentA, "student", clockNow),
        {
          title: "Kiểm tra hết hạn",
          useAi: true,
          sourceRefs: [expiringDoc.versionId],
        },
        makeServices(pool, {
          now: () => clockNow,
          draftProvider: () => ({
            async countTokens() {
              return 50;
            },
            async generateDraft() {
              clockNow = new Date("2026-10-25T08:06:00.000Z");
              return {
                title: "Hết hạn",
                body: "Không lưu.",
                inputTokens: 50,
                outputTokens: 20,
                modelId: "gpt-6-luna",
              };
            },
          }),
        }),
      ),
    { code: "INVALID_INPUT" },
  );

  // 6. Editing, revision conflict, concurrency race, and cross-student isolation.
  const edited = await editTicketDraft(
    ctxA,
    manualDraft.id,
    {
      expectedRevision: 1,
      title: "Tiêu đề đã sửa",
      sourceRefs: [pubDoc1.versionId, pubDoc2.versionId],
    },
    makeServices(pool, { now: () => new Date("2026-10-25T08:02:00.000Z") }),
  );
  assert.equal(edited.revision, 2);
  assert.equal(edited.title, "Tiêu đề đã sửa");
  assert.equal(edited.sourceRefs.length, 2);
  assert.equal(edited.events.length, 2);
  assert.equal(edited.events[1]!.action, "draft_updated");

  // Stale revision -> TICKET_CONFLICT.
  await assert.rejects(
    () =>
      editTicketDraft(
        ctxA,
        manualDraft.id,
        { expectedRevision: 1, title: "Cũ" },
        makeServices(pool),
      ),
    { code: "TICKET_CONFLICT" },
  );

  // Two concurrent PATCH calls at revision 2 -> 1 succeeds, 1 gets TICKET_CONFLICT.
  const raceResults = await Promise.allSettled([
    editTicketDraft(
      ctxA,
      manualDraft.id,
      { expectedRevision: 2, body: "Race A" },
      makeServices(pool, { now: () => new Date("2026-10-25T08:03:00.000Z") }),
    ),
    editTicketDraft(
      ctxA,
      manualDraft.id,
      { expectedRevision: 2, body: "Race B" },
      makeServices(pool, { now: () => new Date("2026-10-25T08:03:00.000Z") }),
    ),
  ]);
  const fulfilled = raceResults.filter((r) => r.status === "fulfilled");
  const rejected = raceResults.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(
    (rejected[0]!.reason as { code?: string }).code,
    "TICKET_CONFLICT",
  );

  // Student B cannot read or edit Student A's draft.
  await assert.rejects(
    () => getTicket(ctxB, manualDraft.id, makeServices(pool)),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(
    () =>
      editTicketDraft(
        ctxB,
        manualDraft.id,
        { expectedRevision: 3, title: "Hijack" },
        makeServices(pool),
      ),
    { code: "NOT_FOUND" },
  );

  // 7. Create a submitted ticket via valid lifecycle transitions (simulating T10/T11 boundary) and test DB guards + staff visibility + post-save revocation redaction.
  const submittedTicket = await createTicketDraft(
    ctxA,
    {
      title: "Phiếu AI chuẩn bị gửi",
      useAi: true,
      selectedMessageIds: [turnA1.assistantMsgId],
      sourceRefs: [pubDoc2.versionId],
    },
    makeServices(pool, {
      draftProvider: () => ({
        async countTokens() {
          return 50;
        },
        async generateDraft() {
          return {
            title: "Câu hỏi đã soạn từ AI trước khi gửi",
            body: "Nội dung dựa trên TT22 và hướng dẫn lớp 10-11.",
            inputTokens: 50,
            outputTokens: 20,
            modelId: "gpt-6-luna",
          };
        },
      }),
    }),
  );
  createdTicketIds.push(submittedTicket.id);

  // Edit the AI draft once before submission to verify dependency tracking still applies after edits!
  const editedAiBeforeSubmit = await editTicketDraft(
    ctxA,
    submittedTicket.id,
    { expectedRevision: 1, body: "Nội dung đã chỉnh sửa bổ sung trước gửi." },
    makeServices(pool, { now: () => new Date("2026-10-25T08:04:00.000Z") }),
  );
  assert.equal(editedAiBeforeSubmit.revision, 2);

  // Guard checks: draft -> submitted with inactive staff MUST fail.
  const submitAt = new Date();
  const snap = buildCanonicalTicketSubmissionSnapshot({
    title: editedAiBeforeSubmit.title,
    body: editedAiBeforeSubmit.body,
    sourceRefs: [pubDoc2.versionId],
  });
  await assert.rejects(() =>
    admin.query(
      `UPDATE public.advisory_tickets
       SET status = 'submitted',
           assigned_staff_id = $1,
           submitted_content_sha256 = $2,
           submitted_at = $3,
           updated_at = $3,
           revision = 3
       WHERE id = $4`,
      [inactiveStaff, snap.contentSha256, submitAt, submittedTicket.id],
    ),
  );

  // Valid transition draft -> submitted (assigned to staffA) using doan2_app runtime pool
  // after a committed preview to verify trigger correspondence & FOR SHARE grant (#13, #14, #15)
  // and 007-confirmations consumed token invariant.
  const submitSessionHash = sha256Hex(sessionTokenByUser.get(studentA)!);
  const submitContent = `${editedAiBeforeSubmit.title}\n\n${editedAiBeforeSubmit.body}`;
  const confCreatedAt = submitAt;
  const confExpiresAt = new Date(confCreatedAt.getTime() + 5 * 60_000);

  const appTx = await pool.connect();
  let subEvId: string;
  try {
    await appTx.query("BEGIN");
    const confId = (
      await appTx.query<{ id: string }>(
        `INSERT INTO public.action_confirmations (
           actor_id, session_binding_hash, ticket_id, action, expected_revision,
           content, content_sha256, token_sha256, created_at, expires_at
         )
         VALUES ($1, $2, $3, 'submit_ticket', 2, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          studentA,
          submitSessionHash,
          submittedTicket.id,
          submitContent,
          snap.contentSha256,
          sha256Hex("t09-fixture-submit-token"),
          confCreatedAt,
          confExpiresAt,
        ],
      )
    ).rows[0]!.id;
    await appTx.query(
      `INSERT INTO public.action_confirmation_sources (confirmation_id, ordinal, document_version_id)
       VALUES ($1, 1, $2)`,
      [confId, pubDoc2.versionId],
    );
    await appTx.query("COMMIT");

    await appTx.query("BEGIN");
    await appTx.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE id = $2`,
      [submitAt, confId],
    );
    await appTx.query(
      `UPDATE public.advisory_tickets
       SET status = 'submitted',
           assigned_staff_id = $1,
           submitted_content_sha256 = $2,
           submitted_at = $3,
           updated_at = $3,
           revision = 3
       WHERE id = $4`,
      [staffA, snap.contentSha256, submitAt, submittedTicket.id],
    );
    subEvId = (
      await appTx.query<{ id: string }>(
        `INSERT INTO public.ticket_events (
           ticket_id, actor_id, action, content, ticket_revision,
           idempotency_key, request_sha256, created_at
         ) VALUES ($1, $2, 'submitted', $3, 3, 'idem-submit-1', $4, $5)
         RETURNING id`,
        [
          submittedTicket.id,
          studentA,
          submitContent,
          sha256Hex("req-1"),
          submitAt,
        ],
      )
    ).rows[0]!.id;
    await appTx.query(
      `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
       VALUES ($1, 1, $2)`,
      [subEvId, pubDoc2.versionId],
    );
    await appTx.query("COMMIT");
  } catch (err) {
    await appTx.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    appTx.release();
  }

  // Late insertion into advisory_ticket_dependencies or ticket_event_sources after creation transaction MUST fail (#15).
  await assert.rejects(() =>
    admin.query(
      `INSERT INTO public.advisory_ticket_dependencies (ticket_id, document_version_id)
       VALUES ($1, $2)`,
      [manualDraft.id, pubDoc2.versionId],
    ),
  );
  await assert.rejects(() =>
    pool.query(
      `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id)
       VALUES ($1, 2, $2)`,
      [subEvId, pubDoc1.versionId],
    ),
  );

  // Updating advisory_tickets without matching ticket_events MUST fail on COMMIT (#14).
  const missingEventTx = await admin.connect();
  try {
    await missingEventTx.query("BEGIN");
    await missingEventTx.query(
      `UPDATE public.advisory_tickets SET title = 'NoEvent', revision = 4 WHERE id = $1`,
      [manualDraft.id],
    );
    await assert.rejects(() => missingEventTx.query("COMMIT"));
  } finally {
    await missingEventTx.query("ROLLBACK").catch(() => {});
    missingEventTx.release();
  }

  // Duplicate draft_updated event for existing revision MUST fail (#14).
  await assert.rejects(() =>
    admin.query(
      `INSERT INTO public.ticket_events (
         ticket_id, actor_id, action, content, ticket_revision,
         idempotency_key, request_sha256, created_at
       ) VALUES ($1, $2, 'draft_updated', NULL, 2, NULL, NULL, $3)`,
      [manualDraft.id, studentA, submitAt],
    ),
  );

  // Cleanup gate rejects admin DELETE without SET LOCAL and rejects doan2_app even with SET LOCAL (#16).
  await assert.rejects(() =>
    admin.query(`DELETE FROM public.ticket_events WHERE ticket_id = $1`, [
      manualDraft.id,
    ]),
  );
  const runtimeCleanupTx = await pool.connect();
  try {
    await runtimeCleanupTx.query("BEGIN");
    await runtimeCleanupTx.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
    await assert.rejects(() =>
      runtimeCleanupTx.query(
        `DELETE FROM public.advisory_ticket_sources WHERE ticket_id = $1`,
        [submittedTicket.id],
      ),
    );
  } finally {
    await runtimeCleanupTx.query("ROLLBACK").catch(() => {});
    runtimeCleanupTx.release();
  }

  // editTicketDraft atomicity: forced ticket_events failure rolls back title/body/revision AND source replacement!
  await assert.rejects(
    () =>
      editTicketDraft(
        ctxA,
        manualDraft.id,
        {
          expectedRevision: 3,
          title: "Should Rollback Edit",
          sourceRefs: [pubDoc1.versionId],
        },
        makeServices(failingPool),
      ),
    { code: "DEPENDENCY_UNAVAILABLE" },
  );
  const afterFailedEdit = await getTicket(
    ctxA,
    manualDraft.id,
    makeServices(pool),
  );
  assert.equal(afterFailedEdit.revision, 3);
  assert.equal(afterFailedEdit.title, "Tiêu đề đã sửa");
  assert.equal(afterFailedEdit.sourceRefs.length, 2);

  // Simultaneous same-actor AI request -> TICKET_BUSY (409); exhausted permit pool -> TICKET_CAPACITY (429);
  // token budget overflow -> INVALID_INPUT (422); post-lock expiry -> INVALID_INPUT (422).
  const busyActors = new Set<string>([studentA]);
  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        { title: "Busy test", useAi: true },
        makeServices(pool, { inFlightActors: busyActors }),
      ),
    { code: "TICKET_BUSY" },
  );
  const zeroPermits = new GenerationPermitPool(1);
  const heldPermit = zeroPermits.acquire()!;
  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        { title: "Capacity test", useAi: true },
        makeServices(pool, { permits: zeroPermits }),
      ),
    { code: "TICKET_CAPACITY" },
  );
  heldPermit();

  await assert.rejects(
    () =>
      createTicketDraft(
        ctxA,
        { title: "Token overflow", useAi: true },
        makeServices(pool, {
          draftProvider: () => ({
            async countTokens() {
              return 7_681;
            },
            async generateDraft() {
              throw new Error("Should not generate");
            },
          }),
        }),
      ),
    { code: "INVALID_INPUT" },
  );

  // Post-lock expiry check (#2): advance resolved.now() AFTER FOR SHARE query runs!
  let postLockClock = new Date("2026-10-25T08:04:00.000Z");
  const lockPool = {
    async connect() {
      const realClient = await pool.connect();
      return new Proxy(realClient, {
        get(target, prop) {
          if (prop === "query") {
            return async (text: unknown, values?: unknown[]) => {
              const res = await target.query(text as string, values);
              if (typeof text === "string" && text.includes("FOR SHARE")) {
                postLockClock = new Date("2026-10-25T08:06:00.000Z");
              }
              return res;
            };
          }
          const val = Reflect.get(target, prop, target);
          return typeof val === "function" ? val.bind(target) : val;
        },
      });
    },
    query: pool.query.bind(pool),
  } as unknown as Pool;
  await assert.rejects(
    () =>
      createTicketDraft(
        makeCtx(studentA, "student", new Date("2026-10-25T08:04:00.000Z")),
        {
          title: "Post lock expiry",
          body: "Should reject after lock timestamp advance",
          useAi: false,
          sourceRefs: [expiringDoc.versionId],
        },
        makeServices(lockPool, { now: () => postLockClock }),
      ),
    { code: "INVALID_INPUT" },
  );

  // Verify triggers protect submitted ticket:
  // Cannot reassign submitted ticket, change submitted_at, edit body, or mutate advisory_ticket_sources.
  await assert.rejects(() =>
    admin.query(
      `UPDATE public.advisory_tickets SET assigned_staff_id = $1, revision = 4 WHERE id = $2`,
      [staffB, submittedTicket.id],
    ),
  );
  await assert.rejects(() =>
    admin.query(
      `DELETE FROM public.advisory_ticket_sources WHERE ticket_id = $1`,
      [submittedTicket.id],
    ),
  );
  await assert.rejects(() =>
    admin.query(
      `UPDATE public.advisory_ticket_sources SET ticket_id = $1 WHERE ticket_id = $2`,
      [manualDraft.id, submittedTicket.id],
    ),
  );
  await assert.rejects(() =>
    editTicketDraft(
      ctxA,
      submittedTicket.id,
      { expectedRevision: 3, title: "Sửa sau gửi" },
      makeServices(pool),
    ),
  );

  // Staff A sees submittedTicket (with ONLY official events, zero draft events!); Staff B sees nothing.
  const staffAList = await listTickets(ctxStaffA, {}, makeServices(pool));
  assert.equal(staffAList.items.length, 1);
  assert.equal(staffAList.items[0]!.id, submittedTicket.id);
  const staffADraftFilter = await listTickets(
    ctxStaffA,
    { status: "draft" },
    makeServices(pool),
  );
  assert.equal(staffADraftFilter.items.length, 0);

  const staffADetail = await getTicket(
    ctxStaffA,
    submittedTicket.id,
    makeServices(pool),
  );
  assert.equal(staffADetail.events.length, 1);
  assert.equal(staffADetail.events[0]!.action, "submitted");
  await assert.rejects(
    () => getTicket(ctxStaffA, manualDraft.id, makeServices(pool)),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(
    () => getTicket(ctxStaffB, submittedTicket.id, makeServices(pool)),
    { code: "NOT_FOUND" },
  );

  // Post-save revocation of pubDoc1 (AI dependency):
  // - AI-assisted edited/submitted ticket MUST redact title/body/submitted event content for BOTH student & staff!
  // - Manual draft referencing pubDoc1 masks only that sourceRef while preserving manual title/body!
  await admin.query(
    `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
    [staffA, baseNow, pubDoc1.versionId],
  );

  const redactedAiDetail = await getTicket(
    ctxStaffA,
    submittedTicket.id,
    makeServices(pool),
  );
  assert.equal(redactedAiDetail.contentRedacted, true);
  assert.equal(redactedAiDetail.title, TICKET_REDACTED_CONTENT_MESSAGE);
  assert.equal(redactedAiDetail.body, TICKET_REDACTED_CONTENT_MESSAGE);
  assert.equal(redactedAiDetail.events[0]!.contentRedacted, true);
  assert.equal(
    redactedAiDetail.events[0]!.content,
    TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  );

  const redactedAiList = await listTickets(ctxStaffA, {}, makeServices(pool));
  assert.equal(redactedAiList.items[0]!.contentRedacted, true);
  assert.equal(redactedAiList.items[0]!.title, TICKET_REDACTED_CONTENT_MESSAGE);

  const manualAfterRevoke = await getTicket(
    ctxA,
    manualDraft.id,
    makeServices(pool),
  );
  assert.equal(manualAfterRevoke.contentRedacted, false);
  assert.equal(manualAfterRevoke.title, "Tiêu đề đã sửa");
  assert.equal(manualAfterRevoke.hasRedactedSources, true);
  assert.deepEqual(manualAfterRevoke.sourceRefs[0], {
    documentVersionId: null,
    documentTitle: TICKET_REDACTED_SOURCE_TITLE,
    version: null,
    redacted: true,
  });
  assert.equal(manualAfterRevoke.sourceRefs[1]!.redacted, false);

  // Restore pubDoc1 for HTTP tests below.
  await admin.query(
    `UPDATE public.document_versions SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = $1`,
    [pubDoc1.versionId],
  );

  // Selectable public sources list returns only readable public published docs.
  const selectable = await listSelectablePublicSources(
    ctxA,
    makeServices(pool),
  );
  const selectableIds = new Set(selectable.map((s) => s.documentVersionId));
  assert.ok(selectableIds.has(pubDoc1.versionId));
  assert.ok(selectableIds.has(pubDoc2.versionId));
  assert.equal(selectableIds.has(staffDoc.versionId), false);
  assert.equal(selectableIds.has(draftDoc.versionId), false);
  assert.equal(selectableIds.has(revokedDoc.versionId), false);
  await assert.rejects(
    () => listSelectablePublicSources(ctxStaffA, makeServices(pool)),
    { code: "FORBIDDEN" },
  );

  // 8. HTTP Route Adapter checks (auth, CSRF, Origin, Cache-Control, query, body bounds, duplicate keys, astral max payload).
  function makeHttpReq(
    path: string,
    method: string,
    opts: {
      userId?: string;
      body?: string | Uint8Array;
      origin?: string;
      csrf?: string;
      contentType?: string;
      contentLengthHeader?: string;
    } = {},
  ): NextRequest {
    const token = opts.userId ? sessionTokenByUser.get(opts.userId) : undefined;
    const validUserCsrf = token
      ? csrfToken(sha256Hex(token), config)
      : undefined;
    const headers: Record<string, string> = {};
    if (token) headers.cookie = `doan2_session=${token}`;
    if (opts.origin !== undefined) {
      if (opts.origin) headers.origin = opts.origin;
    } else if (method !== "GET") {
      headers.origin = config.appUrl.origin;
    }
    if (opts.csrf !== undefined) {
      if (opts.csrf) headers["x-csrf-token"] = opts.csrf;
    } else if (method !== "GET" && validUserCsrf) {
      headers["x-csrf-token"] = validUserCsrf;
    }
    if (opts.contentType !== undefined) {
      if (opts.contentType) headers["content-type"] = opts.contentType;
    } else if (method !== "GET") {
      headers["content-type"] = "application/json";
    }
    if (opts.contentLengthHeader !== undefined) {
      headers["content-length"] = opts.contentLengthHeader;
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

  // Unauthenticated -> 401 (even if CSRF missing, auth precedes CSRF) with private no-store.
  const unauthRes = await ticketsAdapter.ticketsPost(
    makeHttpReq("/api/tickets", "POST", { body: "{}", origin: "", csrf: "" }),
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("cache-control"), "private, no-store");

  // Staff mutation -> 403 FORBIDDEN even without valid CSRF or with valid CSRF.
  const staffPostRes = await ticketsAdapter.ticketsPost(
    makeHttpReq("/api/tickets", "POST", {
      userId: staffA,
      body: JSON.stringify({ title: "A", body: "B", useAi: false }),
    }),
  );
  assert.equal(staffPostRes.status, 403);

  // Bad Origin / CSRF -> 403.
  assert.equal(
    (
      await ticketsAdapter.ticketsPost(
        makeHttpReq("/api/tickets", "POST", {
          userId: studentA,
          body: "{}",
          origin: "https://evil.invalid",
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketsPost(
        makeHttpReq("/api/tickets", "POST", {
          userId: studentA,
          body: "{}",
          csrf: "bad-csrf",
        }),
      )
    ).status,
    403,
  );

  // Invalid query params -> 400.
  assert.equal(
    (
      await ticketsAdapter.ticketsGet(
        makeHttpReq("/api/tickets?page=1&page=2", "GET", { userId: studentA }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketsGet(
        makeHttpReq("/api/tickets?unknown=1", "GET", { userId: studentA }),
      )
    ).status,
    400,
  );

  // Invalid UTF-8, escaped duplicate JSON key, deep JSON -> 400.
  assert.equal(
    (
      await ticketsAdapter.ticketsPost(
        makeHttpReq("/api/tickets", "POST", {
          userId: studentA,
          body: new Uint8Array([0x7b, 0xff, 0x7d]),
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketsPost(
        makeHttpReq("/api/tickets", "POST", {
          userId: studentA,
          body: '{"title":"A","\\u0074itle":"B","body":"C","useAi":false}',
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketsPost(
        makeHttpReq("/api/tickets", "POST", {
          userId: studentA,
          body: `${'{"a":'.repeat(40)}1${"}".repeat(40)}`,
        }),
      )
    ).status,
    400,
  );

  // Chunked overflow > 131_072 bytes without Content-Length -> 413.
  const oversized = JSON.stringify({
    title: "Oversized",
    body: "a".repeat(132_000),
    useAi: false,
  });
  assert.equal(
    (
      await ticketsAdapter.ticketsPost(
        makeHttpReq("/api/tickets", "POST", {
          userId: studentA,
          body: oversized,
        }),
      )
    ).status,
    413,
  );

  // Maximum valid 8,000-code-point astral body (32,000+ UTF-8 bytes) -> 201!
  const maxAstralRes = await ticketsAdapter.ticketsPost(
    makeHttpReq("/api/tickets", "POST", {
      userId: studentA,
      body: JSON.stringify({
        title: "🎓".repeat(200),
        body: "🚀".repeat(8000),
        useAi: false,
      }),
    }),
  );
  assert.equal(maxAstralRes.status, 201);
  assert.equal(maxAstralRes.headers.get("cache-control"), "private, no-store");
  const maxAstralBody = (await maxAstralRes.json()) as {
    data: { id: string; status: string };
  };
  createdTicketIds.push(maxAstralBody.data.id);
  assert.equal(maxAstralBody.data.status, "draft");

  // Extra forbidden field -> 422.
  assert.equal(
    (
      await ticketsAdapter.ticketsPost(
        makeHttpReq("/api/tickets", "POST", {
          userId: studentA,
          body: JSON.stringify({
            title: "A",
            body: "B",
            useAi: false,
            status: "submitted",
          }),
        }),
      )
    ).status,
    422,
  );

  // PATCH via HTTP + GET list pagination shape + additional HTTP auth boundaries.
  const patchRes = await ticketsAdapter.ticketPatch(
    makeHttpReq(`/api/tickets/${maxAstralBody.data.id}`, "PATCH", {
      userId: studentA,
      body: JSON.stringify({
        expectedRevision: 1,
        title: "Đã rút gọn tiêu đề",
      }),
    }),
    maxAstralBody.data.id,
  );
  assert.equal(patchRes.status, 200);

  // Foreign student PATCH -> 404; staff PATCH -> 403.
  assert.equal(
    (
      await ticketsAdapter.ticketPatch(
        makeHttpReq(`/api/tickets/${maxAstralBody.data.id}`, "PATCH", {
          userId: studentB,
          body: JSON.stringify({ expectedRevision: 2, title: "Foreign edit" }),
        }),
        maxAstralBody.data.id,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketPatch(
        makeHttpReq(`/api/tickets/${maxAstralBody.data.id}`, "PATCH", {
          userId: staffA,
          body: JSON.stringify({ expectedRevision: 2, title: "Staff edit" }),
        }),
        maxAstralBody.data.id,
      )
    ).status,
    403,
  );

  // True ReadableStream chunked overflow > 131_072 bytes without Content-Length -> 413.
  const streamReq = new NextRequest(`${config.appUrl.origin}/api/tickets`, {
    method: "POST",
    headers: {
      cookie: `doan2_session=${sessionTokenByUser.get(studentA)}`,
      origin: config.appUrl.origin,
      "x-csrf-token": csrfToken(
        sha256Hex(sessionTokenByUser.get(studentA)!),
        config,
      ),
      "content-type": "application/json",
    },
    duplex: "half",
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new TextEncoder().encode("x".repeat(40_000));
        for (let i = 0; i < 4; i++) controller.enqueue(chunk);
        controller.close();
      },
    }),
  });
  assert.equal((await ticketsAdapter.ticketsPost(streamReq)).status, 413);

  // Expired session -> 401; inactive user session -> 401.
  const expiredRaw = randomBytes(32).toString("base64url");
  await admin.query(
    `INSERT INTO public.auth_sessions
       (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
     VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
    [
      sha256Hex(expiredRaw),
      studentA,
      new Date(realNow.getTime() - 2 * 3600_000),
      new Date(realNow.getTime() - 1000),
    ],
  );
  assert.equal(
    (
      await ticketsAdapter.ticketsGet(
        new NextRequest(`${config.appUrl.origin}/api/tickets`, {
          method: "GET",
          headers: { cookie: `doan2_session=${expiredRaw}` },
        }),
      )
    ).status,
    401,
  );

  const inactiveRaw = randomBytes(32).toString("base64url");
  await admin.query(
    `INSERT INTO public.auth_sessions
       (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
     VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
    [
      sha256Hex(inactiveRaw),
      inactiveStudent,
      realNow,
      new Date(realNow.getTime() + 3600_000),
    ],
  );
  assert.equal(
    (
      await ticketsAdapter.ticketsGet(
        new NextRequest(`${config.appUrl.origin}/api/tickets`, {
          method: "GET",
          headers: { cookie: `doan2_session=${inactiveRaw}` },
        }),
      )
    ).status,
    401,
  );

  const listRes = await ticketsAdapter.ticketsGet(
    makeHttpReq("/api/tickets?page=1&pageSize=20", "GET", { userId: studentA }),
  );
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as {
    data: unknown[];
    pagination: { page: number; pageSize: number; totalItems: number };
    requestId: string;
  };
  assert.ok(Array.isArray(listJson.data));
  assert.equal(listJson.pagination.page, 1);
  assert.equal(listJson.pagination.pageSize, 20);
  assert.ok(listJson.pagination.totalItems >= 3);
});
