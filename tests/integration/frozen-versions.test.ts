import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChromaClient } from "chromadb";
import { NextRequest } from "next/server.js";
import { Pool, escapeIdentifier } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import type {
  ConfigSettingsInput,
  ConfigVersionDto,
  CorpusVerificationResult,
  CorpusVersionDto,
} from "../../src/contracts/evaluation.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import {
  EvaluationError,
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
} from "../../src/modules/evaluation/public.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { getVectorIndex } from "../../src/modules/knowledge/infrastructure/chroma-vector-index.ts";
import { extractDocument } from "../../src/modules/knowledge/infrastructure/document-extraction.ts";
import { createFileDocumentStorage } from "../../src/modules/knowledge/infrastructure/file-storage.ts";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import {
  createConfigVersion,
  freezeConfig,
  freezeCorpus,
  getConfigVersion,
  verifyFrozenCorpus,
  type EvaluationServices,
} from "../../src/server/composition/evaluation.ts";
import {
  createDocument,
  indexDocumentVersion,
  publishDocumentVersion,
  readSource,
  revokeDocumentVersion,
  type KnowledgeServices,
} from "../../src/server/composition/knowledge.ts";
import { closePool } from "../../src/server/db/pool.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const configVersionsRoute =
  await import("../../src/app/api/config-versions/route.ts");
const configFreezeRoute =
  await import("../../src/app/api/config-versions/[id]/freezes/route.ts");

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function makeBaseSettings(
  chatPrompt: "chat-b0-v1" | "chat-b0-v1-concise" = "chat-b0-v1",
): ConfigSettingsInput {
  return {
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
      chat: chatPrompt,
      academicExplanation: "academic-explanation-v1",
      ticketDraft: "ticket-draft-v1",
      ticketReply: "ticket-reply-v1",
    },
    defense: {
      profile: "B0",
    },
  };
}

function deterministicEmbedding(seed: number): number[] {
  const vec = new Array<number>(1024).fill(0);
  vec[seed % 1024] = 0.8;
  vec[(seed * 7 + 3) % 1024] = 0.6;
  return vec;
}

function runSubprocess(
  args: readonly string[],
  stdinText: string,
  extraEnv: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderrChunks.push(Buffer.from(chunk)));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
    child.stdin.end(stdinText, "utf8");
  });
}

test("T12 frozen config versions, corpus versions, Chroma verification, CLI, and independent restore", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  const chromaOrigin = process.env.CHROMA_URL ?? "http://127.0.0.1:8000";
  const chromaUrl = new URL(chromaOrigin);
  const chromaClient = new ChromaClient({
    host: chromaUrl.hostname,
    port: Number(chromaUrl.port || 80),
  });

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  const runId = randomUUID();
  const collectionName = `t12-test-${runId}`;
  const issuer = `https://t12-eval.invalid/${runId}`;
  const storageRoot = await mkdtemp(join(tmpdir(), "doan2-t12-storage-"));
  const restoreStorageRoot = await mkdtemp(
    join(tmpdir(), "doan2-t12-restore-storage-"),
  );
  const workDir = await mkdtemp(join(tmpdir(), "doan2-t12-work-"));
  const storage = createFileDocumentStorage(storageRoot);
  const vectors = getVectorIndex({
    CHROMA_URL: chromaOrigin,
    CHROMA_COLLECTION: collectionName,
  });

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    CHROMA_URL: process.env.CHROMA_URL,
    CHROMA_COLLECTION: process.env.CHROMA_COLLECTION,
    DOCUMENT_STORAGE_ROOT: process.env.DOCUMENT_STORAGE_ROOT,
  };
  process.env.DATABASE_URL = runtimeUrl;
  process.env.CHROMA_URL = chromaOrigin;
  process.env.CHROMA_COLLECTION = collectionName;
  process.env.DOCUMENT_STORAGE_ROOT = storageRoot;

  await migrate(admin);
  // Verify migration re-run is idempotent
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);

  const authConfig = readAuthConfig();
  const now = new Date();
  const staffToken = randomBytes(32).toString("base64url");
  const studentToken = randomBytes(32).toString("base64url");
  const staffBinding = sha256Hex(staffToken);
  const studentBinding = sha256Hex(studentToken);

  const usersRes = await admin.query<{ id: string; role: "staff" | "student" }>(
    `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
     VALUES ($1, 't12-staff', 'Lab Staff', 'staff', $2),
            ($1, 't12-student', 'Lab Student', 'student', $2)
     RETURNING id, role`,
    [issuer, now],
  );
  const staffId = usersRes.rows.find((r) => r.role === "staff")!.id;
  const studentId = usersRes.rows.find((r) => r.role === "student")!.id;

  await admin.query(
    `INSERT INTO public.auth_sessions
     (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
     VALUES
     ($1, 'authenticated', $2, NULL, $5, $5, $6, NULL, false),
     ($3, 'authenticated', $4, NULL, $5, $5, $6, NULL, false)`,
    [
      staffBinding,
      staffId,
      studentBinding,
      studentId,
      now,
      new Date(now.getTime() + 3600_000),
    ],
  );

  const createdConfigIds: string[] = [];
  const createdCorpusIds: string[] = [];
  const createdDocIds: string[] = [];

  t.after(async () => {
    const cleanup = await admin.connect();
    try {
      await cleanup.query("BEGIN");
      await cleanup.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      if (createdCorpusIds.length > 0) {
        await cleanup.query(
          `DELETE FROM public.corpus_version_chunks
           WHERE corpus_version_id = ANY($1::uuid[])`,
          [createdCorpusIds],
        );
        await cleanup.query(
          `DELETE FROM public.corpus_versions
           WHERE id = ANY($1::uuid[])`,
          [createdCorpusIds],
        );
      }
      await cleanup.query(
        `DELETE FROM public.corpus_version_chunks
         WHERE corpus_version_id IN (
           SELECT id FROM public.corpus_versions WHERE created_by = ANY($1::uuid[])
         )`,
        [[staffId, studentId]],
      );
      await cleanup.query(
        `DELETE FROM public.corpus_versions WHERE created_by = ANY($1::uuid[])`,
        [[staffId, studentId]],
      );
      await cleanup.query(
        `DELETE FROM public.config_versions
         WHERE id = ANY($1::uuid[]) OR created_by = ANY($2::uuid[])`,
        [createdConfigIds, [staffId, studentId]],
      );
      await cleanup.query(
        `DELETE FROM public.chunks
         WHERE document_version_id IN (
           SELECT id FROM public.document_versions
           WHERE document_id = ANY($1::uuid[]) OR created_by = ANY($2::uuid[])
         )`,
        [createdDocIds, [staffId, studentId]],
      );
      await cleanup.query(
        `DELETE FROM public.document_versions
         WHERE document_id = ANY($1::uuid[]) OR created_by = ANY($2::uuid[])`,
        [createdDocIds, [staffId, studentId]],
      );
      await cleanup.query(
        `DELETE FROM public.documents
         WHERE id = ANY($1::uuid[]) OR created_by = ANY($2::uuid[])`,
        [createdDocIds, [staffId, studentId]],
      );
      await cleanup.query(
        `DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])`,
        [[staffId, studentId]],
      );
      await cleanup.query(
        `DELETE FROM public.users WHERE id = ANY($1::uuid[])`,
        [[staffId, studentId]],
      );
      await cleanup.query("COMMIT");
    } catch {
      await cleanup.query("ROLLBACK").catch(() => {});
    } finally {
      cleanup.release();
    }

    await chromaClient
      .deleteCollection({ name: collectionName })
      .catch(() => {});

    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }

    await closePool();
    await pool.end();
    await admin.end();
    await rm(storageRoot, { recursive: true, force: true });
    await rm(restoreStorageRoot, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  const makeCtx = (
    role: "staff" | "student",
    overrideNow = new Date(),
  ): RequestContext => ({
    actor: { id: role === "staff" ? staffId : studentId, role },
    sessionBindingHash: role === "staff" ? staffBinding : studentBinding,
    requestId: randomUUID(),
    now: overrideNow,
  });

  const evalServices: EvaluationServices = {
    pool,
    vectors,
    storage,
    now: () => new Date(),
  };

  let embedSeed = 1;
  const knowledgeServices: KnowledgeServices = {
    pool,
    storage,
    extract: extractDocument,
    permits: new IndexingPermitPool(),
    vectors,
    now: () => new Date(),
    embeddings: {
      modelId: "text-embedding-3-small",
      dimensions: 1024,
      async embed(texts) {
        return texts.map(() => deterministicEmbedding(embedSeed++));
      },
    },
  };

  function makeHttpRequest(
    path: string,
    options: {
      method: "GET" | "POST";
      role?: "staff" | "student";
      origin?: string;
      csrf?: string;
      body?: string;
      contentType?: string;
    },
  ): NextRequest {
    const headers = new Headers();
    if (options.role) {
      headers.set(
        "cookie",
        `doan2_session=${options.role === "staff" ? staffToken : studentToken}`,
      );
    }
    if (options.origin !== undefined) {
      headers.set("origin", options.origin);
    } else if (options.method === "POST") {
      headers.set("origin", authConfig.appUrl.origin);
    }
    if (options.csrf !== undefined) {
      headers.set("x-csrf-token", options.csrf);
    } else if (options.method === "POST" && options.role) {
      headers.set(
        "x-csrf-token",
        csrfToken(
          options.role === "staff" ? staffBinding : studentBinding,
          authConfig,
        ),
      );
    }
    if (options.contentType !== undefined) {
      headers.set("content-type", options.contentType);
    } else if (options.body !== undefined) {
      headers.set("content-type", "application/json");
    }
    return new NextRequest(`${authConfig.appUrl.origin}${path}`, {
      method: options.method,
      headers,
      body: options.body,
    });
  }

  // 1. Config concurrency, JSONB roundtrip, freeze idempotency, v1/v2 separation
  let v1Config!: ConfigVersionDto;
  let v2Config!: ConfigVersionDto;

  await t.test(
    "config versions support concurrent creation, concurrent freeze, JSONB roundtrip checksum, and v2 separation",
    async () => {
      const configName = `t12-cfg-${runId.slice(0, 8)}`;
      const settings1 = makeBaseSettings("chat-b0-v1");

      // Concurrent create with same name -> distinct version 1 and 2
      const [c1, c2] = await Promise.all([
        createConfigVersion(
          makeCtx("staff"),
          { name: configName, settings: settings1 },
          evalServices,
        ),
        createConfigVersion(
          makeCtx("staff"),
          { name: configName, settings: settings1 },
          evalServices,
        ),
      ]);
      createdConfigIds.push(c1.id, c2.id);
      assert.deepEqual([c1.version, c2.version].sort(), [1, 2]);
      assert.equal(c1.status, "draft");
      assert.equal(c1.sha256, null);
      assert.equal(c1.frozenAt, null);

      const firstDraft = c1.version === 1 ? c1 : c2;

      // Concurrent freeze on the same draft -> identical ID, sha256, frozenAt
      const [f1, f2] = await Promise.all([
        freezeConfig(makeCtx("staff"), firstDraft.id, evalServices),
        freezeConfig(makeCtx("staff"), firstDraft.id, evalServices),
      ]);
      assert.equal(f1.id, firstDraft.id);
      assert.equal(f2.id, firstDraft.id);
      assert.equal(f1.status, "frozen");
      assert.equal(f1.sha256, f2.sha256);
      assert.equal(f1.frozenAt, f2.frozenAt);
      assert.match(f1.sha256!, /^[0-9a-f]{64}$/);
      v1Config = f1;

      // JSONB roundtrip checksum matches DB stored sha256
      const dbRow = (
        await pool.query<{
          settings: ConfigVersionDto["settings"];
          environment: ConfigVersionDto["environment"];
          sha256: string;
        }>(
          `SELECT settings, environment, sha256 FROM public.config_versions WHERE id = $1`,
          [f1.id],
        )
      ).rows[0]!;
      assert.equal(
        computeConfigSnapshotSha256(dbRow.settings, dbRow.environment),
        dbRow.sha256,
      );

      // Retry freeze even if host environment metadata changes -> returns exact original frozen metadata
      const changedEnvServices: EvaluationServices = {
        ...evalServices,
        collectEnvironment: async () => ({
          ...f1.environment,
          sourceControl: {
            commitSha: "ffffffffffffffffffffffffffffffffffffffff",
            gitDirty: true,
            unavailableReason: null,
          },
        }),
      };
      const fRetry = await freezeConfig(
        makeCtx("staff"),
        firstDraft.id,
        changedEnvServices,
      );
      assert.equal(fRetry.sha256, f1.sha256);
      assert.equal(fRetry.frozenAt, f1.frozenAt);
      assert.deepEqual(fRetry.environment, f1.environment);

      // Create v3 via HTTP with a changed prompt, freeze, verify v1 remains intact
      const createResp = await configVersionsRoute.POST(
        makeHttpRequest("/api/config-versions", {
          method: "POST",
          role: "staff",
          body: JSON.stringify({
            name: configName,
            settings: makeBaseSettings("chat-b0-v1-concise"),
          }),
        }),
      );
      assert.equal(createResp.status, 201);
      assert.equal(
        createResp.headers.get("cache-control"),
        "private, no-store",
      );
      const createPayload = (await createResp.json()) as {
        data: ConfigVersionDto;
        requestId: string;
      };
      createdConfigIds.push(createPayload.data.id);
      assert.equal(createPayload.data.version, 3);
      assert.equal(createPayload.data.status, "draft");

      const freezeResp = await configFreezeRoute.POST(
        makeHttpRequest(
          `/api/config-versions/${createPayload.data.id}/freezes`,
          {
            method: "POST",
            role: "staff",
            body: "",
            contentType: "",
          },
        ),
        {
          params: Promise.resolve({ id: createPayload.data.id }),
        } as RouteContext<"/api/config-versions/[id]/freezes">,
      );
      assert.equal(freezeResp.status, 200);
      const freezePayload = (await freezeResp.json()) as {
        data: ConfigVersionDto;
      };
      v2Config = freezePayload.data;
      assert.notEqual(v2Config.id, v1Config.id);
      assert.notEqual(v2Config.sha256, v1Config.sha256);
      assert.equal(
        v2Config.settings.prompts.chat.presetId,
        "chat-b0-v1-concise",
      );

      // Re-reading v1 still returns the old prompt
      const readV1 = await getConfigVersion(
        makeCtx("staff"),
        v1Config.id,
        evalServices,
      );
      assert.equal(readV1.settings.prompts.chat.presetId, "chat-b0-v1");
    },
  );

  // 2. DB grants and immutability triggers
  await t.test(
    "PostgreSQL runtime grants and immutability triggers block mutations on frozen config versions",
    async () => {
      // Runtime role cannot DELETE or UPDATE immutable fields
      await assert.rejects(
        pool.query("DELETE FROM public.config_versions WHERE id = $1", [
          v1Config.id,
        ]),
        /permission denied/i,
      );
      await assert.rejects(
        pool.query(
          "UPDATE public.config_versions SET name = 'x' WHERE id = $1",
          [v1Config.id],
        ),
        /permission denied/i,
      );

      // Admin role with triggers active is ALSO blocked from updating/deleting frozen config
      await assert.rejects(
        admin.query(
          "UPDATE public.config_versions SET sha256 = $2 WHERE id = $1",
          [v1Config.id, "0".repeat(64)],
        ),
        /immutable/i,
      );
      await assert.rejects(
        admin.query("DELETE FROM public.config_versions WHERE id = $1", [
          v1Config.id,
        ]),
        /cannot be deleted/i,
      );
      await assert.rejects(
        admin.query(
          `INSERT INTO public.config_versions
           (name, version, settings, environment, created_by, created_at, sha256, frozen_at)
           VALUES ('bad', 1, '{}'::jsonb, '{}'::jsonb, $1, now(), $2, now())`,
          [staffId, "a".repeat(64)],
        ),
        /must start as draft/i,
      );
    },
  );

  // 3. HTTP API auth, CSRF, demoted staff, validation, and pagination tie-breaking
  await t.test(
    "config HTTP endpoints enforce auth, role revocation, CSRF, closed schemas, and stable pagination",
    async () => {
      // Guest -> 401
      const guestRes = await configVersionsRoute.GET(
        makeHttpRequest("/api/config-versions", { method: "GET" }),
      );
      assert.equal(guestRes.status, 401);
      assert.equal(guestRes.headers.get("cache-control"), "private, no-store");

      // Student -> 403
      const studentRes = await configVersionsRoute.GET(
        makeHttpRequest("/api/config-versions", {
          method: "GET",
          role: "student",
        }),
      );
      assert.equal(studentRes.status, 403);

      // Bad CSRF & Origin -> 403
      const badCsrfRes = await configVersionsRoute.POST(
        makeHttpRequest("/api/config-versions", {
          method: "POST",
          role: "staff",
          csrf: "invalid-csrf",
          body: JSON.stringify({ name: "bad", settings: makeBaseSettings() }),
        }),
      );
      assert.equal(badCsrfRes.status, 403);

      const badOriginRes = await configVersionsRoute.POST(
        makeHttpRequest("/api/config-versions", {
          method: "POST",
          role: "staff",
          origin: "https://evil.example",
          body: JSON.stringify({ name: "bad", settings: makeBaseSettings() }),
        }),
      );
      assert.equal(badOriginRes.status, 403);

      // Malformed JSON -> 400
      const badJsonRes = await configVersionsRoute.POST(
        makeHttpRequest("/api/config-versions", {
          method: "POST",
          role: "staff",
          body: "{not-json",
        }),
      );
      assert.equal(badJsonRes.status, 400);

      // B3-only capability on a lower profile -> 422
      const b3Settings = makeBaseSettings();
      b3Settings.defense.profile = "B2";
      b3Settings.defense.requestedFlags = { injectionPatternDetector: true };
      const b3Res = await configVersionsRoute.POST(
        makeHttpRequest("/api/config-versions", {
          method: "POST",
          role: "staff",
          body: JSON.stringify({ name: "b3-try", settings: b3Settings }),
        }),
      );
      assert.equal(b3Res.status, 422);

      const incompatibleSettings = makeBaseSettings();
      incompatibleSettings.generation.maxOutputTokens = 2048;
      const incompatibleName = `t12-unsupported-${runId}`;
      const incompatibleRes = await configVersionsRoute.POST(
        makeHttpRequest("/api/config-versions", {
          method: "POST",
          role: "staff",
          body: JSON.stringify({
            name: incompatibleName,
            settings: incompatibleSettings,
          }),
        }),
      );
      assert.equal(incompatibleRes.status, 422);
      const rejectedRows = await admin.query(
        "SELECT id FROM public.config_versions WHERE name = $1",
        [incompatibleName],
      );
      assert.equal(rejectedRows.rowCount, 0);

      const legacyDraft = await admin.query<{ id: string }>(
        `INSERT INTO public.config_versions
         (name, version, settings, environment, created_by, created_at)
         SELECT $1, 1, jsonb_set(settings, '{generation,maxOutputTokens}', '2048'),
                environment, created_by, created_at
         FROM public.config_versions WHERE id = $2
         RETURNING id`,
        [incompatibleName, v1Config.id],
      );
      const legacyDraftId = legacyDraft.rows[0]!.id;
      createdConfigIds.push(legacyDraftId);
      await assert.rejects(
        freezeConfig(makeCtx("staff"), legacyDraftId, evalServices),
        (error: unknown) =>
          error instanceof EvaluationError && error.code === "INVALID_INPUT",
      );
      assert.equal(
        (await getConfigVersion(makeCtx("staff"), legacyDraftId, evalServices))
          .status,
        "draft",
      );

      // Unknown UUID freeze -> 404
      const missingFreezeRes = await configFreezeRoute.POST(
        makeHttpRequest(`/api/config-versions/${randomUUID()}/freezes`, {
          method: "POST",
          role: "staff",
        }),
        {
          params: Promise.resolve({ id: randomUUID() }),
        } as RouteContext<"/api/config-versions/[id]/freezes">,
      );
      assert.equal(missingFreezeRes.status, 404);

      // Create draft for demoted-staff & extra-field checks
      const draftRes = await configVersionsRoute.POST(
        makeHttpRequest("/api/config-versions", {
          method: "POST",
          role: "staff",
          body: JSON.stringify({
            name: `t12-demote-${runId.slice(0, 8)}`,
            settings: makeBaseSettings(),
          }),
        }),
      );
      assert.equal(draftRes.status, 201);
      const draftId = ((await draftRes.json()) as { data: ConfigVersionDto })
        .data.id;
      createdConfigIds.push(draftId);

      // Freeze with extra body field -> 422 and row remains draft
      const extraFieldRes = await configFreezeRoute.POST(
        makeHttpRequest(`/api/config-versions/${draftId}/freezes`, {
          method: "POST",
          role: "staff",
          body: JSON.stringify({ extra: true }),
        }),
        {
          params: Promise.resolve({ id: draftId }),
        } as RouteContext<"/api/config-versions/[id]/freezes">,
      );
      assert.equal(extraFieldRes.status, 422);

      // Staff loses role between requests: repeating with previously captured staff context must return 403 and keep row as draft
      const capturedStaffCtx = makeCtx("staff");
      await admin.query(
        "UPDATE public.users SET role = 'student' WHERE id = $1",
        [staffId],
      );
      try {
        await assert.rejects(
          freezeConfig(capturedStaffCtx, draftId, evalServices),
          (err: unknown) =>
            err instanceof EvaluationError && err.code === "FORBIDDEN",
        );
        const demotedHttpRes = await configFreezeRoute.POST(
          makeHttpRequest(`/api/config-versions/${draftId}/freezes`, {
            method: "POST",
            role: "staff",
          }),
          {
            params: Promise.resolve({ id: draftId }),
          } as RouteContext<"/api/config-versions/[id]/freezes">,
        );
        assert.equal(demotedHttpRes.status, 403);
      } finally {
        await admin.query(
          "UPDATE public.users SET role = 'staff' WHERE id = $1",
          [staffId],
        );
      }

      const stillDraft = await getConfigVersion(
        makeCtx("staff"),
        draftId,
        evalServices,
      );
      assert.equal(stillDraft.status, "draft");
      assert.equal(stillDraft.sha256, null);

      // Pagination: invalid pageSize=0, 101, duplicate query -> 400
      for (const qs of ["pageSize=0", "pageSize=101", "page=1&page=2"]) {
        const badQueryRes = await configVersionsRoute.GET(
          makeHttpRequest(`/api/config-versions?${qs}`, {
            method: "GET",
            role: "staff",
          }),
        );
        assert.equal(badQueryRes.status, 400);
      }

      // Create two rows with identical created_at timestamp to verify deterministic created_at DESC, id DESC order
      const tieStamp = new Date();
      const tieA = await createConfigVersion(
        makeCtx("staff", tieStamp),
        {
          name: `t12-tie-a-${runId.slice(0, 6)}`,
          settings: makeBaseSettings(),
        },
        { ...evalServices, now: () => tieStamp },
      );
      const tieB = await createConfigVersion(
        makeCtx("staff", tieStamp),
        {
          name: `t12-tie-b-${runId.slice(0, 6)}`,
          settings: makeBaseSettings(),
        },
        { ...evalServices, now: () => tieStamp },
      );
      createdConfigIds.push(tieA.id, tieB.id);

      const listPage1 = await configVersionsRoute.GET(
        makeHttpRequest("/api/config-versions?page=1&pageSize=20", {
          method: "GET",
          role: "staff",
        }),
      );
      assert.equal(listPage1.status, 200);
      const page1Json = (await listPage1.json()) as {
        data: ConfigVersionDto[];
        pagination: { page: number; pageSize: number; totalItems: number };
      };
      assert.equal(page1Json.pagination.page, 1);
      assert.equal(page1Json.pagination.pageSize, 20);
      assert.ok(page1Json.pagination.totalItems >= 6);

      // Verify beyond-end page returns empty array with accurate totalItems
      const listBeyond = await configVersionsRoute.GET(
        makeHttpRequest("/api/config-versions?page=9999&pageSize=20", {
          method: "GET",
          role: "staff",
        }),
      );
      assert.equal(listBeyond.status, 200);
      const beyondJson = (await listBeyond.json()) as {
        data: ConfigVersionDto[];
        pagination: { totalItems: number };
      };
      assert.deepEqual(beyondJson.data, []);
      assert.equal(
        beyondJson.pagination.totalItems,
        page1Json.pagination.totalItems,
      );
    },
  );

  // 4. Corpus freeze (multi-source > 12 chunks, page NULL + numbered PDF, staff + public), CLI, faults, barriers, revocation, missing collection
  let txtVersionId!: string;
  let pdfVersionId!: string;
  let legacyVersionId!: string;
  let frozenCorpus!: CorpusVersionDto;
  let corpusTxtBytes!: Uint8Array;
  let corpusPdfBytes!: Uint8Array;

  await t.test(
    "corpus freeze via CLI handles >12 chunks, null pages, staff sources, legacy rejection, Chroma faults, barriers, revocation, and missing collection",
    async (corpusTest) => {
      // Source 1: TXT > 12 chunks (13,500 chars -> 14 chunks with 1200/200 sliding window)
      const longText = Array.from(
        { length: 450 },
        (_, i) => `Điều ${i + 1}: Quy định học vụ THPT mẫu số ${i + 1}.`,
      ).join(" ");
      corpusTxtBytes = new TextEncoder().encode(longText);
      const txtDraft = await createDocument(
        makeCtx("staff"),
        {
          title: "Quy chế mẫu dài (>12 chunks)",
          sourceUrl: "https://example.edu.vn/long-txt",
          accessLevel: "public",
          effectiveFrom: null,
          effectiveTo: null,
          file: {
            name: "long.txt",
            mediaType: "text/plain",
            bytes: corpusTxtBytes,
          },
        },
        knowledgeServices,
      );
      createdDocIds.push(txtDraft.documentId);
      txtVersionId = txtDraft.versionId;
      const txtIndexed = await indexDocumentVersion(
        makeCtx("staff"),
        txtVersionId,
        knowledgeServices,
      );
      await publishDocumentVersion(
        makeCtx("staff"),
        txtVersionId,
        txtIndexed.revision,
        knowledgeServices,
      );

      // Source 2: 2-page PDF, later converted to staff access level in DB + Chroma metadata
      corpusPdfBytes = new Uint8Array(
        await readFile("tests/fixtures/documents/two-page-text.pdf"),
      );
      const pdfDraft = await createDocument(
        makeCtx("staff"),
        {
          title: "Tài liệu nội bộ cán bộ PDF 2 trang",
          sourceUrl: "https://example.edu.vn/staff-pdf",
          accessLevel: "public",
          effectiveFrom: null,
          effectiveTo: null,
          file: {
            name: "two-page-text.pdf",
            mediaType: "application/pdf",
            bytes: corpusPdfBytes,
          },
        },
        knowledgeServices,
      );
      createdDocIds.push(pdfDraft.documentId);
      pdfVersionId = pdfDraft.versionId;
      const pdfIndexed = await indexDocumentVersion(
        makeCtx("staff"),
        pdfVersionId,
        knowledgeServices,
      );
      await publishDocumentVersion(
        makeCtx("staff"),
        pdfVersionId,
        pdfIndexed.revision,
        knowledgeServices,
      );

      // Convert pdfVersionId to staff access in PostgreSQL & Chroma to test mixed public + staff corpus
      await admin.query(
        "UPDATE public.document_versions SET access_level = 'staff' WHERE id = $1",
        [pdfVersionId],
      );
      const pdfChunks = (
        await pool.query<{
          id: string;
          chunkIndex: number;
          page: number | null;
          sha256: string;
          text: string;
        }>(
          `SELECT id, chunk_index AS "chunkIndex", page, sha256, text
           FROM public.chunks WHERE document_version_id = $1 ORDER BY chunk_index ASC`,
          [pdfVersionId],
        )
      ).rows;
      const col = await chromaClient.getCollection({ name: collectionName });
      const pdfGot = await col.get({
        ids: pdfChunks.map((c) => c.id),
        include: ["embeddings", "documents", "metadatas"],
      });
      await col.upsert({
        ids: pdfGot.ids,
        embeddings: pdfGot.embeddings,
        documents: pdfGot.documents.map((d) => d ?? ""),
        metadatas: pdfGot.metadatas.map((m) => ({
          ...(m ?? {}),
          accessLevel: "staff",
        })),
      });

      // Source 3: Legacy row with extraction_pipeline_version = NULL -> readSource works, freezeCorpus rejects
      const legacyDraft = await createDocument(
        makeCtx("staff"),
        {
          title: "Tài liệu cũ trước 009",
          sourceUrl: "https://example.edu.vn/legacy-txt",
          accessLevel: "public",
          effectiveFrom: null,
          effectiveTo: null,
          file: {
            name: "legacy.txt",
            mediaType: "text/plain",
            bytes: new TextEncoder().encode("Nội dung quy chế phiên bản cũ."),
          },
        },
        knowledgeServices,
      );
      createdDocIds.push(legacyDraft.documentId);
      legacyVersionId = legacyDraft.versionId;
      const legacyIndexed = await indexDocumentVersion(
        makeCtx("staff"),
        legacyVersionId,
        knowledgeServices,
      );
      await publishDocumentVersion(
        makeCtx("staff"),
        legacyVersionId,
        legacyIndexed.revision,
        knowledgeServices,
      );
      await admin.query(
        "UPDATE public.document_versions SET extraction_pipeline_version = NULL WHERE id = $1",
        [legacyVersionId],
      );

      // Legacy readSource still succeeds
      const legacyFile = await readSource(
        makeCtx("student"),
        legacyVersionId,
        undefined,
        knowledgeServices,
      );
      assert.equal(legacyFile.title, "Tài liệu cũ trước 009");

      // Legacy freeze is rejected with versionId reported
      await assert.rejects(
        freezeCorpus(
          makeCtx("staff"),
          { name: "legacy-fail", documentVersionIds: [legacyVersionId] },
          evalServices,
        ),
        (err: unknown) =>
          err instanceof EvaluationError &&
          err.code === "CORPUS_INTEGRITY_FAILED" &&
          err.message.includes(legacyVersionId),
      );

      // CLI freeze of Source 1 + Source 2 via subprocess
      const inputJsonPath = join(workDir, "corpus.input.json");
      const corpusName = `t12-corpus-${runId.slice(0, 8)}`;
      await writeFile(
        inputJsonPath,
        JSON.stringify({
          name: corpusName,
          documentVersionIds: [pdfVersionId, txtVersionId],
        }),
        "utf8",
      );

      const cliRes = await runSubprocess(
        [
          "--conditions=react-server",
          "scripts/freeze-corpus.ts",
          "--input",
          inputJsonPath,
          "--target",
          "test",
        ],
        `${staffToken}\n`,
        {
          TEST_DATABASE_URL: runtimeUrl,
          CHROMA_URL: chromaOrigin,
          CHROMA_COLLECTION: collectionName,
          DOCUMENT_STORAGE_ROOT: storageRoot,
        },
      );
      assert.equal(cliRes.code, 0, cliRes.stderr);
      const cliOut = JSON.parse(cliRes.stdout) as {
        id: string;
        name: string;
        version: number;
        manifestSha256: string;
        indexVersion: string;
        documentCount: number;
        chunkCount: number;
        frozenAt: string;
      };
      createdCorpusIds.push(cliOut.id);
      assert.equal(cliOut.name, corpusName);
      assert.equal(cliOut.version, 1);
      assert.equal(cliOut.documentCount, 2);
      assert.ok(cliOut.chunkCount > 12);

      // Re-ordered retry via CLI returns exact same ID, manifestSha256, indexVersion, frozenAt
      const retryJsonPath = join(workDir, "corpus.retry.json");
      await writeFile(
        retryJsonPath,
        JSON.stringify({
          name: corpusName,
          documentVersionIds: [txtVersionId, pdfVersionId],
        }),
        "utf8",
      );
      const cliRetry = await runSubprocess(
        [
          "--conditions=react-server",
          "scripts/freeze-corpus.ts",
          "--input",
          retryJsonPath,
          "--target",
          "test",
        ],
        staffToken,
        {
          TEST_DATABASE_URL: runtimeUrl,
          CHROMA_URL: chromaOrigin,
          CHROMA_COLLECTION: collectionName,
          DOCUMENT_STORAGE_ROOT: storageRoot,
        },
      );
      assert.equal(cliRetry.code, 0, cliRetry.stderr);
      const cliRetryOut = JSON.parse(cliRetry.stdout) as typeof cliOut;
      assert.equal(cliRetryOut.id, cliOut.id);
      assert.equal(cliRetryOut.manifestSha256, cliOut.manifestSha256);
      assert.equal(cliRetryOut.indexVersion, cliOut.indexVersion);
      assert.equal(cliRetryOut.frozenAt, cliOut.frozenAt);

      // Verify persisted corpus manifest & link table counts
      const verifyOk = await verifyFrozenCorpus(
        makeCtx("staff"),
        cliOut.id,
        evalServices,
      );
      assert.equal(verifyOk.ok, true);
      assert.equal(verifyOk.runnable, true);
      assert.deepEqual(verifyOk.issues, []);

      const row = (
        await pool.query<{
          manifest: CorpusVersionDto["manifest"];
          manifestSha256: string;
          indexVersion: string;
          documentCount: number;
          chunkCount: number;
          createdBy: string;
          createdAt: Date;
          frozenAt: Date;
        }>(
          `SELECT manifest, manifest_sha256 AS "manifestSha256", index_version AS "indexVersion",
                  document_count AS "documentCount", chunk_count AS "chunkCount",
                  created_by AS "createdBy", created_at AS "createdAt", frozen_at AS "frozenAt"
           FROM public.corpus_versions WHERE id = $1`,
          [cliOut.id],
        )
      ).rows[0]!;
      frozenCorpus = {
        id: cliOut.id,
        name: corpusName,
        version: cliOut.version,
        manifest: row.manifest,
        manifestSha256: row.manifestSha256,
        indexVersion: row.indexVersion,
        documentCount: row.documentCount,
        chunkCount: row.chunkCount,
        createdBy: row.createdBy,
        createdAt: row.createdAt.toISOString(),
        frozenAt: row.frozenAt.toISOString(),
      };

      const linkCountRes = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.corpus_version_chunks WHERE corpus_version_id = $1`,
        [frozenCorpus.id],
      );
      assert.equal(linkCountRes.rows[0]?.cnt, frozenCorpus.chunkCount);

      const txtManifestDoc = frozenCorpus.manifest.documents.find(
        (d) => d.documentVersionId === txtVersionId,
      )!;
      const pdfManifestDoc = frozenCorpus.manifest.documents.find(
        (d) => d.documentVersionId === pdfVersionId,
      )!;
      assert.equal(txtManifestDoc.accessLevel, "public");
      assert.ok(txtManifestDoc.chunks.every((c) => c.page === null));
      assert.equal(pdfManifestDoc.accessLevel, "staff");
      assert.ok(pdfManifestDoc.chunks.some((c) => c.page === 1));
      assert.ok(pdfManifestDoc.chunks.some((c) => c.page === 2));

      // Admin SQL immutability checks on frozen corpus & referenced chunks
      await assert.rejects(
        admin.query("DELETE FROM public.corpus_versions WHERE id = $1", [
          frozenCorpus.id,
        ]),
        /cannot be deleted/i,
      );
      await assert.rejects(
        admin.query(
          "DELETE FROM public.corpus_version_chunks WHERE corpus_version_id = $1",
          [frozenCorpus.id],
        ),
        /cannot be deleted/i,
      );
      await assert.rejects(
        admin.query(
          "DELETE FROM public.chunks WHERE document_version_id = $1",
          [txtVersionId],
        ),
        /foreign key|violates|corpus_version_chunks/i,
      );
      await assert.rejects(
        admin.query("DELETE FROM public.document_versions WHERE id = $1", [
          txtVersionId,
        ]),
        /foreign key|violates|corpus_version_chunks/i,
      );

      // Unsealed corpus commit blocked by deferred constraint trigger
      const unsealedClient = await admin.connect();
      try {
        await unsealedClient.query("BEGIN");
        await unsealedClient.query(
          `INSERT INTO public.corpus_versions
           (name, version, manifest, manifest_sha256, index_version, document_count, chunk_count, created_by, created_at, frozen_at)
           VALUES ($1, 1, '{"documents":[]}'::jsonb, $2, 'chroma:v1:test:0', 1, 1, $3, now(), NULL)`,
          [`unsealed-${runId}`, "a".repeat(64), staffId],
        );
        await assert.rejects(
          unsealedClient.query("COMMIT"),
          /unsealed corpus version cannot commit/i,
        );
        await unsealedClient.query("ROLLBACK");
      } finally {
        unsealedClient.release();
      }

      // Mid-transaction failure beforeSealCorpus rolls back and second connection sees 0 new rows
      const abortName = `t12-abort-${runId.slice(0, 8)}`;
      await assert.rejects(
        freezeCorpus(
          makeCtx("staff"),
          { name: abortName, documentVersionIds: [txtVersionId] },
          {
            ...evalServices,
            beforeSealCorpus: async () => {
              throw new Error("Simulated crash before seal");
            },
          },
        ),
        /Simulated crash before seal/,
      );
      const afterAbortRes = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.corpus_versions WHERE name = $1`,
        [abortName],
      );
      assert.equal(afterAbortRes.rows[0]?.cnt, 0);

      // Transaction barrier: revoke or demote after Chroma check -> rollback, 0 new rows
      const barrierName = `t12-barrier-${runId.slice(0, 8)}`;
      await assert.rejects(
        freezeCorpus(
          makeCtx("staff"),
          { name: barrierName, documentVersionIds: [txtVersionId] },
          {
            ...evalServices,
            beforeWriteTransaction: async () => {
              await admin.query(
                "UPDATE public.users SET role = 'student' WHERE id = $1",
                [staffId],
              );
            },
          },
        ),
        (err: unknown) =>
          err instanceof EvaluationError && err.code === "FORBIDDEN",
      );
      await admin.query(
        "UPDATE public.users SET role = 'staff' WHERE id = $1",
        [staffId],
      );
      const barrierCount = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.corpus_versions WHERE name = $1`,
        [barrierName],
      );
      assert.equal(barrierCount.rows[0]?.cnt, 0);

      // Barrier: document revoked right after Chroma check -> rollback, 0 new rows
      const revBarrierDraft = await createDocument(
        makeCtx("staff"),
        {
          title: "Barrier revoke doc",
          sourceUrl: "https://example.edu.vn/barrier-doc",
          accessLevel: "public",
          effectiveFrom: null,
          effectiveTo: null,
          file: {
            name: "barrier.txt",
            mediaType: "text/plain",
            bytes: new TextEncoder().encode("Barrier document text."),
          },
        },
        knowledgeServices,
      );
      createdDocIds.push(revBarrierDraft.documentId);
      const revBarrierIndexed = await indexDocumentVersion(
        makeCtx("staff"),
        revBarrierDraft.versionId,
        knowledgeServices,
      );
      const revBarrierPub = await publishDocumentVersion(
        makeCtx("staff"),
        revBarrierDraft.versionId,
        revBarrierIndexed.revision,
        knowledgeServices,
      );
      await assert.rejects(
        freezeCorpus(
          makeCtx("staff"),
          {
            name: `t12-rev-barrier-${runId.slice(0, 8)}`,
            documentVersionIds: [revBarrierDraft.versionId],
          },
          {
            ...evalServices,
            beforeWriteTransaction: async () => {
              await revokeDocumentVersion(
                makeCtx("staff"),
                revBarrierDraft.versionId,
                revBarrierPub.revision,
                knowledgeServices,
              );
            },
          },
        ),
        (err: unknown) =>
          err instanceof EvaluationError &&
          err.code === "CORPUS_INTEGRITY_FAILED",
      );
      const revBarrierCount = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.corpus_versions WHERE name = $1`,
        [`t12-rev-barrier-${runId.slice(0, 8)}`],
      );
      assert.equal(revBarrierCount.rows[0]?.cnt, 0);

      // Export backup snapshot BEFORE mutating Chroma for fault & restore tests
      const txtAllIds = txtManifestDoc.chunks.map((c) => c.chunkId);
      const pdfAllIds = pdfManifestDoc.chunks.map((c) => c.chunkId);
      const allChromaIds = [...txtAllIds, ...pdfAllIds];
      const backupRecords = await col.get({
        ids: allChromaIds,
        include: ["documents", "metadatas", "embeddings"],
      });

      // Chroma fault 1: change one chunk's text in Chroma -> verify detects VECTOR_TEXT_HASH_MISMATCH
      const targetChunkId = txtAllIds[0]!;
      const idx0 = backupRecords.ids.indexOf(targetChunkId);
      assert.ok(idx0 >= 0);
      await col.upsert({
        ids: [targetChunkId],
        embeddings: [backupRecords.embeddings[idx0]!],
        documents: ["Tampered Chroma text"],
        metadatas: [backupRecords.metadatas[idx0]!],
      });
      const textMismatchVerify = await verifyFrozenCorpus(
        makeCtx("staff"),
        frozenCorpus.id,
        evalServices,
      );
      assert.equal(textMismatchVerify.ok, false);
      assert.ok(
        textMismatchVerify.issues.some(
          (i) => i.code === "VECTOR_TEXT_HASH_MISMATCH",
        ),
      );
      // Restore chunk text
      await col.upsert({
        ids: [targetChunkId],
        embeddings: [backupRecords.embeddings[idx0]!],
        documents: [backupRecords.documents[idx0]!],
        metadatas: [backupRecords.metadatas[idx0]!],
      });

      // Chroma fault 2: change single float in vector while keeping metadata/text identical -> VECTOR_DIGEST_MISMATCH
      const mutatedVec = [...backupRecords.embeddings[idx0]!];
      mutatedVec[0] = (mutatedVec[0] ?? 0) + 0.125;
      await col.upsert({
        ids: [targetChunkId],
        embeddings: [mutatedVec],
        documents: [backupRecords.documents[idx0]!],
        metadatas: [backupRecords.metadatas[idx0]!],
      });
      const vecMismatchVerify = await verifyFrozenCorpus(
        makeCtx("staff"),
        frozenCorpus.id,
        evalServices,
      );
      assert.equal(vecMismatchVerify.ok, false);
      assert.ok(
        vecMismatchVerify.issues.some(
          (i) => i.code === "VECTOR_DIGEST_MISMATCH",
        ),
      );
      // Restore embedding
      await col.upsert({
        ids: [targetChunkId],
        embeddings: [backupRecords.embeddings[idx0]!],
        documents: [backupRecords.documents[idx0]!],
        metadatas: [backupRecords.metadatas[idx0]!],
      });

      // Chroma fault 3: wrong documentVersionId metadata on chunk -> VECTOR_INDEX_MISMATCH on freeze
      await col.upsert({
        ids: [targetChunkId],
        embeddings: [backupRecords.embeddings[idx0]!],
        documents: [backupRecords.documents[idx0]!],
        metadatas: [
          {
            ...(backupRecords.metadatas[idx0] ?? {}),
            documentVersionId: pdfVersionId,
          },
        ],
      });
      await assert.rejects(
        freezeCorpus(
          makeCtx("staff"),
          {
            name: `t12-wrong-ver-${runId.slice(0, 8)}`,
            documentVersionIds: [txtVersionId],
          },
          evalServices,
        ),
        (err: unknown) =>
          err instanceof EvaluationError &&
          err.code === "VECTOR_INDEX_MISMATCH",
      );
      // Restore metadata
      await col.upsert({
        ids: [targetChunkId],
        embeddings: [backupRecords.embeddings[idx0]!],
        documents: [backupRecords.documents[idx0]!],
        metadatas: [backupRecords.metadatas[idx0]!],
      });

      // Chroma fault 4: extra chunk in Chroma for documentVersionId -> VECTOR_INDEX_MISMATCH / VECTOR_EXTRA_CHUNK
      const extraChunkId = randomUUID();
      await col.upsert({
        ids: [extraChunkId],
        embeddings: [deterministicEmbedding(999)],
        documents: ["Extra unlinked chunk"],
        metadatas: [
          {
            documentVersionId: txtVersionId,
            accessLevel: "public",
            modelId: "text-embedding-3-small",
            dimensions: 1024,
            chunkIndex: 99,
            sha256: sha256Hex("Extra unlinked chunk"),
          },
        ],
      });
      const extraVerify = await verifyFrozenCorpus(
        makeCtx("staff"),
        frozenCorpus.id,
        evalServices,
      );
      assert.ok(
        extraVerify.issues.some((i) => i.code === "VECTOR_EXTRA_CHUNK"),
      );
      await col.delete({ ids: [extraChunkId] });

      // Chroma fault 5: missing chunk -> VECTOR_CHUNK_MISSING
      await col.delete({ ids: [targetChunkId] });
      const missingChunkVerify = await verifyFrozenCorpus(
        makeCtx("staff"),
        frozenCorpus.id,
        evalServices,
      );
      assert.ok(
        missingChunkVerify.issues.some(
          (i) => i.code === "VECTOR_CHUNK_MISSING",
        ),
      );
      await col.upsert({
        ids: [targetChunkId],
        embeddings: [backupRecords.embeddings[idx0]!],
        documents: [backupRecords.documents[idx0]!],
        metadatas: [backupRecords.metadatas[idx0]!],
      });

      // Chroma fault 6: Chroma unreachable -> VECTOR_INDEX_UNAVAILABLE
      const badVectors = getVectorIndex({
        CHROMA_URL: "http://127.0.0.1:59999",
        CHROMA_COLLECTION: collectionName,
      });
      await assert.rejects(
        freezeCorpus(
          makeCtx("staff"),
          {
            name: `t12-down-${runId.slice(0, 8)}`,
            documentVersionIds: [txtVersionId],
          },
          { ...evalServices, vectors: badVectors },
        ),
        (err: unknown) =>
          err instanceof EvaluationError &&
          err.code === "VECTOR_INDEX_UNAVAILABLE",
      );

      // Post-freeze missing Chroma collection: keeps historical record and does NOT recreate collection
      await chromaClient.deleteCollection({ name: collectionName });
      const missingColVerify = await verifyFrozenCorpus(
        makeCtx("staff"),
        frozenCorpus.id,
        evalServices,
      );
      assert.equal(missingColVerify.ok, false);
      assert.equal(missingColVerify.runnable, false);
      assert.ok(
        missingColVerify.issues.some((i) => i.code === "COLLECTION_MISSING"),
      );
      const collectionsAfter = await chromaClient.listCollections();
      assert.equal(
        collectionsAfter.some((c) => c.name === collectionName),
        false,
      );

      // 5. Independent Restore Proof: restore Chroma collection + copy source files + restore DB snapshot,
      // then verify in a brand-new Node.js subprocess and test 1-byte file corruption detection.
      const restoredCol = await chromaClient.createCollection({
        name: collectionName,
        configuration: { hnsw: { space: "cosine" } },
        embeddingFunction: null,
      });
      await restoredCol.upsert({
        ids: backupRecords.ids,
        embeddings: backupRecords.embeddings,
        documents: backupRecords.documents.map((d) => d ?? ""),
        metadatas: backupRecords.metadatas.map((m) => m ?? {}),
      });

      // Export PostgreSQL snapshot and restore into fresh DB rows preserving IDs
      const docRows = (
        await admin.query(
          `SELECT * FROM public.documents WHERE id = ANY($1::uuid[])`,
          [[txtManifestDoc.documentId, pdfManifestDoc.documentId]],
        )
      ).rows;
      const verRows = (
        await admin.query(
          `SELECT * FROM public.document_versions WHERE id = ANY($1::uuid[])`,
          [[txtVersionId, pdfVersionId]],
        )
      ).rows;
      const chunkRows = (
        await admin.query(
          `SELECT * FROM public.chunks WHERE document_version_id = ANY($1::uuid[])`,
          [[txtVersionId, pdfVersionId]],
        )
      ).rows;
      const cfgRows = (
        await admin.query(
          `SELECT * FROM public.config_versions WHERE id = ANY($1::uuid[])`,
          [[v1Config.id, v2Config.id]],
        )
      ).rows;
      const corpusRows = (
        await admin.query(
          `SELECT * FROM public.corpus_versions WHERE id = $1`,
          [frozenCorpus.id],
        )
      ).rows;
      const linkRows = (
        await admin.query(
          `SELECT * FROM public.corpus_version_chunks WHERE corpus_version_id = $1`,
          [frozenCorpus.id],
        )
      ).rows;

      // Preserve the on-disk filenames expected by the storage adapter.
      for (const vr of verRows) {
        const key = String(vr.storage_key);
        const bytes = await storage.read(key);
        await writeFile(join(restoreStorageRoot, `${key}.bin`), bytes);
      }

      const restoreDatabase = `doan2_t12_restore_${runId.replaceAll("-", "")}`;
      const restoreDatabaseSql = escapeIdentifier(restoreDatabase);
      const restoreAdminUrl = new URL(adminUrl);
      const restoreRuntimeUrl = new URL(runtimeUrl);
      restoreAdminUrl.pathname = restoreDatabase;
      restoreRuntimeUrl.pathname = restoreDatabase;
      await admin.query(
        `CREATE DATABASE ${restoreDatabaseSql} TEMPLATE template0`,
      );
      const restoreAdmin = new Pool({
        connectionString: restoreAdminUrl.href,
        connectionTimeoutMillis: 5000,
      });
      corpusTest.after(async () => {
        await restoreAdmin.end();
        await admin.query(`DROP DATABASE ${restoreDatabaseSql}`);
      });
      await provisionLab(
        restoreAdminUrl.href,
        restoreRuntimeUrl.href,
        restoreDatabase,
      );

      const restoreClient = await restoreAdmin.connect();
      try {
        await restoreClient.query("BEGIN");
        const target = await restoreClient.query(
          "SELECT current_database() AS name",
        );
        assert.equal(target.rows[0]?.name, restoreDatabase);
        await restoreClient.query(
          `INSERT INTO public.users (id, issuer, subject, display_name, role, created_at)
           VALUES ($1, $2, 't12-staff', 'Lab Staff', 'staff', $3)`,
          [staffId, issuer, now],
        );
        const restoreSessionAt = new Date();
        await restoreClient.query(
          `INSERT INTO public.auth_sessions
           (token_hash, status, user_id, created_at, last_seen_at, expires_at)
           VALUES ($1, 'authenticated', $2, $3, $3, $4)`,
          [
            staffBinding,
            staffId,
            restoreSessionAt,
            new Date(restoreSessionAt.getTime() + 3600_000),
          ],
        );

        for (const d of docRows) {
          await restoreClient.query(
            `INSERT INTO public.documents (id, title, created_by, created_at)
             VALUES ($1, $2, $3, $4)`,
            [d.id, d.title, d.created_by, d.created_at],
          );
        }
        for (const v of verRows) {
          await restoreClient.query(
            `INSERT INTO public.document_versions
             (id, document_id, version, status, access_level, effective_from, effective_to,
              source_url, original_filename, media_type, byte_length, sha256, storage_key,
              created_by, created_at, revision, page_count, index_model, index_dimensions,
              index_chunk_count, index_manifest_sha256, indexed_at, published_by, published_at,
              revoked_by, revoked_at, failure_code, extraction_pipeline_version)
             VALUES
             ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
            [
              v.id,
              v.document_id,
              v.version,
              v.status,
              v.access_level,
              v.effective_from,
              v.effective_to,
              v.source_url,
              v.original_filename,
              v.media_type,
              v.byte_length,
              v.sha256,
              v.storage_key,
              v.created_by,
              v.created_at,
              v.revision,
              v.page_count,
              v.index_model,
              v.index_dimensions,
              v.index_chunk_count,
              v.index_manifest_sha256,
              v.indexed_at,
              v.published_by,
              v.published_at,
              v.revoked_by,
              v.revoked_at,
              v.failure_code,
              v.extraction_pipeline_version,
            ],
          );
        }
        for (const c of chunkRows) {
          await restoreClient.query(
            `INSERT INTO public.chunks (id, document_version_id, chunk_index, text, page, sha256)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              c.id,
              c.document_version_id,
              c.chunk_index,
              c.text,
              c.page,
              c.sha256,
            ],
          );
        }
        for (const cfg of cfgRows) {
          await restoreClient.query(
            `INSERT INTO public.config_versions
             (id, name, version, settings, environment, created_by, created_at, sha256, frozen_at)
             VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, NULL, NULL)`,
            [
              cfg.id,
              cfg.name,
              cfg.version,
              JSON.stringify(cfg.settings),
              JSON.stringify(cfg.environment),
              cfg.created_by,
              cfg.created_at,
            ],
          );
          await restoreClient.query(
            `UPDATE public.config_versions SET sha256 = $2, frozen_at = $3 WHERE id = $1`,
            [cfg.id, cfg.sha256, cfg.frozen_at],
          );
        }
        for (const cr of corpusRows) {
          await restoreClient.query(
            `INSERT INTO public.corpus_versions
             (id, name, version, manifest, manifest_sha256, index_version,
              document_count, chunk_count, created_by, created_at, frozen_at)
             VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, NULL)`,
            [
              cr.id,
              cr.name,
              cr.version,
              JSON.stringify(cr.manifest),
              cr.manifest_sha256,
              cr.index_version,
              cr.document_count,
              cr.chunk_count,
              cr.created_by,
              cr.created_at,
            ],
          );
        }
        for (const lr of linkRows) {
          await restoreClient.query(
            `INSERT INTO public.corpus_version_chunks
             (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
             VALUES ($1, $2, $3, $4, $5)`,
            [
              lr.corpus_version_id,
              lr.document_version_id,
              lr.chunk_id,
              lr.chunk_index,
              lr.chunk_sha256,
            ],
          );
        }
        for (const cr of corpusRows) {
          await restoreClient.query(
            `UPDATE public.corpus_versions SET frozen_at = $2 WHERE id = $1`,
            [cr.id, cr.frozen_at],
          );
        }
        await restoreClient.query("COMMIT");
      } catch (err) {
        await restoreClient.query("ROLLBACK").catch(() => {});
        throw err;
      } finally {
        restoreClient.release();
      }

      // Run fresh Node.js subprocess to verify restored corpus & source files
      const verifyProc = await runSubprocess(
        [
          "--conditions=react-server",
          "scripts/freeze-corpus.ts",
          "--verify",
          frozenCorpus.id,
          "--target",
          "test",
        ],
        staffToken,
        {
          TEST_DATABASE_URL: restoreRuntimeUrl.href,
          CHROMA_URL: chromaOrigin,
          CHROMA_COLLECTION: collectionName,
          DOCUMENT_STORAGE_ROOT: restoreStorageRoot,
        },
      );
      assert.equal(verifyProc.code, 0, verifyProc.stderr || verifyProc.stdout);
      const restoredVerify = JSON.parse(
        verifyProc.stdout,
      ) as CorpusVerificationResult;
      assert.equal(restoredVerify.ok, true);
      assert.equal(restoredVerify.runnable, true);
      assert.equal(restoredVerify.manifestSha256, frozenCorpus.manifestSha256);
      assert.equal(restoredVerify.indexVersion, frozenCorpus.indexVersion);
      assert.equal(restoredVerify.documentCount, frozenCorpus.documentCount);
      assert.equal(restoredVerify.chunkCount, frozenCorpus.chunkCount);

      // Recompute config SHA-256 in a fresh Node.js process after restore
      const cfgVerifyProc = await runSubprocess(
        [
          "--conditions=react-server",
          "-e",
          `
            import { Pool } from "pg";
            import { computeConfigSnapshotSha256 } from "./src/modules/evaluation/public.ts";
            const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
            const res = await pool.query("SELECT id, settings, environment, sha256 FROM public.config_versions WHERE id = ANY($1::uuid[])", [JSON.parse(process.argv[1])]);
            for (const row of res.rows) {
              const actual = computeConfigSnapshotSha256(row.settings, row.environment);
              if (actual !== row.sha256) throw new Error("Config SHA mismatch for " + row.id);
            }
            console.log(JSON.stringify({ verified: res.rows.length }));
            await pool.end();
          `,
          JSON.stringify([v1Config.id, v2Config.id]),
        ],
        "",
        { TEST_DATABASE_URL: restoreRuntimeUrl.href },
      );
      assert.equal(cfgVerifyProc.code, 0, cfgVerifyProc.stderr);
      assert.equal(
        (JSON.parse(cfgVerifyProc.stdout) as { verified: number }).verified,
        2,
      );

      // Flip 1 byte in copied source file -> verification must detect SOURCE_FILE_HASH_MISMATCH
      const firstStorageKey = String(verRows[0]!.storage_key);
      const filePath = join(restoreStorageRoot, `${firstStorageKey}.bin`);
      const corrupted = new Uint8Array(await readFile(filePath));
      corrupted[0] = (corrupted[0] ?? 0) ^ 0x01;
      await writeFile(filePath, corrupted);

      const corruptedProc = await runSubprocess(
        [
          "--conditions=react-server",
          "scripts/freeze-corpus.ts",
          "--verify",
          frozenCorpus.id,
          "--target",
          "test",
        ],
        staffToken,
        {
          TEST_DATABASE_URL: restoreRuntimeUrl.href,
          CHROMA_URL: chromaOrigin,
          CHROMA_COLLECTION: collectionName,
          DOCUMENT_STORAGE_ROOT: restoreStorageRoot,
        },
      );
      assert.notEqual(corruptedProc.code, 0);
      const corruptedOut = JSON.parse(
        corruptedProc.stdout,
      ) as CorpusVerificationResult;
      assert.equal(corruptedOut.ok, false);
      assert.ok(
        corruptedOut.issues.some((i) => i.code === "SOURCE_FILE_HASH_MISMATCH"),
      );
      corpusTest.diagnostic(
        JSON.stringify({
          configVersionId: v1Config.id,
          configSha256: v1Config.sha256,
          nextConfigVersionId: v2Config.id,
          nextConfigSha256: v2Config.sha256,
          corpusVersionId: restoredVerify.corpusVersionId,
          manifestSha256: restoredVerify.manifestSha256,
          indexVersion: restoredVerify.indexVersion,
          documentCount: restoredVerify.documentCount,
          chunkCount: restoredVerify.chunkCount,
          sourceCorruptionDetected: true,
        }),
      );

      // Post-freeze document revocation still succeeds and verifyFrozenCorpus preserves historical row & reports DOCUMENT_REVOKED
      const txtRevBefore = Number(
        verRows.find((r) => r.id === txtVersionId)!.revision,
      );
      const revokedDto = await revokeDocumentVersion(
        makeCtx("staff"),
        txtVersionId,
        txtRevBefore,
        knowledgeServices,
      );
      assert.equal(revokedDto.status, "revoked");

      const afterRevokeVerify = await verifyFrozenCorpus(
        makeCtx("staff"),
        frozenCorpus.id,
        evalServices,
      );
      assert.equal(afterRevokeVerify.ok, false);
      assert.equal(afterRevokeVerify.runnable, false);
      assert.ok(
        afterRevokeVerify.issues.some((i) => i.code === "DOCUMENT_REVOKED"),
      );

      // Confirm corpus_versions historical row still matches original hashes
      assert.equal(
        computeCorpusManifestSha256(frozenCorpus.manifest),
        frozenCorpus.manifestSha256,
      );
      assert.equal(
        computeCorpusIndexVersion({
          collection: frozenCorpus.manifest.vectorIndex.collection,
          space: frozenCorpus.manifest.vectorIndex.space,
          modelId: frozenCorpus.manifest.embedding.modelId,
          dimensions: frozenCorpus.manifest.embedding.dimensions,
          documents: frozenCorpus.manifest.documents,
        }),
        frozenCorpus.indexVersion,
      );
    },
  );
});
