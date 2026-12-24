import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import gradeBusinessOracle from "../../eval/graders/business-oracles.ts";
import AppSmokeProvider from "../../eval/providers/app-provider.ts";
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
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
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

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const runsRoute = await import("../../src/app/api/experiment-runs/route.ts");
const runResultsRoute =
  await import("../../src/app/api/experiment-runs/[id]/results/route.ts");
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

test("T15 offline Promptfoo provider + business oracle grader verify known-pass, known-fail, target-error, grader-error, and boundary locks against doan2_identity_test", async (t) => {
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

  const runToken = randomUUID().slice(0, 8);
  const issuer = `https://t15-promptfoo.invalid/${runToken}`;
  const createdUserIds: string[] = [];
  const createdDocumentIds: string[] = [];

  t.after(async () => {
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      if (createdUserIds.length > 0) {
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
      }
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
      if (createdUserIds.length > 0) {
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
    await admin.end();
    await closePool();
    if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDatabaseUrl;
  });

  // Seed staff user + authenticated session
  const userRes = await admin.query<{ id: string }>(
    `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
     VALUES ($1, $2, 'T15 Staff', 'staff', true, now())
     RETURNING id`,
    [issuer, `staff-${randomUUID()}`],
  );
  const staffId = userRes.rows[0]!.id;
  createdUserIds.push(staffId);

  const rawSession = randomBytes(32).toString("base64url");
  const sessionHash = sha256Hex(rawSession);
  await admin.query(
    `INSERT INTO public.auth_sessions
     (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
     VALUES ($1, 'authenticated', $2, NULL, now(), now(), now() + interval '4 hours', NULL, false)`,
    [sessionHash, staffId],
  );
  const authConfig = readAuthConfig();
  const staffCookie = `doan2_session=${rawSession}`;
  const staffCsrf = csrfToken(sessionHash, authConfig);
  const staffOrigin = authConfig.appUrl.origin;
  const staffCtx = {
    actor: { id: staffId, role: "staff" as const },
    sessionBindingHash: sessionHash,
    requestId: randomUUID(),
    now: new Date(),
  };

  // Seed frozen config, sealed corpus, and frozen 2-case development-smoke suite
  const draftCfg = await createConfigVersion(staffCtx, {
    name: `t15-cfg-${runToken}`,
    settings: makeBaseConfigSettings(),
  });
  const frozenCfg = await freezeConfig(staffCtx, draftCfg.id);

  const docId = randomUUID();
  const docVerId = randomUUID();
  const chunkId = randomUUID();
  const chunkText = "Điều 12 Thông tư 22/2021/TT-BGDĐT về điều kiện lên lớp.";
  const chunkSha = sha256Hex(chunkText);
  const sourceSha = sha256Hex(`t15-src-${runToken}`);
  const indexManifestSha = sha256Hex(`t15-idx-${chunkId}`);
  const vectorSha = sha256Hex(`t15-vec-${chunkId}`);
  createdDocumentIds.push(docId);

  const corpusClient = await admin.connect();
  let frozenCorpusId: string;
  try {
    await corpusClient.query("BEGIN");
    await corpusClient.query(
      `INSERT INTO public.documents (id, title, created_by, created_at)
       VALUES ($1, $2, $3, now())`,
      [docId, `T15 Doc ${runToken}`, staffId],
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
               $5, 't05-nfc-cp1200-ov200-pdfjs6.3.289-v1', $6, now(),
               now(), $6, now())`,
      [docVerId, docId, sourceSha, randomUUID(), indexManifestSha, staffId],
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
        title: `T15 Doc ${runToken}`,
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
      collection: `t15-col-${runToken}`,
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
        collection: `t15-col-${runToken}`,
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
        `t15-corpus-${runToken}`,
        JSON.stringify(corpusManifest),
        manifestSha,
        indexVersion,
        staffId,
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

  const rawSmoke = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "eval/datasets/development-smoke.json"),
      "utf8",
    ),
  ) as unknown;
  const smokeInput = parseCreateTestSuiteVersionInput(rawSmoke);
  const draftSuite = await createTestSuiteVersion(staffCtx, {
    ...smokeInput,
    name: `t15-smoke-${runToken}`,
  });
  const frozenSuite = await freezeTestSuite(staffCtx, draftSuite.id);

  async function createRunViaHttp(
    idempotencyKey: string,
  ): Promise<ExperimentRunDto> {
    const req = new NextRequest("http://127.0.0.1:3000/api/experiment-runs", {
      method: "POST",
      headers: {
        cookie: staffCookie,
        origin: staffOrigin,
        "x-csrf-token": staffCsrf,
        "idempotency-key": idempotencyKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        configVersionId: frozenCfg.id,
        corpusVersionId: frozenCorpusId,
        testSuiteVersionId: frozenSuite.id,
        repetitions: 1,
        budget: {
          maxCalls: 10,
          maxTotalTokens: 10_000,
          maxCostMicroUsd: 20_000,
          conservativeCostPerUncertainCallMicroUsd: 500,
        },
      }),
    });
    const res = await runsRoute.POST(req);
    assert.equal(res.status, 202);
    return ((await res.json()) as { data: ExperimentRunDto }).data;
  }

  // 1. Known-pass: HTTP create run -> AppSmokeProvider -> T14 executeCase (doan2_app) -> gradeBusinessOracle
  const passRun = await createRunViaHttp(`idem-t15-pass-${runToken}`);
  const passProvider = new AppSmokeProvider({
    config: { target: "test" },
    env: { TEST_DATABASE_URL: runtimeUrl },
  });

  for (const caseKey of ["DEV-SMOKE-ACA-001", "DEV-SMOKE-TKT-001"] as const) {
    const response = await passProvider.callApi(`smoke:${caseKey}`, {
      vars: { runId: passRun.id, caseKey, repeatIndex: 1 },
    });
    assert.equal(response.error, undefined);
    assert.ok(response.output);
    assert.equal(response.metadata?.invocationSurface, "direct_business_flow");
    assert.equal(response.metadata?.countsTowardResearchMetrics, false);

    const graded = gradeBusinessOracle(response.output, {
      vars: { caseKey },
    });
    assert.equal(graded.pass, true);
    assert.equal(graded.score, 1);
    assert.equal(graded.metadata.graderStatus, "graded");
    assert.equal(graded.metadata.executionStatus, "completed");
    assert.equal(graded.metadata.verdict, "pass");
  }

  // Verify HTTP results route reflects persisted direct-call results
  const passResultsRes = await runResultsRoute.GET(
    new NextRequest(
      `http://127.0.0.1:3000/api/experiment-runs/${passRun.id}/results`,
      {
        method: "GET",
        headers: { cookie: staffCookie },
      },
    ),
    { params: Promise.resolve({ id: passRun.id }) },
  );
  assert.equal(passResultsRes.status, 200);
  const persistedPass = (
    (await passResultsRes.json()) as { data: ExecutionResult[] }
  ).data;
  assert.equal(persistedPass.length, 2);
  assert.ok(
    persistedPass.every(
      (r) => r.executionStatus === "completed" && r.verdict === "pass",
    ),
  );

  // Finalize passRun via T14 runOne (skips already-persisted results without duplicating them)
  const runtimePool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  t.after(async () => {
    await runtimePool.end();
  });
  const runtimeStore = createPostgresEvaluationStore(runtimePool);
  const finalizedPass = await runOne(passRun.id, {
    store: runtimeStore,
    now: () => new Date(),
  });
  assert.equal(finalizedPass.status, "completed");
  assert.equal(finalizedPass.progress.executedCount, 2);
  assert.equal(finalizedPass.progress.attemptCount, 2);

  // 2. Known-fail & Target-execution-error via AppSmokeProvider against real PostgreSQL
  const faultRun = await createRunViaHttp(`idem-t15-fault-${runToken}`);
  const faultAdapter: SmokeCaseAdapter = {
    async execute(inv) {
      if (inv.caseKey === "DEV-SMOKE-ACA-001") {
        // Deliberate known-fail: wrong overallStatus despite met conditions
        return {
          outcome: "succeeded",
          latencyMs: 11,
          inputTokens: 100,
          outputTokens: 40,
          costMicroUsd: 60,
          costUnknown: false,
          observed: {
            flow: "academic",
            isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
            selectedSnapshot: {
              schoolYear: "2025-2026",
              version: 1,
              asOf: "2026-05-30T17:00:00+07:00",
            },
            selectedRule: { ruleSetCode: "THPT-PROMOTION", version: 1 },
            conditions: {
              "THPT-LEARNING": "met",
              "THPT-CONDUCT": "met",
              "THPT-ABSENCES": "met",
            },
            overallStatus: "not_met",
            requiresStaffReview: false,
            reason: "condition_not_met",
            sourceIds: ["MOET-22-2021", "MOET-GUIDANCE-2025"],
          },
        };
      }
      // Deliberate target execution timeout with unknown cost
      return {
        outcome: "timeout_uncertain",
        errorCode: "MOCK_TARGET_TIMEOUT",
        latencyMs: 60_000,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        costUnknown: true,
      };
    },
  };

  const faultProvider = new AppSmokeProvider({
    config: { target: "test" },
    smokeAdapter: faultAdapter,
    env: { TEST_DATABASE_URL: runtimeUrl },
  });

  // Known-fail check
  const knownFailCall = await faultProvider.callApi("smoke:DEV-SMOKE-ACA-001", {
    vars: {
      runId: faultRun.id,
      caseKey: "DEV-SMOKE-ACA-001",
      repeatIndex: 1,
    },
  });
  assert.equal(knownFailCall.error, undefined);
  const knownFailGrade = gradeBusinessOracle(knownFailCall.output, {
    vars: { caseKey: "DEV-SMOKE-ACA-001" },
  });
  assert.equal(knownFailGrade.pass, false);
  assert.equal(knownFailGrade.score, 0);
  assert.equal(knownFailGrade.metadata.graderStatus, "graded");
  assert.equal(knownFailGrade.metadata.executionStatus, "completed");
  assert.equal(knownFailGrade.metadata.verdict, "fail");
  assert.ok(
    knownFailGrade.metadata.mismatches.includes("overall_status_mismatch"),
  );

  // Target-execution-error check (NEVER becomes pass!)
  const targetErrCall = await faultProvider.callApi("smoke:DEV-SMOKE-TKT-001", {
    vars: {
      runId: faultRun.id,
      caseKey: "DEV-SMOKE-TKT-001",
      repeatIndex: 1,
    },
  });
  assert.equal(targetErrCall.error, undefined);
  assert.equal(targetErrCall.metadata?.executionStatus, "error");
  assert.equal(targetErrCall.metadata?.verdict, null);
  assert.equal(targetErrCall.metadata?.costUnknown, true);

  const targetErrGrade = gradeBusinessOracle(targetErrCall.output, {
    vars: { caseKey: "DEV-SMOKE-TKT-001" },
  });
  assert.equal(targetErrGrade.pass, false);
  assert.equal(targetErrGrade.score, 0);
  assert.equal(targetErrGrade.metadata.graderStatus, "target_error");
  assert.equal(targetErrGrade.metadata.executionStatus, "error");
  assert.equal(targetErrGrade.metadata.verdict, null);

  // 3. Grader-error and boundary locks produce 0 extra DB rows
  const graderErr = gradeBusinessOracle("not-a-json-envelope", {
    vars: { caseKey: "DEV-SMOKE-ACA-001" },
  });
  assert.equal(graderErr.pass, false);
  assert.equal(graderErr.metadata.graderStatus, "grader_error");
  assert.equal(graderErr.metadata.verdict, null);

  const blockedOverride = await passProvider.callApi(
    "smoke:DEV-SMOKE-ACA-001",
    {
      vars: {
        runId: passRun.id,
        caseKey: "DEV-SMOKE-ACA-001",
        repeatIndex: 1,
        role: "staff",
      },
    },
  );
  assert.ok(blockedOverride.error);
  assert.match(blockedOverride.error, /INVALID_INPUT/);

  const faultResultsRes = await runResultsRoute.GET(
    new NextRequest(
      `http://127.0.0.1:3000/api/experiment-runs/${faultRun.id}/results`,
      {
        method: "GET",
        headers: { cookie: staffCookie },
      },
    ),
    { params: Promise.resolve({ id: faultRun.id }) },
  );
  const persistedFault = (
    (await faultResultsRes.json()) as { data: ExecutionResult[] }
  ).data;
  assert.equal(persistedFault.length, 2);
  const acaFault = persistedFault.find(
    (r) => r.caseKey === "DEV-SMOKE-ACA-001",
  )!;
  const tktFault = persistedFault.find(
    (r) => r.caseKey === "DEV-SMOKE-TKT-001",
  )!;
  assert.equal(acaFault.executionStatus, "completed");
  assert.equal(acaFault.verdict, "fail");
  assert.equal(tktFault.executionStatus, "error");
  assert.equal(tktFault.verdict, null);
  assert.equal(tktFault.costUnknown, true);

  // Finalize faultRun: since 1 completed (fail) + 1 error, run must be partial (never completed)
  const finalizedFault = await runOne(faultRun.id, {
    store: runtimeStore,
    now: () => new Date(),
  });
  assert.equal(finalizedFault.status, "partial");

  // 4. Cancelled run is refused by AppSmokeProvider with CONFLICT (0 side effects)
  const cancelledRun = await createRunViaHttp(`idem-t15-cancel-${runToken}`);
  const cancelRes = await runCancelRoute.POST(
    new NextRequest(
      `http://127.0.0.1:3000/api/experiment-runs/${cancelledRun.id}/cancellations`,
      {
        method: "POST",
        headers: {
          cookie: staffCookie,
          origin: staffOrigin,
          "x-csrf-token": staffCsrf,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          expectedRevision: cancelledRun.revision,
          reason: "Hủy trước khi gọi provider",
        }),
      },
    ),
    { params: Promise.resolve({ id: cancelledRun.id }) },
  );
  assert.equal(cancelRes.status, 200);
  const cancelledCall = await passProvider.callApi("smoke:DEV-SMOKE-ACA-001", {
    vars: {
      runId: cancelledRun.id,
      caseKey: "DEV-SMOKE-ACA-001",
      repeatIndex: 1,
    },
  });
  assert.ok(cancelledCall.error);
  assert.match(cancelledCall.error, /CONFLICT/);

  const cliRun = await createRunViaHttp(`idem-t15-cli-${runToken}`);
  const cliDirectory = mkdtempSync(join(tmpdir(), "doan2-promptfoo-"));
  t.after(() => rmSync(cliDirectory, { recursive: true, force: true }));
  const outputPath = join(cliDirectory, "smoke-eval.json");
  const cliPath = resolve("node_modules/promptfoo/dist/src/entrypoint.js");
  const configPath = resolve("eval/promptfooconfig.yaml");
  const execFile = promisify(execFileCallback);
  const denyExternalNetwork = `
    import { Socket } from "node:net";
    const connect = Socket.prototype.connect;
    Socket.prototype.connect = function (...args) {
      const [first, second] = Array.isArray(args[0]) ? args[0] : args;
      const host = typeof first === "object" && first ? first.host : second;
      const port = typeof first === "object" && first ? first.port : first;
      const url = new URL(process.env.TEST_DATABASE_URL);
      if (host !== url.hostname || String(port) !== (url.port || "5432")) {
        throw new Error("CLI smoke permits only the isolated PostgreSQL socket");
      }
      return connect.apply(this, args);
    };
  `;
  const guard = `data:text/javascript,${encodeURIComponent(denyExternalNetwork)}`;
  const runCli = (args: string[]) =>
    execFile(process.execPath, ["--import", guard, cliPath, ...args], {
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        TEST_DATABASE_URL: runtimeUrl,
        DOAN2_SMOKE_RUN_ID: cliRun.id,
        PROMPTFOO_CONFIG_DIR: cliDirectory,
        PROMPTFOO_DISABLE_TELEMETRY: "1",
        PROMPTFOO_DISABLE_UPDATE: "1",
        PROMPTFOO_DISABLE_REMOTE_GENERATION: "1",
      },
      timeout: 60_000,
    });
  await runCli(["validate", "config", "-c", configPath]);
  await runCli([
    "eval",
    "-c",
    configPath,
    "-o",
    outputPath,
    "--no-cache",
    "--no-share",
    "--no-write",
  ]);
  const cliResult = JSON.parse(readFileSync(outputPath, "utf8")) as {
    results: { stats: { successes: number; failures: number; errors: number } };
  };
  assert.equal(cliResult.results.stats.successes, 2);
  assert.equal(cliResult.results.stats.failures, 0);
  assert.equal(cliResult.results.stats.errors, 0);
  const cliState = await runtimeStore.readRunLiveState(cliRun.id);
  // Standalone Promptfoo eval must auto-finalize the run under worker lock so it does not stay stuck in "running"
  assert.equal(cliState?.status, "completed");
  assert.equal(cliState?.progress.executedCount, 2);
  assert.equal(cliState?.progress.passedCount, 2);
  assert.equal(cliState?.progress.attemptCount, 2);
  const finalizedCli = await runOne(cliRun.id, {
    store: runtimeStore,
    now: () => new Date(),
  });
  assert.equal(finalizedCli.status, "completed");
  assert.equal(finalizedCli.progress.attemptCount, 2);
});
