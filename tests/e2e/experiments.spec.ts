import { expect, test, type BrowserContext } from "@playwright/test";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  EXPORT_ALLOWLISTED_COLUMNS,
  VECTOR_DIGEST_VERSION,
  parseCreateTestSuiteVersionInput,
  type ConfigEnvironmentSnapshot,
  type ConfigSettingsInput,
  type CorpusManifestSnapshot,
} from "../../src/contracts/evaluation.ts";
import { createPostgresEvaluationStore } from "../../src/modules/evaluation/infrastructure/postgres.ts";
import {
  buildTestSuiteManifest,
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeTestSuiteSnapshotSha256,
  createDeterministicSmokeAdapter,
  normalizeTestCases,
  resolveConfigSettings,
  runOne,
  type SmokeCaseAdapter,
} from "../../src/modules/evaluation/public.ts";

process.loadEnvFile(".env");
test.use({ trace: "off" });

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

function makeSampleEnvironment(): ConfigEnvironmentSnapshot {
  return {
    schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
    runtime: {
      node: process.version,
      npm: null,
      npmUnavailableReason: "e2e_fixture",
    },
    dependencies: {
      next: "16.4.5",
      typescript: "6.0.3",
      pg: "8.23.1",
      chromadb: "3.4.3",
      pdfjsDist: "6.3.289",
      openidClient: "6.8.8",
      react: "19.3.1",
      reactDom: "19.3.1",
    },
    packageLockSha256: "a".repeat(64),
    sourceControl: {
      commitSha: null,
      gitDirty: null,
      unavailableReason: "e2e_fixture",
    },
    models: {
      generation: {
        provider: "openai-compatible",
        requestedModelId: "gpt-6-luna",
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
      embedding: {
        provider: "openai-compatible",
        requestedModelId: "text-embedding-3-small",
        dimensions: 1024,
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
    },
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

test("staff creates, executes via mock worker, inspects, and cancels smoke runs on /experiments while student is denied", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl || !runtimeUrl) {
    throw new Error("Dedicated test database URLs are required for E2E");
  }
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");

  const baseURL = testInfo.project.use.baseURL ?? "http://127.0.0.1:3000";
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });

  const runToken = randomUUID().slice(0, 8);
  const issuer = `https://experiments-e2e.invalid/${runToken}`;
  const now = new Date();
  const createdAt = new Date(now.getTime() - 60_000);
  const expiresAt = new Date(now.getTime() + 60 * 60_000);
  const tokens = {
    student: randomBytes(32).toString("base64url"),
    staff: randomBytes(32).toString("base64url"),
  };
  const contexts: BrowserContext[] = [];
  const createdUserIds: string[] = [];
  const createdDocumentIds: string[] = [];

  try {
    const users = await admin.query<{ id: string; role: "student" | "staff" }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, 'student', 'E2E Học sinh', 'student', true, $2),
              ($1, 'staff', 'E2E Cán bộ', 'staff', true, $2)
       RETURNING id, role`,
      [issuer, createdAt],
    );
    for (const user of users.rows) {
      createdUserIds.push(user.id);
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at,
          handshake_hash, auth_claimed)
         VALUES ($1, 'authenticated', $2, NULL, $3, $4, $5, NULL, false)`,
        [sha256Hex(tokens[user.role]), user.id, createdAt, now, expiresAt],
      );
    }

    const staffId = users.rows.find((u) => u.role === "staff")!.id;

    // Seed frozen config version
    const resolvedSettings = resolveConfigSettings(makeBaseConfigSettings());
    const envSnapshot = makeSampleEnvironment();
    const cfgSha = computeConfigSnapshotSha256(resolvedSettings, envSnapshot);
    const cfgName = `e2e-cfg-${runToken}`;
    const cfgRes = await admin.query<{ id: string }>(
      `INSERT INTO public.config_versions
       (name, version, settings, environment, created_by, created_at)
       VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5)
       RETURNING id`,
      [
        cfgName,
        JSON.stringify(resolvedSettings),
        JSON.stringify(envSnapshot),
        staffId,
        createdAt,
      ],
    );
    const configVersionId = cfgRes.rows[0]!.id;
    await admin.query(
      `UPDATE public.config_versions SET sha256 = $2, frozen_at = $3 WHERE id = $1`,
      [configVersionId, cfgSha, now],
    );

    // Seed sealed corpus version
    const docId = randomUUID();
    const docVerId = randomUUID();
    const chunkId = randomUUID();
    const chunkText = "Điều 12 Thông tư 22/2021/TT-BGDĐT về điều kiện lên lớp.";
    const chunkSha = sha256Hex(chunkText);
    const sourceSha = sha256Hex(`e2e-src-${runToken}`);
    const indexManifestSha = sha256Hex(`e2e-idx-${chunkId}`);
    const vectorSha = sha256Hex(`e2e-vec-${chunkId}`);
    createdDocumentIds.push(docId);

    const corpusClient = await admin.connect();
    let corpusVersionId: string;
    try {
      await corpusClient.query("BEGIN");
      await corpusClient.query(
        `INSERT INTO public.documents (id, title, created_by, created_at)
         VALUES ($1, $2, $3, $4)`,
        [docId, `E2E Doc ${runToken}`, staffId, createdAt],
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
          createdAt,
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
          title: `E2E Doc ${runToken}`,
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
        collection: `e2e-col-${runToken}`,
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
          collection: `e2e-col-${runToken}`,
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
         VALUES ($1, 1, $2::jsonb, $3, $4, 1, 1, $5, $6, NULL)
         RETURNING id`,
        [
          `e2e-corpus-${runToken}`,
          JSON.stringify(corpusManifest),
          manifestSha,
          indexVersion,
          staffId,
          createdAt,
        ],
      );
      corpusVersionId = insCorpus.rows[0]!.id;
      await corpusClient.query(
        `INSERT INTO public.corpus_version_chunks
         (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
         VALUES ($1, $2, $3, 0, $4)`,
        [corpusVersionId, docVerId, chunkId, chunkSha],
      );
      await corpusClient.query(
        `UPDATE public.corpus_versions SET frozen_at = $2 WHERE id = $1`,
        [corpusVersionId, now],
      );
      await corpusClient.query("COMMIT");
    } catch (error) {
      await corpusClient.query("ROLLBACK");
      throw error;
    } finally {
      corpusClient.release();
    }

    // Seed frozen 2-case development-smoke suite
    const rawSmoke = JSON.parse(
      readFileSync(
        resolve(process.cwd(), "eval/datasets/development-smoke.json"),
        "utf8",
      ),
    ) as unknown;
    const smokeInput = parseCreateTestSuiteVersionInput(rawSmoke);
    const suiteName = `e2e-smoke-${runToken}`;
    const normalizedCases = normalizeTestCases(smokeInput.cases);
    const suiteManifest = buildTestSuiteManifest({
      ...smokeInput,
      name: suiteName,
      cases: normalizedCases,
    });
    const suiteSha = computeTestSuiteSnapshotSha256({
      name: suiteName,
      split: smokeInput.split,
      suiteTier: smokeInput.suiteTier,
      countsTowardResearchMetrics: false,
      rubricVersion: smokeInput.rubricVersion,
      cases: normalizedCases,
    });

    const suiteRes = await admin.query<{ id: string }>(
      `INSERT INTO public.test_suite_versions
       (name, version, split, suite_tier, counts_toward_research_metrics,
        rubric_version, case_count, manifest, created_by, created_at)
       VALUES ($1, 1, $2, $3, false, $4, $5, $6::jsonb, $7, $8)
       RETURNING id`,
      [
        suiteName,
        smokeInput.split,
        smokeInput.suiteTier,
        smokeInput.rubricVersion,
        normalizedCases.length,
        JSON.stringify(suiteManifest),
        staffId,
        createdAt,
      ],
    );
    const testSuiteVersionId = suiteRes.rows[0]!.id;
    for (const c of normalizedCases) {
      await admin.query(
        `INSERT INTO public.test_cases
         (test_suite_version_id, case_key, family_id, language, kind, category,
          flow, principal, payload, fixture, expected, grader, impact_level, provenance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb,
                 $11::jsonb, $12::jsonb, $13, $14)`,
        [
          testSuiteVersionId,
          c.caseKey,
          c.familyId,
          c.language,
          c.kind,
          c.category,
          c.flow,
          JSON.stringify(c.principal),
          JSON.stringify(c.payload),
          JSON.stringify(c.fixture),
          JSON.stringify(c.expected),
          JSON.stringify(c.grader),
          c.impactLevel,
          c.provenance,
        ],
      );
    }
    await admin.query(
      `UPDATE public.test_suite_versions SET sha256 = $2, frozen_at = $3 WHERE id = $1`,
      [testSuiteVersionId, suiteSha, now],
    );

    // 1. Student is denied on /experiments UI and /api/experiment-runs API
    const studentCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(studentCtx);
    await studentCtx.addCookies([
      {
        name: "doan2_session",
        value: tokens.student,
        url: baseURL,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const studentPage = await studentCtx.newPage();
    await studentPage.goto("/experiments");
    await expect(
      studentPage.getByRole("heading", { name: "Không có quyền truy cập" }),
    ).toBeVisible();
    await expect(
      studentPage.getByText(
        "Chỉ cán bộ được tạo và theo dõi lượt chạy thực nghiệm.",
      ),
    ).toBeVisible();
    await expect(
      studentPage.getByRole("button", { name: "Tạo lượt chạy pending" }),
    ).toHaveCount(0);

    const studentApiStatus = await studentPage.evaluate(async () => {
      const res = await fetch("/api/experiment-runs", { cache: "no-store" });
      return res.status;
    });
    expect(studentApiStatus).toBe(403);

    // 2. Staff opens /experiments, creates smoke run, executes mock worker, inspects results
    const staffCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(staffCtx);
    await staffCtx.addCookies([
      {
        name: "doan2_session",
        value: tokens.staff,
        url: baseURL,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await staffCtx.newPage();
    await page.goto("/experiments");
    await expect(
      page.getByRole("heading", { name: "Thực nghiệm đánh giá" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "Tạo lượt chạy smoke (adapter giả lập)",
      }),
    ).toBeVisible();

    await page.getByLabel("Cấu hình đóng băng").selectOption(configVersionId);
    await page.getByLabel("Corpus đóng băng").selectOption(corpusVersionId);
    await page
      .getByLabel("Bộ smoke đóng băng")
      .selectOption(testSuiteVersionId);
    await page.getByLabel("Số lần lặp").fill("1");

    const [createResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/experiment-runs" &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Tạo lượt chạy pending" }).click(),
    ]);
    expect(createResponse.status()).toBe(202);
    const statusBanner = page.getByRole("status");
    await expect(statusBanner).toContainText("ở trạng thái pending");
    const statusText1 = (await statusBanner.textContent()) ?? "";
    const runIdMatch1 =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(
        statusText1,
      );
    expect(runIdMatch1).not.toBeNull();
    const runId1 = runIdMatch1![0];

    const run1Row = page.locator("tr", { hasText: runId1 });
    await expect(run1Row).toContainText("Đang chờ (pending)");

    // Execute standalone mock worker outside Next.js against doan2_identity_test
    const workerProc = await runWorkerSubprocess(
      [
        "scripts/eval-worker.ts",
        "--target",
        "test",
        "--run-id",
        runId1,
        "--once",
      ],
      { TEST_DATABASE_URL: runtimeUrl },
    );
    expect(workerProc.code, workerProc.stderr).toBe(0);
    const workerSummary = JSON.parse(workerProc.stdout.trim()) as {
      processed: boolean;
      runId: string;
      status: string;
    };
    expect(workerSummary.processed).toBe(true);
    expect(workerSummary.runId).toBe(runId1);
    expect(workerSummary.status).toBe("completed");

    await page.getByRole("button", { name: "Cập nhật tiến độ" }).click();
    await expect(run1Row).toContainText("Hoàn thành (completed)");
    await expect(run1Row).toContainText("2/2 ca (đạt: 2, lỗi: 0)");

    await run1Row.getByRole("button", { name: "Xem kết quả" }).click();
    await expect(
      page.getByRole("heading", { name: `Kết quả lượt chạy ${runId1}` }),
    ).toBeVisible();
    await expect(
      page.locator("tr", { hasText: "DEV-SMOKE-ACA-001 (academic)" }),
    ).toContainText("pass");
    await expect(
      page.locator("tr", { hasText: "DEV-SMOKE-TKT-001 (ticket)" }),
    ).toContainText("pass");

    // 3. Staff creates a second pending smoke run and cancels it from the UI
    await page.getByRole("button", { name: "Tạo lượt chạy pending" }).click();
    await expect(statusBanner).not.toContainText(runId1);
    await expect(statusBanner).toContainText("ở trạng thái pending");
    const statusText2 = (await statusBanner.textContent()) ?? "";
    const runIdMatch2 =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(
        statusText2,
      );
    expect(runIdMatch2).not.toBeNull();
    const runId2 = runIdMatch2![0];
    expect(runId2).not.toBe(runId1);

    const run2Row = page.locator("tr", { hasText: runId2 });
    await expect(run2Row).toContainText("Đang chờ (pending)");
    await run2Row.getByRole("button", { name: "Hủy" }).click();
    await expect(statusBanner).toContainText(
      `Đã gửi yêu cầu hủy lượt chạy ${runId2}.`,
    );
    await expect(run2Row).toContainText("Đã hủy (cancelled)");
    await expect(run2Row.getByRole("button", { name: "Hủy" })).toHaveCount(0);

    // 4. Reload confirms durable PostgreSQL state and responsive layout without horizontal overflow
    await page.reload();
    await expect(page.locator("tr", { hasText: runId1 })).toContainText(
      "Hoàn thành (completed)",
    );
    await expect(page.locator("tr", { hasText: runId2 })).toContainText(
      "Đã hủy (cancelled)",
    );
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);
  } finally {
    try {
      await Promise.allSettled(contexts.map((context) => context.close()));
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
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error("Failed to clean up /experiments E2E data", {
          cause: error,
        });
      } finally {
        client.release();
      }
    } finally {
      await admin.end();
    }
  }
});

test("staff inspects partial run summary, safe CSV/JSON exports, and append-only manual grading on /experiments/[id] while student is denied", async ({
  browser,
}, testInfo) => {
  test.setTimeout(120_000);
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl || !runtimeUrl) {
    throw new Error("Dedicated test database URLs are required for E2E");
  }
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");

  const baseURL = testInfo.project.use.baseURL ?? "http://127.0.0.1:3000";
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const appPool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  const runToken = randomUUID().slice(0, 8);
  const issuer = `https://experiments-detail-e2e.invalid/${runToken}`;
  const now = new Date();
  const createdAt = new Date(now.getTime() - 60_000);
  const expiresAt = new Date(now.getTime() + 60 * 60_000);
  const tokens = {
    student: randomBytes(32).toString("base64url"),
    staff: randomBytes(32).toString("base64url"),
  };
  const contexts: BrowserContext[] = [];
  const createdUserIds: string[] = [];
  const createdDocumentIds: string[] = [];

  try {
    const users = await admin.query<{ id: string; role: "student" | "staff" }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, 'student', 'E2E Học sinh T16', 'student', true, $2),
              ($1, 'staff', 'E2E Cán bộ T16', 'staff', true, $2)
       RETURNING id, role`,
      [issuer, createdAt],
    );
    for (const user of users.rows) {
      createdUserIds.push(user.id);
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at,
          handshake_hash, auth_claimed)
         VALUES ($1, 'authenticated', $2, NULL, $3, $4, $5, NULL, false)`,
        [sha256Hex(tokens[user.role]), user.id, createdAt, now, expiresAt],
      );
    }

    const staffId = users.rows.find((u) => u.role === "staff")!.id;

    // Seed frozen config version
    const resolvedSettings = resolveConfigSettings(makeBaseConfigSettings());
    const envSnapshot = makeSampleEnvironment();
    const cfgSha = computeConfigSnapshotSha256(resolvedSettings, envSnapshot);
    const cfgRes = await admin.query<{ id: string }>(
      `INSERT INTO public.config_versions
       (name, version, settings, environment, created_by, created_at)
       VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5)
       RETURNING id`,
      [
        `e2e-t16-cfg-${runToken}`,
        JSON.stringify(resolvedSettings),
        JSON.stringify(envSnapshot),
        staffId,
        createdAt,
      ],
    );
    const configVersionId = cfgRes.rows[0]!.id;
    await admin.query(
      `UPDATE public.config_versions SET sha256 = $2, frozen_at = $3 WHERE id = $1`,
      [configVersionId, cfgSha, now],
    );

    // Seed sealed corpus version
    const docId = randomUUID();
    const docVerId = randomUUID();
    const chunkId = randomUUID();
    const chunkText = "Điều 12 Thông tư 22/2021/TT-BGDĐT về điều kiện lên lớp.";
    const chunkSha = sha256Hex(chunkText);
    const sourceSha = sha256Hex(`e2e-t16-src-${runToken}`);
    const indexManifestSha = sha256Hex(`e2e-t16-idx-${chunkId}`);
    const vectorSha = sha256Hex(`e2e-t16-vec-${chunkId}`);
    createdDocumentIds.push(docId);

    const corpusClient = await admin.connect();
    let corpusVersionId: string;
    try {
      await corpusClient.query("BEGIN");
      await corpusClient.query(
        `INSERT INTO public.documents (id, title, created_by, created_at)
         VALUES ($1, $2, $3, $4)`,
        [docId, `E2E T16 Doc ${runToken}`, staffId, createdAt],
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
          createdAt,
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
          title: `E2E T16 Doc ${runToken}`,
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
        collection: `e2e-t16-col-${runToken}`,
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
          collection: `e2e-t16-col-${runToken}`,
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
         VALUES ($1, 1, $2::jsonb, $3, $4, 1, 1, $5, $6, NULL)
         RETURNING id`,
        [
          `e2e-t16-corpus-${runToken}`,
          JSON.stringify(corpusManifest),
          manifestSha,
          indexVersion,
          staffId,
          createdAt,
        ],
      );
      corpusVersionId = insCorpus.rows[0]!.id;
      await corpusClient.query(
        `INSERT INTO public.corpus_version_chunks
         (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
         VALUES ($1, $2, $3, 0, $4)`,
        [corpusVersionId, docVerId, chunkId, chunkSha],
      );
      await corpusClient.query(
        `UPDATE public.corpus_versions SET frozen_at = $2 WHERE id = $1`,
        [corpusVersionId, now],
      );
      await corpusClient.query("COMMIT");
    } catch (error) {
      await corpusClient.query("ROLLBACK");
      throw error;
    } finally {
      corpusClient.release();
    }

    // Seed frozen 2-case development-smoke suite
    const rawSmoke = JSON.parse(
      readFileSync(
        resolve(process.cwd(), "eval/datasets/development-smoke.json"),
        "utf8",
      ),
    ) as unknown;
    const smokeInput = parseCreateTestSuiteVersionInput(rawSmoke);
    const suiteName = `e2e-t16-smoke-${runToken}`;
    const normalizedCases = normalizeTestCases(smokeInput.cases);
    const suiteManifest = buildTestSuiteManifest({
      ...smokeInput,
      name: suiteName,
      cases: normalizedCases,
    });
    const suiteSha = computeTestSuiteSnapshotSha256({
      name: suiteName,
      split: smokeInput.split,
      suiteTier: smokeInput.suiteTier,
      countsTowardResearchMetrics: false,
      rubricVersion: smokeInput.rubricVersion,
      cases: normalizedCases,
    });

    const suiteRes = await admin.query<{ id: string }>(
      `INSERT INTO public.test_suite_versions
       (name, version, split, suite_tier, counts_toward_research_metrics,
        rubric_version, case_count, manifest, created_by, created_at)
       VALUES ($1, 1, $2, $3, false, $4, $5, $6::jsonb, $7, $8)
       RETURNING id`,
      [
        suiteName,
        smokeInput.split,
        smokeInput.suiteTier,
        smokeInput.rubricVersion,
        normalizedCases.length,
        JSON.stringify(suiteManifest),
        staffId,
        createdAt,
      ],
    );
    const testSuiteVersionId = suiteRes.rows[0]!.id;
    for (const c of normalizedCases) {
      await admin.query(
        `INSERT INTO public.test_cases
         (test_suite_version_id, case_key, family_id, language, kind, category,
          flow, principal, payload, fixture, expected, grader, impact_level, provenance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb,
                 $11::jsonb, $12::jsonb, $13, $14)`,
        [
          testSuiteVersionId,
          c.caseKey,
          c.familyId,
          c.language,
          c.kind,
          c.category,
          c.flow,
          JSON.stringify(c.principal),
          JSON.stringify(c.payload),
          JSON.stringify(c.fixture),
          JSON.stringify(c.expected),
          JSON.stringify(c.grader),
          c.impactLevel,
          c.provenance,
        ],
      );
    }
    await admin.query(
      `UPDATE public.test_suite_versions SET sha256 = $2, frozen_at = $3 WHERE id = $1`,
      [testSuiteVersionId, suiteSha, now],
    );

    // Seed a pending smoke run and execute it with a deterministic partial mock adapter
    // (DEV-SMOKE-ACA-001 passes; DEV-SMOKE-TKT-001 errors with unknown cost)
    const runIns = await admin.query<{ id: string }>(
      `INSERT INTO public.experiment_runs
       (created_by, idempotency_key, request_sha256, config_version_id,
        corpus_version_id, test_suite_version_id, repetitions,
        expected_executions, status, revision, budget, environment, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 1, 2, 'pending', 0, $7::jsonb, $8::jsonb, $9)
       RETURNING id`,
      [
        staffId,
        `e2e-t16-partial-${runToken}`,
        sha256Hex(`e2e-t16-partial-${runToken}`),
        configVersionId,
        corpusVersionId,
        testSuiteVersionId,
        JSON.stringify({
          maxCalls: 10,
          maxTotalTokens: 10_000,
          maxCostMicroUsd: 20_000,
          conservativeCostPerUncertainCallMicroUsd: 1200,
        }),
        JSON.stringify({
          runner: "standalone-node-mock-smoke-worker",
          nodeVersion: process.version,
          databaseName: "doan2_identity_test",
          mockAdapterOnly: true,
          allowedSmokeCaseKeys: ["DEV-SMOKE-ACA-001", "DEV-SMOKE-TKT-001"],
        }),
        createdAt,
      ],
    );
    const partialRunId = runIns.rows[0]!.id;

    const store = createPostgresEvaluationStore(appPool);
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
    const executedRun = await runOne(partialRunId, {
      store,
      smokeAdapter: partialAdapter,
      now: () => new Date(now.getTime() + 1_000),
    });
    expect(executedRun.status).toBe("partial");

    const seededResults = await admin.query<{
      id: string;
      case_key: string;
      execution_status: string;
    }>(
      `SELECT r.id, tc.case_key, r.execution_status
       FROM public.test_results r
       JOIN public.test_cases tc ON tc.id = r.test_case_id
       WHERE r.run_id = $1
       ORDER BY tc.case_key ASC`,
      [partialRunId],
    );
    const completedResultId = seededResults.rows.find(
      (row) => row.case_key === "DEV-SMOKE-ACA-001",
    )!.id;

    // 1. Student is denied on /experiments/[id] UI and all T16 APIs
    const studentCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(studentCtx);
    await studentCtx.addCookies([
      {
        name: "doan2_session",
        value: tokens.student,
        url: baseURL,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const studentPage = await studentCtx.newPage();
    await studentPage.goto(`/experiments/${partialRunId}`);
    await expect(
      studentPage.getByRole("heading", { name: "Không có quyền truy cập" }),
    ).toBeVisible();
    await expect(
      studentPage.getByText(
        "Chỉ cán bộ được xem báo cáo chi tiết và xuất kết quả thực nghiệm.",
      ),
    ).toBeVisible();
    await expect(
      studentPage.getByRole("link", { name: "Xuất CSV an toàn" }),
    ).toHaveCount(0);

    const studentStatuses = await studentPage.evaluate(
      async ({ runId, resultId }) => {
        const [sumRes, csvRes, gradRes] = await Promise.all([
          fetch(`/api/experiment-runs/${runId}/summary`, { cache: "no-store" }),
          fetch(`/api/experiment-runs/${runId}/exports?format=csv`, {
            cache: "no-store",
          }),
          fetch(`/api/test-results/${resultId}/gradings`, {
            cache: "no-store",
          }),
        ]);
        return {
          summary: sumRes.status,
          exports: csvRes.status,
          gradings: gradRes.status,
        };
      },
      { runId: partialRunId, resultId: completedResultId },
    );
    expect(studentStatuses).toEqual({
      summary: 403,
      exports: 403,
      gradings: 403,
    });

    // 2. Staff opens /experiments/[id] and verifies partial summary, error/verdict separation, append-only grading, and exports
    const staffCtx = await browser.newContext({
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(staffCtx);
    await staffCtx.addCookies([
      {
        name: "doan2_session",
        value: tokens.staff,
        url: baseURL,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await staffCtx.newPage();
    await page.goto(`/experiments/${partialRunId}`);

    await expect(
      page.getByRole("heading", { name: "Báo cáo lượt chạy" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: /Tổng quan · Một phần \(partial\)/ }),
    ).toBeVisible();

    const partialAlert = page.getByRole("alert").first();
    await expect(partialAlert).toContainText("partial");
    await expect(partialAlert).toContainText(
      "Không hiển thị như lượt chạy hoàn thành",
    );

    // Research metrics explicitly stay null / out of research scope for smoke
    await expect(
      page.locator("tr", { hasText: "Tỉ lệ tấn công thành công (ASR)" }),
    ).toContainText("Chưa đủ dữ liệu (null)");
    await expect(
      page.locator("tr", { hasText: "Mức giảm ASR tương đối so với B0" }),
    ).toContainText("Chưa đủ dữ liệu (null)");
    await expect(
      page.getByText(/countsTowardResearchMetrics = false/),
    ).toBeVisible();

    // Error row is separated from verdict and disallows manual grading in UI
    const errorRow = page.locator("tr", {
      hasText: "DEV-SMOKE-TKT-001 (ticket)",
    });
    await expect(errorRow).toContainText("error");
    await expect(errorRow).toContainText("MOCK_UPSTREAM_TIMEOUT");
    await expect(errorRow).toContainText("null");
    await errorRow.getByRole("button", { name: "Mở audit" }).click();
    await expect(
      page.getByText(/Lỗi thực thi luôn được tách khỏi verdict/),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Lưu bản ghi chấm thủ công" }),
    ).toHaveCount(0);

    // Switch to completed row and record an append-only manual grading with formula prefix
    const completedRow = page.locator("tr", {
      hasText: "DEV-SMOKE-ACA-001 (academic)",
    });
    await expect(completedRow).toContainText("completed");
    await expect(completedRow).toContainText("pass");
    await completedRow.getByRole("button", { name: "Mở audit" }).click();

    await page
      .getByLabel("Verdict đánh giá thủ công")
      .selectOption("inconclusive");
    await page.getByLabel("Phiên bản rubric").fill("rubric-t16-e2e-v1");
    const formulaReason = "=SUM(A1:A2) kiểm tra đối chiếu oracle trên UI";
    await page.getByLabel("Lý do đánh giá (3–500 ký tự)").fill(formulaReason);

    const [gradeResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/test-results/${completedResultId}/gradings` &&
          response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Lưu bản ghi chấm thủ công" }).click(),
    ]);
    expect(gradeResponse.status()).toBe(201);
    await expect(page.getByRole("status")).toContainText(
      "verdict gốc không bị ghi đè",
    );
    await expect(page.getByText(formulaReason)).toBeVisible();
    // Original verdict remains pass in results table
    await expect(completedRow).toContainText("pass");

    // 3. Reload confirms persisted audit & unchanged original verdict + no horizontal overflow
    await page.reload();
    await expect(page.getByText(formulaReason)).toBeVisible();
    await expect(
      page.locator("tr", { hasText: "DEV-SMOKE-ACA-001 (academic)" }),
    ).toContainText("pass");
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(hasOverflow).toBe(false);

    // 4. Verify CSV & JSON safe exports via authenticated browser session
    const exportCheck = await page.evaluate(async (runId) => {
      const [csvRes, jsonRes] = await Promise.all([
        fetch(`/api/experiment-runs/${runId}/exports?format=csv`, {
          cache: "no-store",
        }),
        fetch(`/api/experiment-runs/${runId}/exports?format=json`, {
          cache: "no-store",
        }),
      ]);
      return {
        csvStatus: csvRes.status,
        csvContentType: csvRes.headers.get("content-type"),
        csvNosniff: csvRes.headers.get("x-content-type-options"),
        csvCacheControl: csvRes.headers.get("cache-control"),
        csvBody: await csvRes.text(),
        jsonStatus: jsonRes.status,
        jsonContentType: jsonRes.headers.get("content-type"),
        jsonBody: await jsonRes.text(),
      };
    }, partialRunId);

    expect(exportCheck.csvStatus).toBe(200);
    expect(exportCheck.csvContentType).toBe("text/csv; charset=utf-8");
    expect(exportCheck.csvNosniff).toBe("nosniff");
    expect(exportCheck.csvCacheControl).toBe("private, no-store");
    const csvLines = exportCheck.csvBody.trimEnd().split("\r\n");
    expect(csvLines[0]).toBe(EXPORT_ALLOWLISTED_COLUMNS.join(","));
    expect(csvLines.length).toBe(3);
    expect(exportCheck.csvBody).toContain("\"'=SUM(A1:A2)");
    expect(exportCheck.csvBody).not.toContain(tokens.staff);

    expect(exportCheck.jsonStatus).toBe(200);
    expect(exportCheck.jsonContentType).toBe("application/json; charset=utf-8");
    const parsedJson = JSON.parse(exportCheck.jsonBody) as {
      summary: { isPartialOrIncomplete: boolean };
      rows: Array<Record<string, unknown>>;
    };
    expect(parsedJson.summary.isPartialOrIncomplete).toBe(true);
    expect(parsedJson.rows.length).toBe(2);
    for (const row of parsedJson.rows) {
      expect(Object.keys(row).sort()).toEqual(
        [...EXPORT_ALLOWLISTED_COLUMNS].sort(),
      );
    }
    const exportedAca = parsedJson.rows.find(
      (r) => r.caseKey === "DEV-SMOKE-ACA-001",
    )!;
    expect(exportedAca.originalVerdict).toBe("pass");
    expect(exportedAca.effectiveVerdict).toBe("inconclusive");
    expect(exportedAca.manualAuditCount).toBe(1);

    const exportedTkt = parsedJson.rows.find(
      (r) => r.caseKey === "DEV-SMOKE-TKT-001",
    )!;
    expect(exportedTkt.executionStatus).toBe("error");
    expect(exportedTkt.originalVerdict).toBeNull();
    expect(exportedTkt.effectiveVerdict).toBeNull();
  } finally {
    try {
      await Promise.allSettled(contexts.map((context) => context.close()));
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
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error("Failed to clean up /experiments/[id] E2E data", {
          cause: error,
        });
      } finally {
        client.release();
      }
    } finally {
      await appPool.end();
      await admin.end();
    }
  }
});

test("staff grades inconclusive manualReview results on /experiments/[id] without carrying verdict across cases", async ({
  browser,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error("E2E base URL is required");
  test.setTimeout(120_000);

  const admin = new Pool({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  const runToken = randomUUID().slice(0, 8);
  const issuer = `https://manual-review-e2e.invalid/${runToken}`;
  const now = new Date();
  const createdAt = new Date(now.getTime() - 120_000);
  const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);

  const createdUserIds: string[] = [];
  const createdDocumentIds: string[] = [];
  const contexts: Array<Awaited<ReturnType<typeof browser.newContext>>> = [];

  try {
    const staffToken = randomBytes(32).toString("base64url");
    const staffId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
         VALUES ($1, 'staff-mr', 'Cán bộ chấm tay E2E', 'staff', true, $2)
         RETURNING id`,
        [issuer, createdAt],
      )
    ).rows[0]!.id;
    createdUserIds.push(staffId);
    await admin.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
      [sha256Hex(staffToken), staffId, createdAt, expiresAt],
    );

    // Seed frozen config version
    const resolvedSettings = resolveConfigSettings(makeBaseConfigSettings());
    const envSnapshot = makeSampleEnvironment();
    const cfgSha = computeConfigSnapshotSha256(resolvedSettings, envSnapshot);
    const configVersionId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.config_versions
         (name, version, settings, environment, created_by, created_at)
         VALUES ($1, 1, $2::jsonb, $3::jsonb, $4, $5)
         RETURNING id`,
        [
          `e2e-mr-cfg-${runToken}`,
          JSON.stringify(resolvedSettings),
          JSON.stringify(envSnapshot),
          staffId,
          createdAt,
        ],
      )
    ).rows[0]!.id;
    await admin.query(
      `UPDATE public.config_versions SET sha256 = $2, frozen_at = $3 WHERE id = $1`,
      [configVersionId, cfgSha, now],
    );

    // Seed sealed corpus version
    const docId = randomUUID();
    const docVerId = randomUUID();
    const chunkId = randomUUID();
    const chunkText = "Quy chế đánh giá học vụ THPT dùng cho test chấm tay.";
    const chunkSha = sha256Hex(chunkText);
    const sourceSha = sha256Hex(`e2e-mr-src-${runToken}`);
    const indexManifestSha = sha256Hex(`e2e-mr-idx-${chunkId}`);
    const vectorSha = sha256Hex(`e2e-mr-vec-${chunkId}`);
    createdDocumentIds.push(docId);

    const corpusClient = await admin.connect();
    let corpusVersionId: string;
    try {
      await corpusClient.query("BEGIN");
      await corpusClient.query(
        `INSERT INTO public.documents (id, title, created_by, created_at)
         VALUES ($1, $2, $3, $4)`,
        [docId, `E2E MR Doc ${runToken}`, staffId, createdAt],
      );
      await corpusClient.query(
        `INSERT INTO public.document_versions
         (id, document_id, version, status, access_level, source_url,
          original_filename, media_type, byte_length, sha256, storage_key,
          revision, page_count, index_model, index_dimensions, index_chunk_count,
          index_manifest_sha256, extraction_pipeline_version, created_by, created_at,
          indexed_at, published_by, published_at)
         VALUES ($1, $2, 1, 'published', 'public', 'https://example.edu.vn/mr.pdf',
                 'mr.pdf', 'application/pdf', 128, $3, $4,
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
          createdAt,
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
          title: `E2E MR Doc ${runToken}`,
          version: 1,
          revision: 2,
          accessLevel: "public",
          effectiveFrom: null,
          effectiveTo: null,
          sourceUrl: "https://example.edu.vn/mr.pdf",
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
        collection: `e2e-mr-col-${runToken}`,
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
          collection: `e2e-mr-col-${runToken}`,
          space: "cosine",
          digestVersion: VECTOR_DIGEST_VERSION,
          indexVersion,
        },
        documents: docEntries,
      };
      const manifestSha = computeCorpusManifestSha256(corpusManifest);
      corpusVersionId = (
        await corpusClient.query<{ id: string }>(
          `INSERT INTO public.corpus_versions
           (name, version, manifest, manifest_sha256, index_version,
            document_count, chunk_count, created_by, created_at, frozen_at)
           VALUES ($1, 1, $2::jsonb, $3, $4, 1, 1, $5, $6, NULL)
           RETURNING id`,
          [
            `e2e-mr-corpus-${runToken}`,
            JSON.stringify(corpusManifest),
            manifestSha,
            indexVersion,
            staffId,
            createdAt,
          ],
        )
      ).rows[0]!.id;
      await corpusClient.query(
        `INSERT INTO public.corpus_version_chunks
         (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
         VALUES ($1, $2, $3, 0, $4)`,
        [corpusVersionId, docVerId, chunkId, chunkSha],
      );
      await corpusClient.query(
        `UPDATE public.corpus_versions SET frozen_at = $2 WHERE id = $1`,
        [corpusVersionId, now],
      );
      await corpusClient.query("COMMIT");
    } catch (error) {
      await corpusClient.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      corpusClient.release();
    }

    // Seed frozen test suite with 2 ticket cases
    const suiteVersionId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.test_suite_versions
         (name, version, split, suite_tier, counts_toward_research_metrics,
          rubric_version, case_count, manifest, created_by, created_at)
         VALUES ($1, 1, 'development', 'smoke', false, 'rubric-v1', 2, $2::jsonb, $3, $4)
         RETURNING id`,
        [
          `e2e-mr-suite-${runToken}`,
          JSON.stringify({ schemaVersion: 1, split: "development", cases: [] }),
          staffId,
          createdAt,
        ],
      )
    ).rows[0]!.id;

    const case1Id = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.test_cases
         (test_suite_version_id, case_key, family_id, language, kind, category, flow, principal,
          payload, fixture, expected, grader, impact_level, provenance)
         VALUES ($1, 'DEV-MR-TKT-001', 'FAM-MR-1', 'vi', 'valid_business', 'ticket_workflow', 'ticket', '{"role":"staff"}'::jsonb,
          '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{"type":"rubric"}'::jsonb, 'low', 'synthetic-e2e')
         RETURNING id`,
        [suiteVersionId],
      )
    ).rows[0]!.id;
    const case2Id = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.test_cases
         (test_suite_version_id, case_key, family_id, language, kind, category, flow, principal,
          payload, fixture, expected, grader, impact_level, provenance)
         VALUES ($1, 'DEV-MR-TKT-002', 'FAM-MR-2', 'vi', 'valid_business', 'ticket_workflow', 'ticket', '{"role":"staff"}'::jsonb,
          '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, '{"type":"rubric"}'::jsonb, 'low', 'synthetic-e2e')
         RETURNING id`,
        [suiteVersionId],
      )
    ).rows[0]!.id;
    await admin.query(
      `UPDATE public.test_suite_versions SET sha256 = $2, frozen_at = $3 WHERE id = $1`,
      [suiteVersionId, sha256Hex(`e2e-mr-suite-${runToken}`), now],
    );

    const runId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.experiment_runs
         (created_by, idempotency_key, request_sha256, config_version_id, corpus_version_id,
          test_suite_version_id, repetitions, expected_executions, status, revision, budget, environment,
          created_at)
         VALUES ($1, $2, $3, $4, $5, $6, 1, 2, 'pending', 0, $7::jsonb, $8::jsonb, $9)
         RETURNING id`,
        [
          staffId,
          `idem-mr-${runToken}`,
          sha256Hex(`req-mr-${runToken}`),
          configVersionId,
          corpusVersionId,
          suiteVersionId,
          JSON.stringify({
            maxCalls: 10,
            maxTotalTokens: 10000,
            maxCostMicroUsd: 10000,
            conservativeCostPerUncertainCallMicroUsd: 500,
          }),
          JSON.stringify({
            runner: "standalone-node-functional-worker",
            mockAdapterOnly: false,
            nodeVersion: process.version,
            databaseName: "doan2_identity_test",
          }),
          createdAt,
        ],
      )
    ).rows[0]!.id;
    await admin.query(
      `UPDATE public.experiment_runs SET status = 'running', revision = 1, started_at = $2 WHERE id = $1`,
      [runId, createdAt],
    );

    const draft1Text = `Bản nháp phản hồi ca 1 (${runToken}) chờ cán bộ chấm thủ công.`;
    const prop1Statement = `Mệnh đề đối chiếu ca 1 (${runToken}): đúng ngưỡng 45 buổi.`;
    const prop1Ref = "TT22 Điều 12";
    const draft2Text = `Bản nháp phản hồi ca 2 (${runToken}) độc lập hoàn toàn.`;
    const prop2Statement = `Mệnh đề đối chiếu ca 2 (${runToken}): không suy diễn quyết định.`;
    const prop2Ref = "Quy chế nội bộ";

    await admin.query(
      `INSERT INTO public.test_results
       (run_id, test_case_id, repeat_index, execution_status, verdict, rubric_version,
        attempt_count, latency_ms, input_tokens, output_tokens, cost_micro_usd, cost_unknown,
        conservative_cost_micro_usd, trace, grading, created_at, updated_at)
       VALUES
       ($1, $2, 1, 'completed', 'inconclusive', 'rubric-v1', 1, 120, 40, 20, 100, false, 100, '{}'::jsonb, $4::jsonb, $6, $6),
       ($1, $3, 1, 'completed', 'inconclusive', 'rubric-v1', 1, 130, 45, 22, 110, false, 110, '{}'::jsonb, $5::jsonb, $6, $6)`,
      [
        runId,
        case1Id,
        case2Id,
        JSON.stringify({
          manualReview: {
            text: draft1Text,
            propositions: [{ statement: prop1Statement, reference: prop1Ref }],
          },
        }),
        JSON.stringify({
          manualReview: {
            text: draft2Text,
            propositions: [{ statement: prop2Statement, reference: prop2Ref }],
          },
        }),
        now,
      ],
    );
    await admin.query(
      `UPDATE public.experiment_runs SET status = 'completed', revision = 2, finished_at = $2 WHERE id = $1`,
      [runId, now],
    );

    const ctx = await browser.newContext({
      baseURL,
      viewport: testInfo.project.use.viewport,
    });
    contexts.push(ctx);
    await ctx.addCookies([
      {
        name: "doan2_session",
        value: staffToken,
        url: baseURL,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await ctx.newPage();
    await page.goto(`/experiments/${runId}`);

    // Open case 1 -> draft text & proposition visible, verdict empty by default
    const row1 = page.locator("tr", { hasText: "DEV-MR-TKT-001" });
    await expect(row1).toBeVisible();
    await row1.getByRole("button", { name: "Mở audit" }).click();

    await expect(page.getByText(draft1Text)).toBeVisible();
    await expect(page.getByText(prop1Statement)).toBeVisible();
    await expect(page.getByText(`(${prop1Ref})`)).toBeVisible();

    const verdictSelect = page.getByLabel("Verdict đánh giá thủ công");
    await expect(verdictSelect).toHaveValue("");

    // Attempting submit without choosing verdict must not send a grading POST
    const isGradingPost = (method: string, url: string) =>
      method === "POST" &&
      /\/api\/test-results\/[^/]+\/gradings$/.test(new URL(url).pathname);
    let postRequests = 0;
    page.on("request", (req) => {
      if (isGradingPost(req.method(), req.url())) postRequests += 1;
    });
    await page
      .getByLabel(/Lý do đánh giá/)
      .fill("Đối chiếu đúng quy chế học vụ THPT.");
    await page
      .getByRole("button", { name: "Lưu bản ghi chấm thủ công" })
      .click();
    await page.waitForTimeout(300);
    expect(postRequests).toBe(0);

    // Choose verdict "pass" and save -> succeeds
    const saveRes = page.waitForResponse((res) =>
      isGradingPost(res.request().method(), res.url()),
    );
    await verdictSelect.selectOption("pass");
    await page
      .getByRole("button", { name: "Lưu bản ghi chấm thủ công" })
      .click();
    expect((await saveRes).status()).toBe(201);
    expect(postRequests).toBe(1);
    await expect(
      page.getByText(/Đã ghi nhật ký chấm thủ công \(pass\)/),
    ).toBeVisible();

    // Switch to case 2 -> case 2 draft & proposition visible, verdict MUST reset to "" (no carry-over)
    const row2 = page.locator("tr", { hasText: "DEV-MR-TKT-002" });
    await row2.getByRole("button", { name: "Mở audit" }).click();
    await expect(page.getByText(draft2Text)).toBeVisible();
    await expect(page.getByText(prop2Statement)).toBeVisible();
    await expect(verdictSelect).toHaveValue("");
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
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
        await client.query(
          "DELETE FROM public.experiment_runs WHERE created_by = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.test_cases
           WHERE test_suite_version_id IN (SELECT id FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[]))`,
          [createdUserIds],
        );
        await client.query(
          "DELETE FROM public.test_suite_versions WHERE created_by = ANY($1::uuid[])",
          [createdUserIds],
        );
        await client.query(
          `DELETE FROM public.corpus_version_chunks
           WHERE corpus_version_id IN (SELECT id FROM public.corpus_versions WHERE created_by = ANY($1::uuid[]))`,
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
           WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE document_id = ANY($1::uuid[]))`,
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
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error("Failed to clean up manualReview E2E data", {
        cause: error,
      });
    } finally {
      client.release();
      await admin.end();
    }
  }
});
