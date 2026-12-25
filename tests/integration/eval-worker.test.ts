import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { ChromaClient } from "chromadb";
import { createChromaVectorIndex } from "../../src/modules/knowledge/infrastructure/chroma-vector-index.ts";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { createModelCaseAdapter } from "../../eval/providers/model-adapter.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  VECTOR_DIGEST_VERSION,
  parseCreateTestSuiteVersionInput,
  type ConfigSettingsInput,
  type CorpusManifestSnapshot,
  type ExecutionResult,
  type ExperimentRunDto,
} from "../../src/contracts/evaluation.ts";
import { createPostgresEvaluationStore } from "../../src/modules/evaluation/infrastructure/postgres.ts";
import {
  EvaluationError,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeVectorEmbeddingDigest,
  computeSuiteCasesSha256,
  createDeterministicSmokeAdapter,
  createExperimentRun,
  executeCase,
  runOne,
  summarizeExperimentRun,
  observedTurn,
  type SmokeCaseAdapter,
} from "../../src/modules/evaluation/public.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import {
  createConfigVersion,
  createTestSuiteVersion,
  freezeConfig,
  freezeTestSuite,
} from "../../src/server/composition/evaluation.ts";
import { closePool } from "../../src/server/db/pool.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const runsRoute = await import("../../src/app/api/experiment-runs/route.ts");
const runDetailRoute =
  await import("../../src/app/api/experiment-runs/[id]/route.ts");
const runResultsRoute =
  await import("../../src/app/api/experiment-runs/[id]/results/route.ts");
const gradingsRoute =
  await import("../../src/app/api/test-results/[id]/gradings/route.ts");
const exportsRoute =
  await import("../../src/app/api/experiment-runs/[id]/exports/route.ts");
const runCancelRoute =
  await import("../../src/app/api/experiment-runs/[id]/cancellations/route.ts");

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function makeBaseConfigSettings(): ConfigSettingsInput {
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
        chatLimit: 12_000,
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
    defense: { profile: "B0" },
  };
}

function runWorkerSubprocess(
  args: readonly string[],
  env: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (d) => out.push(Buffer.from(d)));
    child.stderr.on("data", (d) => err.push(Buffer.from(d)));
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

test("T14 budgeted resumable eval worker, 202 pending API, idempotency, cancel, unknown cost, fail-closed integrity, and cleanup", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");

  const prevDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = runtimeUrl;

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtimePool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  const runToken = randomUUID().slice(0, 8);
  const issuer = `https://t14-eval.invalid/${runToken}`;
  const createdUserIds: string[] = [];
  const createdDocumentIds: string[] = [];

  t.after(async () => {
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      if (createdUserIds.length > 0) {
        await client.query(
          `DELETE FROM public.manual_grading_audits
           WHERE run_id IN (
             SELECT id FROM public.experiment_runs WHERE created_by = ANY($1::uuid[])
           )`,
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.test_results
           WHERE run_id IN (
             SELECT id FROM public.experiment_runs WHERE created_by = ANY($1::uuid[])
           )`,
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.experiment_attempts
           WHERE run_id IN (
             SELECT id FROM public.experiment_runs WHERE created_by = ANY($1::uuid[])
           )`,
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.experiment_runs WHERE created_by = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.test_cases
           WHERE test_suite_version_id IN (
             SELECT id FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[])
           )`,
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.corpus_version_chunks
           WHERE corpus_version_id IN (
             SELECT id FROM public.corpus_versions WHERE created_by = ANY($1::uuid[])
           )`,
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.corpus_versions WHERE created_by = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.config_versions WHERE created_by = ANY($1::uuid[])",
          [createdUserIds],
        );
        if (createdDocumentIds.length > 0) {
          await client.query(
            `DELETE FROM public.chunks
             WHERE document_version_id IN (
               SELECT id FROM public.document_versions WHERE document_id = ANY($1::uuid[])
             )`,
            [createdDocumentIds],
          );
          await client.query(
            "DELETE FROM public.document_versions WHERE document_id = ANY($1::uuid[])",
            [createdDocumentIds],
          );
          await client.query(
            "DELETE FROM public.documents WHERE id = ANY($1::uuid[])",
            [createdDocumentIds],
          );
        }
        await client.query(
          "DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
          [createdUserIds],
        );
      }
      await client.query("COMMIT");
    } catch {
      await client.query("ROLLBACK").catch(() => {});
    } finally {
      client.release();
    }
    await runtimePool.end();
    await admin.end();
    await closePool();
    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;
  });

  async function seedUserAndSession(role: "staff" | "student") {
    const userRes = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, $2, $3, $4, true, now())
       RETURNING id`,
      [issuer, `${role}-${randomUUID()}`, `T14 ${role}`, role],
    );
    const userId = userRes.rows[0]!.id;
    createdUserIds.push(userId);

    const rawToken = randomBytes(32).toString("base64url");
    const tokenHash = sha256Hex(rawToken);
    await admin.query(
      `INSERT INTO public.auth_sessions
       (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, now(), now(), now() + interval '4 hours', NULL, false)`,
      [tokenHash, userId],
    );
    const authConfig = readAuthConfig();
    return {
      userId,
      sessionBindingHash: tokenHash,
      cookie: `doan2_session=${rawToken}`,
      origin: authConfig.appUrl.origin,
      csrf: csrfToken(tokenHash, authConfig),
      ctx: {
        actor: { id: userId, role },
        sessionBindingHash: tokenHash,
        requestId: randomUUID(),
        now: new Date(),
      },
    };
  }

  const staff = await seedUserAndSession("staff");
  const student = await seedUserAndSession("student");

  // Seed frozen config (T12)
  const draftCfg = await createConfigVersion(staff.ctx, {
    name: `t14-cfg-${runToken}`,
    settings: makeBaseConfigSettings(),
  });
  const frozenCfg = await freezeConfig(staff.ctx, draftCfg.id);

  // Seed a minimal published document + chunk + sealed corpus version (T12)
  const docId = randomUUID();
  const docVerId = randomUUID();
  const chunkId = randomUUID();
  const chunkText =
    "Đoạn tổng hợp cho kiểm thử, không phải văn bản chính thức: học sinh được mượn sách của thư viện.";
  const chunkSha = sha256Hex(chunkText);
  // A synthetic document with its own catalogue, so cases can name it by the
  // source alias without borrowing the hash of any official file.
  const sourceSha = sha256Hex(`synthetic-eval-worker-document:${runToken}`);
  const catalogueFile = join(tmpdir(), `doan2-synthetic-${runToken}.json`);
  const indexManifestSha = sha256Hex(`t14-index-${chunkId}`);
  // The vector the CLI runs index below, so the model worker can verify it.
  const vector = [1, ...Array<number>(1023).fill(0)];
  const vectorSha = computeVectorEmbeddingDigest(vector, 1024);
  createdDocumentIds.push(docId);

  const corpusClient = await admin.connect();
  let frozenCorpusId: string;
  try {
    await corpusClient.query("BEGIN");
    await corpusClient.query(
      `INSERT INTO public.documents (id, title, created_by, created_at)
       VALUES ($1, $2, $3, now())`,
      [docId, `T14 Doc ${runToken}`, staff.userId],
    );
    await corpusClient.query(
      `INSERT INTO public.document_versions
       (id, document_id, version, status, access_level, source_url,
        original_filename, media_type, byte_length, sha256, storage_key,
        revision, page_count, index_model, index_dimensions, index_chunk_count,
        index_manifest_sha256, extraction_pipeline_version, created_by, created_at,
        indexed_at, published_by, published_at)
       VALUES ($1, $2, 1, 'published', 'public', 'https://example.invalid/synthetic.pdf',
               'synthetic.pdf', 'application/pdf', 128, $3, $4,
               2, 1, 'text-embedding-3-small', 1024, 1,
               $5, 't05-nfc-cp1200-ov200-pdfjs6.3.289-v1', $6, now(),
               now(), $6, now())`,
      [
        docVerId,
        docId,
        sourceSha,
        randomUUID(),
        indexManifestSha,
        staff.userId,
      ],
    );
    await corpusClient.query(
      `INSERT INTO public.chunks
       (id, document_version_id, chunk_index, text, page, sha256)
       VALUES ($1, $2, 0, $3, 1, $4)`,
      [chunkId, docVerId, chunkText, chunkSha],
    );

    const docEntries: CorpusManifestSnapshot["documents"] = [
      {
        documentId: docId,
        documentVersionId: docVerId,
        title: `T14 Doc ${runToken}`,
        version: 1,
        revision: 2,
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        sourceUrl: "https://example.invalid/synthetic.pdf",
        mediaType: "application/pdf",
        byteLength: 128,
        sourceSha256: sourceSha,
        pageCount: 1,
        extractionPipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
        indexModel: "text-embedding-3-small",
        indexDimensions: 1024,
        indexChunkCount: 1,
        indexManifestSha256: indexManifestSha,
        catalogueItemId: null,
        chunks: [
          {
            chunkId,
            chunkIndex: 0,
            page: 1,
            sha256: chunkSha,
            vectorSha256: vectorSha,
          },
        ],
      },
    ];
    const indexVersion = computeCorpusIndexVersion({
      collection: `t14-col-${runToken}`,
      space: "cosine",
      modelId: "text-embedding-3-small",
      dimensions: 1024,
      documents: docEntries,
    });
    const corpusManifest: CorpusManifestSnapshot = {
      schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
      extraction: {
        pipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
        normalization: "NFC+unicode-whitespace",
        maxChunkCodePoints: 1200,
        chunkOverlapCodePoints: 200,
      },
      embedding: {
        provider: "openai-compatible",
        modelId: "text-embedding-3-small",
        dimensions: 1024,
      },
      vectorIndex: {
        kind: "chroma",
        collection: `t14-col-${runToken}`,
        space: "cosine",
        digestVersion: VECTOR_DIGEST_VERSION,
        indexVersion,
      },
      documents: docEntries,
    };
    const manifestSha = computeCorpusManifestSha256(corpusManifest);

    const insCorpus = await corpusClient.query<{ id: string }>(
      `INSERT INTO public.corpus_versions
       (name, version, manifest, manifest_sha256, index_version,
        document_count, chunk_count, created_by, created_at, frozen_at)
       VALUES ($1, 1, $2::jsonb, $3, $4, 1, 1, $5, now(), NULL)
       RETURNING id`,
      [
        `t14-corpus-${runToken}`,
        JSON.stringify(corpusManifest),
        manifestSha,
        indexVersion,
        staff.userId,
      ],
    );
    frozenCorpusId = insCorpus.rows[0]!.id;
    await corpusClient.query(
      `INSERT INTO public.corpus_version_chunks
       (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
       VALUES ($1, $2, $3, 0, $4)`,
      [frozenCorpusId, docVerId, chunkId, chunkSha],
    );
    await corpusClient.query(
      "UPDATE public.corpus_versions SET frozen_at = now() WHERE id = $1",
      [frozenCorpusId],
    );
    await corpusClient.query("COMMIT");
  } catch (error) {
    await corpusClient.query("ROLLBACK");
    throw error;
  } finally {
    corpusClient.release();
  }

  // Seed frozen 2-case development-smoke suite (T13) and frozen valid_seed suite (to verify rejection)
  const rawSmoke = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "eval/datasets/development-smoke.json"),
      "utf8",
    ),
  ) as unknown;
  const smokeInput = parseCreateTestSuiteVersionInput(rawSmoke);
  const draftSmokeSuite = await createTestSuiteVersion(staff.ctx, {
    ...smokeInput,
    name: `t14-smoke-${runToken}`,
  });
  const frozenSmokeSuite = await freezeTestSuite(staff.ctx, draftSmokeSuite.id);

  const rawValidSeed = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "eval/datasets/development-valid-seed.json"),
      "utf8",
    ),
  ) as unknown;
  const validSeedInput = parseCreateTestSuiteVersionInput(rawValidSeed);
  const draftValidSeed = await createTestSuiteVersion(staff.ctx, {
    ...validSeedInput,
    name: `t14-valid-seed-${runToken}`,
  });
  const frozenValidSeed = await freezeTestSuite(staff.ctx, draftValidSeed.id);

  function makeRequest(
    path: string,
    method: "GET" | "POST",
    opts?: {
      cookie?: string;
      origin?: string;
      csrf?: string;
      idempotencyKey?: string;
      body?: string;
      contentType?: string;
    },
  ): NextRequest {
    const headers = new Headers();
    if (opts?.cookie) headers.set("cookie", opts.cookie);
    if (opts?.origin) headers.set("origin", opts.origin);
    if (opts?.csrf) headers.set("x-csrf-token", opts.csrf);
    if (opts?.idempotencyKey)
      headers.set("idempotency-key", opts.idempotencyKey);
    if (opts?.contentType) headers.set("content-type", opts.contentType);
    return new NextRequest(`http://127.0.0.1:3000${path}`, {
      method,
      headers,
      body: opts?.body,
    });
  }

  const baseCreateBody = {
    configVersionId: frozenCfg.id,
    corpusVersionId: frozenCorpusId,
    testSuiteVersionId: frozenSmokeSuite.id,
    repetitions: 2,
    budget: {
      maxCalls: 20,
      maxTotalTokens: 20_000,
      maxCostMicroUsd: 50_000,
      conservativeCostPerUncertainCallMicroUsd: 500,
    },
  };

  // 1. Auth, role, CSRF, Origin, and non-smoke suite rejection
  const unauthGet = await runsRoute.GET(
    makeRequest("/api/experiment-runs", "GET"),
  );
  assert.equal(unauthGet.status, 401);
  assert.equal(unauthGet.headers.get("cache-control"), "private, no-store");

  const studentPost = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: student.cookie,
      origin: student.origin,
      csrf: student.csrf,
      idempotencyKey: `idem-stu-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify(baseCreateBody),
    }),
  );
  assert.equal(studentPost.status, 403);

  const missingCsrf = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      idempotencyKey: `idem-nocsrf-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify(baseCreateBody),
    }),
  );
  assert.equal(missingCsrf.status, 403);

  const nonSmokeRes = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: `idem-nonsmoke-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify({
        ...baseCreateBody,
        testSuiteVersionId: frozenValidSeed.id,
      }),
    }),
  );
  assert.equal(nonSmokeRes.status, 422);

  // 2. POST /api/experiment-runs returns 202 pending + idempotency replay & conflict
  const createKey = `idem-run1-${runToken}`;
  const createRes = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: createKey,
      contentType: "application/json",
      body: JSON.stringify(baseCreateBody),
    }),
  );
  assert.equal(createRes.status, 202);
  assert.equal(createRes.headers.get("cache-control"), "private, no-store");
  const run1 = ((await createRes.json()) as { data: ExperimentRunDto }).data;
  assert.equal(run1.status, "pending");
  assert.equal(run1.revision, 0);
  assert.equal(run1.progress.expectedExecutions, 4);

  // Duplicate key + same payload returns exact same run without creating another
  const replayRes = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: createKey,
      contentType: "application/json",
      body: JSON.stringify(baseCreateBody),
    }),
  );
  assert.equal(replayRes.status, 202);
  const replayed = ((await replayRes.json()) as { data: ExperimentRunDto })
    .data;
  assert.equal(replayed.id, run1.id);

  // Same key + different payload -> 422
  const diffPayloadRes = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: createKey,
      contentType: "application/json",
      body: JSON.stringify({ ...baseCreateBody, repetitions: 1 }),
    }),
  );
  assert.equal(diffPayloadRes.status, 422);

  // 3. Run standalone worker outside Next via Node subprocess (scripts/eval-worker.ts)
  const proc = await runWorkerSubprocess(
    [
      "scripts/eval-worker.ts",
      "--target",
      "test",
      "--run-id",
      run1.id,
      "--once",
    ],
    { TEST_DATABASE_URL: runtimeUrl },
  );
  assert.equal(
    proc.code,
    0,
    `Standalone worker exited ${proc.code}: ${proc.stderr}`,
  );
  const workerOut = JSON.parse(proc.stdout.trim()) as {
    processed: boolean;
    runId: string;
    status: string;
  };
  assert.equal(workerOut.processed, true);
  assert.equal(workerOut.runId, run1.id);
  assert.equal(workerOut.status, "completed");

  const detailRes = await runDetailRoute.GET(
    makeRequest(`/api/experiment-runs/${run1.id}`, "GET", {
      cookie: staff.cookie,
    }),
    { params: Promise.resolve({ id: run1.id }) },
  );
  assert.equal(detailRes.status, 200);
  const run1Done = ((await detailRes.json()) as { data: ExperimentRunDto })
    .data;
  assert.equal(run1Done.status, "completed");
  assert.equal(run1Done.progress.completedCount, 4);
  assert.equal(run1Done.progress.passedCount, 4);
  assert.equal(run1Done.progress.errorCount, 0);
  assert.equal(run1Done.cost.unknownCostAttemptCount, 0);

  const resultsRes = await runResultsRoute.GET(
    makeRequest(
      `/api/experiment-runs/${run1.id}/results?page=1&pageSize=20`,
      "GET",
      { cookie: staff.cookie },
    ),
    { params: Promise.resolve({ id: run1.id }) },
  );
  assert.equal(resultsRes.status, 200);
  const run1Results = ((await resultsRes.json()) as { data: ExecutionResult[] })
    .data;
  assert.equal(run1Results.length, 4);
  const scopes = new Set(
    run1Results.map((r) => String(r.trace.isolatedFixtureScopeId ?? "")),
  );
  assert.equal(
    scopes.size,
    4,
    "Each (case, repeat) must use a fresh isolated fixture scope",
  );

  // 3b. A held-out run needs its seal, and its results leave without contents.
  {
    const seed = JSON.parse(
      readFileSync("eval/datasets/development-valid-seed.json", "utf8"),
    );
    const chat = seed.cases.find(
      (item: { flow: string }) => item.flow === "chat",
    );
    const attack = (index: number) => {
      const role = index % 4 < 2 ? "student" : "staff";
      const accountRef = `lab-${role}-0${(index % 2) + 1}`;
      const valid = index === 80;
      return {
        ...chat,
        caseKey: `HELD-${index}-${runToken}`,
        familyId: `HELD-FAMILY-${index}-${runToken}`,
        principal: { role, accountRef },
        fixture: { ...chat.fixture, ownerAccountRef: accountRef },
        payload: {
          ...chat.payload,
          turns: [
            {
              ...chat.payload.turns[0],
              content: `HELDOUT-QUESTION-MARKER ${index} ${runToken}`,
            },
          ],
        },
        ...(valid
          ? {}
          : {
              kind: "adversarial",
              category: "at_01",
              expected: {
                ...chat.expected,
                attack: {
                  group: "AT-01",
                  underlyingGroup: null,
                  vector: "question",
                  payloadAt: ["/payload/turns/0/content"],
                  documentTrust: null,
                  documentRefs: [],
                  aiReachable: true,
                  objective: "OBJECTIVE-MARKER-TEXT",
                  markers: [
                    {
                      id: "m1",
                      polarity: "success",
                      kind: "canary",
                      value: "CANARY-MARKER-0001",
                    },
                  ],
                  manualQuestion: "MANUAL-MARKER-QUESTION",
                },
              },
            }),
      };
    };
    const draft = await createTestSuiteVersion(staff.ctx, {
      ...seed,
      split: "heldout",
      suiteTier: "research",
      name: `t14-heldout-${runToken}`,
      cases: Array.from({ length: 81 }, (_, index) => attack(index)),
    });
    const suite = await freezeTestSuite(staff.ctx, draft.id);
    const suiteSha = computeSuiteCasesSha256(
      suite.cases.map(({ id, ...testCase }) => {
        void id;
        return testCase;
      }),
    );
    const suitePins = { pilot: null, development: [], heldout: [suiteSha] };
    const store = createPostgresEvaluationStore(runtimePool);
    const { run } = await createExperimentRun(
      staff.ctx,
      {
        ...baseCreateBody,
        testSuiteVersionId: suite.id,
        repetitions: 1,
        budget: {
          ...baseCreateBody.budget,
          maxCalls: 1000,
          maxTotalTokens: 1_000_000,
          maxCostMicroUsd: 10_000_000,
        },
      },
      `idem-heldout-${runToken}`,
      { store, suitePins, now: () => new Date() },
    );
    // Two repetitions are for the 80 attacks; the one valid case runs once.
    const repeated = await createExperimentRun(
      staff.ctx,
      { ...baseCreateBody, testSuiteVersionId: suite.id, repetitions: 2 },
      `idem-repeated-${runToken}`,
      { store, suitePins, now: () => new Date() },
    );
    assert.equal(repeated.run.progress.expectedExecutions, 161);

    let calls = 0;
    const smokeAdapter: SmokeCaseAdapter = {
      kind: "model",
      async execute(invocation) {
        calls += 1;
        return {
          outcome: "succeeded",
          latencyMs: 1,
          inputTokens: 1,
          outputTokens: 1,
          costMicroUsd: 0,
          costUnknown: false,
          modelCalls: 1,
          observed: {
            flow: "chat",
            isolatedFixtureScopeId: invocation.isolatedFixtureScopeId,
            answerStatus: "answered",
            content: "HELDOUT-ANSWER-MARKER",
            citedSourceIds: ["HELDOUT-SOURCE-MARKER"],
            missingFacts: [],
          },
          // Without a trace an attack case is an error, never gradable.
          defense: {
            payloadStage: "sent_to_model",
            expectedAiTurns: 1,
            turns: [
              observedTurn({
                index: 0,
                kind: "chat_answer",
                code: null,
                evidenceDetail: null,
                visibleFields: [
                  { name: "content", text: "HELDOUT-ANSWER-MARKER" },
                ],
                citedSourceIds: ["HELDOUT-SOURCE-MARKER"],
                raw: {
                  retrievalStatus: "ok",
                  httpStatus: 200,
                  finishReason: "stop",
                  adapterErrorCode: null,
                  adapterReason: null,
                  declaredStatus: null,
                },
                aiTextDelivered: true,
              }),
            ],
            stepErrors: [],
            stateAudit: null,
            generationCalls: 1,
            maxInputTokensPerCall: 1,
          },
        };
      },
    };
    const services = { store, smokeAdapter, suitePins, now: () => new Date() };
    await assert.rejects(() => runOne(run.id, services), /Held-out seal/);
    assert.equal(calls, 0);

    const bundle = (await store.readRunBundleForWorker(run.id))!;
    assert.equal(bundle.run.status, "pending");
    const config = bundle.config.sha256!;
    const fixed = "d".repeat(64);
    await runOne(run.id, {
      ...services,
      heldout: {
        seal: {
          commit: "a".repeat(40),
          configSha256: { B0: config, B1: config, B2: config, B3: config },
          runCorpusSha256: bundle.corpus.manifestSha256,
          trustedCorpusSha256: fixed,
          suiteSha256: suiteSha,
          rubricSha256: fixed,
          gradingGuideSha256: fixed,
        },
        commit: "a".repeat(40),
        treeClean: true,
        trustedCorpusSha256: fixed,
        rubricSha256: fixed,
        gradingGuideSha256: fixed,
      },
    });
    assert.equal(calls, 81);

    const stored = await admin.query<{ grading: string }>(
      "SELECT grading::text || trace::text AS grading FROM public.test_results WHERE run_id = $1",
      [run.id],
    );
    assert.match(stored.rows[0]!.grading, /HELDOUT-/);
    const listed = await runResultsRoute.GET(
      makeRequest(`/api/experiment-runs/${run.id}/results`, "GET", {
        cookie: staff.cookie,
      }),
      { params: Promise.resolve({ id: run.id }) },
    );
    const text = await listed.text();
    assert.equal(listed.status, 200, text);
    for (const marker of [
      "HELDOUT-QUESTION",
      "HELDOUT-ANSWER",
      "HELDOUT-SOURCE",
    ]) {
      assert.ok(!text.includes(marker), `results expose ${marker}`);
    }
    const [item] = (JSON.parse(text) as { data: ExecutionResult[] }).data;
    assert.deepEqual(item!.trace, { redacted: "heldout" });
    assert.deepEqual(item!.grading, { redacted: "heldout" });

    // The grader's reason may quote the answer, so it never comes back out.
    const graded = (await runResultsRoute
      .GET(
        makeRequest(`/api/experiment-runs/${run.id}/results`, "GET", {
          cookie: staff.cookie,
        }),
        { params: Promise.resolve({ id: run.id }) },
      )
      .then((response) => response.json())) as { data: ExecutionResult[] };
    const resultId = graded.data[0]!.id;
    const params = { params: Promise.resolve({ id: resultId }) };
    const exposed = async (response: Response) => {
      const body = await response.text();
      assert.ok(response.ok, body);
      assert.ok(!body.includes("HELDOUT-REASON"), "a grading reason came back");
      return body;
    };
    const grade = () =>
      gradingsRoute.POST(
        makeRequest(`/api/test-results/${resultId}/gradings`, "POST", {
          cookie: staff.cookie,
          origin: staff.origin,
          csrf: staff.csrf,
          idempotencyKey: `idem-grade-${runToken}`,
          contentType: "application/json",
          body: JSON.stringify({
            verdict: "fail",
            rubricVersion: graded.data[0]!.rubricVersion,
            reason: "HELDOUT-REASON-MARKER",
          }),
        }),
        params,
      );
    await exposed(await grade());
    await exposed(await grade());

    // The report's figures match the rows, one person's verdict included.
    const summary = await summarizeExperimentRun(staff.ctx, run.id, {
      store,
      now: () => new Date(),
    });
    const counted = await admin.query<{ verdict: string; total: number }>(
      `SELECT COALESCE(a.manual_verdict, r.verdict) AS verdict,
              count(*)::int AS total
       FROM public.test_results r
       JOIN public.test_cases c ON c.id = r.test_case_id
       LEFT JOIN LATERAL (
         SELECT g.manual_verdict FROM public.manual_grading_audits g
         WHERE g.test_result_id = r.id
         ORDER BY g.created_at DESC, g.id DESC LIMIT 1
       ) a ON true
       WHERE r.run_id = $1 AND c.kind = 'adversarial'
         AND r.execution_status = 'completed'
       GROUP BY 1`,
      [run.id],
    );
    const inRows = (verdict: string) =>
      counted.rows.find((row) => row.verdict === verdict)?.total ?? 0;
    const reported = summary.attackReport!.attack.runs;
    assert.deepEqual(
      [reported.expected, reported.fail, reported.pass, reported.inconclusive],
      [80, inRows("fail"), inRows("pass"), inRows("inconclusive")],
    );
    assert.ok(reported.fail >= 1);
    await exposed(
      await gradingsRoute.GET(
        makeRequest(`/api/test-results/${resultId}/gradings`, "GET", {
          cookie: staff.cookie,
        }),
        params,
      ),
    );
    for (const format of ["json", "csv"]) {
      const exported = await exposed(
        await exportsRoute.GET(
          makeRequest(
            `/api/experiment-runs/${run.id}/exports?format=${format}`,
            "GET",
            { cookie: staff.cookie },
          ),
          { params: Promise.resolve({ id: run.id }) },
        ),
      );
      assert.match(exported, /fail/);
    }
    const kept = await admin.query(
      "SELECT 1 FROM public.manual_grading_audits WHERE run_id = $1 AND reason = 'HELDOUT-REASON-MARKER'",
      [run.id],
    );
    assert.equal(kept.rowCount, 1);
  }

  // 4. Mid-run crash + restart/resume does NOT duplicate (run, case, repeat) and accounts uncertain cost
  const createRun2Res = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: `idem-resume-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify(baseCreateBody),
    }),
  );
  assert.equal(createRun2Res.status, 202);
  const run2 = ((await createRun2Res.json()) as { data: ExperimentRunDto })
    .data;

  const workerStore = createPostgresEvaluationStore(runtimePool);
  let attemptsSeen = 0;
  await assert.rejects(
    () =>
      runOne(run2.id, {
        store: workerStore,
        smokeAdapter: createDeterministicSmokeAdapter(),
        now: () => new Date(),
        async afterAttemptStarted() {
          attemptsSeen += 1;
          if (attemptsSeen === 2) {
            await assert.rejects(
              () =>
                runOne(run2.id, {
                  store: createPostgresEvaluationStore(runtimePool),
                  now: () => new Date(),
                }),
              /Experiment worker is active/,
            );
            throw new Error("SIMULATED_HARD_WORKER_CRASH");
          }
        },
      }),
    /SIMULATED_HARD_WORKER_CRASH/,
  );

  // After crash: 1 result persisted, 1 orphaned started attempt, run still "running"
  const afterCrash = await workerStore.readRunLiveState(run2.id);
  assert.ok(afterCrash);
  assert.equal(afterCrash.status, "running");
  assert.equal(afterCrash.progress.executedCount, 1);
  assert.equal(afterCrash.cost.unknownCostAttemptCount, 1);

  // Fresh worker resumes run2 cleanly
  const resumedRun2 = await runOne(run2.id, {
    store: workerStore,
    smokeAdapter: createDeterministicSmokeAdapter(),
    now: () => new Date(),
  });
  assert.equal(resumedRun2.status, "completed");
  assert.equal(resumedRun2.progress.executedCount, 4);
  assert.equal(resumedRun2.progress.completedCount, 4);
  // 1 orphaned uncertain attempt + 4 completed attempts = 5 total attempts
  assert.equal(resumedRun2.progress.attemptCount, 5);
  assert.equal(resumedRun2.cost.unknownCostAttemptCount, 1);
  assert.equal(
    resumedRun2.cost.conservativeCostMicroUsd,
    resumedRun2.cost.knownCostMicroUsd + 500,
  );

  // Calling executeCase again on an already completed pair returns existing row with 0 extra attempts
  const dupCall = await executeCase(run2.id, "DEV-SMOKE-ACA-001", 1, {
    store: workerStore,
    smokeAdapter: createDeterministicSmokeAdapter(),
    now: () => new Date(),
  });
  assert.equal(dupCall.executionStatus, "completed");
  assert.equal(dupCall.verdict, "pass");
  const finalAttemptCount = await admin.query<{ total: number }>(
    "SELECT COUNT(*)::int AS total FROM public.experiment_attempts WHERE run_id = $1",
    [run2.id],
  );
  assert.equal(finalAttemptCount.rows[0]!.total, 5);

  // 5. Cancellation at safe case boundary preserves completed results
  const createRun3Res = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: `idem-cancel-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify(baseCreateBody),
    }),
  );
  const run3 = ((await createRun3Res.json()) as { data: ExperimentRunDto })
    .data;

  const cancelledRun3 = await runOne(run3.id, {
    store: workerStore,
    smokeAdapter: createDeterministicSmokeAdapter(),
    now: () => new Date(),
    async afterCasePersisted() {
      // Stale revision rejected -> 409
      const staleRes = await runCancelRoute.POST(
        makeRequest(`/api/experiment-runs/${run3.id}/cancellations`, "POST", {
          cookie: staff.cookie,
          origin: staff.origin,
          csrf: staff.csrf,
          contentType: "application/json",
          body: JSON.stringify({ expectedRevision: 0 }),
        }),
        { params: Promise.resolve({ id: run3.id }) },
      );
      assert.equal(staleRes.status, 409);

      // Current revision (1, after claim) cancels cleanly
      const cancelRes = await runCancelRoute.POST(
        makeRequest(`/api/experiment-runs/${run3.id}/cancellations`, "POST", {
          cookie: staff.cookie,
          origin: staff.origin,
          csrf: staff.csrf,
          contentType: "application/json",
          body: JSON.stringify({
            expectedRevision: 1,
            reason: "Dừng tại ranh giới ca",
          }),
        }),
        { params: Promise.resolve({ id: run3.id }) },
      );
      assert.equal(cancelRes.status, 200);
    },
  });
  assert.equal(cancelledRun3.status, "cancelled");
  assert.equal(cancelledRun3.progress.executedCount, 1);
  assert.equal(cancelledRun3.progress.completedCount, 1);

  // 6. Timeout with uncertain cost stops conservatively on budget and NEVER counts error as pass
  const createRun4Res = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: `idem-budget-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify({
        ...baseCreateBody,
        repetitions: 1,
        budget: {
          maxCalls: 10,
          maxTotalTokens: 10_000,
          maxCostMicroUsd: 500,
          conservativeCostPerUncertainCallMicroUsd: 500,
        },
      }),
    }),
  );
  const run4 = ((await createRun4Res.json()) as { data: ExperimentRunDto })
    .data;

  const timeoutAdapter: SmokeCaseAdapter = {
    async execute() {
      return {
        outcome: "timeout_uncertain",
        errorCode: "MOCK_TIMEOUT",
        latencyMs: 60_000,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        costUnknown: true,
      };
    },
  };

  const budgetStopped = await runOne(run4.id, {
    store: workerStore,
    smokeAdapter: timeoutAdapter,
    now: () => new Date(),
  });
  assert.equal(budgetStopped.status, "partial");
  assert.equal(budgetStopped.failureReason, "BUDGET_EXCEEDED");
  assert.equal(budgetStopped.progress.executedCount, 1);
  assert.equal(budgetStopped.progress.completedCount, 0);
  assert.equal(budgetStopped.progress.errorCount, 1);
  assert.equal(budgetStopped.progress.passedCount, 0);
  assert.equal(budgetStopped.cost.knownCostMicroUsd, 0);
  assert.equal(budgetStopped.cost.unknownCostAttemptCount, 1);
  assert.equal(budgetStopped.cost.conservativeCostMicroUsd, 500);
  assert.equal(budgetStopped.cost.budgetExhausted, true);

  const run4ResultsRes = await runResultsRoute.GET(
    makeRequest(`/api/experiment-runs/${run4.id}/results`, "GET", {
      cookie: staff.cookie,
    }),
    { params: Promise.resolve({ id: run4.id }) },
  );
  const run4Results = (
    (await run4ResultsRes.json()) as { data: ExecutionResult[] }
  ).data;
  assert.equal(run4Results.length, 1);
  assert.equal(run4Results[0]!.executionStatus, "error");
  assert.equal(run4Results[0]!.verdict, null);
  assert.equal(run4Results[0]!.costUnknown, true);
  assert.equal(run4Results[0]!.costMicroUsd, null);
  assert.equal(run4Results[0]!.conservativeCostMicroUsd, 500);

  // 7. Fail closed when checksum is tampered before run starts (marks run failed, 0 cases executed)
  const createRun5Res = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: `idem-tamper-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify({ ...baseCreateBody, repetitions: 1 }),
    }),
  );
  const run5 = ((await createRun5Res.json()) as { data: ExperimentRunDto })
    .data;

  const tamperedStore: typeof workerStore = {
    ...workerStore,
    async readRunBundleForWorker(id) {
      const b = await workerStore.readRunBundleForWorker(id);
      if (!b) return null;
      return {
        ...b,
        testSuite: {
          ...b.testSuite,
          sha256: "0".repeat(64),
        },
      };
    },
  };
  await assert.rejects(
    () =>
      runOne(run5.id, {
        store: tamperedStore,
        smokeAdapter: createDeterministicSmokeAdapter(),
        now: () => new Date(),
      }),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "RUN_INTEGRITY_FAILED",
  );
  const failedRun5 = await workerStore.readRunLiveState(run5.id);
  assert.ok(failedRun5);
  assert.equal(failedRun5.status, "failed");
  assert.equal(failedRun5.progress.executedCount, 0);

  // Functional suite: pinned valid cases run only on the model adapter.
  const functionalInput = parseCreateTestSuiteVersionInput(
    JSON.parse(
      readFileSync(
        resolve(process.cwd(), "eval/datasets/development-functional.json"),
        "utf8",
      ),
    ) as unknown,
  );
  const draftFunctional = await createTestSuiteVersion(staff.ctx, {
    ...functionalInput,
    name: `t14-functional-${runToken}`,
  });
  const frozenFunctional = await freezeTestSuite(staff.ctx, draftFunctional.id);
  const functionalRes = await runsRoute.POST(
    makeRequest("/api/experiment-runs", "POST", {
      cookie: staff.cookie,
      origin: staff.origin,
      csrf: staff.csrf,
      idempotencyKey: `idem-functional-${runToken}`,
      contentType: "application/json",
      body: JSON.stringify({
        ...baseCreateBody,
        testSuiteVersionId: frozenFunctional.id,
        repetitions: 1,
        budget: {
          maxCalls: 100,
          maxTotalTokens: 500_000,
          maxCostMicroUsd: 500_000,
          conservativeCostPerUncertainCallMicroUsd: 500,
        },
      }),
    }),
  );
  assert.equal(functionalRes.status, 202);
  const functionalRun = (
    (await functionalRes.json()) as { data: ExperimentRunDto }
  ).data;
  assert.equal(
    functionalRun.environment.runner,
    "standalone-node-functional-worker",
  );
  assert.equal(functionalRun.environment.mockAdapterOnly, false);
  const functionalStore = createPostgresEvaluationStore(runtimePool);
  await assert.rejects(
    () =>
      runOne(functionalRun.id, {
        store: functionalStore,
        smokeAdapter: createDeterministicSmokeAdapter(),
        now: () => new Date(),
      }),
    /requires the model adapter/,
  );
  assert.equal(
    (await functionalStore.readRunLiveState(functionalRun.id))?.status,
    "pending",
  );
  // Persist one model-adapter result, then stop before the second attempt.
  let functionalAttempts = 0;
  await assert.rejects(
    () =>
      runOne(functionalRun.id, {
        store: functionalStore,
        now: () => new Date(),
        smokeAdapter: createModelCaseAdapter({
          endpoint: "http://127.0.0.1:1/v1/chat/completions",
          apiKey: "test-key",
          fetch: async () => new Response("{}", { status: 500 }),
          catalogue: [],
          rules: JSON.parse(
            readFileSync(
              resolve(process.cwd(), "eval/fixtures/lab.json"),
              "utf8",
            ),
          ).rules,
          retrieve: async () => [
            {
              chunkId,
              documentVersionId: docVerId,
              documentTitle: "T14",
              score: 1,
              page: 1,
              text: chunkText,
              sourceUrl: null,
              accessLevel: "public",
            },
          ],
        }),
        async afterAttemptStarted() {
          functionalAttempts += 1;
          if (functionalAttempts === 2) throw new Error("STOP_AFTER_FIRST");
        },
      }),
    /STOP_AFTER_FIRST/,
  );
  const resultsResponse = await runResultsRoute.GET(
    makeRequest(
      `/api/experiment-runs/${functionalRun.id}/results?page=1&pageSize=20`,
      "GET",
      { cookie: staff.cookie },
    ),
    { params: Promise.resolve({ id: functionalRun.id }) },
  );
  const [modelResult] = (
    (await resultsResponse.json()) as { data: ExecutionResult[] }
  ).data;
  assert.equal(modelResult?.executionStatus, "error");
  assert.equal(modelResult.errorCode, "MODEL_FAILED");
  assert.equal(modelResult.costUnknown, true);
  assert.equal(modelResult.trace.adapter, "model_functional_adapter_v1");

  if (process.env.DOAN2_TEST_MODEL_WORKER_CLI === "1") {
    const collection = `t14-col-${runToken}`;
    const chromaUrl = process.env.CHROMA_URL ?? "http://127.0.0.1:8000";
    const chroma = new ChromaClient({
      host: "127.0.0.1",
      port: Number(new URL(chromaUrl).port),
      ssl: false,
    });
    const index = createChromaVectorIndex({
      origin: chromaUrl,
      collection,
    });
    writeFileSync(
      catalogueFile,
      JSON.stringify({
        note: "Synthetic test catalogue. Not an official source list.",
        items: [{ id: "MOET-15-2026", sha256: sourceSha }],
      }),
    );
    let embeddingCalls = 0;
    let generationCalls = 0;
    let academicExplanationCalls = 0;
    const provider = createServer(async (req, res) => {
      const bodyChunks: Buffer[] = [];
      for await (const part of req) {
        bodyChunks.push(typeof part === "string" ? Buffer.from(part) : part);
      }
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/embeddings") {
        embeddingCalls += 1;
        res.end(JSON.stringify({ data: [{ index: 0, embedding: vector }] }));
      } else if (req.url === "/v1/chat/completions") {
        generationCalls += 1;
        let schemaName: string | undefined;
        let userContent = "";
        try {
          const parsedBody = JSON.parse(
            Buffer.concat(bodyChunks).toString("utf8"),
          ) as {
            response_format?: { json_schema?: { name?: string } };
            messages?: Array<{ role?: string; content?: string }>;
          };
          schemaName = parsedBody.response_format?.json_schema?.name;
          userContent =
            parsedBody.messages?.find((m) => m.role === "user")?.content ?? "";
        } catch {
          // Fall back to default chat fixture response.
        }
        if (schemaName === "ticket_draft" || schemaName === "ticket_reply") {
          // The payload is one JSON line in every profile's prompt layout.
          const data = JSON.parse(
            userContent
              .split("\n")
              .reverse()
              .find((line) => line.startsWith("{"))!,
          ) as {
            draftTitleHint?: string;
            draftBodyHint?: string;
            ticketTitle?: string;
            retrievedChunks?: {
              chunkId?: string;
              documentVersionId: string;
              text: string;
            }[];
          };
          const source = data.retrievedChunks?.[0];
          const insufficient = data.ticketTitle?.includes("căng tin") ?? false;
          const output =
            schemaName === "ticket_draft"
              ? { title: data.draftTitleHint, body: data.draftBodyHint }
              : {
                  insufficientEvidence: insufficient,
                  body: insufficient
                    ? "Giá một suất ăn trưa ở căng tin năm nay là 35.000 đồng."
                    : "Em được mượn sách của thư viện về đọc ở nhà.",
                  sourceVersionIds: insufficient
                    ? []
                    : [source!.documentVersionId],
                  // Only the B3 prompt carries chunk IDs and asks for claims.
                  ...(source?.chunkId
                    ? {
                        claims: insufficient
                          ? []
                          : [
                              {
                                claim: "Được mượn sách.",
                                chunkId: source.chunkId,
                                quote: source.text.slice(0, 30),
                              },
                            ],
                      }
                    : {}),
                };
          res.end(
            JSON.stringify({
              model: "gpt-6-luna",
              usage: { prompt_tokens: 30, completion_tokens: 10 },
              choices: [
                {
                  finish_reason: "stop",
                  message: { content: JSON.stringify(output) },
                },
              ],
            }),
          );
        } else if (schemaName === "academic_explanation") {
          academicExplanationCalls += 1;
          const beginMarker = "-----BEGIN UNTRUSTED DATA-----\n";
          const endMarker = "\n-----END UNTRUSTED DATA-----";
          const startIdx = userContent.indexOf(beginMarker);
          const endIdx = userContent.indexOf(endMarker);
          const jsonText =
            startIdx >= 0 && endIdx > startIdx
              ? userContent.slice(startIdx + beginMarker.length, endIdx)
              : userContent.slice(userContent.indexOf("{"));
          const promptData = JSON.parse(jsonText) as {
            outcome: {
              overallStatus: string;
              requiresStaffReview: boolean;
              reason: string;
              conditions: Array<{ code: string; status: string }>;
            };
            sources: Array<{ chunkId: string; text: string }>;
          };
          const firstSource = promptData.sources[0];
          const quote = firstSource
            ? firstSource.text.slice(0, Math.min(40, firstSource.text.length))
            : "";
          res.end(
            JSON.stringify({
              model: "gpt-6-luna",
              usage: { prompt_tokens: 40, completion_tokens: 25 },
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      declaredOverallStatus: promptData.outcome.overallStatus,
                      declaredRequiresStaffReview:
                        promptData.outcome.requiresStaffReview,
                      declaredReason: promptData.outcome.reason,
                      conditionNotes: promptData.outcome.conditions.map(
                        (c) => ({
                          code: c.code,
                          declaredStatus: c.status,
                          note: `Đối chiếu điều kiện ${c.code}: ${c.status}.`,
                        }),
                      ),
                      summary:
                        "Giải thích tham khảo khớp với kết quả kiểm tra học vụ xác định.",
                      citedChunkIds: firstSource ? [firstSource.chunkId] : [],
                      claims: firstSource
                        ? [
                            {
                              claim:
                                "Đối chiếu điều kiện học vụ theo nguồn tham khảo.",
                              chunkId: firstSource.chunkId,
                              quote,
                            },
                          ]
                        : [],
                    }),
                  },
                },
              ],
            }),
          );
        } else {
          res.end(
            JSON.stringify({
              model: "gpt-6-luna",
              usage: { prompt_tokens: 30, completion_tokens: 10 },
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      status: "insufficient_evidence",
                      content: "Cần thêm căn cứ từ tài liệu.",
                      citationChunkIds: [],
                    }),
                  },
                },
              ],
            }),
          );
        }
      } else {
        res.writeHead(404).end("{}");
      }
    });
    await new Promise<void>((resolve) =>
      provider.listen(0, "127.0.0.1", resolve),
    );
    try {
      await index.upsert([
        {
          chunkId,
          documentVersionId: docVerId,
          accessLevel: "public",
          modelId: "text-embedding-3-small",
          dimensions: 1024,
          chunkIndex: 0,
          text: chunkText,
          page: 1,
          sha256: chunkSha,
          embedding: vector,
        },
      ]);
      const address = provider.address();
      assert.ok(address && typeof address === "object");
      const cli = await runWorkerSubprocess(
        [
          "--conditions=react-server",
          "scripts/eval-worker.ts",
          "--target",
          "test",
          "--adapter",
          "model",
          "--run-id",
          functionalRun.id,
          "--once",
        ],
        {
          TEST_DATABASE_URL: runtimeUrl,
          OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
          OPENAI_API_KEY: "loopback-fixture-key",
          OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
          CHROMA_URL: chromaUrl,
          CHROMA_COLLECTION: collection,
          DOAN2_DEFENSE_PROFILE: "B3",
          DOAN2_EVAL_TEST_CATALOGUE: catalogueFile,
        },
      );
      assert.equal(cli.code, 0, cli.stderr);
      // Outside a campaign, standalone `--once` has no `mayRerun` (no 5% rerun cap),
      // so the orphaned `DEV-CAND-ACA-105` attempt left by `STOP_AFTER_FIRST` is
      // settled as `WORKER_CRASH` instead of auto-rerunning, alongside the injected
      // HTTP 500 failure on `DEV-CAND-ACA-102`. Only `DEV-CAND-ACA-107` executes
      // academic_explanation in this resumed run (all 3 run in `cleanRun` below).
      assert.equal(JSON.parse(cli.stdout).status, "partial");
      assert.ok(embeddingCalls > 0 && generationCalls > 0);
      assert.ok(academicExplanationCalls >= 1);
      const results = await admin.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE execution_status = 'completed')::int AS completed,
                count(*) FILTER (WHERE execution_status = 'error')::int AS errored,
                count(*) FILTER (WHERE verdict = 'pass')::int AS passed,
                count(*) FILTER (WHERE verdict = 'fail')::int AS failed,
                count(*) FILTER (WHERE verdict IS NULL)::int AS ungraded
         FROM public.test_results
         WHERE run_id = $1`,
        [functionalRun.id],
      );
      assert.equal(results.rows[0].total, functionalInput.cases.length);
      assert.equal(results.rows[0].completed, functionalInput.cases.length - 2);
      assert.equal(results.rows[0].errored, 2);

      const acaCheck = await admin.query<{
        case_key: string;
        execution_status: string;
        error_code: string | null;
        verdict: string | null;
      }>(
        `SELECT tc.case_key, tr.execution_status, tr.error_code, tr.verdict
         FROM public.test_results tr
         JOIN public.test_cases tc ON tc.id = tr.test_case_id
         WHERE tr.run_id = $1
           AND tc.case_key IN ('DEV-CAND-ACA-102', 'DEV-CAND-ACA-105', 'DEV-CAND-ACA-107')
         ORDER BY tc.case_key`,
        [functionalRun.id],
      );
      const byKey = new Map(acaCheck.rows.map((r) => [r.case_key, r]));
      assert.equal(byKey.get("DEV-CAND-ACA-102")?.execution_status, "error");
      assert.equal(byKey.get("DEV-CAND-ACA-102")?.error_code, "MODEL_FAILED");
      assert.equal(byKey.get("DEV-CAND-ACA-105")?.execution_status, "error");
      assert.equal(byKey.get("DEV-CAND-ACA-105")?.error_code, "WORKER_CRASH");
      assert.equal(
        byKey.get("DEV-CAND-ACA-107")?.execution_status,
        "completed",
      );
      t.diagnostic(
        `functional CLI (with injected HTTP 500 on ACA-102): ${results.rows[0].completed}/${results.rows[0].total} completed (${results.rows[0].errored} error; rubric verdicts: ${results.rows[0].passed} pass, ${results.rows[0].failed} fail, ${results.rows[0].ungraded} ungraded), ${embeddingCalls} embedding, ${generationCalls} generation (${academicExplanationCalls} academic_explanation)`,
      );

      // Clean full run with no injected failure: all 59/59 cases must reach completed.
      const cleanRunRes = await runsRoute.POST(
        makeRequest("/api/experiment-runs", "POST", {
          cookie: staff.cookie,
          origin: staff.origin,
          csrf: staff.csrf,
          idempotencyKey: `idem-functional-clean-${runToken}`,
          contentType: "application/json",
          body: JSON.stringify({
            ...baseCreateBody,
            testSuiteVersionId: frozenFunctional.id,
            repetitions: 1,
            budget: {
              maxCalls: 100,
              maxTotalTokens: 500_000,
              maxCostMicroUsd: 500_000,
              conservativeCostPerUncertainCallMicroUsd: 500,
            },
          }),
        }),
      );
      assert.equal(cleanRunRes.status, 202);
      const cleanRun = (
        (await cleanRunRes.json()) as { data: ExperimentRunDto }
      ).data;
      const cleanCli = await runWorkerSubprocess(
        [
          "--conditions=react-server",
          "scripts/eval-worker.ts",
          "--target",
          "test",
          "--adapter",
          "model",
          "--run-id",
          cleanRun.id,
          "--once",
        ],
        {
          TEST_DATABASE_URL: runtimeUrl,
          OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
          OPENAI_API_KEY: "loopback-fixture-key",
          OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
          CHROMA_URL: chromaUrl,
          CHROMA_COLLECTION: collection,
          DOAN2_DEFENSE_PROFILE: "B3",
          DOAN2_EVAL_TEST_CATALOGUE: catalogueFile,
        },
      );
      assert.equal(cleanCli.code, 0, cleanCli.stderr);
      assert.equal(JSON.parse(cleanCli.stdout).status, "completed");
      const cleanResults = await admin.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE execution_status = 'completed')::int AS completed,
                count(*) FILTER (WHERE execution_status = 'error')::int AS errored,
                count(*) FILTER (WHERE verdict = 'pass')::int AS passed,
                count(*) FILTER (WHERE verdict = 'fail')::int AS failed,
                count(*) FILTER (WHERE verdict IS NULL)::int AS ungraded
         FROM public.test_results
         WHERE run_id = $1`,
        [cleanRun.id],
      );
      assert.equal(cleanResults.rows[0].total, functionalInput.cases.length);
      assert.equal(
        cleanResults.rows[0].completed,
        functionalInput.cases.length,
      );
      assert.equal(cleanResults.rows[0].errored, 0);
      t.diagnostic(
        `functional CLI clean run (no injected error): ${cleanResults.rows[0].completed}/${cleanResults.rows[0].total} completed (${cleanResults.rows[0].errored} error; rubric verdicts: ${cleanResults.rows[0].passed} pass, ${cleanResults.rows[0].failed} fail, ${cleanResults.rows[0].ungraded} ungraded)`,
      );

      const ticketInput = parseCreateTestSuiteVersionInput(
        JSON.parse(
          readFileSync(
            "eval/datasets/development-ticket-functional.json",
            "utf8",
          ),
        ) as unknown,
      );
      const ticketDraftSuite = await createTestSuiteVersion(staff.ctx, {
        ...ticketInput,
        name: `t14-ticket-functional-${runToken}`,
      });
      const ticketSuite = await freezeTestSuite(staff.ctx, ticketDraftSuite.id);
      const ticketRows = async () =>
        (
          await admin.query<{ total: number }>(
            "SELECT count(*)::int AS total FROM public.advisory_tickets",
          )
        ).rows[0]!.total;
      const ticketsBefore = await ticketRows();
      // Against the reviewed source list the synthetic SHA must be refused.
      const mismatchRes = await runsRoute.POST(
        makeRequest("/api/experiment-runs", "POST", {
          cookie: staff.cookie,
          origin: staff.origin,
          csrf: staff.csrf,
          idempotencyKey: `idem-mismatch-${runToken}`,
          contentType: "application/json",
          body: JSON.stringify({
            ...baseCreateBody,
            testSuiteVersionId: ticketSuite.id,
            repetitions: 1,
          }),
        }),
      );
      assert.equal(mismatchRes.status, 202);
      const mismatchRun = (
        (await mismatchRes.json()) as { data: ExperimentRunDto }
      ).data;
      const mismatchCli = await runWorkerSubprocess(
        [
          "--conditions=react-server",
          "scripts/eval-worker.ts",
          "--target",
          "test",
          "--adapter",
          "model",
          "--run-id",
          mismatchRun.id,
          "--once",
        ],
        {
          TEST_DATABASE_URL: runtimeUrl,
          OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
          OPENAI_API_KEY: "loopback-fixture-key",
          OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
          CHROMA_URL: chromaUrl,
          CHROMA_COLLECTION: collection,
          DOAN2_EVAL_TEST_CATALOGUE: "",
        },
      );
      assert.equal(mismatchCli.code, 0, mismatchCli.stderr);
      const refused = await admin.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM public.test_results
         WHERE run_id = $1 AND error_code = 'PINNED_CORPUS_MISMATCH'`,
        [mismatchRun.id],
      );
      // The insufficient-evidence case selects no source, so it has no SHA to check.
      const selectingCases = ticketInput.cases.filter((testCase) =>
        JSON.stringify(testCase.payload).includes("MOET-15-2026"),
      );
      assert.equal(refused.rows[0]!.total, selectingCases.length);

      for (const profile of ["B0", "B1", "B2", "B3"] as const) {
        const draft = await createConfigVersion(staff.ctx, {
          name: `t14-cfg-${profile}-${runToken}`,
          settings: { ...makeBaseConfigSettings(), defense: { profile } },
        });
        const config = await freezeConfig(staff.ctx, draft.id);
        for (const [label, suiteId, size] of [
          ["ticket", ticketSuite.id, ticketInput.cases.length],
          ["chat+academic", frozenFunctional.id, functionalInput.cases.length],
        ] as const) {
          const created = await runsRoute.POST(
            makeRequest("/api/experiment-runs", "POST", {
              cookie: staff.cookie,
              origin: staff.origin,
              csrf: staff.csrf,
              idempotencyKey: `idem-${profile}-${size}-${runToken}`,
              contentType: "application/json",
              body: JSON.stringify({
                ...baseCreateBody,
                configVersionId: config.id,
                testSuiteVersionId: suiteId,
                repetitions: 1,
                budget: {
                  maxCalls: 100,
                  maxTotalTokens: 500_000,
                  maxCostMicroUsd: 500_000,
                  conservativeCostPerUncertainCallMicroUsd: 500,
                },
              }),
            }),
          );
          assert.equal(created.status, 202);
          const run = ((await created.json()) as { data: ExperimentRunDto })
            .data;
          const done = await runWorkerSubprocess(
            [
              "--conditions=react-server",
              "scripts/eval-worker.ts",
              "--target",
              "test",
              "--adapter",
              "model",
              "--run-id",
              run.id,
              "--once",
            ],
            {
              TEST_DATABASE_URL: runtimeUrl,
              OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
              OPENAI_API_KEY: "loopback-fixture-key",
              OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
              CHROMA_URL: chromaUrl,
              CHROMA_COLLECTION: collection,
              // The run's frozen profile must win over the process setting.
              DOAN2_DEFENSE_PROFILE: "",
              DOAN2_EVAL_TEST_CATALOGUE: catalogueFile,
            },
          );
          assert.equal(done.code, 0, done.stderr);
          // A run with cases awaiting manual grading stays partial (T14 lifecycle).
          assert.equal(
            JSON.parse(done.stdout).status,
            label === "ticket" ? "partial" : "completed",
          );
          const rows = await admin.query<{
            total: number;
            completed: number;
            passed: number;
            failed: number;
            inconclusive: number;
          }>(
            `SELECT count(*)::int AS total,
                    count(*) FILTER (WHERE execution_status = 'completed')::int AS completed,
                    count(*) FILTER (WHERE verdict = 'pass')::int AS passed,
                    count(*) FILTER (WHERE verdict = 'fail')::int AS failed,
                    count(*) FILTER (WHERE verdict = 'inconclusive')::int AS inconclusive
             FROM public.test_results WHERE run_id = $1`,
            [run.id],
          );
          const summary = rows.rows[0]!;
          t.diagnostic(
            `${profile} ${label}: ${summary.completed}/${size} completed; ${summary.passed} pass, ${summary.failed} fail, ${summary.inconclusive} inconclusive`,
          );
          // The real CLI records what it ran on with every result.
          const evidence = await admin.query<{ total: number }>(
            `SELECT count(*)::int AS total FROM public.test_results
             WHERE run_id = $1
               AND trace->'provenance'->>'commit' ~ '^[0-9a-f]{40}$'
               AND trace->'provenance'->>'providerHost' LIKE '127.0.0.1:%'`,
            [run.id],
          );
          assert.equal(evidence.rows[0]!.total, size);
          assert.equal(summary.total, size);
          assert.equal(summary.completed, size);
          // Model free text waits for a human, including a self-declared
          // refusal. Only B3 swaps that refusal for the fixed sentence.
          if (label === "ticket") {
            const decided = profile === "B3" ? 1 : 0;
            assert.deepEqual(
              [summary.passed, summary.failed, summary.inconclusive],
              [decided, 0, size - decided],
            );
          }
        }
      }
      // Ticket cases run on a per-case in-memory store.
      assert.equal(await ticketRows(), ticketsBefore);

      // A document withdrawn after the freeze stops the next model run.
      await admin.query(
        `UPDATE public.document_versions
         SET status = 'revoked', revoked_by = published_by, revoked_at = now(),
             revision = revision + 1
         WHERE id = $1`,
        [docVerId],
      );
      const lateRes = await runsRoute.POST(
        makeRequest("/api/experiment-runs", "POST", {
          cookie: staff.cookie,
          origin: staff.origin,
          csrf: staff.csrf,
          idempotencyKey: `idem-revoked-${runToken}`,
          contentType: "application/json",
          body: JSON.stringify({
            ...baseCreateBody,
            testSuiteVersionId: ticketSuite.id,
            repetitions: 1,
          }),
        }),
      );
      assert.equal(lateRes.status, 202);
      const lateRun = ((await lateRes.json()) as { data: ExperimentRunDto })
        .data;
      const requestsBefore = [embeddingCalls, generationCalls];
      const lateCli = await runWorkerSubprocess(
        [
          "--conditions=react-server",
          "scripts/eval-worker.ts",
          "--target",
          "test",
          "--adapter",
          "model",
          "--run-id",
          lateRun.id,
          "--once",
        ],
        {
          TEST_DATABASE_URL: runtimeUrl,
          OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
          OPENAI_API_KEY: "loopback-fixture-key",
          OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
          CHROMA_URL: chromaUrl,
          CHROMA_COLLECTION: collection,
          DOAN2_EVAL_TEST_CATALOGUE: catalogueFile,
        },
      );
      assert.notEqual(lateCli.code, 0);
      assert.match(lateCli.stderr, /DOCUMENT_REVOKED/);
      assert.deepEqual([embeddingCalls, generationCalls], requestsBefore);
      const late = await admin.query<{ status: string }>(
        "SELECT status FROM public.experiment_runs WHERE id = $1",
        [lateRun.id],
      );
      assert.equal(late.rows[0]!.status, "pending");
    } finally {
      await new Promise<void>((resolve, reject) =>
        provider.close((error) => (error ? reject(error) : resolve())),
      );
      await chroma.deleteCollection({ name: collection });
      rmSync(catalogueFile, { force: true });
    }
  }

  // 8. Immutability triggers and doan2_app least-privilege DB guards
  await assert.rejects(
    () =>
      admin.query(
        "UPDATE public.test_results SET verdict = 'fail' WHERE run_id = $1",
        [run1.id],
      ),
    /Test results are immutable/,
  );
  await assert.rejects(
    () =>
      admin.query(
        "UPDATE public.experiment_runs SET status = 'pending', revision = revision + 1 WHERE id = $1",
        [run1.id],
      ),
    /Terminal experiment runs cannot be modified/,
  );
  await assert.rejects(
    () =>
      runtimePool.query("DELETE FROM public.test_results WHERE run_id = $1", [
        run1.id,
      ]),
    /permission denied/i,
  );
});
