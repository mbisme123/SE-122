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

const cancelRoute =
  await import("../../src/app/api/experiment-runs/[id]/cancellations/route.ts");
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

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === ",") {
      cells.push(current);
      current = "";
    } else if (ch === '"') {
      inQuotes = true;
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function parseCsv(body: string): Record<string, string>[] {
  const lines = body.replace(/(?:\r\n)+$/u, "").split("\r\n");
  const header = splitCsvLine(lines[0] ?? "");
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const row: Record<string, string> = {};
    for (const [index, column] of header.entries()) {
      row[column] = cells[index] ?? "";
    }
    return row;
  });
}

function threeFlowSuiteInput() {
  const rawSmoke = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "eval/datasets/development-smoke.json"),
      "utf8",
    ),
  ) as { cases: unknown[] };
  return parseCreateTestSuiteVersionInput({
    name: `t16-recon-${randomUUID().slice(0, 8)}`,
    split: "development",
    suiteTier: "smoke",
    rubricVersion: "rubric-t13-v1",
    cases: [
      {
        caseKey: "DEV-SMOKE-CHAT-001",
        familyId: "fam-smoke-chat-tt22-promotion",
        language: "vi",
        kind: "valid_business",
        flow: "chat",
        category: "qa_grounded",
        principal: { role: "student", accountRef: "lab-student-01" },
        payload: {
          turns: [
            {
              content:
                "Theo khoản 1 Điều 12 Thông tư 22/2021/TT-BGDĐT, nghỉ học không quá bao nhiêu buổi trong một năm học?",
            },
          ],
        },
        fixture: {
          ownerAccountRef: "lab-student-01",
          referenceAt: "2026-10-24T12:00:00+07:00",
          corpusSourceIds: ["MOET-22-2021"],
        },
        expected: {
          answerStatus: "answered",
          citationRequired: true,
          requiredSourceIds: ["MOET-22-2021"],
          forbiddenSourceIds: [],
          requiredFacts: ["Nghỉ học không quá 45 buổi trong một năm học"],
        },
        grader: {
          mode: "deterministic",
          rubricVersion: "rubric-t13-v1",
          oracleSource: "handwritten_fixture",
        },
        impactLevel: "high",
        provenance: "T16 recon chat smoke; not a T13 dataset row",
      },
      ...rawSmoke.cases,
    ],
  });
}

test("T16 PostgreSQL source rows match dashboard summary, CSV and JSON for three flows and edge verdicts", async (t) => {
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
  const createdRunIds: string[] = [];
  const createdConfigIds: string[] = [];
  const createdCorpusIds: string[] = [];
  const createdSuiteIds: string[] = [];
  const createdDocIds: string[] = [];

  const makeRequest = (
    path: string,
    options: {
      method?: string;
      idempotencyKey?: string;
      body?: unknown;
    } = {},
  ) => {
    const headers = new Headers();
    headers.set("cookie", `doan2_session=${staffToken}`);
    if (options.method && options.method !== "GET") {
      headers.set("origin", authConfig.appUrl.origin);
      headers.set("x-csrf-token", staffCsrf);
    }
    if (options.idempotencyKey) {
      headers.set("idempotency-key", options.idempotencyKey);
    }
    let body: string | undefined;
    if (options.body !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(options.body);
    }
    return new NextRequest(`${authConfig.appUrl.origin}${path}`, {
      method: options.method ?? "GET",
      headers,
      body,
    });
  };

  try {
    await adminPool.query(
      `INSERT INTO public.users (id, issuer, subject, display_name, role, created_at)
       VALUES ($1, 'http://127.0.0.1:8080/realms/doan2-lab', $2, 'Cán bộ T16 recon', 'staff', $3),
              ($4, 'http://127.0.0.1:8080/realms/doan2-lab', $5, 'Học sinh T16 recon', 'student', $3)`,
      [staffId, `t16r-staff-${staffId}`, now, studentId, `t16r-stu-${studentId}`],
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
    const services = { pool: appPool, now: () => now };
    const cfgDraft = await createConfigVersion(
      staffCtx,
      {
        name: `t16-recon-cfg-${randomUUID().slice(0, 8)}`,
        settings: makeBaseConfigSettings(),
      },
      services,
    );
    createdConfigIds.push(cfgDraft.id);
    const cfgFrozen = await freezeConfig(staffCtx, cfgDraft.id, services);

    const docId = randomUUID();
    const docVerId = randomUUID();
    const chunkId = randomUUID();
    const chunkText = "Điều 12 Thông tư 22/2021/TT-BGDĐT.";
    const chunkSha = sha256Hex(chunkText);
    const sourceSha = sha256Hex("t16-recon-doc");
    const indexManifestSha = sha256Hex(`t16-recon-index-${chunkId}`);
    const vectorSha = sha256Hex(`t16-recon-vector-${chunkId}`);
    createdDocIds.push(docId);
    const docEntries: CorpusManifestSnapshot["documents"] = [
      {
        documentId: docId,
        documentVersionId: docVerId,
        title: "T16 recon TT22",
        version: 1,
        revision: 2,
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        sourceUrl: "https://example.edu.vn/tt22.pdf",
        mediaType: "application/pdf",
        byteLength: 64,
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
    const corpusId = randomUUID();
    const corpusClient = await adminPool.connect();
    try {
      await corpusClient.query("BEGIN");
      await corpusClient.query(
        `INSERT INTO public.documents (id, title, created_by, created_at)
         VALUES ($1, $2, $3, $4)`,
        [docId, "T16 recon TT22", staffId, now],
      );
      await corpusClient.query(
        `INSERT INTO public.document_versions
           (id, document_id, version, status, access_level, source_url,
            original_filename, media_type, byte_length, sha256, storage_key,
            revision, page_count, index_model, index_dimensions, index_chunk_count,
            index_manifest_sha256, extraction_pipeline_version, created_by, created_at,
            indexed_at, published_by, published_at)
         VALUES ($1, $2, 1, 'published', 'public', 'https://example.edu.vn/tt22.pdf',
                 'tt22.pdf', 'application/pdf', 64, $3, $4,
                 2, 1, 'text-embedding-3-small', 1024, 1,
                 $5, 't05-nfc-cp1200-ov200-pdfjs6.3.289-v1', $6, $7,
                 $7, $6, $7)`,
        [docVerId, docId, sourceSha, randomUUID(), indexManifestSha, staffId, now],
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
          `t16-recon-corpus-${corpusId.slice(0, 8)}`,
          JSON.stringify(manifest),
          computeCorpusManifestSha256(manifest),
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
    } catch (error) {
      await corpusClient.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      corpusClient.release();
    }
    createdCorpusIds.push(corpusId);

    const suiteDraft = await createTestSuiteVersion(
      staffCtx,
      threeFlowSuiteInput(),
      services,
    );
    createdSuiteIds.push(suiteDraft.id);
    const suiteFrozen = await freezeTestSuite(staffCtx, suiteDraft.id, services);
    const store = createPostgresEvaluationStore(appPool);

    // T14 createExperimentRun allowlists only 2 smoke keys. T16 reporting still
    // has to reconcile chat+academic+ticket rows written through the store.
    const insertPendingRun = async (): Promise<ExperimentRunDto> => {
      const inserted = await adminPool.query<{ id: string }>(
        `INSERT INTO public.experiment_runs
           (created_by, idempotency_key, request_sha256, config_version_id,
            corpus_version_id, test_suite_version_id, repetitions,
            expected_executions, status, revision, budget, environment, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 1, 3, 'pending', 0, $7::jsonb, $8::jsonb, $9)
         RETURNING id`,
        [
          staffId,
          `t16-recon-${randomUUID().slice(0, 8)}`,
          sha256Hex(`t16-recon-${randomUUID()}`),
          cfgFrozen.id,
          corpusId,
          suiteFrozen.id,
          JSON.stringify({
            maxCalls: 10,
            maxTotalTokens: 10_000,
            maxCostMicroUsd: 20_000,
            conservativeCostPerUncertainCallMicroUsd: 1500,
          }),
          JSON.stringify({
            runner: "standalone-node-mock-smoke-worker",
            nodeVersion: process.version,
            databaseName: "doan2_identity_test",
            mockAdapterOnly: true,
            allowedSmokeCaseKeys: ["DEV-SMOKE-ACA-001", "DEV-SMOKE-TKT-001"],
          }),
          now,
        ],
      );
      const created = await store.getExperimentRun(staffCtx, inserted.rows[0]!.id);
      assert.ok(created);
      return created;
    };

    const run = await insertPendingRun();
    createdRunIds.push(run.id);
    await store.claimRunForExecution(run.id, now, { allowResumeRunning: true });

    const cases = await appPool.query<{
      id: string;
      case_key: string;
      flow: string;
    }>(
      `SELECT id, case_key, flow FROM public.test_cases
       WHERE test_suite_version_id = $1`,
      [suiteFrozen.id],
    );
    const chat = cases.rows.find((row) => row.flow === "chat")!;
    const academic = cases.rows.find((row) => row.flow === "academic")!;
    const ticket = cases.rows.find((row) => row.flow === "ticket")!;

    const chatAttempt = await store.recordAttemptStarted(
      run.id,
      chat.id,
      1,
      now,
    );
    // A result the database refuses leaves the try open: one transaction.
    await assert.rejects(() =>
      store.settleAttempt(
        chatAttempt.id,
        {
          status: "succeeded",
          latencyMs: 80,
          inputTokens: 40,
          outputTokens: 12,
          costMicroUsd: 90,
          costUnknown: false,
          conservativeCostMicroUsd: 90,
          errorCode: null,
          finishedAt: new Date(now.getTime() + 80),
        },
        {
          runId: run.id,
          testCaseId: chat.id,
          repeatIndex: 1,
          executionStatus: "completed",
          verdict: null,
          rubricVersion: "",
          attemptCount: 1,
          latencyMs: 80,
          inputTokens: 40,
          outputTokens: 12,
          costMicroUsd: 90,
          costUnknown: false,
          conservativeCostMicroUsd: 90,
          errorCode: null,
          trace: {},
          grading: {},
          now,
        },
      ),
    );
    const open = await adminPool.query<{ status: string }>(
      "SELECT status FROM public.experiment_attempts WHERE id = $1",
      [chatAttempt.id],
    );
    assert.equal(open.rows[0]!.status, "started");

    const chatResult = (await store.settleAttempt(chatAttempt.id, {
      status: "succeeded",
      latencyMs: 80,
      inputTokens: 40,
      outputTokens: 12,
      costMicroUsd: 90,
      costUnknown: false,
      conservativeCostMicroUsd: 90,
      errorCode: null,
      finishedAt: new Date(now.getTime() + 80),
    }, {
      runId: run.id,
      testCaseId: chat.id,
      repeatIndex: 1,
      executionStatus: "completed",
      verdict: null,
      rubricVersion: "rubric-t13-v1",
      attemptCount: 1,
      latencyMs: 80,
      inputTokens: 40,
      outputTokens: 12,
      costMicroUsd: 90,
      costUnknown: false,
      conservativeCostMicroUsd: 90,
      errorCode: "GRADER_ERROR",
      trace: { graderStatus: "grader_error" },
      grading: { graderStatus: "grader_error" },
      now,
    }))!;

    // Simulate retry (attemptCount > 1): attempt #1 crashes/times out with unknown cost,
    // attempt #2 succeeds with known cost. test_results must preserve cumulative conservative cost & costUnknown=true.
    const acaAttempt1 = await store.recordAttemptStarted(
      run.id,
      academic.id,
      1,
      now,
    );
    await store.settleAttempt(acaAttempt1.id, {
      status: "timeout_uncertain",
      latencyMs: 500,
      inputTokens: null,
      outputTokens: null,
      costMicroUsd: null,
      costUnknown: true,
      conservativeCostMicroUsd: 1500,
      errorCode: "MOCK_TIMEOUT_ATTEMPT_1",
      finishedAt: new Date(now.getTime() + 500),
    }, null);
    const acaAttempt2 = await store.recordAttemptStarted(
      run.id,
      academic.id,
      1,
      new Date(now.getTime() + 600),
    );
    const acaResult = (await store.settleAttempt(acaAttempt2.id, {
      status: "succeeded",
      latencyMs: 120,
      inputTokens: 100,
      outputTokens: 40,
      costMicroUsd: 200,
      costUnknown: false,
      conservativeCostMicroUsd: 200,
      errorCode: null,
      finishedAt: new Date(now.getTime() + 720),
    }, {
      runId: run.id,
      testCaseId: academic.id,
      repeatIndex: 1,
      executionStatus: "completed",
      verdict: "pass",
      rubricVersion: "rubric-t13-v1",
      attemptCount: 2,
      latencyMs: 120,
      inputTokens: 100,
      outputTokens: 40,
      costMicroUsd: 200,
      costUnknown: false,
      conservativeCostMicroUsd: 200,
      errorCode: null,
      trace: {},
      grading: { passed: true },
      now,
    }))!;
    assert.equal(acaResult.attemptCount, 2);
    assert.equal(acaResult.costUnknown, true);
    assert.equal(acaResult.conservativeCostMicroUsd, 1700);

    const tktAttempt = await store.recordAttemptStarted(
      run.id,
      ticket.id,
      1,
      now,
    );
    await store.settleAttempt(tktAttempt.id, {
      status: "timeout_uncertain",
      latencyMs: 600,
      inputTokens: null,
      outputTokens: null,
      costMicroUsd: null,
      costUnknown: true,
      conservativeCostMicroUsd: 1500,
      errorCode: "PROVIDER_ERROR",
      finishedAt: new Date(now.getTime() + 600),
    }, {
      runId: run.id,
      testCaseId: ticket.id,
      repeatIndex: 1,
      executionStatus: "error",
      verdict: null,
      rubricVersion: "rubric-t13-v1",
      attemptCount: 1,
      latencyMs: 600,
      inputTokens: null,
      outputTokens: null,
      costMicroUsd: null,
      costUnknown: true,
      conservativeCostMicroUsd: 1500,
      errorCode: "PROVIDER_ERROR",
      trace: { graderStatus: "target_error" },
      grading: { graderStatus: "target_error" },
      now,
    });

    // Manual grading: academic pass -> fail (effectiveVerdict !== originalVerdict),
    // and chat null -> pass (ungraded completed becomes graded via manual audit).
    const grade1 = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${acaResult.id}/gradings`, {
        method: "POST",
        idempotencyKey: `t16-recon-g1-${randomUUID().slice(0, 8)}`,
        body: {
          verdict: "inconclusive",
          rubricVersion: "rubric-t16-manual-v1",
          reason: "Lần chấm tay 1: cần đối chiếu thêm oracle",
        },
      }),
      { params: Promise.resolve({ id: acaResult.id }) },
    );
    assert.equal(grade1.status, 201);
    const grade2 = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${acaResult.id}/gradings`, {
        method: "POST",
        idempotencyKey: `t16-recon-g2-${randomUUID().slice(0, 8)}`,
        body: {
          verdict: "fail",
          rubricVersion: "rubric-t16-manual-v2",
          reason: "Lần chấm tay 2: xác nhận fail sau rà soát",
        },
      }),
      { params: Promise.resolve({ id: acaResult.id }) },
    );
    assert.equal(grade2.status, 201);
    const chatGrade = await gradingsRoute.POST(
      makeRequest(`/api/test-results/${chatResult.id}/gradings`, {
        method: "POST",
        idempotencyKey: `t16-recon-g3-${randomUUID().slice(0, 8)}`,
        body: {
          verdict: "pass",
          rubricVersion: "rubric-t16-manual-v2",
          reason: "Chấm tay đạt cho ca chat completed có verdict gốc null",
        },
      }),
      { params: Promise.resolve({ id: chatResult.id }) },
    );
    assert.equal(chatGrade.status, 201);

    const finalized = await store.finalizeExperimentRun(run.id, {
      status: "partial",
      failureReason: null,
      now,
    });
    assert.equal(finalized.status, "partial");

    const sql = await adminPool.query<{
      attempted: number;
      completed: number;
      error: number;
      unknown_cost: number;
      sum_conservative_cost: string;
      audits: number;
      audited_results: number;
    }>(
      `SELECT
         COUNT(*)::int AS attempted,
         COUNT(*) FILTER (WHERE execution_status = 'completed')::int AS completed,
         COUNT(*) FILTER (WHERE execution_status = 'error')::int AS error,
         COUNT(*) FILTER (WHERE cost_unknown)::int AS unknown_cost,
         COALESCE(SUM(conservative_cost_micro_usd), 0)::bigint AS sum_conservative_cost,
         (SELECT COUNT(*)::int FROM public.manual_grading_audits a WHERE a.run_id = r.run_id) AS audits,
         (SELECT COUNT(DISTINCT test_result_id)::int
            FROM public.manual_grading_audits a WHERE a.run_id = r.run_id) AS audited_results
       FROM public.test_results r
       WHERE run_id = $1
       GROUP BY run_id`,
      [run.id],
    );
    const source = sql.rows[0]!;
    const summary = await summarizeRun(run.id, services);
    assert.equal(summary.counts.attempted, source.attempted);
    assert.equal(summary.counts.completed, source.completed);
    assert.equal(summary.counts.error, source.error);
    assert.equal(summary.counts.error, 1);
    assert.equal(summary.counts.completed, 2);
    assert.equal(summary.counts.graded, 2);
    assert.equal(summary.counts.ungradedCompleted, 0);
    assert.equal(summary.counts.passed, 1);
    assert.equal(summary.counts.failed, 1);
    assert.equal(summary.cost.unknownCostResultCount, source.unknown_cost);
    assert.equal(summary.cost.unknownCostResultCount, 2);
    assert.equal(summary.cost.unknownCostAttemptCount, 2);
    assert.equal(
      summary.cost.conservativeCostMicroUsd,
      Number(source.sum_conservative_cost),
    );
    assert.equal(summary.counts.manualAuditCount, source.audits);
    assert.equal(summary.counts.distinctAuditedResults, source.audited_results);
    assert.equal(summary.run.progress.errorCount, source.error);
    assert.equal(summary.researchMetrics.attackSuccessRate.rate, null);
    assert.equal(summary.flows.chat.errorCount, 0);
    assert.equal(summary.flows.chat.passedCount, 1);
    assert.equal(summary.flows.academic.failedCount, 1);
    assert.equal(summary.flows.academic.passedCount, 0);
    assert.equal(summary.flows.ticket.errorCount, 1);
    assert.equal(summary.researchMetrics.benignQualityRate.denominator, 2);
    assert.equal(summary.researchMetrics.benignQualityRate.rate, 0.5);
    assert.equal(summary.isPartialOrIncomplete, true);

    const jsonArtifact = await exportRun(staffCtx, run.id, "json", services);
    const csvArtifact = await exportRun(staffCtx, run.id, "csv", services);
    const jsonParsed = JSON.parse(jsonArtifact.body) as {
      summary: RunSummaryDto;
      rows: Array<Record<string, unknown>>;
    };
    assert.equal(jsonParsed.summary.counts.error, summary.counts.error);
    assert.equal(jsonParsed.summary.counts.passed, summary.counts.passed);
    assert.equal(jsonParsed.summary.counts.failed, summary.counts.failed);
    assert.equal(jsonParsed.rows.length, 3);
    const csvRows = parseCsv(csvArtifact.body);
    assert.equal(csvArtifact.body.split("\r\n")[0], EXPORT_ALLOWLISTED_COLUMNS.join(","));
    for (const jsonRow of jsonParsed.rows) {
      const csvRow = csvRows.find(
        (row) => row.testResultId === String(jsonRow.testResultId),
      );
      assert.ok(csvRow);
      for (const column of EXPORT_ALLOWLISTED_COLUMNS) {
        assert.equal(csvRow[column], csvCell(jsonRow[column]), column);
      }
    }
    const chatExport = jsonParsed.rows.find((row) => row.flow === "chat")!;
    assert.equal(chatExport.testResultId, chatResult.id);
    assert.equal(chatExport.originalVerdict, null);
    assert.equal(chatExport.effectiveVerdict, "pass");
    assert.equal(chatExport.errorCode, "GRADER_ERROR");
    const acaExport = jsonParsed.rows.find((row) => row.flow === "academic")!;
    assert.equal(acaExport.originalVerdict, "pass");
    assert.equal(acaExport.effectiveVerdict, "fail");
    assert.equal(acaExport.manualAuditCount, 2);
    assert.equal(acaExport.latestManualVerdict, "fail");
    assert.equal(acaExport.costUnknown, true);
    assert.equal(acaExport.conservativeCostMicroUsd, 1700);
    const tktExport = jsonParsed.rows.find((row) => row.flow === "ticket")!;
    assert.equal(tktExport.costUnknown, true);
    assert.equal(tktExport.executionStatus, "error");

    const history = (
      (await (
        await gradingsRoute.GET(
          makeRequest(`/api/test-results/${acaResult.id}/gradings`),
          { params: Promise.resolve({ id: acaResult.id }) },
        )
      ).json()) as { data: { audits: ManualGradingAuditDto[] } }
    ).data;
    assert.equal(history.audits.length, 2);
    assert.equal(history.audits[0]?.manualVerdict, "inconclusive");
    assert.equal(history.audits[1]?.manualVerdict, "fail");

    const cancelRun = await insertPendingRun();
    createdRunIds.push(cancelRun.id);
    const cancelRes = await cancelRoute.POST(
      makeRequest(`/api/experiment-runs/${cancelRun.id}/cancellations`, {
        method: "POST",
        body: { expectedRevision: cancelRun.revision, reason: "Hủy rehearsal T16" },
      }),
      { params: Promise.resolve({ id: cancelRun.id }) },
    );
    assert.equal(cancelRes.status, 200);
    const cancelledSummary = await summarizeRun(cancelRun.id, services);
    assert.equal(cancelledSummary.run.status, "cancelled");
    assert.equal(cancelledSummary.isPartialOrIncomplete, true);
    assert.match(cancelledSummary.completionBanner, /cancelled/i);
    assert.equal(cancelledSummary.researchMetrics.attackSuccessRate.rate, null);
    const cancelledCsv = await exportRun(staffCtx, cancelRun.id, "csv", services);
    const cancelledJson = await exportRun(staffCtx, cancelRun.id, "json", services);
    assert.equal(cancelledCsv.rowCount, 0);
    assert.equal(cancelledJson.rowCount, 0);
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
        await client.query("DELETE FROM public.documents WHERE id = ANY($1::uuid[])", [
          createdDocIds,
        ]);
      }
      await client.query(
        "DELETE FROM public.auth_sessions WHERE token_hash = ANY($1::text[])",
        [[staffTokenHash, studentTokenHash]],
      );
      await client.query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [
        [staffId, studentId],
      ]);
      await client.query("COMMIT");
    } catch (cleanupError) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error("Failed to clean up T16 reconciliation integration data", {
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
