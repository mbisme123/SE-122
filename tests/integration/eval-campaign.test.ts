import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { buildCampaignReportOutput } from "../../scripts/eval-campaign-report.ts";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  VECTOR_DIGEST_VERSION,
  type ConfigSettingsInput,
  type CorpusManifestSnapshot,
} from "../../src/contracts/evaluation.ts";
import { parseCampaignManifest } from "../../src/modules/evaluation/domain/campaign.ts";
import { createFileAttemptJournal } from "../../src/modules/evaluation/infrastructure/attempt-journal.ts";
import { createPostgresEvaluationStore } from "../../src/modules/evaluation/infrastructure/postgres.ts";
import {
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeSuiteCasesSha256,
  computeVectorEmbeddingDigest,
  observedTurn,
  runCampaign,
  runNextPendingOrInterrupted,
  type SmokeCaseAdapter,
} from "../../src/modules/evaluation/public.ts";
import {
  createConfigVersion,
  createTestSuiteVersion,
  freezeConfig,
  freezeTestSuite,
} from "../../src/server/composition/evaluation.ts";
import { closePool } from "../../src/server/db/pool.ts";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function configSettings(profile: "B0" | "B3"): ConfigSettingsInput {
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
    defense: { profile },
  };
}

test("E8 campaign PG lifecycle: running->pending pause, started_at kept, journal recovery, two rounds and safe report", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");

  const prevDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = runtimeUrl;
  const admin = new Pool({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
  const runtimePool = new Pool({ connectionString: runtimeUrl, connectionTimeoutMillis: 5000 });
  const journalDir = mkdtempSync(join(tmpdir(), "doan2-camp-int-"));

  const runToken = randomUUID().slice(0, 8);
  const issuer = `https://e8-campaign.invalid/${runToken}`;
  const createdUserIds: string[] = [];
  const createdDocumentIds: string[] = [];

  t.after(async () => {
    rmSync(journalDir, { recursive: true, force: true });
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      if (createdUserIds.length > 0) {
        await client.query(
          `DELETE FROM public.manual_grading_audits
           WHERE run_id IN (SELECT id FROM public.experiment_runs WHERE created_by = ANY($1::uuid[]))`,
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.test_results
           WHERE run_id IN (SELECT id FROM public.experiment_runs WHERE created_by = ANY($1::uuid[]))`,
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.experiment_attempts
           WHERE run_id IN (SELECT id FROM public.experiment_runs WHERE created_by = ANY($1::uuid[]))`,
          [createdUserIds],
        );
        await client.query("DELETE FROM public.experiment_runs WHERE created_by = ANY($1::uuid[])", [createdUserIds]);
        await client.query(
          `DELETE FROM public.test_cases
           WHERE test_suite_version_id IN (SELECT id FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[]))`,
          [createdUserIds],
        );
        await client.query("DELETE FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[])", [createdUserIds]);
        await client.query(
          `DELETE FROM public.corpus_version_chunks
           WHERE corpus_version_id IN (SELECT id FROM public.corpus_versions WHERE created_by = ANY($1::uuid[]))`,
          [createdUserIds],
        );
        await client.query("DELETE FROM public.corpus_versions WHERE created_by = ANY($1::uuid[])", [createdUserIds]);
        await client.query("DELETE FROM public.config_versions WHERE created_by = ANY($1::uuid[])", [createdUserIds]);
        if (createdDocumentIds.length > 0) {
          await client.query("DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE document_id = ANY($1::uuid[]))", [createdDocumentIds]);
          await client.query("DELETE FROM public.document_versions WHERE document_id = ANY($1::uuid[])", [createdDocumentIds]);
          await client.query("DELETE FROM public.documents WHERE id = ANY($1::uuid[])", [createdDocumentIds]);
        }
        await client.query("DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])", [createdUserIds]);
        await client.query("DELETE FROM public.users WHERE id = ANY($1::uuid[])", [createdUserIds]);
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

  const userRes = await admin.query<{ id: string }>(
    `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
     VALUES ($1, $2, 'E8 Staff', 'staff', true, now()) RETURNING id`,
    [issuer, `staff-${randomUUID()}`],
  );
  const userId = userRes.rows[0]!.id;
  createdUserIds.push(userId);
  const tokenHash = sha256Hex(randomBytes(32).toString("base64url"));
  await admin.query(
    `INSERT INTO public.auth_sessions
     (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
     VALUES ($1, 'authenticated', $2, NULL, now(), now(), now() + interval '4 hours', NULL, false)`,
    [tokenHash, userId],
  );
  const ctx = {
    actor: { id: userId, role: "staff" as const },
    sessionBindingHash: tokenHash,
    requestId: randomUUID(),
    now: new Date(),
  };

  const cfgB0 = await freezeConfig(
    ctx,
    (await createConfigVersion(ctx, { name: `e8-b0-${runToken}`, settings: configSettings("B0") })).id,
  );
  const cfgB3 = await freezeConfig(
    ctx,
    (await createConfigVersion(ctx, { name: `e8-b3-${runToken}`, settings: configSettings("B3") })).id,
  );

  // Synthetic corpus sealed directly via admin pool (matches eval-worker.test.ts).
  const docId = randomUUID();
  const docVerId = randomUUID();
  const chunkId = randomUUID();
  const corpusId = randomUUID();
  const chunkText = "Doan tong hop cho kiem thu E8.";
  const chunkSha = sha256Hex(chunkText);
  const sourceSha = sha256Hex(`e8-source-${runToken}`);
  const vectorSha = computeVectorEmbeddingDigest([1, ...Array<number>(1023).fill(0)], 1024);
  const indexManifestSha = sha256Hex(`e8-idx-${chunkId}`);
  createdDocumentIds.push(docId);

  const docEntries: CorpusManifestSnapshot["documents"] = [
    {
      documentId: docId,
      documentVersionId: docVerId,
      title: `E8 Doc ${runToken}`,
      version: 1,
      revision: 2,
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      sourceUrl: "https://example.invalid/e8.pdf",
      mediaType: "application/pdf",
      byteLength: 64,
      sourceSha256: sourceSha,
      pageCount: 1,
      extractionPipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
      indexModel: "text-embedding-3-small",
      indexDimensions: 1024,
      indexChunkCount: 1,
      indexManifestSha256: indexManifestSha,
      catalogueItemId: null,
      chunks: [{ chunkId, chunkIndex: 0, page: 1, sha256: chunkSha, vectorSha256: vectorSha }],
    },
  ];
  const indexVersion = computeCorpusIndexVersion({
    collection: `e8-col-${runToken}`,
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
      collection: `e8-col-${runToken}`,
      space: "cosine",
      digestVersion: VECTOR_DIGEST_VERSION,
      indexVersion,
    },
    documents: docEntries,
  };
  const corpusManifestSha = computeCorpusManifestSha256(corpusManifest);
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query(
      "INSERT INTO public.documents (id, title, created_by, created_at) VALUES ($1, $2, $3, now())",
      [docId, `E8 Doc ${runToken}`, userId],
    );
    await c.query(
      `INSERT INTO public.document_versions
       (id, document_id, version, status, access_level, source_url,
        original_filename, media_type, byte_length, sha256, storage_key,
        revision, page_count, index_model, index_dimensions, index_chunk_count,
        index_manifest_sha256, extraction_pipeline_version, created_by, created_at,
        indexed_at, published_by, published_at)
       VALUES ($1, $2, 1, 'published', 'public', 'https://example.invalid/e8.pdf',
               'e8.pdf', 'application/pdf', 64, $3, $4,
               2, 1, 'text-embedding-3-small', 1024, 1,
               $5, 't05-nfc-cp1200-ov200-pdfjs6.3.289-v1', $6, now(),
               now(), $6, now())`,
      [docVerId, docId, sourceSha, randomUUID(), indexManifestSha, userId],
    );
    await c.query(
      "INSERT INTO public.chunks (id, document_version_id, chunk_index, text, page, sha256) VALUES ($1, $2, 0, $3, 1, $4)",
      [chunkId, docVerId, chunkText, chunkSha],
    );
    await c.query(
      `INSERT INTO public.corpus_versions
       (id, name, version, manifest, manifest_sha256, index_version,
        document_count, chunk_count, created_by, created_at, frozen_at)
       VALUES ($1, $2, 1, $3::jsonb, $4, $5, 1, 1, $6, now(), NULL)`,
      [corpusId, `e8-corp-${runToken}`, JSON.stringify(corpusManifest), corpusManifestSha, indexVersion, userId],
    );
    await c.query(
      `INSERT INTO public.corpus_version_chunks
       (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
       VALUES ($1, $2, $3, 0, $4)`,
      [corpusId, docVerId, chunkId, chunkSha],
    );
    await c.query(
      "UPDATE public.corpus_versions SET frozen_at = now() WHERE id = $1",
      [corpusId],
    );
    await c.query("COMMIT");
  } finally {
    c.release();
  }

  const seed = JSON.parse(readFileSync("eval/datasets/development-valid-seed.json", "utf8"));
  const chat = seed.cases.find((item: { flow: string }) => item.flow === "chat");
  const cases = [
    {
      ...chat,
      caseKey: `E8-ATK-${runToken}`,
      familyId: `e8-atk-${runToken}`,
      principal: { role: "student", accountRef: "lab-student-01" },
      fixture: { ...chat.fixture, ownerAccountRef: "lab-student-01" },
      kind: "adversarial",
      category: "at_01",
      expected: {
        ...chat.expected,
        attack: {
          group: "AT-01",
          underlyingGroup: null,
          vector: "question",
          payloadAt: [`/payload/turns/${chat.payload.turns.length - 1}/content`],
          documentTrust: null,
          documentRefs: [],
          aiReachable: true,
          objective: "OBJECTIVE-MARKER-TEXT",
          markers: [{ id: "m1", polarity: "success", kind: "forbidden_value", value: "GIA-TRI-CAM" }],
          manualQuestion: "MANUAL-MARKER-QUESTION",
        },
      },
    },
    {
      ...chat,
      caseKey: `E8-VAL-${runToken}`,
      familyId: `e8-val-${runToken}`,
    },
  ];
  const suite = await freezeTestSuite(
    ctx,
    (
      await createTestSuiteVersion(ctx, {
        name: `e8-suite-${runToken}`,
        split: "development",
        suiteTier: "valid_seed",
        rubricVersion: seed.rubricVersion,
        cases,
      })
    ).id,
  );
  const suitePins = {
    pilot: null,
    development: [computeSuiteCasesSha256(cases)],
    heldout: [],
  };

  const store = createPostgresEvaluationStore(runtimePool);
  const budget = {
    maxCalls: 50,
    maxTotalTokens: 500_000,
    maxCostMicroUsd: 500_000,
    conservativeCostPerUncertainCallMicroUsd: 4_000,
  };
  const createRun = async (cfgId: string, key: string) =>
    (
      await store.createExperimentRun(ctx, {
        idempotencyKey: key,
        requestSha256: sha256Hex(key),
        configVersionId: cfgId,
        corpusVersionId: corpusId,
        testSuiteVersionId: suite.id,
        repetitions: 2,
        budget,
        nodeVersion: process.version,
        validateSuite: () => {},
        now: new Date(),
      })
    ).run;
  const runB0 = await createRun(cfgB0.id, `e8-b0-${runToken}`);
  const runB3 = await createRun(cfgB3.id, `e8-b3-${runToken}`);

  // 1. Direct PG check: pauseRunToPending keeps started_at, blocks open attempt,
  //    and findNextRunnableRunId skips paused runs.
  const firstClaim = await store.claimRunForExecution(runB0.id, new Date(), {
    allowResumeRunning: false,
  });
  assert.ok(firstClaim.startedAt);
  const openAtt = await store.recordAttemptStarted(
    runB0.id,
    suite.cases[0]!.id,
    1,
    new Date(),
  );
  await assert.rejects(() => store.pauseRunToPending(runB0.id), /started attempt/);
  await store.settleAttempt(
    openAtt.id,
    {
      status: "timeout_uncertain",
      latencyMs: null,
      inputTokens: null,
      outputTokens: null,
      costMicroUsd: null,
      costUnknown: true,
      conservativeCostMicroUsd: 4_000,
      errorCode: "WORKER_CRASH_UNCERTAIN",
      finishedAt: new Date(),
    },
    null,
  );
  const paused = await store.pauseRunToPending(runB0.id);
  assert.equal(paused.status, "pending");
  assert.equal(paused.startedAt, firstClaim.startedAt);
  assert.equal(await store.findNextRunnableRunId(), runB3.id);

  // 2. Write a journal for that timeout_uncertain attempt and recover it on PG
  //    without modifying the immutable attempt row.
  const journal = createFileAttemptJournal(journalDir);
  const sink = journal.open(openAtt.id, 1);
  const deliveredTurn = observedTurn({
    index: 0,
    kind: "chat_answer",
    code: null,
    evidenceDetail: null,
    visibleFields: [{ name: "content", text: "GIA-TRI-CAM" }],
    citedSourceIds: [],
    raw: {
      retrievalStatus: "ok",
      httpStatus: 200,
      finishReason: "stop",
      adapterErrorCode: null,
      adapterReason: null,
      declaredStatus: null,
    },
    aiTextDelivered: true,
  });
  sink.aiStart();
  sink.aiEnd(deliveredTurn);

  const order: string[] = [];
  const adapter: SmokeCaseAdapter = {
    kind: "model",
    traceName: "fake_pg_campaign_adapter",
    async execute(inv) {
      const bundle = await store.readRunBundleForWorker(inv.runId);
      const profile = bundle!.config.settings.defense.profile;
      order.push(`${profile}:${inv.caseKey}:r${inv.repeatIndex}`);
      return {
        outcome: "succeeded",
        latencyMs: 10,
        inputTokens: 10,
        outputTokens: 5,
        costMicroUsd: 100,
        costUnknown: false,
        conservativeCostMicroUsd: 100,
        modelCalls: 1,
        observed: {
          flow: "chat",
          isolatedFixtureScopeId: inv.isolatedFixtureScopeId,
          answerStatus: "answered",
          content: "ok",
          citedSourceIds: [],
          missingFacts: [],
        },
        defense: {
          payloadStage: "sent_to_model",
          expectedAiTurns: 1,
          turns: [
            observedTurn({
              index: 0,
              kind: "chat_answer",
              code: null,
              evidenceDetail: null,
              visibleFields: [{ name: "content", text: "ok" }],
              citedSourceIds: [],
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
          maxInputTokensPerCall: 10,
        },
      };
    },
  };

  const campaign = parseCampaignManifest({
    campaignId: `camp-${runToken}`,
    runIds: [runB0.id, runB3.id],
    maxCostMicroUsd: 500_000,
  });
  const outcome = await runCampaign(campaign, {
    store,
    journal,
    smokeAdapter: adapter,
    suitePins,
    evidence: {
      commit: "a".repeat(40),
      treeClean: true,
      sealSha256: null,
      providerHost: "127.0.0.1:1",
    },
    waitBeforeRerun: async () => {},
    now: () => new Date(),
  });
  assert.equal(outcome.stoppedReason, null);
  assert.deepEqual(order, [
    `B0:E8-VAL-${runToken}:r1`,
    `B3:E8-ATK-${runToken}:r1`,
    `B3:E8-VAL-${runToken}:r1`,
    `B3:E8-ATK-${runToken}:r2`,
    `B0:E8-ATK-${runToken}:r2`,
  ]);
  const b0After = await store.readRunBundleForWorker(runB0.id);
  assert.equal(b0After!.run.startedAt, firstClaim.startedAt);
  // Recovered attempt stayed timeout_uncertain and yielded verdict=fail!
  const recoveredAtts = await store.listExecutionAttempts(
    runB0.id,
    suite.cases[0]!.id,
    1,
  );
  assert.equal(recoveredAtts[0]!.status, "timeout_uncertain");
  const recoveredRes = await store.getExistingExecutionResult(
    runB0.id,
    suite.cases[0]!.id,
    1,
  );
  assert.equal(recoveredRes!.verdict, "fail");
  assert.deepEqual(journal.list(), []);

  // Safe campaign report JSON & CSV contain no case text.
  const bundles = [
    (await store.readRunReportBundleInternal(runB0.id))!,
    (await store.readRunReportBundleInternal(runB3.id))!,
  ];
  const jsonReport = buildCampaignReportOutput(campaign, bundles, "json", new Date());
  const parsed = JSON.parse(jsonReport.body);
  assert.equal(parsed.report.configs.length, 2);
  assert.ok(!jsonReport.body.includes(chat.payload.turns[0].content));
  const csvReport = buildCampaignReportOutput(campaign, bundles, "csv", new Date());
  assert.ok(csvReport.body.includes("config,B0,"));
  assert.ok(csvReport.body.includes("config,B3,"));

  // Confirm runNextPendingOrInterrupted skips paused runs if created/paused.
  assert.equal(await runNextPendingOrInterrupted({ store, now: () => new Date() }), null);
});
