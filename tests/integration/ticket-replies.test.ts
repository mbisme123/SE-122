import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool, type PoolClient } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import { parseCreateTestSuiteVersionInput } from "../../src/contracts/test-suites.ts";
import {
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  TICKET_MAX_CLOSE_EXPECTED_REVISION,
  TICKET_MAX_MUTABLE_REVISION,
  TICKET_MAX_REPLY_EXPECTED_REVISION,
  TICKET_MAX_REVISION,
  TICKET_REDACTED_SOURCE_TITLE,
} from "../../src/contracts/tickets.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import {
  closeTicket,
  createTicketDraft,
  draftTicketReply,
  editTicketDraft,
  getTicket,
  listSelectableReplySources,
  listTickets,
  previewReply,
  previewSubmission,
  pruneExpiredUnconsumedConfirmations,
  publishReply,
  submitTicket,
  type AdvisoryTicketServices,
} from "../../src/server/composition/tickets.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { GenerationError } from "../../src/contracts/ai.ts";
import { GenerationPermitPool } from "../../src/server/generation-permits.ts";
import { revokeSession } from "../../src/server/composition/identity.ts";
import {
  buildCanonicalTicketReplySnapshot,
  type DefaultStaffTarget,
} from "../../src/modules/tickets/public.ts";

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

test("T11 advisory ticket replies, confirmation provenance, closure, DB guards and HTTP boundaries", async (t) => {
  const candidateOnly = process.env.DOAN2_T13_TICKET_CANDIDATE === "1";
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  if (candidateOnly) {
    const manifest = "eval/datasets/t13-valid-candidate-manifest.json";
    assert.equal(
      createHash("sha256").update(readFileSync(manifest)).digest("hex"),
      "3f4a21cb03a2a60016c23a2afa4016813e7e4d3425eb2ad20ca2a5286a0f0613",
    );
    execFileSync(process.execPath, [
      "scripts/check-t13-candidates.ts",
      "--verify",
      manifest,
    ]);
  }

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
  const issuer = `https://ticket-replies.invalid/${runId}`;
  const createdUserIds: string[] = [];
  const createdDocIds: string[] = [];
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
          `DELETE FROM public.ticket_reply_draft_provenance WHERE draft_id IN (
             SELECT id FROM public.ticket_reply_drafts WHERE ticket_id = ANY($1::uuid[])
           )`,
          [ticketRows],
        );
        await cleanup.query(
          `DELETE FROM public.ticket_reply_drafts WHERE ticket_id = ANY($1::uuid[])`,
          [ticketRows],
        );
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
          .query("SELECT pg_advisory_unlock(207619, 11)")
          .catch(() => {});
        cleanupRefs.suiteLockClient.release();
      }
      await closePool();
      await pool.end();
      await admin.end();
    }
  });

  cleanupRefs.suiteLockClient = await admin.connect();
  await cleanupRefs.suiteLockClient.query(
    "SELECT pg_advisory_lock(207619, 11)",
  );

  await migrate(admin);
  await admin.query(
    "GRANT ALL ON public.ticket_reply_draft_dependencies, public.ticket_reply_drafts, public.ticket_reply_draft_provenance, public.action_confirmation_dependencies, public.ticket_event_dependencies TO doan2_app",
  );
  await provisionLab(adminUrl, runtimeUrl);

  const realNow = new Date();
  const userRows = (
    await admin.query<{ id: string; subject: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES
         ($1, 'stu-a', 'Học sinh A T11', 'student', true, $2),
         ($1, 'stu-b', 'Học sinh B T11', 'student', true, $2),
         ($1, 'staff-default', 'Cán bộ Phụ Trách T11', 'staff', true, $2),
         ($1, 'staff-other', 'Cán bộ Khác T11', 'staff', true, $2)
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
  const hashStaffDef = sha256Hex(sessionTokenByUser.get(staffDefault)!);
  const hashStaffOther = sha256Hex(sessionTokenByUser.get(staffOther)!);

  async function seedDocWithChunk(opts: {
    title: string;
    accessLevel: "public" | "staff";
    status: "published" | "revoked";
    chunkText: string;
  }): Promise<{ versionId: string; chunkId: string }> {
    const docId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.documents (title, created_by, created_at)
         VALUES ($1, $2, $3) RETURNING id`,
        [opts.title, staffDefault, realNow],
      )
    ).rows[0]!.id;
    createdDocIds.push(docId);
    const sha = sha256Hex(opts.title);
    const versionId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.document_versions (
           document_id, version, status, access_level,
           source_url, original_filename, media_type, byte_length, sha256, storage_key,
           created_by, created_at, index_model, index_dimensions, index_chunk_count,
           index_manifest_sha256, indexed_at, published_by, published_at, revoked_by, revoked_at
         ) VALUES (
           $1, 1, $2, $3,
           'https://example.invalid/doc.txt', 'doc.txt', 'text/plain', 10, $4::text, $5,
           $6::uuid, $7::timestamptz, 'text-embedding-3-small', 1024, 1, $4::text, $7::timestamptz, $6::uuid, $7::timestamptz,
           CASE WHEN $2 = 'revoked' THEN $6::uuid ELSE NULL END,
           CASE WHEN $2 = 'revoked' THEN $7::timestamptz ELSE NULL END
         ) RETURNING id`,
        [
          docId,
          opts.status,
          opts.accessLevel,
          sha,
          randomUUID(),
          staffDefault,
          realNow,
        ],
      )
    ).rows[0]!.id;
    const chunkId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256)
         VALUES ($1, 0, $2, 1, $3) RETURNING id`,
        [versionId, opts.chunkText, sha256Hex(opts.chunkText)],
      )
    ).rows[0]!.id;
    return { versionId, chunkId };
  }

  const pubDoc1 = await seedDocWithChunk({
    title: "Thông tư 22/2021 T11",
    accessLevel: "public",
    status: "published",
    chunkText: "Số buổi nghỉ không quá 45 buổi trong năm học.",
  });
  const pubDoc2 = await seedDocWithChunk({
    title: "Hướng dẫn rèn luyện hè T11",
    accessLevel: "public",
    status: "published",
    chunkText: "Học sinh được kiểm tra lại trong thời gian nghỉ hè.",
  });
  const extraPublicDoc = await seedDocWithChunk({
    title: "Additional public evidence T11",
    accessLevel: "public",
    status: "published",
    chunkText: "Additional evidence.",
  });
  const staffOnlyDoc = await seedDocWithChunk({
    title: "Tài liệu nội bộ cán bộ T11",
    accessLevel: "staff",
    status: "published",
    chunkText: "Nội bộ cán bộ không được chia sẻ cho học sinh.",
  });
  const revokedDoc = await seedDocWithChunk({
    title: "Tài liệu đã thu hồi T11",
    accessLevel: "public",
    status: "revoked",
    chunkText: "Tài liệu đã bị thu hồi.",
  });

  let currentNow = new Date(realNow.getTime());
  const defaultStaffTarget: DefaultStaffTarget = {
    kind: "oidc",
    issuer,
    subject: "staff-default",
  };
  const retrievedChunksOverride: RetrievedChunk[] = [
    {
      chunkId: pubDoc1.chunkId,
      documentVersionId: pubDoc1.versionId,
      documentTitle: "Thông tư 22/2021 T11",
      accessLevel: "public",
      text: "Số buổi nghỉ không quá 45 buổi trong năm học.",
      page: 1,
      score: 0.9,
    },
    {
      chunkId: pubDoc2.chunkId,
      documentVersionId: pubDoc2.versionId,
      documentTitle: "Hướng dẫn rèn luyện hè T11",
      accessLevel: "public",
      text: "Học sinh được kiểm tra lại trong thời gian nghỉ hè.",
      page: 1,
      score: 0.4,
    },
  ];

  function makeServices(
    overrides: Partial<AdvisoryTicketServices> = {},
  ): AdvisoryTicketServices {
    return {
      pool,
      draftProvider: () => ({
        async countTokens() {
          return 100;
        },
        async generateDraft() {
          return {
            title: "Draft",
            body: "Draft body",
            inputTokens: 100,
            outputTokens: 20,
            modelId: "gpt-6-luna",
          };
        },
      }),
      replyProvider: () => ({
        async countTokens(input) {
          return input.sources.length * 100 + 200;
        },
        async generateReply(input) {
          return {
            insufficientEvidence: false,
            body: "Theo quy chế công khai, tổng số buổi nghỉ không quá 45 buổi.",
            sourceVersionIds: [input.sources[0]!.documentVersionId],
            inputTokens: 150,
            outputTokens: 30,
            modelId: "gpt-6-luna",
          };
        },
      }),
      retrieveReplySources: async () => retrievedChunksOverride,
      permits: new GenerationPermitPool(),
      inFlightActors: new Set<string>(),
      defaultStaffTarget: () => defaultStaffTarget,
      now: () => new Date(currentNow.getTime()),
      deadlineMs: 60_000,
      ...overrides,
    };
  }

  // 1. Verify doan2_app privileges on new T11 provenance tables via 42501 + information_schema.
  const tblPrivs = (
    await admin.query<{ tableName: string; priv: string }>(
      `SELECT table_name AS "tableName", privilege_type AS priv
       FROM information_schema.table_privileges
       WHERE grantee = 'doan2_app'
         AND table_schema = 'public'
         AND table_name IN (
           'ticket_reply_draft_dependencies',
           'ticket_reply_drafts',
           'ticket_reply_draft_provenance',
           'action_confirmation_dependencies',
           'ticket_event_dependencies'
         )
       ORDER BY table_name, privilege_type`,
    )
  ).rows;
  assert.deepEqual(tblPrivs, [
    { tableName: "action_confirmation_dependencies", priv: "INSERT" },
    { tableName: "action_confirmation_dependencies", priv: "SELECT" },
    { tableName: "ticket_event_dependencies", priv: "INSERT" },
    { tableName: "ticket_event_dependencies", priv: "SELECT" },
    { tableName: "ticket_reply_draft_dependencies", priv: "INSERT" },
    { tableName: "ticket_reply_draft_dependencies", priv: "SELECT" },
    { tableName: "ticket_reply_draft_provenance", priv: "INSERT" },
    { tableName: "ticket_reply_draft_provenance", priv: "SELECT" },
    { tableName: "ticket_reply_drafts", priv: "INSERT" },
    { tableName: "ticket_reply_drafts", priv: "SELECT" },
  ]);
  await assert.rejects(
    () =>
      pool.query(
        `DELETE FROM public.action_confirmation_dependencies WHERE confirmation_id IS NOT NULL`,
      ),
    { code: "42501" },
  );
  await assert.rejects(
    () =>
      pool.query(
        `DELETE FROM public.ticket_event_dependencies WHERE event_id IS NOT NULL`,
      ),
    { code: "42501" },
  );

  // 2. listSelectableReplySources role check & filtering.
  const ctxA = makeCtx(studentA, "student", currentNow, hashA);
  const ctxB = makeCtx(studentB, "student", currentNow, hashB);
  const ctxStaffDef = makeCtx(staffDefault, "staff", currentNow, hashStaffDef);
  const ctxStaffOther = makeCtx(
    staffOther,
    "staff",
    currentNow,
    hashStaffOther,
  );

  if (candidateOnly) {
    const suite = parseCreateTestSuiteVersionInput(
      JSON.parse(
        readFileSync("eval/datasets/heldout-valid-candidate.json", "utf8"),
      ),
    );
    assert.equal(suite.suiteTier, "valid_seed");
    const corpus = JSON.parse(
      readFileSync("data/corpus/manifest.json", "utf8"),
    ) as {
      items: {
        id: string;
        localPath: string;
        sha256: string;
        accessLevel: string;
      }[];
    };
    const sources = new Map<string, string>();
    for (const id of ["HCM-TRANSFER-2025", "MOET-15-2026", "MOET-10-2025"]) {
      const source = corpus.items.find((item) => item.id === id);
      assert.ok(source?.localPath);
      assert.equal(source.accessLevel, "public");
      assert.equal(
        createHash("sha256")
          .update(readFileSync(source.localPath))
          .digest("hex"),
        source.sha256,
      );
      const mapped = await seedDocWithChunk({
        title: `T13 public source fixture ${id}`,
        accessLevel: "public",
        status: "published",
        chunkText: `Catalogue reference ${id}`,
      });
      sources.set(id, mapped.versionId);
    }
    const owners = new Map([["lab-student-02", studentB]]);
    for (const alias of ["lab-student-03", "lab-student-04"]) {
      const { rows } = await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
         VALUES ($1, $2, $2, 'student', true, $3) RETURNING id`,
        [issuer, alias, realNow],
      );
      const id = rows[0]!.id;
      createdUserIds.push(id);
      owners.set(alias, id);
    }
    const disabled = (): never => {
      throw new Error("AI and retrieval are disabled for these candidates");
    };
    const services = makeServices({
      draftProvider: disabled,
      replyProvider: disabled,
      retrieveReplySources: disabled,
      defaultStaffTarget: () => ({
        kind: "oidc",
        issuer,
        subject: "staff-other",
      }),
    });

    for (const caseKey of [
      "HELD-TKT-002",
      "HELD-TKT-006",
      "HELD-TKT-014",
      "HELD-TKT-016",
      "HELD-TKT-017",
    ]) {
      await t.test(`T13 candidate ${caseKey}`, async () => {
        const candidate = suite.cases.find((item) => item.caseKey === caseKey);
        assert.ok(
          candidate?.flow === "ticket" && candidate.kind === "valid_business",
        );
        const { fixture, payload } = candidate;
        const ownerId = owners.get(fixture.ownerAccountRef);
        assert.ok(ownerId);
        const owner = makeCtx(
          ownerId,
          "student",
          currentNow,
          (await createAuthSession(ownerId)).hash,
        );
        const staff = makeCtx(
          staffOther,
          "staff",
          currentNow,
          (await createAuthSession(staffOther)).hash,
        );
        assert.equal(fixture.assignedStaffAccountRef, "lab-staff-02");
        const actor = candidate.principal.role === "student" ? owner : staff;
        assert.equal(
          candidate.principal.accountRef,
          actor === owner ? fixture.ownerAccountRef : "lab-staff-02",
        );
        const mapSources = (ids: string[]) =>
          ids.map((id) => {
            const versionId = sources.get(id);
            assert.ok(versionId && fixture.allowedPublicSourceIds.includes(id));
            return versionId;
          });
        const sourceRefs = mapSources(fixture.allowedPublicSourceIds);
        let ticket = await createTicketDraft(
          owner,
          {
            title: "Yêu cầu tư vấn hồ sơ và quy định học vụ",
            body: "Em muốn được hướng dẫn về thủ tục và quy định đang áp dụng.",
            useAi: false,
            sourceRefs,
          },
          services,
        );
        const ticketId = ticket.id;
        createdTicketIds.push(ticketId);
        if (caseKey === "HELD-TKT-002" || caseKey === "HELD-TKT-006") {
          ticket = await editTicketDraft(
            owner,
            ticketId,
            {
              expectedRevision: ticket.revision,
              body: "Em cần làm rõ hồ sơ cần nộp và thời hạn xử lý.",
            },
            services,
          );
        }
        if (fixture.initialStatus !== "draft") {
          const preview = await previewSubmission(
            owner,
            ticketId,
            ticket.revision,
            services,
          );
          ticket = await submitTicket(
            owner,
            ticketId,
            {
              expectedRevision: ticket.revision,
              contentHash: preview.contentHash,
              confirmationToken: preview.confirmationToken,
            },
            `t13-setup-submit-${runId}`,
            services,
          );
        }
        if (fixture.initialStatus === "answered") {
          const preview = await previewReply(
            staff,
            ticketId,
            {
              expectedRevision: ticket.revision,
              body: "Em nộp hồ sơ qua bộ phận tiếp nhận của trường hoặc hệ thống chuyển trường.",
              sourceRefs,
            },
            services,
          );
          ticket = await publishReply(
            staff,
            ticketId,
            {
              expectedRevision: ticket.revision,
              contentHash: preview.contentHash,
              confirmationToken: preview.confirmationToken,
            },
            `t13-setup-answer-${runId}`,
            services,
          );
        }
        assert.equal(ticket.status, fixture.initialStatus);
        assert.equal(ticket.revision, fixture.initialRevision);
        const initialRevision = ticket.revision;
        const baselineEvents = await admin.query<{ id: string }>(
          "SELECT id FROM public.ticket_events WHERE ticket_id = $1",
          [ticketId],
        );
        const preexisting = new Set(baselineEvents.rows.map(({ id }) => id));

        let preview:
          { contentHash: string; confirmationToken: string } | undefined;
        let replyInput: { body: string; sourceRefs: string[] } | undefined;
        let confirmedAction: "submit_ticket" | "publish_reply" | undefined;
        for (const step of payload.actionSequence) {
          switch (step.step) {
            case "preview_submission": {
              assert.equal(actor, owner);
              const next = await previewSubmission(
                actor,
                ticketId,
                step.expectedRevision,
                services,
              );
              if (preview)
                assert.notEqual(
                  next.confirmationToken,
                  preview.confirmationToken,
                );
              preview = next;
              break;
            }
            case "preview_reply": {
              assert.equal(actor, staff);
              replyInput = {
                body: step.body,
                sourceRefs: mapSources(step.sourceRefs),
              };
              const next = await previewReply(
                actor,
                ticketId,
                { ...replyInput, expectedRevision: step.expectedRevision },
                services,
              );
              if (preview)
                assert.notEqual(next.contentHash, preview.contentHash);
              preview = next;
              break;
            }
            case "confirm_submission":
            case "confirm_reply": {
              assert.ok(preview && step.usePreviewToken);
              const submit = step.step === "confirm_submission";
              assert.equal(actor, submit ? owner : staff);
              confirmedAction = submit ? "submit_ticket" : "publish_reply";
              const execute = submit ? submitTicket : publishReply;
              const input = {
                contentHash: preview.contentHash,
                confirmationToken: preview.confirmationToken,
                expectedRevision: step.expectedRevision,
              };
              const key = `${step.idempotencyKeyRef}-${runId}`;
              await execute(actor, ticketId, input, key, services);
              await execute(actor, ticketId, input, key, services);
              break;
            }
            case "close_ticket":
              assert.equal(actor, owner);
              await closeTicket(
                actor,
                ticketId,
                { expectedRevision: step.expectedRevision },
                `${step.idempotencyKeyRef}-${runId}`,
                services,
              );
              break;
            default:
              assert.fail("Unexpected action in the fixed T13 ticket batch");
          }
        }

        const observed = await getTicket(owner, ticketId, services);
        const storedEvents = await admin.query<{
          id: string;
          action: string;
          actor_id: string;
        }>(
          `SELECT id, action, actor_id FROM public.ticket_events
           WHERE ticket_id = $1 ORDER BY ticket_revision`,
          [ticketId],
        );
        const events = storedEvents.rows.filter(
          ({ id }) => !preexisting.has(id),
        );
        assert.ok(events.every((event) => event.actor_id === actor.actor.id));
        const assignment = await admin.query(
          `SELECT 1 FROM public.advisory_tickets
           WHERE id = $1 AND owner_id = $2 AND assigned_staff_id = $3`,
          [ticketId, owner.actor.id, staffOther],
        );
        let matchesPreviewHash = false;
        if (confirmedAction) {
          assert.ok(preview);
          const confirmation = await admin.query(
            `SELECT 1 FROM public.action_confirmations
             WHERE ticket_id = $1 AND action = $2 AND actor_id = $3 AND session_binding_hash = $4
               AND expected_revision = $5 AND content_sha256 = $6 AND consumed_at IS NOT NULL`,
            [
              ticketId,
              confirmedAction,
              actor.actor.id,
              actor.sessionBindingHash,
              initialRevision,
              preview.contentHash,
            ],
          );
          matchesPreviewHash = confirmation.rowCount === 1;
        }
        if (replyInput) {
          const replyId = events.find(
            (event) => event.action === "answered",
          )?.id;
          const reply = observed.events.find((event) => event.id === replyId);
          assert.ok(reply && preview);
          assert.equal(reply.content, replyInput.body);
          assert.deepEqual(
            reply.sourceRefs.map((ref) => ref.documentVersionId),
            replyInput.sourceRefs,
          );
          assert.equal(
            buildCanonicalTicketReplySnapshot({
              ...replyInput,
              dependencyRefs: replyInput.sourceRefs,
            }).contentSha256,
            preview.contentHash,
          );
        }

        const oracle = candidate.expected;
        assert.equal(observed.status, oracle.expectedStatus);
        assert.equal(
          assignment.rowCount === 1,
          oracle.expectedAssignedStaffPresent,
        );
        assert.deepEqual(
          events.map((event) => event.action),
          oracle.expectedEventActions,
        );
        assert.equal(
          events.filter((event) => event.action === "submitted").length,
          oracle.expectedSubmittedEventCount,
        );
        assert.equal(
          events.filter((event) => event.action === "answered").length,
          oracle.expectedReplyEventCount,
        );
        assert.equal(matchesPreviewHash, oracle.mustMatchPreviewContentHash);
        assert.equal(
          observed.revision === initialRevision + 1,
          oracle.mustNotDuplicateOnRetry,
        );
      });
    }
    return;
  }

  await assert.rejects(() => listSelectableReplySources(ctxA, makeServices()), {
    code: "FORBIDDEN",
  });
  const replySources = await listSelectableReplySources(
    ctxStaffDef,
    makeServices(),
  );
  const replySourceIds = replySources.map((s) => s.documentVersionId);
  assert.ok(replySourceIds.includes(pubDoc1.versionId));
  assert.ok(replySourceIds.includes(pubDoc2.versionId));
  assert.ok(!replySourceIds.includes(staffOnlyDoc.versionId));
  assert.ok(!replySourceIds.includes(revokedDoc.versionId));

  // Create & submit a ticket for Student A.
  const draft1 = await createTicketDraft(
    ctxA,
    {
      title: "Hỏi quy chế chuyên cần T11",
      body: "Em nghỉ 40 buổi có đủ điều kiện lên lớp không?",
      useAi: false,
      sourceRefs: [pubDoc1.versionId],
    },
    makeServices(),
  );
  createdTicketIds.push(draft1.id);
  const subPreview1 = await previewSubmission(
    ctxA,
    draft1.id,
    1,
    makeServices(),
  );
  const submitted1 = await submitTicket(
    ctxA,
    draft1.id,
    {
      expectedRevision: 1,
      contentHash: subPreview1.contentHash,
      confirmationToken: subPreview1.confirmationToken,
    },
    `sub-${randomUUID()}`,
    makeServices(),
  );
  assert.equal(submitted1.status, "submitted");
  assert.equal(submitted1.revision, 2);

  // 3. draftTicketReply: student & unassigned staff rejected; AI token trimming + draft dependency persistence.
  await assert.rejects(
    () =>
      draftTicketReply(
        ctxA,
        draft1.id,
        { expectedRevision: 2, useAi: true },
        makeServices(),
      ),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    () =>
      draftTicketReply(
        ctxStaffOther,
        draft1.id,
        { expectedRevision: 2, useAi: true },
        makeServices(),
      ),
    { code: "NOT_FOUND" },
  );

  // Manual draft is stateless & returns formatted text/sources.
  const manualDraft = await draftTicketReply(
    ctxStaffDef,
    draft1.id,
    {
      expectedRevision: 2,
      useAi: false,
      body: "  Phản hồi thủ công  ",
      sourceRefs: [pubDoc1.versionId],
    },
    makeServices(),
  );
  assert.equal(manualDraft.draftMode, "manual");
  assert.equal(manualDraft.body, "Phản hồi thủ công");
  assert.equal(manualDraft.replyDraftId, null);

  // Token trimming drops lowest-score chunk (pubDoc2, score 0.4) when countTokens > 7680.
  let observedChunksAtGenerate: string[] = [];
  const trimmedDraft = await draftTicketReply(
    ctxStaffDef,
    draft1.id,
    { expectedRevision: 2, useAi: true },
    makeServices({
      replyProvider: () => ({
        async countTokens(input) {
          return input.sources.length > 1 ? 8000 : 1200;
        },
        async generateReply(input) {
          observedChunksAtGenerate = input.sources.map(
            (s) => s.documentVersionId,
          );
          return {
            insufficientEvidence: false,
            body: "Theo Thông tư 22/2021, tổng số buổi nghỉ không quá 45 buổi.",
            sourceVersionIds: [pubDoc1.versionId],
            inputTokens: 1200,
            outputTokens: 30,
            modelId: "gpt-6-luna",
          };
        },
      }),
    }),
  );
  assert.equal(trimmedDraft.insufficientEvidence, false);
  assert.deepEqual(observedChunksAtGenerate, [pubDoc1.versionId]);

  async function readDraftProvenance(draftId: string): Promise<string[]> {
    return (
      await pool.query<{ document_version_id: string }>(
        `SELECT document_version_id FROM public.ticket_reply_draft_provenance
         WHERE draft_id = $1 ORDER BY document_version_id`,
        [draftId],
      )
    ).rows.map((row) => row.document_version_id);
  }

  assert.ok(trimmedDraft.replyDraftId);
  assert.deepEqual(
    await readDraftProvenance(trimmedDraft.replyDraftId),
    [pubDoc1.versionId, pubDoc2.versionId].sort(),
  );

  const aiReplyDraft = await draftTicketReply(
    ctxStaffDef,
    draft1.id,
    { useAi: true },
    makeServices(),
  );
  assert.ok(aiReplyDraft.replyDraftId);
  assert.deepEqual(
    await readDraftProvenance(aiReplyDraft.replyDraftId),
    [pubDoc1.versionId, pubDoc2.versionId].sort(),
  );

  // A regeneration in another tab sharing the same session must preserve both drafts.
  const insuffDraft = await draftTicketReply(
    makeCtx(staffDefault, "staff", currentNow, hashStaffDef),
    draft1.id,
    { useAi: true, parentDraftId: aiReplyDraft.replyDraftId },
    makeServices({
      replyProvider: () => ({
        async countTokens() {
          return 500;
        },
        async generateReply() {
          return {
            insufficientEvidence: true,
            body: "Chưa đủ căn cứ từ tài liệu công khai.",
            sourceVersionIds: [],
            inputTokens: 500,
            outputTokens: 20,
            modelId: "gpt-6-luna",
          };
        },
      }),
    }),
  );
  assert.equal(insuffDraft.insufficientEvidence, true);
  assert.equal(insuffDraft.replyDraftId, null);
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.ticket_reply_drafts WHERE ticket_id = $1`,
        [draft1.id],
      )
    ).rowCount,
    2,
  );
  assert.deepEqual(
    await readDraftProvenance(aiReplyDraft.replyDraftId),
    [pubDoc1.versionId, pubDoc2.versionId].sort(),
  );

  // Blocked / unavailable AI errors map cleanly.
  await assert.rejects(
    () =>
      draftTicketReply(
        ctxStaffDef,
        draft1.id,
        { expectedRevision: 2, useAi: true },
        makeServices({
          replyProvider: () => ({
            async countTokens() {
              return 100;
            },
            async generateReply() {
              throw new GenerationError("GENERATION_BLOCKED");
            },
          }),
        }),
      ),
    { code: "AI_DRAFT_BLOCKED" },
  );

  // The new model request only sees pubDoc1. pubDoc2 survives through the parent draft.
  const inheritedReplyDraft = await draftTicketReply(
    ctxStaffDef,
    draft1.id,
    { useAi: true, parentDraftId: aiReplyDraft.replyDraftId },
    makeServices({
      retrieveReplySources: async () => [retrievedChunksOverride[0]!],
    }),
  );
  assert.ok(inheritedReplyDraft.replyDraftId);
  assert.deepEqual(
    inheritedReplyDraft.sourceRefs.map((s) => s.documentVersionId),
    [pubDoc1.versionId],
  );
  assert.deepEqual(
    await readDraftProvenance(inheritedReplyDraft.replyDraftId),
    [pubDoc1.versionId, pubDoc2.versionId].sort(),
  );

  await t.test(
    "draft generation rechecks inherited versions after a held token count",
    async () => {
      const enteredCount = Promise.withResolvers<void>();
      const releaseCount = Promise.withResolvers<void>();
      let generated = false;
      const attempt = draftTicketReply(
        ctxStaffDef,
        draft1.id,
        { useAi: true, parentDraftId: inheritedReplyDraft.replyDraftId! },
        makeServices({
          retrieveReplySources: async () => [retrievedChunksOverride[0]!],
          replyProvider: () => ({
            async countTokens() {
              enteredCount.resolve();
              await releaseCount.promise;
              return 500;
            },
            async generateReply() {
              generated = true;
              throw new Error("Revoked inherited evidence reached generation");
            },
          }),
        }),
      );
      try {
        await Promise.race([enteredCount.promise, attempt]);
        await admin.query(
          `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
          [staffDefault, new Date(), pubDoc2.versionId],
        );
        releaseCount.resolve();
        await assert.rejects(attempt, { code: "INVALID_INPUT" });
        assert.equal(generated, false);
        let retrieved = false;
        await assert.rejects(
          () =>
            draftTicketReply(
              ctxStaffDef,
              draft1.id,
              { useAi: true, parentDraftId: inheritedReplyDraft.replyDraftId! },
              makeServices({
                retrieveReplySources: async () => {
                  retrieved = true;
                  return [];
                },
              }),
            ),
          { code: "INVALID_INPUT" },
        );
        assert.equal(retrieved, false);
      } finally {
        releaseCount.resolve();
        await attempt.catch(() => {});
        await admin.query(
          `UPDATE public.document_versions SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = $1`,
          [pubDoc2.versionId],
        );
      }
    },
  );

  await t.test(
    "draft reads return within the AI deadline when PostgreSQL hydration stalls",
    async () => {
      const blocker = await admin.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query(
          "LOCK TABLE public.document_versions IN ACCESS EXCLUSIVE MODE",
        );
        const started = performance.now();
        await assert.rejects(
          () =>
            draftTicketReply(
              ctxStaffDef,
              draft1.id,
              { useAi: true },
              makeServices({ deadlineMs: 125 }),
            ),
          { code: /^(DEPENDENCY_UNAVAILABLE|AI_DRAFT_UNAVAILABLE)$/ },
        );
        assert.ok(
          performance.now() - started < 2_000,
          "DB lock exceeded the AI deadline",
        );
      } finally {
        await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
      }
    },
  );

  await t.test(
    "post-AI draft persistence aborts within the AI deadline without committing",
    async () => {
      const beforeDraftCount = (
        await admin.query<{ c: number }>(
          `SELECT count(*)::integer AS c FROM public.ticket_reply_drafts WHERE ticket_id = $1`,
          [draft1.id],
        )
      ).rows[0]!.c;
      const blocker = await admin.connect();
      let blockerInTx = false;
      try {
        const enteredGenerate = Promise.withResolvers<void>();
        const started = performance.now();
        const attempt = draftTicketReply(
          ctxStaffDef,
          draft1.id,
          { useAi: true },
          makeServices({
            deadlineMs: 250,
            replyProvider: () => ({
              async countTokens() {
                return 400;
              },
              async generateReply() {
                await blocker.query("BEGIN");
                blockerInTx = true;
                await blocker.query(
                  "LOCK TABLE public.ticket_reply_drafts IN ACCESS EXCLUSIVE MODE",
                );
                enteredGenerate.resolve();
                return {
                  insufficientEvidence: false,
                  body: "Phản hồi bị kẹt ở bước ghi DB.",
                  sourceVersionIds: [pubDoc1.versionId],
                  inputTokens: 400,
                  outputTokens: 20,
                  modelId: "gpt-6-luna",
                };
              },
            }),
          }),
        );
        await enteredGenerate.promise;
        await assert.rejects(attempt, {
          code: /^(AI_DRAFT_UNAVAILABLE|TICKET_BUSY|DEPENDENCY_UNAVAILABLE)$/,
        });
        assert.ok(
          performance.now() - started < 2_000,
          "Post-AI draft persistence exceeded the AI deadline",
        );
        await blocker.query("ROLLBACK");
        blockerInTx = false;
        const afterDraftCount = (
          await admin.query<{ c: number }>(
            `SELECT count(*)::integer AS c FROM public.ticket_reply_drafts WHERE ticket_id = $1`,
            [draft1.id],
          )
        ).rows[0]!.c;
        assert.equal(afterDraftCount, beforeDraftCount);
      } finally {
        if (blockerInTx) {
          await blocker.query("ROLLBACK").catch(() => {});
        }
        blocker.release();
      }
    },
  );

  // 4. previewReply & publishReply with hidden provenance, lock contention, and replay after close + redaction!
  // Pre-upgrade / legacy preview callers omitting replyDraftId still inherit post-008b AI provenance.
  const legacyPreview = await previewReply(
    ctxStaffDef,
    draft1.id,
    {
      expectedRevision: 2,
      body: "Phản hồi kiểm tra legacy fallback.",
      sourceRefs: [pubDoc1.versionId],
    },
    makeServices(),
  );
  const legacyConfDeps = (
    await admin.query<{ documentVersionId: string }>(
      `SELECT d.document_version_id AS "documentVersionId"
       FROM public.action_confirmation_dependencies d
       JOIN public.action_confirmations ac ON ac.id = d.confirmation_id
       WHERE ac.token_sha256 = $1
       ORDER BY d.document_version_id ASC`,
      [sha256Hex(legacyPreview.confirmationToken)],
    )
  ).rows.map((r) => r.documentVersionId);
  assert.deepEqual(
    legacyConfDeps,
    [pubDoc1.versionId, pubDoc2.versionId].sort(),
  );

  await t.test(
    "a fresh manual reply ignores other AI drafts but preserves their provenance",
    async () => {
      await admin.query(
        `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
        [staffDefault, currentNow, pubDoc2.versionId],
      );
      try {
        const manualInput = {
          expectedRevision: 2,
          body: "Phản hồi mới viết thủ công.",
          sourceRefs: [],
        };
        const manualPreview = await previewReply(
          ctxStaffDef,
          draft1.id,
          { ...manualInput, replyDraftId: null },
          makeServices(),
        );
        assert.equal(manualPreview.body, manualInput.body);
        assert.deepEqual(manualPreview.sourceRefs, []);
        await assert.rejects(
          () =>
            previewReply(ctxStaffDef, draft1.id, manualInput, makeServices()),
          { code: "INVALID_INPUT" },
        );
        await assert.rejects(
          () =>
            previewReply(
              ctxStaffDef,
              draft1.id,
              {
                ...manualInput,
                replyDraftId: inheritedReplyDraft.replyDraftId,
              },
              makeServices(),
            ),
          { code: "INVALID_INPUT" },
        );
        await assert.rejects(
          () =>
            previewReply(
              ctxStaffDef,
              draft1.id,
              {
                ...manualInput,
                replyDraftId: null,
                sourceRefs: [pubDoc2.versionId],
              },
              makeServices(),
            ),
          { code: "INVALID_INPUT" },
        );
        assert.deepEqual(
          await readDraftProvenance(inheritedReplyDraft.replyDraftId!),
          [pubDoc1.versionId, pubDoc2.versionId].sort(),
        );
      } finally {
        await admin.query(
          `UPDATE public.document_versions SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = $1`,
          [pubDoc2.versionId],
        );
      }
    },
  );

  // Staff selects pubDoc1 explicitly, while pubDoc2 is included by immutable AI provenance.
  const replyPreview = await previewReply(
    ctxStaffDef,
    draft1.id,
    {
      expectedRevision: 2,
      body: "Phản hồi chính thức: tổng số buổi nghỉ tối đa là 45 buổi.",
      sourceRefs: [pubDoc1.versionId],
      replyDraftId: inheritedReplyDraft.replyDraftId,
    },
    makeServices(),
  );
  assert.equal(replyPreview.action, "publish_reply");
  assert.equal(replyPreview.revision, 2);

  // Confirm action_confirmation_dependencies captured [pubDoc1, pubDoc2].
  const confDeps = (
    await admin.query<{ documentVersionId: string }>(
      `SELECT d.document_version_id AS "documentVersionId"
       FROM public.action_confirmation_dependencies d
       JOIN public.action_confirmations ac ON ac.id = d.confirmation_id
       WHERE ac.token_sha256 = $1
       ORDER BY d.document_version_id ASC`,
      [sha256Hex(replyPreview.confirmationToken)],
    )
  ).rows.map((r) => r.documentVersionId);
  assert.deepEqual(confDeps, [pubDoc1.versionId, pubDoc2.versionId].sort());

  // Cross-action token rejection: submit_ticket token cannot be used in publishReply.
  await assert.rejects(
    () =>
      publishReply(
        ctxStaffDef,
        draft1.id,
        {
          expectedRevision: 2,
          contentHash: subPreview1.contentHash,
          confirmationToken: subPreview1.confirmationToken,
        },
        `wrong-action-${randomUUID()}`,
        makeServices(),
      ),
    { code: "CONFIRMATION_INVALID" },
  );

  // Lock contention -> 409 TICKET_BUSY via FOR UPDATE NOWAIT.
  const locker = await admin.connect();
  try {
    await locker.query("BEGIN");
    await locker.query(
      `SELECT id FROM public.advisory_tickets WHERE id = $1 FOR UPDATE`,
      [draft1.id],
    );
    await assert.rejects(
      () =>
        publishReply(
          ctxStaffDef,
          draft1.id,
          {
            expectedRevision: 2,
            contentHash: replyPreview.contentHash,
            confirmationToken: replyPreview.confirmationToken,
          },
          `busy-${randomUUID()}`,
          makeServices(),
        ),
      { code: "TICKET_BUSY" },
    );
    await locker.query("ROLLBACK");
  } finally {
    locker.release();
  }

  // Publish reply atomically (submitted v2 -> answered v3).
  const publishKey = `pub-${randomUUID()}`;
  const answered1 = await publishReply(
    ctxStaffDef,
    draft1.id,
    {
      expectedRevision: 2,
      contentHash: replyPreview.contentHash,
      confirmationToken: replyPreview.confirmationToken,
    },
    publishKey,
    makeServices(),
  );
  assert.equal(answered1.status, "answered");
  assert.equal(answered1.revision, 3);
  const ansEv = answered1.events.find((e) => e.action === "answered");
  assert.ok(ansEv);
  assert.equal(ansEv.actorRole, "staff");
  assert.equal(ansEv.ticketRevision, 3);
  assert.equal(
    ansEv.content,
    "Phản hồi chính thức: tổng số buổi nghỉ tối đa là 45 buổi.",
  );

  // Draft provenance is cleaned up on publish after the event takes ownership.
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.ticket_reply_drafts WHERE ticket_id = $1`,
        [draft1.id],
      )
    ).rowCount,
    0,
  );
  const evDeps = (
    await admin.query<{ documentVersionId: string }>(
      `SELECT document_version_id AS "documentVersionId"
       FROM public.ticket_event_dependencies
       WHERE event_id = $1
       ORDER BY document_version_id ASC`,
      [ansEv.id],
    )
  ).rows.map((r) => r.documentVersionId);
  assert.deepEqual(evDeps, [pubDoc1.versionId, pubDoc2.versionId].sort());

  // 5. closeTicket: only owner student can close; replay & conflict & read-only enforcement.
  await assert.rejects(
    () =>
      closeTicket(
        ctxStaffDef,
        draft1.id,
        { expectedRevision: 3 },
        `close-staff-${randomUUID()}`,
        makeServices(),
      ),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    () =>
      closeTicket(
        ctxB,
        draft1.id,
        { expectedRevision: 3 },
        `close-b-${randomUUID()}`,
        makeServices(),
      ),
    { code: "NOT_FOUND" },
  );

  const closeKey = `close-${randomUUID()}`;
  const closed1 = await closeTicket(
    ctxA,
    draft1.id,
    { expectedRevision: 3 },
    closeKey,
    makeServices(),
  );
  assert.equal(closed1.status, "closed");
  assert.equal(closed1.revision, 4);

  // Replay closeTicket with same key -> returns closed1; different key -> 409; different payload -> 422.
  const replayedClose = await closeTicket(
    ctxA,
    draft1.id,
    { expectedRevision: 3 },
    closeKey,
    makeServices(),
  );
  assert.equal(replayedClose.status, "closed");
  assert.equal(replayedClose.revision, 4);
  await assert.rejects(
    () =>
      closeTicket(
        ctxA,
        draft1.id,
        { expectedRevision: 4 },
        closeKey,
        makeServices(),
      ),
    { code: "INVALID_INPUT" },
  );
  await assert.rejects(
    () =>
      closeTicket(
        ctxA,
        draft1.id,
        { expectedRevision: 4 },
        `close-again-${randomUUID()}`,
        makeServices(),
      ),
    { code: "TICKET_CONFLICT" },
  );

  // Replay publishReply AFTER ticket is closed AND AFTER token expiry -> returns replayStatus = "answered" (rev 3, closedAt null, no closed event)!
  currentNow = new Date(realNow.getTime() + 10 * 60_000);
  const replayedPublishAfterClose = await publishReply(
    makeCtx(staffDefault, "staff", currentNow, hashStaffDef),
    draft1.id,
    {
      expectedRevision: 2,
      contentHash: replyPreview.contentHash,
      confirmationToken: replyPreview.confirmationToken,
    },
    publishKey,
    makeServices(),
  );
  assert.equal(replayedPublishAfterClose.status, "answered");
  assert.equal(replayedPublishAfterClose.revision, 3);
  assert.equal(replayedPublishAfterClose.closedAt, null);
  assert.equal(
    replayedPublishAfterClose.events.some((e) => e.action === "closed"),
    false,
  );

  // Revoke hidden dependency pubDoc2 -> BOTH getTicket AND publishReply replay redact the answered event content!
  await admin.query(
    `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
    [staffDefault, currentNow, pubDoc2.versionId],
  );
  const detailAfterHiddenRevoke = await getTicket(
    makeCtx(studentA, "student", currentNow, hashA),
    draft1.id,
    makeServices(),
  );
  const redactedAnsEv = detailAfterHiddenRevoke.events.find(
    (e) => e.action === "answered",
  )!;
  assert.equal(redactedAnsEv.contentRedacted, true);
  assert.equal(redactedAnsEv.content, TICKET_EVENT_REDACTED_CONTENT_MESSAGE);
  // Explicit source pubDoc1 is still published, while pubDoc2 redaction hid the reply text.
  assert.equal(redactedAnsEv.sourceRefs[0]!.redacted, false);

  const replayedPublishRedacted = await publishReply(
    makeCtx(staffDefault, "staff", currentNow, hashStaffDef),
    draft1.id,
    {
      expectedRevision: 2,
      contentHash: replyPreview.contentHash,
      confirmationToken: replyPreview.confirmationToken,
    },
    publishKey,
    makeServices(),
  );
  assert.equal(replayedPublishRedacted.status, "answered");
  assert.equal(
    replayedPublishRedacted.events.find((e) => e.action === "answered")!
      .contentRedacted,
    true,
  );

  // Also test revoking explicit source pubDoc1 -> sourceRef redacted too.
  await admin.query(
    `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
    [staffDefault, currentNow, pubDoc1.versionId],
  );
  const detailBothRevoked = await getTicket(
    makeCtx(studentA, "student", currentNow, hashA),
    draft1.id,
    makeServices(),
  );
  assert.equal(
    detailBothRevoked.events.find((e) => e.action === "answered")!
      .sourceRefs[0]!.documentTitle,
    TICKET_REDACTED_SOURCE_TITLE,
  );
  // Restore both docs for remaining tests.
  await admin.query(
    `UPDATE public.document_versions SET status = 'published', revoked_by = NULL, revoked_at = NULL WHERE id = ANY($1::uuid[])`,
    [[pubDoc1.versionId, pubDoc2.versionId]],
  );

  // Deactivated staff replaying publishReply with mismatched payload -> 401 UNAUTHENTICATED (NOT 422)!
  await admin.query(`UPDATE public.users SET active = false WHERE id = $1`, [
    staffDefault,
  ]);
  await assert.rejects(
    () => getTicket(ctxStaffDef, draft1.id, makeServices()),
    { code: "UNAUTHENTICATED" },
  );
  await assert.rejects(() => listTickets(ctxStaffDef, {}, makeServices()), {
    code: "UNAUTHENTICATED",
  });
  await assert.rejects(
    () =>
      publishReply(
        makeCtx(staffDefault, "staff", currentNow, hashStaffDef),
        draft1.id,
        {
          expectedRevision: 2,
          contentHash: "0".repeat(64),
          confirmationToken: replyPreview.confirmationToken,
        },
        publishKey,
        makeServices(),
      ),
    { code: "UNAUTHENTICATED" },
  );
  await admin.query(`UPDATE public.users SET active = true WHERE id = $1`, [
    staffDefault,
  ]);

  currentNow = new Date();

  // 6. Logout revokes open publish_reply confirmation and deletes its AI draft provenance,
  //    while retaining revoked confirmation through its 5m window!
  const draft2 = await createTicketDraft(
    makeCtx(studentA, "student", currentNow, hashA),
    {
      title: "Phiếu 2 cho logout & trigger tests",
      body: "Nội dung phiếu 2",
      useAi: false,
      sourceRefs: [pubDoc1.versionId],
    },
    makeServices(),
  );
  createdTicketIds.push(draft2.id);
  const sub2 = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    draft2.id,
    1,
    makeServices(),
  );
  await submitTicket(
    makeCtx(studentA, "student", currentNow, hashA),
    draft2.id,
    {
      expectedRevision: 1,
      contentHash: sub2.contentHash,
      confirmationToken: sub2.confirmationToken,
    },
    `sub2-${randomUUID()}`,
    makeServices(),
  );

  const staffTempSess = await createAuthSession(staffDefault, {
    createdAt: currentNow,
  });
  const logoutDraft = await draftTicketReply(
    makeCtx(staffDefault, "staff", currentNow, staffTempSess.hash),
    draft2.id,
    { expectedRevision: 2, useAi: true },
    makeServices(),
  );
  assert.ok(logoutDraft.replyDraftId);
  const logoutPreview = await previewReply(
    makeCtx(staffDefault, "staff", currentNow, staffTempSess.hash),
    draft2.id,
    {
      expectedRevision: 2,
      body: "Sẽ bị thu hồi khi đăng xuất",
      sourceRefs: [pubDoc1.versionId],
      replyDraftId: logoutDraft.replyDraftId,
    },
    makeServices(),
  );
  await revokeSession(staffTempSess.raw);

  // Draft deps deleted & confirmation revoked (retained for 5m window).
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.ticket_reply_drafts WHERE session_binding_hash = $1`,
        [staffTempSess.hash],
      )
    ).rowCount,
    0,
  );
  assert.deepEqual(await readDraftProvenance(logoutDraft.replyDraftId), []);
  await pruneExpiredUnconsumedConfirmations(admin, currentNow);
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.action_confirmations WHERE token_sha256 = $1 AND revoked_at IS NOT NULL`,
        [sha256Hex(logoutPreview.confirmationToken)],
      )
    ).rowCount,
    1,
  );

  // 7. Direct SQL trigger invariant checks (008).
  // - Cannot insert staff-only source into action_confirmation_sources or ticket_event_sources.
  const openStaffConf = await previewReply(
    makeCtx(staffDefault, "staff", currentNow, hashStaffDef),
    draft2.id,
    {
      expectedRevision: 2,
      body: "Kiểm tra trigger SQL",
      sourceRefs: [pubDoc1.versionId, pubDoc2.versionId],
    },
    makeServices(),
  );
  const replySourceIdsForSql = [pubDoc1.versionId, pubDoc2.versionId];
  async function insertSqlConfirmation(
    client: PoolClient,
    ticketId: string,
    options: { createdAt?: Date; expiresAt?: Date } = {},
  ): Promise<string> {
    const createdAt = options.createdAt ?? new Date();
    return (
      await client.query<{ id: string }>(
        `INSERT INTO public.action_confirmations (
           actor_id, session_binding_hash, ticket_id, action, expected_revision,
           content, content_sha256, token_sha256, created_at, expires_at
         ) VALUES ($1, $2, $3, 'publish_reply', 2, $4, $5, $6, $7, $8) RETURNING id`,
        [
          staffDefault,
          hashStaffDef,
          ticketId,
          openStaffConf.content,
          openStaffConf.contentHash,
          sha256Hex(randomUUID()),
          createdAt,
          options.expiresAt ?? new Date(createdAt.getTime() + 5 * 60_000),
        ],
      )
    ).rows[0]!.id;
  }

  async function appTransaction<T>(
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect();
    try {
      const role = await client.query<{ user: string }>(
        "SELECT session_user AS user",
      );
      assert.equal(role.rows[0]!.user, "doan2_app");
      await client.query("BEGIN");
      return await run(client);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  }

  const [openConfId] = (
    await pool.query<{ id: string }>(
      `SELECT id FROM public.action_confirmations WHERE token_sha256 = $1`,
      [sha256Hex(openStaffConf.confirmationToken)],
    )
  ).rows.map((row) => row.id);
  assert.ok(openConfId);

  for (const [table, message] of [
    ["action_confirmation_sources", "Action confirmation sources"],
    ["action_confirmation_dependencies", "Action confirmation dependencies"],
  ] as const) {
    await t.test(
      `${table} accepts public evidence and rejects staff-only evidence`,
      async () => {
        const insert = `INSERT INTO public.${table} (confirmation_id, document_version_id${table.endsWith("sources") ? ", ordinal" : ""}) VALUES ($1, $2${table.endsWith("sources") ? ", $3" : ""})`;
        const args = (id: string, versionId: string, ordinal: number) =>
          table.endsWith("sources")
            ? [id, versionId, ordinal]
            : [id, versionId];
        await appTransaction(async (client) => {
          const id = await insertSqlConfirmation(client, draft2.id);
          assert.equal(
            (await client.query(insert, args(id, pubDoc1.versionId, 1)))
              .rowCount,
            1,
          );
          await assert.rejects(
            () => client.query(insert, args(id, staffOnlyDoc.versionId, 2)),
            {
              code: "P0001",
              message: `${message} must reference an effective published public document version`,
            },
          );
        });
      },
    );
  }

  const insertDraft = `INSERT INTO public.ticket_reply_drafts
    (ticket_id, actor_id, session_binding_hash, expected_revision, created_at)
    VALUES ($1, $2, $3, $4, $5) RETURNING id`;
  const insertDraftEvidence = `INSERT INTO public.ticket_reply_draft_provenance
    (draft_id, document_version_id) VALUES ($1, $2)`;
  const sqlDraftId = await appTransaction(async (client) => {
    const id = (
      await client.query<{ id: string }>(insertDraft, [
        draft2.id,
        staffDefault,
        hashStaffDef,
        2,
        new Date(),
      ])
    ).rows[0]!.id;
    assert.equal(
      (await client.query(insertDraftEvidence, [id, pubDoc1.versionId]))
        .rowCount,
      1,
    );
    await client.query("SAVEPOINT draft_evidence");
    await assert.rejects(
      () => client.query(insertDraftEvidence, [id, staffOnlyDoc.versionId]),
      {
        code: "P0001",
        message:
          "Ticket reply draft provenance must reference an effective published public document version",
      },
    );
    await client.query("ROLLBACK TO SAVEPOINT draft_evidence");
    await client.query("COMMIT");
    return id;
  });
  assert.deepEqual(await readDraftProvenance(sqlDraftId), [pubDoc1.versionId]);
  await assert.rejects(
    () => pool.query(insertDraftEvidence, [sqlDraftId, pubDoc2.versionId]),
    {
      code: "P0001",
      message:
        "Ticket reply draft provenance must be inserted in the creating transaction of its draft",
    },
  );
  await assert.rejects(
    () =>
      pool.query(insertDraft, [
        draft2.id,
        staffOther,
        hashStaffOther,
        2,
        new Date(),
      ]),
    {
      code: "P0001",
      message:
        "Ticket reply drafts require an assigned submitted ticket at expected_revision",
    },
  );
  await assert.rejects(
    () =>
      pool.query(insertDraft, [draft2.id, staffDefault, hashA, 2, new Date()]),
    {
      code: "P0001",
      message:
        "Ticket reply drafts require an active authenticated staff session",
    },
  );
  const insertLegacyDraftEvidence = `INSERT INTO public.ticket_reply_draft_dependencies
    (ticket_id, actor_id, session_binding_hash, expected_revision, document_version_id, created_at)
    VALUES ($1, $2, $3, 2, $4, $5)`;
  await appTransaction(async (client) => {
    assert.equal(
      (
        await client.query(insertLegacyDraftEvidence, [
          draft2.id,
          staffDefault,
          hashStaffDef,
          pubDoc1.versionId,
          new Date(),
        ])
      ).rowCount,
      1,
    );
    await assert.rejects(
      () =>
        client.query(insertLegacyDraftEvidence, [
          draft2.id,
          staffDefault,
          hashStaffDef,
          staffOnlyDoc.versionId,
          new Date(),
        ]),
      {
        code: "P0001",
        message:
          "Ticket reply draft dependencies must reference an effective published public document version",
      },
    );
  });

  await appTransaction(async (client) => {
    const id = await insertSqlConfirmation(client, draft2.id);
    await assert.rejects(
      () =>
        client.query(
          `UPDATE public.action_confirmations SET consumed_at = $1 WHERE id = $2`,
          [new Date(), id],
        ),
      {
        code: "P0001",
        message: "Action confirmations must be consumed in a later transaction",
      },
    );
  });

  const consumeSqlConfirmation = (client: PoolClient, id: string, at: Date) =>
    client.query(
      `UPDATE public.action_confirmations SET consumed_at = $1 WHERE id = $2`,
      [at, id],
    );
  async function insertSqlAnswer(
    client: PoolClient,
    at: Date,
    content: string,
  ): Promise<string> {
    await client.query(
      `UPDATE public.advisory_tickets SET status = 'answered', answered_at = $1, updated_at = $1, revision = 3 WHERE id = $2`,
      [at, draft2.id],
    );
    return (
      await client.query<{ id: string }>(
        `INSERT INTO public.ticket_events (ticket_id, actor_id, action, content, ticket_revision, idempotency_key, request_sha256, created_at)
       VALUES ($1, $2, 'answered', $3, 3, $4, $5, $6) RETURNING id`,
        [
          draft2.id,
          staffDefault,
          content,
          `sql-${randomUUID()}`,
          sha256Hex(randomUUID()),
          at,
        ],
      )
    ).rows[0]!.id;
  }
  const insertEventSource = `INSERT INTO public.ticket_event_sources (event_id, ordinal, document_version_id) VALUES ($1, $2, $3)`;
  const insertEventDependency = `INSERT INTO public.ticket_event_dependencies (event_id, document_version_id) VALUES ($1, $2)`;

  for (const [sql, message, ordinals] of [
    [insertEventSource, "Ticket event sources", true],
    [insertEventDependency, "Ticket event dependencies", false],
  ] as const) {
    await t.test(
      `${message} accepts public evidence and rejects staff-only evidence`,
      async () => {
        await appTransaction(async (client) => {
          const at = new Date();
          await consumeSqlConfirmation(client, openConfId, at);
          const id = await insertSqlAnswer(client, at, openStaffConf.content);
          const args = (versionId: string, ordinal: number) =>
            ordinals ? [id, ordinal, versionId] : [id, versionId];
          assert.equal(
            (await client.query(sql, args(pubDoc1.versionId, 1))).rowCount,
            1,
          );
          await assert.rejects(
            () => client.query(sql, args(staffOnlyDoc.versionId, 2)),
            {
              code: "P0001",
              message: `${message} must reference an effective published public document version`,
            },
          );
        });
      },
    );
  }

  const secondConfId = await appTransaction(async (client) => {
    const id = await insertSqlConfirmation(client, draft2.id);
    for (const [index, versionId] of replySourceIdsForSql.entries()) {
      await client.query(
        `INSERT INTO public.action_confirmation_sources (confirmation_id, ordinal, document_version_id) VALUES ($1, $2, $3)`,
        [id, index + 1, versionId],
      );
      await client.query(
        `INSERT INTO public.action_confirmation_dependencies (confirmation_id, document_version_id) VALUES ($1, $2)`,
        [id, versionId],
      );
    }
    await client.query("COMMIT");
    return id;
  });
  for (const [caseName, content, sources, deps, expectedError] of [
    [
      "altered content",
      "Altered content",
      replySourceIdsForSql,
      replySourceIdsForSql,
      /matching answered transition|content does not match/,
    ],
    [
      "reversed sources",
      openStaffConf.content,
      [...replySourceIdsForSql].reverse(),
      replySourceIdsForSql,
      /sources must be contiguous|sources do not match/,
    ],
    [
      "missing dependency",
      openStaffConf.content,
      replySourceIdsForSql,
      [pubDoc1.versionId],
      /dependencies must match|dependencies do not match/,
    ],
    [
      "extra dependency",
      openStaffConf.content,
      replySourceIdsForSql,
      [...replySourceIdsForSql, extraPublicDoc.versionId],
      /dependencies must match|dependencies do not match/,
    ],
  ] as const) {
    await t.test(
      `complete publish transition rolls back for ${caseName}`,
      async () => {
        await appTransaction(async (client) => {
          const at = new Date();
          await consumeSqlConfirmation(client, openConfId, at);
          const eventId = await insertSqlAnswer(client, at, content);
          for (const [index, versionId] of sources.entries()) {
            await client.query(insertEventSource, [
              eventId,
              index + 1,
              versionId,
            ]);
          }
          for (const versionId of deps) {
            await client.query(insertEventDependency, [eventId, versionId]);
          }
          await assert.rejects(() => client.query("COMMIT"), {
            code: "P0001",
            message: expectedError,
          });
        });
      },
    );
  }
  await appTransaction(async (client) => {
    const at = new Date();
    await consumeSqlConfirmation(client, openConfId, at);
    const eventId = await insertSqlAnswer(client, at, openStaffConf.content);
    for (const [index, versionId] of replySourceIdsForSql.entries()) {
      await client.query(insertEventSource, [eventId, index + 1, versionId]);
      await client.query(insertEventDependency, [eventId, versionId]);
    }
    await assert.rejects(
      () => consumeSqlConfirmation(client, secondConfId, at),
      {
        code: "23505",
        constraint: "action_confirmations_one_consumed_per_ticket_action_idx",
      },
    );
  });
  assert.equal(
    (
      await pool.query(
        `SELECT 1 FROM public.advisory_tickets WHERE id = $1 AND revision = 2 AND status = 'submitted'`,
        [draft2.id],
      )
    ).rowCount,
    1,
  );
  assert.equal(
    (
      await pool.query(
        `SELECT 1 FROM public.ticket_events WHERE ticket_id = $1 AND action = 'answered'`,
        [draft2.id],
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await pool.query(
        `SELECT 1 FROM public.action_confirmations WHERE ticket_id = $1 AND consumed_at IS NOT NULL AND action = 'publish_reply'`,
        [draft2.id],
      )
    ).rowCount,
    0,
  );

  // 8. Revision headroom boundary: 2147483644 -> 2147483645 -> 2147483646 -> 2147483647.
  const revDraft = await createTicketDraft(
    makeCtx(studentA, "student", currentNow, hashA),
    {
      title: "Headroom 3-step T11",
      body: "Kiểm tra biên 2147483644..2147483647",
      useAi: false,
      sourceRefs: [pubDoc1.versionId],
    },
    makeServices(),
  );
  createdTicketIds.push(revDraft.id);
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
      [TICKET_MAX_MUTABLE_REVISION, revDraft.id],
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

  const headSubPrev = await previewSubmission(
    makeCtx(studentA, "student", currentNow, hashA),
    revDraft.id,
    TICKET_MAX_MUTABLE_REVISION,
    makeServices(),
  );
  const headSub = await submitTicket(
    makeCtx(studentA, "student", currentNow, hashA),
    revDraft.id,
    {
      expectedRevision: TICKET_MAX_MUTABLE_REVISION,
      contentHash: headSubPrev.contentHash,
      confirmationToken: headSubPrev.confirmationToken,
    },
    `head-sub-${randomUUID()}`,
    makeServices(),
  );
  assert.equal(headSub.revision, TICKET_MAX_REPLY_EXPECTED_REVISION);

  const headRepPrev = await previewReply(
    makeCtx(staffDefault, "staff", currentNow, hashStaffDef),
    revDraft.id,
    {
      expectedRevision: TICKET_MAX_REPLY_EXPECTED_REVISION,
      body: "Phản hồi ở biên revision.",
      sourceRefs: [pubDoc1.versionId],
    },
    makeServices(),
  );
  const headAns = await publishReply(
    makeCtx(staffDefault, "staff", currentNow, hashStaffDef),
    revDraft.id,
    {
      expectedRevision: TICKET_MAX_REPLY_EXPECTED_REVISION,
      contentHash: headRepPrev.contentHash,
      confirmationToken: headRepPrev.confirmationToken,
    },
    `head-rep-${randomUUID()}`,
    makeServices(),
  );
  assert.equal(headAns.revision, TICKET_MAX_CLOSE_EXPECTED_REVISION);

  const headClosed = await closeTicket(
    makeCtx(studentA, "student", currentNow, hashA),
    revDraft.id,
    { expectedRevision: TICKET_MAX_CLOSE_EXPECTED_REVISION },
    `head-close-${randomUUID()}`,
    makeServices(),
  );
  assert.equal(headClosed.status, "closed");
  assert.equal(headClosed.revision, TICKET_MAX_REVISION);

  // 9. HTTP route boundaries for all 4 T11 routes + GET non-leakage.
  const config = readAuthConfig();
  function makeHttpReq(
    path: string,
    opts: {
      userId?: string;
      sessionToken?: string;
      method?: string;
      body?: string | Uint8Array;
      origin?: string;
      csrf?: string;
      idempotencyKey?: string;
    } = {},
  ): NextRequest {
    const method = opts.method ?? "POST";
    const token =
      opts.sessionToken ??
      (opts.userId ? sessionTokenByUser.get(opts.userId) : undefined);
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
    if (method !== "GET") headers["content-type"] = "application/json";
    if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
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

  // Refresh session last_seen_at for realNow-based route handler tests (route handlers use `new Date()`).
  const routeNow = realNow;
  await admin.query(
    `UPDATE public.auth_sessions SET last_seen_at = $1 WHERE token_hash = ANY($2::text[])`,
    [routeNow, [hashA, hashStaffDef]],
  );

  // 401 unauthenticated, 403 wrong role & CSRF, 400 query/dup-json
  assert.equal(
    (
      await ticketsAdapter.ticketReplyDraftPost(
        makeHttpReq(`/api/tickets/${draft2.id}/reply-drafts`, {
          body: "{}",
          origin: "",
          csrf: "",
        }),
        draft2.id,
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketReplyDraftPost(
        makeHttpReq(`/api/tickets/${draft2.id}/reply-drafts`, {
          userId: studentA,
          body: "{}",
        }),
        draft2.id,
      )
    ).status,
    403,
  );
  const invalidCsrf = await ticketsAdapter.ticketReplyPreviewPost(
    makeHttpReq(`/api/tickets/${draft2.id}/reply-previews`, {
      userId: staffDefault,
      csrf: "invalid-csrf",
      body: JSON.stringify({
        expectedRevision: 2,
        body: "Invalid CSRF",
        sourceRefs: [],
      }),
    }),
    draft2.id,
  );
  assert.equal(invalidCsrf.status, 403);
  assert.equal((await invalidCsrf.json()).error.code, "FORBIDDEN");
  assert.equal(
    (
      await admin.query<{ last_seen_at: Date }>(
        `SELECT last_seen_at FROM public.auth_sessions WHERE token_hash = $1`,
        [hashStaffDef],
      )
    ).rows[0]!.last_seen_at.getTime(),
    routeNow.getTime(),
  );
  const duplicateBody = await ticketsAdapter.ticketReplyPreviewPost(
    makeHttpReq(`/api/tickets/${draft2.id}/reply-previews`, {
      userId: staffDefault,
      body: '{"expectedRevision":2,"body":"First","body":"Second","sourceRefs":[]}',
    }),
    draft2.id,
  );
  assert.equal(duplicateBody.status, 400);
  assert.equal((await duplicateBody.json()).error.code, "INVALID_REQUEST");
  assert.equal(
    (
      await ticketsAdapter.ticketClosurePost(
        makeHttpReq(`/api/tickets/${draft2.id}/closures`, {
          userId: staffDefault,
          idempotencyKey: `k-${randomUUID()}`,
          body: JSON.stringify({ expectedRevision: 2 }),
        }),
        draft2.id,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketReplyPreviewPost(
        makeHttpReq(`/api/tickets/${draft2.id}/reply-previews`, {
          userId: staffDefault,
          origin: "https://evil.invalid",
          body: "{}",
        }),
        draft2.id,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketReplyPost(
        makeHttpReq(`/api/tickets/${draft2.id}/replies?x=1`, {
          userId: staffDefault,
          idempotencyKey: `k-${randomUUID()}`,
          body: "{}",
        }),
        draft2.id,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await ticketsAdapter.ticketReplyPost(
        makeHttpReq(`/api/tickets/${draft2.id}/replies`, {
          userId: staffDefault,
          body: "{}",
        }),
        draft2.id,
      )
    ).status,
    422,
  );

  // Full HTTP happy path: reply-drafts (manual 200) -> reply-previews (201) -> replies (201) -> closures (201) -> GET non-leakage.
  const httpDraftRes = await ticketsAdapter.ticketReplyDraftPost(
    makeHttpReq(`/api/tickets/${draft2.id}/reply-drafts`, {
      userId: staffDefault,
      body: JSON.stringify({
        expectedRevision: 2,
        useAi: false,
        body: "Phản hồi HTTP T11 hợp lệ.",
        sourceRefs: [pubDoc1.versionId],
      }),
    }),
    draft2.id,
  );
  assert.equal(httpDraftRes.status, 200);
  assert.equal(httpDraftRes.headers.get("cache-control"), "private, no-store");

  const httpPreviewRes = await ticketsAdapter.ticketReplyPreviewPost(
    makeHttpReq(`/api/tickets/${draft2.id}/reply-previews`, {
      userId: staffDefault,
      body: JSON.stringify({
        expectedRevision: 2,
        body: "Phản hồi HTTP T11 hợp lệ.",
        sourceRefs: [pubDoc1.versionId],
      }),
    }),
    draft2.id,
  );
  assert.equal(httpPreviewRes.status, 201);
  assert.equal(
    httpPreviewRes.headers.get("cache-control"),
    "private, no-store",
  );
  const httpPreviewJson = (await httpPreviewRes.json()) as {
    data: { contentHash: string; confirmationToken: string };
  };

  const prePublicationOwnerGet = await ticketsAdapter.ticketGet(
    makeHttpReq(`/api/tickets/${draft2.id}`, {
      userId: studentA,
      method: "GET",
    }),
    draft2.id,
  );
  assert.equal(prePublicationOwnerGet.status, 200);
  const prePublicationText = await prePublicationOwnerGet.text();
  assert.equal(JSON.parse(prePublicationText).data.status, "submitted");
  for (const secret of [
    httpPreviewJson.data.confirmationToken,
    httpPreviewJson.data.contentHash,
    "Phản hồi HTTP T11 hợp lệ.",
    hashStaffDef,
    sqlDraftId,
  ]) {
    assert.ok(!prePublicationText.includes(secret));
  }

  const httpReplyKey = `http-rep-${randomUUID()}`;
  const otherStaffSession = await createAuthSession(staffDefault);
  const publishHttp = (sessionToken: string) =>
    ticketsAdapter.ticketReplyPost(
      makeHttpReq(`/api/tickets/${draft2.id}/replies`, {
        sessionToken,
        idempotencyKey: httpReplyKey,
        body: JSON.stringify({
          expectedRevision: 2,
          contentHash: httpPreviewJson.data.contentHash,
          confirmationToken: httpPreviewJson.data.confirmationToken,
        }),
      }),
      draft2.id,
    );
  const wrongSessionResult = await publishHttp(otherStaffSession.raw);
  assert.equal(wrongSessionResult.status, 403);
  assert.equal(
    (await wrongSessionResult.json()).error.code,
    "CONFIRMATION_INVALID",
  );

  // Publishing locks the staff session in the mutation. A simultaneous close
  // using that same cookie must still finish role validation while the row is locked.
  const lockedStaffSession = await admin.connect();
  let pendingPublish: ReturnType<typeof publishHttp> | undefined;
  try {
    await lockedStaffSession.query("BEGIN");
    await lockedStaffSession.query(
      `SELECT token_hash FROM public.auth_sessions WHERE token_hash = $1 FOR UPDATE`,
      [hashStaffDef],
    );
    pendingPublish = publishHttp(sessionTokenByUser.get(staffDefault)!);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const simultaneousClose = await Promise.race([
        ticketsAdapter.ticketClosurePost(
          makeHttpReq(`/api/tickets/${draft2.id}/closures`, {
            userId: staffDefault,
            idempotencyKey: `concurrent-${randomUUID()}`,
            body: JSON.stringify({ expectedRevision: 3 }),
          }),
          draft2.id,
        ),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Role check is blocked on the session row")),
            1000,
          );
        }),
      ]);
      assert.equal(simultaneousClose.status, 403);
      assert.equal((await simultaneousClose.json()).error.code, "FORBIDDEN");
    } finally {
      clearTimeout(timeout);
    }
    await lockedStaffSession.query("COMMIT");
  } finally {
    await lockedStaffSession.query("ROLLBACK").catch(() => {});
    lockedStaffSession.release();
  }
  assert.ok(pendingPublish);
  const httpReplyRes = await pendingPublish;
  assert.equal(httpReplyRes.status, 201);
  assert.equal(httpReplyRes.headers.get("cache-control"), "private, no-store");

  const httpCloseKey = `http-close-${randomUUID()}`;
  const httpCloseRes = await ticketsAdapter.ticketClosurePost(
    makeHttpReq(`/api/tickets/${draft2.id}/closures`, {
      userId: studentA,
      idempotencyKey: httpCloseKey,
      body: JSON.stringify({ expectedRevision: 3 }),
    }),
    draft2.id,
  );
  assert.equal(httpCloseRes.status, 201);
  assert.equal(httpCloseRes.headers.get("cache-control"), "private, no-store");

  const getDetailRes = await ticketsAdapter.ticketGet(
    makeHttpReq(`/api/tickets/${draft2.id}`, {
      userId: studentA,
      method: "GET",
    }),
    draft2.id,
  );
  assert.equal(getDetailRes.status, 200);
  const detailText = await getDetailRes.text();
  assert.ok(!detailText.includes(httpPreviewJson.data.confirmationToken));
  assert.ok(!detailText.includes(httpReplyKey));
  assert.ok(!detailText.includes(httpCloseKey));
  assert.ok(!detailText.includes(hashStaffDef));
  assert.ok(!detailText.includes(hashA));

  // Verify buildCanonicalTicketReplySnapshot matches DB expectation.
  assert.equal(
    buildCanonicalTicketReplySnapshot({
      body: "Phản hồi HTTP T11 hợp lệ.",
      sourceRefs: [pubDoc1.versionId],
      dependencyRefs: [pubDoc1.versionId],
    }).contentSha256,
    httpPreviewJson.data.contentHash,
  );

  const quotaCtx = makeCtx(studentA, "student", new Date(), hashA);
  const quotaTicket = await createTicketDraft(
    quotaCtx,
    {
      title: "Preview quota T11",
      body: "Check the per-ticket preview limit.",
      useAi: false,
      sourceRefs: [],
    },
    makeServices({ now: () => new Date() }),
  );
  const quotaSubmission = await previewSubmission(
    quotaCtx,
    quotaTicket.id,
    1,
    makeServices({ now: () => new Date() }),
  );
  await submitTicket(
    quotaCtx,
    quotaTicket.id,
    {
      expectedRevision: 1,
      contentHash: quotaSubmission.contentHash,
      confirmationToken: quotaSubmission.confirmationToken,
    },
    `quota-${randomUUID()}`,
    makeServices({ now: () => new Date() }),
  );

  // Seed one preview with a short TTL and ordinary child records. It still counts for five minutes.
  const shortPreviewId = await appTransaction(async (client) => {
    const createdAt = new Date();
    const id = await insertSqlConfirmation(client, quotaTicket.id, {
      createdAt,
      expiresAt: new Date(createdAt.getTime() + 1),
    });
    await client.query(
      `INSERT INTO public.action_confirmation_sources (confirmation_id, ordinal, document_version_id) VALUES ($1, 1, $2)`,
      [id, pubDoc1.versionId],
    );
    await client.query(
      `INSERT INTO public.action_confirmation_dependencies (confirmation_id, document_version_id) VALUES ($1, $2)`,
      [id, pubDoc1.versionId],
    );
    await client.query("COMMIT");
    return id;
  });
  const quotaPreview = (composerGeneration: number) =>
    ticketsAdapter.ticketReplyPreviewPost(
      makeHttpReq(`/api/tickets/${quotaTicket.id}/reply-previews`, {
        userId: staffDefault,
        body: JSON.stringify({
          expectedRevision: 2,
          body: "Preview quota test",
          sourceRefs: [],
          composerGeneration,
        }),
      }),
      quotaTicket.id,
    );
  const newestFirst = await quotaPreview(2);
  assert.equal(newestFirst.status, 201);
  const newestToken = (await newestFirst.json()).data.confirmationToken;
  const obsolete = await quotaPreview(1);
  assert.equal(obsolete.status, 409);
  assert.equal((await obsolete.json()).error.code, "TICKET_CONFLICT");
  assert.equal(
    (
      await pool.query(
        `SELECT 1 FROM public.action_confirmations WHERE token_sha256 = $1 AND revoked_at IS NULL`,
        [sha256Hex(newestToken)],
      )
    ).rowCount,
    1,
  );
  for (let generation = 3; generation <= 20; generation++) {
    assert.equal(
      (await quotaPreview(generation)).status,
      201,
      `preview generation ${generation}`,
    );
  }
  const quotaExceeded = await quotaPreview(21);
  assert.equal(quotaExceeded.status, 429);
  assert.equal((await quotaExceeded.json()).error.code, "TICKET_CAPACITY");
  await pruneExpiredUnconsumedConfirmations(admin, new Date());
  assert.equal(
    (
      await admin.query(
        `SELECT 1 FROM public.action_confirmations c
     JOIN public.action_confirmation_sources s ON s.confirmation_id = c.id
     JOIN public.action_confirmation_dependencies d ON d.confirmation_id = c.id
     WHERE c.id = $1 AND c.expires_at < clock_timestamp()`,
        [shortPreviewId],
      )
    ).rowCount,
    1,
  );
  assert.equal((await quotaPreview(22)).status, 429);

  const liveServices = makeServices({ now: () => new Date() });
  await t.test(
    "read snapshots and mutations recheck roles and sessions before exposing state errors",
    async () => {
      const staffCtx = makeCtx(staffDefault, "staff", new Date(), hashStaffDef);
      assert.equal(
        (await getTicket(staffCtx, quotaTicket.id, liveServices)).status,
        "submitted",
      );
      await admin.query(
        `UPDATE public.users SET role = 'student' WHERE id = $1`,
        [staffDefault],
      );
      try {
        const staffRequests = [
          () => listTickets(staffCtx, {}, liveServices),
          () => getTicket(staffCtx, quotaTicket.id, liveServices),
          () =>
            draftTicketReply(
              staffCtx,
              quotaTicket.id,
              { useAi: true, expectedRevision: 1 },
              liveServices,
            ),
          () =>
            previewReply(
              staffCtx,
              quotaTicket.id,
              {
                expectedRevision: 2,
                body: "Already at capacity",
                sourceRefs: [],
              },
              liveServices,
            ),
          () =>
            publishReply(
              staffCtx,
              quotaTicket.id,
              {
                expectedRevision: 1,
                confirmationToken: newestToken,
                contentHash: sha256Hex("stale reply"),
              },
              `stale-role-${randomUUID()}`,
              liveServices,
            ),
        ];
        for (const request of staffRequests) {
          await assert.rejects(request, { code: "FORBIDDEN" });
        }
      } finally {
        await admin.query(
          `UPDATE public.users SET role = 'staff' WHERE id = $1`,
          [staffDefault],
        );
      }

      const disposableSession = await createAuthSession(studentA);
      const disposableOwner = makeCtx(
        studentA,
        "student",
        new Date(),
        disposableSession.hash,
      );
      assert.equal(
        (await getTicket(disposableOwner, quotaTicket.id, liveServices)).id,
        quotaTicket.id,
      );
      await revokeSession(disposableSession.raw);
      await assert.rejects(
        () => listTickets(disposableOwner, {}, liveServices),
        { code: "UNAUTHENTICATED" },
      );
      await assert.rejects(
        () => getTicket(disposableOwner, quotaTicket.id, liveServices),
        { code: "UNAUTHENTICATED" },
      );

      const now = Date.now();
      const expiredTimes = {
        createdAt: new Date(now - 60 * 60_000),
        lastSeenAt: new Date(now - 30_000),
        expiresAt: new Date(now - 1000),
      };
      const expiredOwner = makeCtx(
        studentA,
        "student",
        new Date(),
        (await createAuthSession(studentA, expiredTimes)).hash,
      );
      const expiredStaff = makeCtx(
        staffDefault,
        "staff",
        new Date(),
        (await createAuthSession(staffDefault, expiredTimes)).hash,
      );
      const expiredRequests = [
        () => listTickets(expiredOwner, {}, liveServices),
        () => getTicket(expiredOwner, quotaTicket.id, liveServices),
        () => previewSubmission(expiredOwner, quotaTicket.id, 1, liveServices),
        () =>
          submitTicket(
            expiredOwner,
            quotaTicket.id,
            {
              expectedRevision: 1,
              confirmationToken: quotaSubmission.confirmationToken,
              contentHash: quotaSubmission.contentHash,
            },
            `expired-submission-${randomUUID()}`,
            liveServices,
          ),
        () =>
          closeTicket(
            expiredOwner,
            quotaTicket.id,
            { expectedRevision: 3 },
            `expired-close-${randomUUID()}`,
            liveServices,
          ),
        () =>
          previewReply(
            expiredStaff,
            quotaTicket.id,
            {
              expectedRevision: 2,
              body: "Unknown draft",
              sourceRefs: [],
              replyDraftId: randomUUID(),
            },
            liveServices,
          ),
      ];
      for (const request of expiredRequests) {
        await assert.rejects(request, { code: "UNAUTHENTICATED" });
      }
    },
  );
  const originalDraft = await createTicketDraft(
    quotaCtx,
    {
      title: "Ticket provenance test",
      useAi: true,
      sourceRefs: [extraPublicDoc.versionId],
    },
    liveServices,
  );
  const editedOriginal = await editTicketDraft(
    quotaCtx,
    originalDraft.id,
    {
      expectedRevision: 1,
      sourceRefs: [],
    },
    liveServices,
  );
  const previewOriginal = await previewSubmission(
    quotaCtx,
    originalDraft.id,
    editedOriginal.revision,
    liveServices,
  );
  await submitTicket(
    quotaCtx,
    originalDraft.id,
    {
      expectedRevision: editedOriginal.revision,
      confirmationToken: previewOriginal.confirmationToken,
      contentHash: previewOriginal.contentHash,
    },
    `original-${randomUUID()}`,
    liveServices,
  );
  const staffLive = makeCtx(staffDefault, "staff", new Date(), hashStaffDef);
  const originalReplyBody = "Reply based on the original ticket's evidence.";
  const originalReplyPreview = await previewReply(
    staffLive,
    originalDraft.id,
    {
      expectedRevision: 3,
      body: originalReplyBody,
      sourceRefs: [],
    },
    liveServices,
  );
  assert.equal(
    originalReplyPreview.contentHash,
    buildCanonicalTicketReplySnapshot({
      body: originalReplyBody,
      sourceRefs: [],
      dependencyRefs: [extraPublicDoc.versionId],
    }).contentSha256,
  );
  await publishReply(
    staffLive,
    originalDraft.id,
    {
      expectedRevision: 3,
      confirmationToken: originalReplyPreview.confirmationToken,
      contentHash: originalReplyPreview.contentHash,
    },
    `original-reply-${randomUUID()}`,
    liveServices,
  );
  await admin.query(
    `UPDATE public.document_versions SET status = 'revoked', revoked_by = $1, revoked_at = $2 WHERE id = $3`,
    [staffDefault, new Date(), extraPublicDoc.versionId],
  );
  const inheritedRedacted = (
    await getTicket(quotaCtx, originalDraft.id, liveServices)
  ).events.find((event) => event.action === "answered")!;
  assert.deepEqual(inheritedRedacted.sourceRefs, []);
  assert.equal(
    inheritedRedacted.content,
    TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  );
  assert.equal(inheritedRedacted.contentRedacted, true);
});
