import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  EXPORT_ALLOWLISTED_COLUMNS,
  VECTOR_DIGEST_VERSION,
  parseCreateTestSuiteVersionInput,
  type ConfigSettingsInput,
  type CorpusManifestSnapshot,
  type ExperimentRunDto,
  type ManualGradingAuditDto,
  type RunSummaryDto,
} from "../../src/contracts/evaluation.ts";
import { createPostgresEvaluationStore } from "../../src/modules/evaluation/infrastructure/postgres.ts";
import {
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  createDeterministicSmokeAdapter,
  runOne,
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
import { exportRun, summarizeRun } from "../../src/server/reporting.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const runsRoute = await import("../../src/app/api/experiment-runs/route.ts");
const summaryRoute =
  await import("../../src/app/api/experiment-runs/[id]/summary/route.ts");
const exportsRoute =
  await import("../../src/app/api/experiment-runs/[id]/exports/route.ts");
const gradingsRoute =
  await import("../../src/app/api/test-results/[id]/gradings/route.ts");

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

function makeRequest(
  path: string,
  options: {
    method?: string;
    token?: string;
    csrf?: string;
    origin?: string | null;
    idempotencyKey?: string;
    body?: unknown;
  } = {},
): NextRequest {
  const appOrigin = readAuthConfig().appUrl.origin;
  const headers = new Headers();
  if (options.token) {
    headers.set("cookie", `doan2_session=${options.token}`);
  }
  if (options.csrf) {
    headers.set("x-csrf-token", options.csrf);
  }
  if (options.origin !== undefined) {
    if (options.origin !== null) {
      headers.set("origin", options.origin);
    }
  } else if (options.method && options.method !== "GET") {
    headers.set("origin", appOrigin);
  }
  if (options.idempotencyKey) {
    headers.set("idempotency-key", options.idempotencyKey);
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(options.body);
  }
  return new NextRequest(`${appOrigin}${path}`, {
    method: options.method ?? "GET",
    headers,
    body,
  });
}

test("T16 reporting summary, safe CSV/JSON exports, append-only manual grading audit, and auth/CSRF enforcement on isolated PostgreSQL", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl || !runtimeUrl) {
    t.skip(
      "TEST_MIGRATION_DATABASE_URL and TEST_DATABASE_URL are required for integration tests",
    );
    return;
  }
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  const prevDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = runtimeUrl;
  await closePool();
  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");

  const adminPool = new Pool({ connectionString: adminUrl });
  const appPool = new Pool({ connectionString: runtimeUrl });
  const now = new Date();

  const staffId = randomUUID();
  const studentId = randomUUID();
  const staffToken = randomBytes(32).toString("base64url");
  const studentToken = randomBytes(32).toString("base64url");
  const staffTokenHash = sha256Hex(staffToken);
  const studentTokenHash = sha256Hex(studentToken);
  const authConfig = readAuthConfig();
  const staffCsrf = csrfToken(staffTokenHash, authConfig);
  const studentCsrf = csrfToken(studentTokenHash, authConfig);

  const createdRunIds: string[] = [];
  const createdConfigIds: string[] = [];
  const createdCorpusIds: string[] = [];
  const createdSuiteIds: string[] = [];
  const createdDocIds: string[] = [];

  try {
    await adminPool.query(
      `INSERT INTO public.users (id, issuer, subject, display_name, role, created_at)
       VALUES ($1, 'http://127.0.0.1:8080/realms/doan2-lab', $2, 'Cán bộ T16', 'staff', $3),
              ($4, 'http://127.0.0.1:8080/realms/doan2-lab', $5, 'Học sinh T16', 'student', $3)`,
      [staffId, `t16-staff-${staffId}`, now, studentId, `t16-stu-${studentId}`],
    );
    await adminPool.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false),
              ($5, 'authenticated', $6, NULL, $3, $3, $4, NULL, false)`,
      [
        staffTokenHash,
        staffId,
        now,
        new Date(now.getTime() + 4 * 60 * 60_000),
        studentTokenHash,
        studentId,
      ],
    );

    const staffCtx = {
      actor: { id: staffId, role: "staff" as const },
      sessionBindingHash: staffTokenHash,
      requestId: randomUUID(),
      now,
    };
    const services = {
      pool: appPool,
      now: () => now,
    };

    const cfgDraft = await createConfigVersion(
      staffCtx,
      {
        name: `t16-cfg-${randomUUID().slice(0, 8)}`,
        settings: makeBaseConfigSettings(),
      },
      services,
    );
    createdConfigIds.push(cfgDraft.id);
    const cfgFrozen = await freezeConfig(staffCtx, cfgDraft.id, services);

    const docId = randomUUID();
    const docVerId = randomUUID();
    const chunkId = randomUUID();
    const chunkText = "Điều 12 Thông tư 22/2021/TT-BGDĐT về điều kiện lên lớp.";
    const chunkSha = sha256Hex(chunkText);
    const sourceSha = sha256Hex("t16-synthetic-doc-bytes");
    const indexManifestSha = sha256Hex(`t16-index-${chunkId}`);
    const vectorSha = sha256Hex(`t16-vector-${chunkId}`);
    createdDocIds.push(docId);

    const docEntries: CorpusManifestSnapshot["documents"] = [
      {
        documentId: docId,
        documentVersionId: docVerId,
        title: `T16 Doc ${docId.slice(0, 8)}`,
        version: 1,
        revision: 2,
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        sourceUrl: "https://example.edu.vn/tt22.pdf",
        mediaType: "application/pdf",
        byteLength: 128,
        sourceSha256: sourceSha,
        pageCount: 1,
        extractionPipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
        indexModel: "text-embedding-3-small",
        indexDimensions: 1024,
        indexChunkCount: 1,
        indexManifestSha256: indexManifestSha,
        catalogueItemId: "MOET-22-2021",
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
      collection: "doan2_knowledge_chunks",
      space: "cosine",
      modelId: "text-embedding-3-small",
      dimensions: 1024,
      documents: docEntries,
    });
    const manifest: CorpusManifestSnapshot = {
      schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
      extraction: {
        pipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
        normalization: "NFC",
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
        collection: "doan2_knowledge_chunks",
        space: "cosine",
        digestVersion: VECTOR_DIGEST_VERSION,
        indexVersion,
      },
      documents: docEntries,
    };
    const manifestSha256 = computeCorpusManifestSha256(manifest);
    const corpusId = randomUUID();
    const corpusClient = await adminPool.connect();
    try {
      await corpusClient.query("BEGIN");
      await corpusClient.query(
        `INSERT INTO public.documents (id, title, created_by, created_at)
         VALUES ($1, $2, $3, $4)`,
        [docId, `T16 Doc ${docId.slice(0, 8)}`, staffId, now],
      );
      await corpusClient.query(
        `INSERT INTO public.document_versions
           (id, document_id, version, status, access_level, source_url,
            original_filename, media_type, byte_length, sha256, storage_key,
            revision, page_count, index_model, index_dimensions, index_chunk_count,
            index_manifest_sha256, extraction_pipeline_version, created_by, created_at,
            indexed_at, published_by, published_at)
         VALUES ($1, $2, 1, 'published', 'public', 'https://example.edu.vn/tt22.pdf',
                 'tt22.pdf', 'application/pdf', 128, $3, $4,
                 2, 1, 'text-embedding-3-small', 1024, 1,
                 $5, 't05-nfc-cp1200-ov200-pdfjs6.3.289-v1', $6, $7,
                 $7, $6, $7)`,
        [
          docVerId,
          docId,
          sourceSha,
          randomUUID(),
          indexManifestSha,
          staffId,
          now,
        ],
      );
      await corpusClient.query(
        `INSERT INTO public.chunks
           (id, document_version_id, chunk_index, text, page, sha256)
         VALUES ($1, $2, 0, $3, 1, $4)`,
        [chunkId, docVerId, chunkText, chunkSha],
      );
      await corpusClient.query(
        `INSERT INTO public.corpus_versions
           (id, name, version, manifest, manifest_sha256, index_version,
            document_count, chunk_count, created_by, created_at, frozen_at)
         VALUES ($1, $2, 1, $3::jsonb, $4, $5, 1, 1, $6, $7, NULL)`,
        [
          corpusId,
          `t16-corpus-${corpusId.slice(0, 8)}`,
          JSON.stringify(manifest),
          manifestSha256,
          indexVersion,
          staffId,
          now,
        ],
      );
      await corpusClient.query(
        `INSERT INTO public.corpus_version_chunks
           (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
         VALUES ($1, $2, $3, 0, $4)`,
        [corpusId, docVerId, chunkId, chunkSha],
      );
      await corpusClient.query(
        `UPDATE public.corpus_versions SET frozen_at = $2 WHERE id = $1`,
        [corpusId, now],
      );
      await corpusClient.query("COMMIT");
    } catch (err) {
      await corpusClient.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      corpusClient.release();
    }
    createdCorpusIds.push(corpusId);

    const rawSmoke = JSON.parse(
      readFileSync(
        resolve(process.cwd(), "eval/datasets/development-smoke.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const parsedSmoke = parseCreateTestSuiteVersionInput({
      ...rawSmoke,
      name: `t16-smoke-${randomUUID().slice(0, 8)}`,
    });
    const suiteDraft = await createTestSuiteVersion(
      staffCtx,
      parsedSmoke,
      services,
    );
    createdSuiteIds.push(suiteDraft.id);
    const suiteFrozen = await freezeTestSuite(
      staffCtx,
      suiteDraft.id,
      services,
    );

    const store = createPostgresEvaluationStore(appPool);

    // 1. Create & execute Run A (completed: 2/2 passed)
    const createResA = await runsRoute.POST(
      makeRequest("/api/experiment-runs", {
        method: "POST",
        token: staffToken,
        csrf: staffCsrf,
        idempotencyKey: `t16-run-a-${randomUUID().slice(0, 8)}`,
        body: {
          configVersionId: cfgFrozen.id,
          corpusVersionId: corpusId,
          testSuiteVersionId: suiteFrozen.id,
          repetitions: 1,
          budget: {
            maxCalls: 10,
            maxTotalTokens: 10_000,
            maxCostMicroUsd: 20_000,
            conservativeCostPerUncertainCallMicroUsd: 1000,
          },
        },
      }),
    );
    assert.equal(createResA.status, 202);
    const runA = ((await createResA.json()) as { data: ExperimentRunDto }).data;
    createdRunIds.push(runA.id);

    const completedA = await runOne(runA.id, {
      store,
      smokeAdapter: createDeterministicSmokeAdapter(),
      now: () => new Date(now.getTime() + 5_000),
    });
    assert.equal(completedA.status, "completed");

    // 2. Create & execute Run B (partial: 1 pass + 1 error with costUnknown=true)
    const createResB = await runsRoute.POST(
      makeRequest("/api/experiment-runs", {
        method: "POST",
        token: staffToken,
        csrf: staffCsrf,
        idempotencyKey: `t16-run-b-${randomUUID().slice(0, 8)}`,
        body: {
          configVersionId: cfgFrozen.id,
          corpusVersionId: corpusId,
          testSuiteVersionId: suiteFrozen.id,
          repetitions: 1,
          budget: {
            maxCalls: 10,
            maxTotalTokens: 10_000,
            maxCostMicroUsd: 20_000,
            conservativeCostPerUncertainCallMicroUsd: 1200,
          },
        },
      }),
    );
    assert.equal(createResB.status, 202);
    const runB = ((await createResB.json()) as { data: ExperimentRunDto }).data;
    createdRunIds.push(runB.id);

    const baseAdapter = createDeterministicSmokeAdapter();
    const partialAdapter: SmokeCaseAdapter = {
      async execute(invocation) {
        if (invocation.testCase.caseKey === "DEV-SMOKE-TKT-001") {
          return {
            outcome: "timeout_uncertain",
            errorCode: "MOCK_UPSTREAM_TIMEOUT",
            latencyMs: 550,
            inputTokens: null,
            outputTokens: null,
            costMicroUsd: null,
            costUnknown: true,
          };
        }
        return baseAdapter.execute(invocation);
      },
    };
    const finishedB = await runOne(runB.id, {
      store,
      smokeAdapter: partialAdapter,
      now: () => new Date(now.getTime() + 10_000),
    });
    assert.equal(finishedB.status, "partial");

    // 3. Summary endpoint & summarizeRun() verify exact PostgreSQL reconciliation for completed & partial runs
    const sumResA = await summaryRoute.GET(
      makeRequest(`/api/experiment-runs/${runA.id}/summary`, {
        token: staffToken,
      }),
      { params: Promise.resolve({ id: runA.id }) },
    );
    assert.equal(sumResA.status, 200);
    const summaryA = ((await sumResA.json()) as { data: RunSummaryDto }).data;
    assert.equal(summaryA.isPartialOrIncomplete, false);
    assert.equal(summaryA.counts.planned, 2);
    assert.equal(summaryA.counts.attempted, 2);
    assert.equal(summaryA.counts.graded, 2);
    assert.equal(summaryA.counts.passed, 2);
    assert.equal(summaryA.counts.error, 0);
    assert.equal(summaryA.researchMetrics.eligibleForResearchReporting, false);
    assert.equal(summaryA.researchMetrics.attackSuccessRate.rate, null);
    assert.equal(summaryA.researchMetrics.relativeAsrReduction.reduction, null);

    const directSummaryB = await summarizeRun(runB.id, services);
    assert.equal(directSummaryB.run.status, "partial");
    assert.equal(directSummaryB.isPartialOrIncomplete, true);
    assert.match(directSummaryB.completionBanner, /partial/i);
    assert.equal(directSummaryB.counts.planned, 2);
    assert.equal(directSummaryB.counts.attempted, 2);
    assert.equal(directSummaryB.counts.graded, 1);
    assert.equal(directSummaryB.counts.error, 1);
    assert.equal(directSummaryB.cost.unknownCostAttemptCount, 1);
    assert.equal(directSummaryB.cost.unknownCostResultCount, 1);
    assert.ok(directSummaryB.cost.conservativeCostMicroUsd >= 1200);
    assert.ok(directSummaryB.latency.medianMs !== null);
    assert.ok(directSummaryB.latency.p95Ms !== null);

    // 4. Append-only manual grading audit + formula-prefix reason + idempotency + DB immutability
    const resultsRes = await appPool.query<{ id: string; verdict: string }>(
      `SELECT id, verdict FROM public.test_results WHERE run_id = $1 ORDER BY created_at ASC`,
      [runA.id],
    );
    const firstResult = resultsRes.rows[0]!;
    assert.equal(firstResult.verdict, "pass");

    const idemKey1 = `t16-grade-1-${randomUUID().slice(0, 8)}`;
    const grade1Payload = {
      verdict: "inconclusive",
      rubricVersion: "rubric-t16-manual-v1",
      reason: "=SUM(A1:A2) kiểm tra vô hiệu công thức CSV khi xuất",
    };
    const postGrade1 = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
        method: "POST",
        token: staffToken,
        csrf: staffCsrf,
        idempotencyKey: idemKey1,
        body: grade1Payload,
      }),
      { params: Promise.resolve({ id: firstResult.id }) },
    );
    assert.equal(postGrade1.status, 201);
    const audit1 = (
      (await postGrade1.json()) as { data: ManualGradingAuditDto }
    ).data;
    assert.equal(audit1.originalVerdict, "pass");
    assert.equal(audit1.manualVerdict, "inconclusive");
    assert.equal(audit1.actorId, staffId);

    // Idempotent replay with same key & payload returns 200 and same audit ID
    const replayGrade1 = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
        method: "POST",
        token: staffToken,
        csrf: staffCsrf,
        idempotencyKey: idemKey1,
        body: grade1Payload,
      }),
      { params: Promise.resolve({ id: firstResult.id }) },
    );
    assert.equal(replayGrade1.status, 200);
    const replayedAudit = (
      (await replayGrade1.json()) as { data: ManualGradingAuditDto }
    ).data;
    assert.equal(replayedAudit.id, audit1.id);

    // Same key with different payload returns 409 CONFLICT
    const conflictGrade1 = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
        method: "POST",
        token: staffToken,
        csrf: staffCsrf,
        idempotencyKey: idemKey1,
        body: {
          ...grade1Payload,
          verdict: "fail",
        },
      }),
      { params: Promise.resolve({ id: firstResult.id }) },
    );
    assert.equal(conflictGrade1.status, 409);

    // Append second audit entry with new key; original test_results.verdict stays 'pass'
    const postGrade2 = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
        method: "POST",
        token: staffToken,
        csrf: staffCsrf,
        idempotencyKey: `t16-grade-2-${randomUUID().slice(0, 8)}`,
        body: {
          verdict: "pass",
          rubricVersion: "rubric-t16-manual-v2",
          reason: "+CMD|' /C echo ok' xác nhận đạt sau đối chiếu oracle",
        },
      }),
      { params: Promise.resolve({ id: firstResult.id }) },
    );
    assert.equal(postGrade2.status, 201);

    const getGradings = await gradingsRoute.GET(
      makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
        token: staffToken,
      }),
      { params: Promise.resolve({ id: firstResult.id }) },
    );
    assert.equal(getGradings.status, 200);
    const gradingHistory = (
      (await getGradings.json()) as {
        data: {
          originalVerdict: string | null;
          audits: ManualGradingAuditDto[];
        };
      }
    ).data;
    assert.equal(gradingHistory.originalVerdict, "pass");
    assert.equal(gradingHistory.audits.length, 2);

    // Confirm test_results.verdict was never mutated and doan2_app cannot UPDATE/DELETE manual_grading_audits
    const checkTr = await appPool.query<{ verdict: string }>(
      `SELECT verdict FROM public.test_results WHERE id = $1`,
      [firstResult.id],
    );
    assert.equal(checkTr.rows[0]?.verdict, "pass");
    await assert.rejects(
      appPool.query(
        `UPDATE public.manual_grading_audits SET reason = 'tamper' WHERE id = $1`,
        [audit1.id],
      ),
    );
    await assert.rejects(
      appPool.query(`DELETE FROM public.manual_grading_audits WHERE id = $1`, [
        audit1.id,
      ]),
    );

    // 4b. Non-completed (error) test result must reject manual grading at both API/store and DB trigger layers
    const errorResultsRes = await appPool.query<{
      id: string;
      execution_status: string;
      verdict: string | null;
    }>(
      `SELECT id, execution_status, verdict
       FROM public.test_results
       WHERE run_id = $1 AND execution_status = 'error'`,
      [runB.id],
    );
    const errorResult = errorResultsRes.rows[0]!;
    assert.equal(errorResult.execution_status, "error");
    assert.equal(errorResult.verdict, null);

    const postErrorGrade = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${errorResult.id}/gradings`, {
        method: "POST",
        token: staffToken,
        csrf: staffCsrf,
        idempotencyKey: `t16-err-grade-${randomUUID().slice(0, 8)}`,
        body: {
          verdict: "pass",
          rubricVersion: "rubric-t16-manual-v1",
          reason: "Không được phép gán pass cho ca lỗi thực thi",
        },
      }),
      { params: Promise.resolve({ id: errorResult.id }) },
    );
    assert.equal(postErrorGrade.status, 422);

    await assert.rejects(
      adminPool.query(
        `INSERT INTO public.manual_grading_audits
           (test_result_id, run_id, actor_id, idempotency_key, request_sha256,
            original_verdict, manual_verdict, rubric_version, reason, created_at)
         VALUES ($1, $2, $3, $4, $5, NULL, 'pass', 'rubric-t16-manual-v1',
                 'Thử chèn trực tiếp vào DB cho ca lỗi', $6)`,
        [
          errorResult.id,
          runB.id,
          staffId,
          `t16-db-err-${randomUUID().slice(0, 8)}`,
          "f".repeat(64),
          now,
        ],
      ),
      /completed test result/i,
    );

    const jsonB = JSON.parse(
      (await exportRun(staffCtx, runB.id, "json", services)).body,
    ) as { rows: Array<Record<string, unknown>> };
    const exportedErrorRow = jsonB.rows.find(
      (r) => r.testResultId === errorResult.id,
    )!;
    assert.equal(exportedErrorRow.executionStatus, "error");
    assert.equal(exportedErrorRow.originalVerdict, null);
    assert.equal(exportedErrorRow.effectiveVerdict, null);

    // 5. Safe CSV & JSON exports via HTTP route and exportRun()
    const csvRes = await exportsRoute.GET(
      makeRequest(`/api/experiment-runs/${runA.id}/exports?format=csv`, {
        token: staffToken,
      }),
      { params: Promise.resolve({ id: runA.id }) },
    );
    assert.equal(csvRes.status, 200);
    assert.equal(csvRes.headers.get("content-type"), "text/csv; charset=utf-8");
    assert.equal(csvRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(csvRes.headers.get("cache-control"), "private, no-store");
    assert.match(
      csvRes.headers.get("content-disposition") ?? "",
      new RegExp(`attachment; filename="experiment-run-${runA.id}\\.csv"`),
    );
    const csvBody = await csvRes.text();
    const csvLines = csvBody.trimEnd().split("\r\n");
    assert.equal(csvLines[0], EXPORT_ALLOWLISTED_COLUMNS.join(","));
    assert.equal(csvLines.length, 3); // header + 2 smoke results
    // Latest manual reason starts with '+' -> neutralized with leading apostrophe
    assert.ok(csvBody.includes("\"'+" + "CMD|"));
    assert.equal(csvBody.includes(staffToken), false);
    assert.equal(csvBody.includes(staffTokenHash), false);
    assert.equal(csvBody.includes("postgresql://"), false);

    const jsonArtifact = await exportRun(staffCtx, runA.id, "json", services);
    const jsonParsed = JSON.parse(jsonArtifact.body) as {
      summary: RunSummaryDto;
      rows: Array<Record<string, unknown>>;
    };
    assert.equal(jsonParsed.rows.length, 2);
    assert.equal(jsonParsed.summary.counts.manualAuditCount, 2);
    assert.equal(jsonParsed.summary.counts.distinctAuditedResults, 1);
    for (const row of jsonParsed.rows) {
      assert.deepEqual(
        Object.keys(row).sort(),
        [...EXPORT_ALLOWLISTED_COLUMNS].sort(),
      );
    }

    // 6. Auth, Role, Origin, CSRF, and bad query guards
    assert.equal(
      (
        await summaryRoute.GET(
          makeRequest(`/api/experiment-runs/${runA.id}/summary`),
          { params: Promise.resolve({ id: runA.id }) },
        )
      ).status,
      401,
    );
    assert.equal(
      (
        await exportsRoute.GET(
          makeRequest(`/api/experiment-runs/${runA.id}/exports?format=csv`, {
            token: studentToken,
          }),
          { params: Promise.resolve({ id: runA.id }) },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await gradingsRoute.POST(
          makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
            method: "POST",
            token: studentToken,
            csrf: studentCsrf,
            idempotencyKey: `t16-stu-${randomUUID().slice(0, 8)}`,
            body: grade1Payload,
          }),
          { params: Promise.resolve({ id: firstResult.id }) },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await gradingsRoute.POST(
          makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
            method: "POST",
            token: staffToken,
            csrf: "wrong-csrf",
            idempotencyKey: `t16-csrf-${randomUUID().slice(0, 8)}`,
            body: grade1Payload,
          }),
          { params: Promise.resolve({ id: firstResult.id }) },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await gradingsRoute.POST(
          makeRequest(`/api/test-results/${firstResult.id}/gradings`, {
            method: "POST",
            token: staffToken,
            csrf: staffCsrf,
            origin: "https://evil.example",
            idempotencyKey: `t16-origin-${randomUUID().slice(0, 8)}`,
            body: grade1Payload,
          }),
          { params: Promise.resolve({ id: firstResult.id }) },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await exportsRoute.GET(
          makeRequest(`/api/experiment-runs/${runA.id}/exports?format=xlsx`, {
            token: staffToken,
          }),
          { params: Promise.resolve({ id: runA.id }) },
        )
      ).status,
      400,
    );
  } finally {
    const client = await adminPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      if (createdRunIds.length > 0) {
        await client.query(
          "DELETE FROM public.manual_grading_audits WHERE run_id = ANY($1::uuid[])",
          [createdRunIds],
        );
        await client.query(
          "DELETE FROM public.test_results WHERE run_id = ANY($1::uuid[])",
          [createdRunIds],
        );
        await client.query(
          "DELETE FROM public.experiment_attempts WHERE run_id = ANY($1::uuid[])",
          [createdRunIds],
        );
        await client.query(
          "DELETE FROM public.experiment_runs WHERE id = ANY($1::uuid[])",
          [createdRunIds],
        );
      }
      if (createdSuiteIds.length > 0) {
        await client.query(
          "DELETE FROM public.test_cases WHERE test_suite_version_id = ANY($1::uuid[])",
          [createdSuiteIds],
        );
        await client.query(
          "DELETE FROM public.test_suite_versions WHERE id = ANY($1::uuid[])",
          [createdSuiteIds],
        );
      }
      if (createdCorpusIds.length > 0) {
        await client.query(
          "DELETE FROM public.corpus_version_chunks WHERE corpus_version_id = ANY($1::uuid[])",
          [createdCorpusIds],
        );
        await client.query(
          "DELETE FROM public.corpus_versions WHERE id = ANY($1::uuid[])",
          [createdCorpusIds],
        );
      }
      if (createdConfigIds.length > 0) {
        await client.query(
          "DELETE FROM public.config_versions WHERE id = ANY($1::uuid[])",
          [createdConfigIds],
        );
      }
      if (createdDocIds.length > 0) {
        await client.query(
          `DELETE FROM public.chunks
           WHERE document_version_id IN (
             SELECT id FROM public.document_versions WHERE document_id = ANY($1::uuid[])
           )`,
          [createdDocIds],
        );
        await client.query(
          "DELETE FROM public.document_versions WHERE document_id = ANY($1::uuid[])",
          [createdDocIds],
        );
        await client.query(
          "DELETE FROM public.documents WHERE id = ANY($1::uuid[])",
          [createdDocIds],
        );
      }
      await client.query(
        "DELETE FROM public.auth_sessions WHERE token_hash = ANY($1::text[])",
        [[staffTokenHash, studentTokenHash]],
      );
      await client.query(
        "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
        [[staffId, studentId]],
      );
      await client.query("COMMIT");
    } catch (cleanupError) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error("Failed to clean up T16 exports integration test data", {
        cause: cleanupError,
      });
    } finally {
      client.release();
    }
    await appPool.end();
    await adminPool.end();
    await closePool();
    if (prevDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prevDatabaseUrl;
    }
  }
});
