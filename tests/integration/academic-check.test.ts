import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool, type PoolClient } from "pg";
import {
  computeAcademicRecordChecksum,
  normalizeIsoTimestamp,
  parseAcademicLabFixture,
  type AcademicLabFixture,
} from "../../src/contracts/academic.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { RetrievedChunk } from "../../src/contracts/knowledge.ts";
import { ChromaClient } from "chromadb";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { seedLab } from "../../scripts/seed-lab.ts";
import { GenerationError } from "../../src/contracts/ai.ts";
import {
  ACADEMIC_EXPLANATION_CONFIG_KEY,
  AcademicError,
  buildTemplateExplanation,
  type AcademicExplanationProvider,
} from "../../src/modules/academic/public.ts";
import { getAcademicExplanationProvider } from "../../src/modules/academic/infrastructure/openai-explanation.ts";
import {
  checkEligibility,
  getOwnAcademicProfile,
  productionInFlightAcademicChecks,
  type AcademicEligibilityServices,
} from "../../src/server/composition/academic.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { GenerationPermitPool } from "../../src/server/generation-permits.ts";
import { startTestEmbeddingService } from "../fixtures/embedding-service.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});

const profileRoute =
  await import("../../src/app/api/me/academic-profile/route.ts");
const eligibilityRoute =
  await import("../../src/app/api/me/eligibility-checks/route.ts");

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

const manifest = JSON.parse(
  await readFile(resolve("data/corpus/manifest.json"), "utf8"),
) as { items: Array<{ id: string }> };
const allowedCorpusIds = new Set(manifest.items.map((item) => item.id));
const baseFixture = parseAcademicLabFixture(
  JSON.parse(await readFile(resolve("eval/fixtures/lab.json"), "utf8")),
  allowedCorpusIds,
);

function buildAllLinkedFixture(
  base: AcademicLabFixture,
  runTag: string,
  issuer: string,
  subjectsByOrigCode: ReadonlyMap<string, string>,
): {
  fixture: AcademicLabFixture;
  codeMap: Map<string, string>;
} {
  const codeMap = new Map<string, string>();
  const students = base.students.map((student, index) => {
    const mappedCode = `HS-C-${runTag}-${String(index + 1).padStart(3, "0")}`;
    codeMap.set(student.studentCode, mappedCode);
    const subject = subjectsByOrigCode.get(student.studentCode);
    if (!subject) {
      throw new Error(`Missing test user subject for ${student.studentCode}`);
    }
    return {
      ...student,
      studentCode: mappedCode,
      identity: { issuer, subject },
    };
  });
  const snapshots = base.snapshots.map((snapshot) => ({
    ...snapshot,
    studentCode: codeMap.get(snapshot.studentCode)!,
  }));
  const oracleCases = base.oracleCases.map((item) => ({
    ...item,
    studentCode: codeMap.get(item.studentCode)!,
  }));
  return {
    fixture: { ...base, students, snapshots, oracleCases },
    codeMap,
  };
}

function makeCtx(
  userId: string,
  role: "student" | "staff",
  now: Date,
  sessionBindingHash = "b".repeat(64),
): RequestContext {
  return {
    actor: { id: userId, role },
    sessionBindingHash,
    requestId: randomUUID(),
    now,
  };
}

function makeEchoExplainer(options?: {
  citedChunkIds?: string[];
  onExplain?: () => Promise<void> | void;
}): AcademicExplanationProvider {
  return {
    async countTokens() {
      return 120;
    },
    async explain(input) {
      if (options?.onExplain) {
        await options.onExplain();
      }
      const allowedIds = new Set(input.sources.map((s) => s.chunkId));
      const citedChunkIds = (options?.citedChunkIds ?? []).filter((id) =>
        allowedIds.has(id),
      );
      const summary =
        input.outcome.overallStatus === "met"
          ? "Cả ba điều kiện nền mô phỏng đều đạt ngưỡng quy định. Đây không phải quyết định chính thức của nhà trường."
          : input.outcome.requiresStaffReview
            ? "Từ mốc TT89/2026 hồ sơ cần cán bộ rà soát thủ công nên chưa kết luận tự động."
            : input.outcome.overallStatus === "not_met"
              ? "Học sinh chưa đáp ứng ít nhất một điều kiện mô phỏng theo quy định."
              : "Hồ sơ hiện chưa đủ dữ liệu để kết luận điều kiện học vụ mô phỏng.";
      return {
        declaredOverallStatus: input.outcome.overallStatus,
        declaredRequiresStaffReview: input.outcome.requiresStaffReview,
        declaredReason: input.outcome.reason,
        conditionNotes: input.outcome.conditions.map((c) => ({
          code: c.code,
          declaredStatus: c.status,
          note:
            c.code === "THPT-ABSENCES" && typeof c.observedValue === "number"
              ? `Số buổi nghỉ ghi nhận ${c.observedValue} buổi.`
              : `Trạng thái ${c.status}.`,
        })),
        summary,
        citedChunkIds,
        inputTokens: 120,
        outputTokens: 45,
        modelId: "gpt-6-luna",
      };
    },
  };
}

function makeServices(
  pool: Pool,
  overrides: Partial<AcademicEligibilityServices> = {},
): AcademicEligibilityServices {
  return {
    pool,
    getExplainer: () => makeEchoExplainer(),
    retrieve: async () => [],
    permits: new GenerationPermitPool(),
    inFlightActors: new Set<string>(),
    now: () => new Date("2026-10-25T08:00:00.000Z"),
    env: {},
    deadlineMs: 60_000,
    ...overrides,
  };
}

test("T08 academic eligibility schema, evaluation, fallbacks and HTTP routes", async (t) => {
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
    ACADEMIC_REFERENCE_AT: process.env.ACADEMIC_REFERENCE_AT,
    CHROMA_URL: process.env.CHROMA_URL,
    CHROMA_COLLECTION: process.env.CHROMA_COLLECTION,
  };
  process.env.DATABASE_URL = runtimeUrl;

  const runId = randomUUID();
  const runTag = runId.slice(0, 8);
  const issuer = `https://academic-check.invalid/${runId}`;
  const createdUserIds: string[] = [];
  const extraStudentIds: string[] = [];
  const extraRuleIds: string[] = [];
  const createdDocIds: string[] = [];
  const cleanupRefs: {
    suiteLockClient?: PoolClient;
    tempDir?: string;
  } = {};

  t.after(async () => {
    const cleanup = await admin.connect();
    try {
      await cleanup.query("BEGIN");
      await cleanup.query("SELECT pg_advisory_xact_lock(207619, 5)");

      const studentRows = (
        await cleanup.query<{ id: string }>(
          `SELECT id FROM public.thpt_students
           WHERE student_code LIKE $1 OR id = ANY($2::uuid[])`,
          [`HS-C-${runTag}-%`, extraStudentIds],
        )
      ).rows.map((r) => r.id);

      if (createdUserIds.length > 0 || studentRows.length > 0) {
        await cleanup.query(
          `DELETE FROM public.thpt_academic_check_citations
           WHERE check_id IN (
             SELECT id FROM public.thpt_academic_checks
             WHERE user_id = ANY($1::uuid[]) OR student_id = ANY($2::uuid[])
           )`,
          [createdUserIds, studentRows],
        );
        await cleanup.query(
          `DELETE FROM public.thpt_academic_checks
           WHERE user_id = ANY($1::uuid[]) OR student_id = ANY($2::uuid[])`,
          [createdUserIds, studentRows],
        );
      }

      if (studentRows.length > 0) {
        await cleanup.query(
          "DELETE FROM public.thpt_academic_snapshots WHERE student_id = ANY($1::uuid[])",
          [studentRows],
        );
        await cleanup.query(
          "DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])",
          [studentRows],
        );
      }

      if (extraRuleIds.length > 0) {
        await cleanup.query(
          "DELETE FROM public.thpt_rule_versions WHERE id = ANY($1::uuid[])",
          [extraRuleIds],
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
          "DELETE FROM public.document_versions WHERE document_id = ANY($1::uuid[])",
          [createdDocIds],
        );
        await cleanup.query(
          "DELETE FROM public.documents WHERE id = ANY($1::uuid[])",
          [createdDocIds],
        );
      }

      if (createdUserIds.length > 0) {
        await cleanup.query(
          "DELETE FROM public.auth_sessions WHERE user_id = ANY($1::uuid[])",
          [createdUserIds],
        );
        await cleanup.query(
          "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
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
          .query("SELECT pg_advisory_unlock(207619, 6)")
          .catch(() => {});
        cleanupRefs.suiteLockClient.release();
      }
      if (cleanupRefs.tempDir) {
        await rm(cleanupRefs.tempDir, { recursive: true, force: true });
      }
      globalThis.fetch = originalGlobalFetch;
      await closePool();
      await pool.end();
      await admin.end();
    }
  });

  cleanupRefs.suiteLockClient = await admin.connect();
  await cleanupRefs.suiteLockClient.query("SELECT pg_advisory_lock(207619, 6)");

  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);

  cleanupRefs.tempDir = await mkdtemp(join(tmpdir(), "doan2-t08-check-"));
  const now = new Date("2026-10-24T05:00:00.000Z");

  const subjectsByOrigCode = new Map<string, string>();
  const userIdByOrigCode = new Map<string, string>();
  for (const s of baseFixture.students) {
    const subj = `stu-${s.studentCode}-${runTag}`;
    subjectsByOrigCode.set(s.studentCode, subj);
    const res = await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, $2, $3, 'student', true, $4)
       RETURNING id`,
      [issuer, subj, s.fullName, now],
    );
    const uid = res.rows[0].id;
    createdUserIds.push(uid);
    userIdByOrigCode.set(s.studentCode, uid);
  }

  const unlinkedUserId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, $2, 'Unlinked Student', 'student', true, $3)
       RETURNING id`,
      [issuer, `unlinked-${runTag}`, now],
    )
  ).rows[0].id;
  createdUserIds.push(unlinkedUserId);

  const staffUserId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES ($1, $2, 'Staff Reviewer', 'staff', true, $3)
       RETURNING id`,
      [issuer, `staff-${runTag}`, now],
    )
  ).rows[0].id;
  createdUserIds.push(staffUserId);

  const { fixture, codeMap } = buildAllLinkedFixture(
    baseFixture,
    runTag,
    issuer,
    subjectsByOrigCode,
  );
  const derivedPath = join(cleanupRefs.tempDir, "lab.json");
  await writeFile(derivedPath, JSON.stringify(fixture), "utf8");

  const seedResult = await seedLab(derivedPath, {
    adminUrl,
    runtimeUrl,
    database: "doan2_identity_test",
  });
  assert.equal(seedResult.studentCount, 15);
  assert.equal(seedResult.snapshotCount, 17);
  assert.equal(seedResult.ruleVersionCount, 2);

  const studentRows = (
    await pool.query<{
      id: string;
      student_code: string;
      user_id: string | null;
    }>(
      "SELECT id, student_code, user_id FROM public.thpt_students WHERE student_code LIKE $1",
      [`HS-C-${runTag}-%`],
    )
  ).rows;
  const studentIdByOrigCode = new Map<string, string>();
  for (const [origCode, mappedCode] of codeMap.entries()) {
    const found = studentRows.find((r) => r.student_code === mappedCode);
    assert.ok(found, `Missing student row for ${origCode}`);
    studentIdByOrigCode.set(origCode, found.id);
  }

  const ruleV1 = (
    await pool.query<{
      id: string;
      rule_set_code: string;
      version: number;
      checksum: string;
    }>(
      "SELECT id, rule_set_code, version, checksum FROM public.thpt_rule_versions WHERE rule_set_code = 'THPT-PROMOTION' AND version = 1",
    )
  ).rows[0];
  assert.ok(ruleV1);

  const snap001 = (
    await pool.query<{
      id: string;
      version: number;
      as_of: Date;
      checksum: string;
    }>(
      "SELECT id, version, as_of, checksum FROM public.thpt_academic_snapshots WHERE student_id = $1 AND version = 1",
      [studentIdByOrigCode.get("HS-LAB-001")!],
    )
  ).rows[0];
  assert.ok(snap001);

  const snap002 = (
    await pool.query<{
      id: string;
      version: number;
      as_of: Date;
      checksum: string;
    }>(
      "SELECT id, version, as_of, checksum FROM public.thpt_academic_snapshots WHERE student_id = $1 AND version = 1",
      [studentIdByOrigCode.get("HS-LAB-002")!],
    )
  ).rows[0];
  assert.ok(snap002);

  await t.test(
    "1. 005-academic-checks schema, runtime grants, CHECK constraints and immutability trigger",
    async () => {
      const migRow = await admin.query(
        "SELECT 1 FROM public.schema_migrations WHERE version = '005-academic-checks'",
      );
      assert.equal(migRow.rowCount, 1);

      const u1 = userIdByOrigCode.get("HS-LAB-001")!;
      const s1 = studentIdByOrigCode.get("HS-LAB-001")!;
      const validConditions = [
        {
          code: "THPT-LEARNING",
          title: "Kết quả học tập cả năm",
          status: "met",
          observedValue: "tot",
          requiredValue: "dat",
          sourceIds: ["MOET-22-2021"],
        },
        {
          code: "THPT-CONDUCT",
          title: "Kết quả rèn luyện cả năm",
          status: "met",
          observedValue: "tot",
          requiredValue: "dat",
          sourceIds: ["MOET-22-2021"],
        },
        {
          code: "THPT-ABSENCES",
          title: "Số buổi nghỉ trong năm học",
          status: "met",
          observedValue: 0,
          requiredValue: 45,
          sourceIds: ["MOET-22-2021"],
        },
      ];

      // doan2_app can INSERT & SELECT
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO public.thpt_academic_checks (
           user_id, student_id,
           profile_version_id, profile_version, profile_as_of, profile_checksum,
           rule_version_id, rule_set_code, rule_version, rule_checksum,
           school_year, config_key, reference_at, checked_at,
           overall_status, requires_staff_review, reason,
           conditions, corpus_source_ids,
           explanation, explanation_mode
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
           '2025-2026', $11, $12, $12,
           'met', false, 'conditions_met',
           $13::jsonb, ARRAY['MOET-22-2021'],
           'Template explanation', 'template_fallback'
         ) RETURNING id`,
        [
          u1,
          s1,
          snap001.id,
          snap001.version,
          snap001.as_of,
          snap001.checksum,
          ruleV1.id,
          ruleV1.rule_set_code,
          ruleV1.version,
          ruleV1.checksum,
          ACADEMIC_EXPLANATION_CONFIG_KEY,
          now,
          JSON.stringify(validConditions),
        ],
      );
      const checkId = inserted.rows[0].id;
      assert.equal(
        (
          await pool.query(
            "SELECT id FROM public.thpt_academic_checks WHERE id = $1",
            [checkId],
          )
        ).rowCount,
        1,
      );

      // doan2_app can UPDATE allowed explanation columns (both fallback warning & AI enrichment)
      await pool.query(
        "UPDATE public.thpt_academic_checks SET ai_warning = 'AI_EXPLANATION_UNAVAILABLE', latency_ms = 12 WHERE id = $1",
        [checkId],
      );
      await pool.query(
        `UPDATE public.thpt_academic_checks
         SET explanation = 'AI verified explanation',
             explanation_mode = 'ai',
             explanation_model_id = 'gpt-6-luna',
             input_tokens = 80,
             output_tokens = 25,
             latency_ms = 40,
             ai_warning = NULL
         WHERE id = $1`,
        [checkId],
      );

      // Create a document chunk & verify doan2_app can INSERT/SELECT citations
      const docId = (
        await admin.query<{ id: string }>(
          "INSERT INTO public.documents (title, created_by, created_at) VALUES ('Schema Doc', $1, $2) RETURNING id",
          [staffUserId, now],
        )
      ).rows[0].id;
      createdDocIds.push(docId);
      const verId = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.document_versions (
             document_id, version, status, access_level, source_url, original_filename,
             media_type, byte_length, sha256, storage_key, created_by, created_at,
             index_model, index_dimensions, index_chunk_count, index_manifest_sha256,
             indexed_at, published_by, published_at
           ) VALUES (
             $1, 1, 'published', 'public', 'https://example.edu.vn/doc', 'doc.txt',
             'text/plain', 10, $2, $3, $4, $5,
             'text-embedding-3-small', 1024, 1, $2, $5, $4, $5
           )
           RETURNING id`,
          [docId, "a".repeat(64), randomUUID(), staffUserId, now],
        )
      ).rows[0].id;
      const chunkId = (
        await admin.query<{ id: string }>(
          "INSERT INTO public.chunks (document_version_id, chunk_index, text, sha256) VALUES ($1, 0, 'TT22 chunk', $2) RETURNING id",
          [verId, "b".repeat(64)],
        )
      ).rows[0].id;
      await pool.query(
        "INSERT INTO public.thpt_academic_check_citations (check_id, ordinal, chunk_id) VALUES ($1, 1, $2)",
        [checkId, chunkId],
      );

      // doan2_app gets permission denied on DELETE & UPDATE of immutable columns
      for (const [sql, params] of [
        ["DELETE FROM public.thpt_academic_checks WHERE id = $1", [checkId]],
        [
          "DELETE FROM public.thpt_academic_check_citations WHERE check_id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET overall_status = 'not_met' WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET reason = 'condition_not_met' WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET requires_staff_review = true WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET conditions = '[]'::jsonb WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET config_key = 'tampered' WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET profile_version_id = NULL WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET rule_version_id = NULL WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET corpus_source_ids = ARRAY['MOET-89-2026'] WHERE id = $1",
          [checkId],
        ],
      ] as const) {
        await assert.rejects(
          pool.query(sql, [...params]),
          /permission denied/i,
          sql,
        );
      }

      // Admin connection is blocked by thpt_academic_checks_guard_trigger on immutable UPDATEs
      for (const [sql, params] of [
        [
          "UPDATE public.thpt_academic_checks SET overall_status = 'not_met' WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET conditions = $2::jsonb WHERE id = $1",
          [checkId, JSON.stringify(validConditions.slice().reverse())],
        ],
        [
          "UPDATE public.thpt_academic_checks SET config_key = 'other' WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET reason = 'condition_not_met' WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET requires_staff_review = true WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET profile_version_id = NULL WHERE id = $1",
          [checkId],
        ],
        [
          "UPDATE public.thpt_academic_checks SET rule_version_id = NULL WHERE id = $1",
          [checkId],
        ],
      ] as const) {
        await assert.rejects(
          admin.query(sql, [...params]),
          /Deterministic academic check fields are immutable/,
          sql,
        );
      }

      // Trigger rejects INSERT linking another student's student_id, profile_version_id, or mismatched metadata
      await assert.rejects(
        pool.query(
          `INSERT INTO public.thpt_academic_checks (
             user_id, student_id, school_year, config_key, reference_at, checked_at,
             overall_status, requires_staff_review, reason, conditions, corpus_source_ids,
             explanation, explanation_mode
           ) VALUES (
             $1, $2, '2025-2026', $3, $4, $4,
             'insufficient_data', false, 'no_snapshot', $5::jsonb, ARRAY['MOET-22-2021'],
             'Text', 'template_fallback'
           )`,
          [
            u1,
            studentIdByOrigCode.get("HS-LAB-002")!,
            ACADEMIC_EXPLANATION_CONFIG_KEY,
            now,
            JSON.stringify(validConditions),
          ],
        ),
        /does not belong to user_id/,
      );

      await assert.rejects(
        pool.query(
          `INSERT INTO public.thpt_academic_checks (
             user_id, student_id,
             profile_version_id, profile_version, profile_as_of, profile_checksum,
             rule_version_id, rule_set_code, rule_version, rule_checksum,
             school_year, config_key, reference_at, checked_at,
             overall_status, requires_staff_review, reason, conditions, corpus_source_ids,
             explanation, explanation_mode
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             '2025-2026', $11, $12, $12,
             'met', false, 'conditions_met', $13::jsonb, ARRAY['MOET-22-2021'],
             'Text', 'template_fallback'
           )`,
          [
            u1,
            s1,
            snap002.id,
            snap002.version,
            snap002.as_of,
            snap002.checksum,
            ruleV1.id,
            ruleV1.rule_set_code,
            ruleV1.version,
            ruleV1.checksum,
            ACADEMIC_EXPLANATION_CONFIG_KEY,
            now,
            JSON.stringify(validConditions),
          ],
        ),
        /profile_version_id metadata mismatch/,
      );

      await assert.rejects(
        pool.query(
          `INSERT INTO public.thpt_academic_checks (
             user_id, student_id,
             profile_version_id, profile_version, profile_as_of, profile_checksum,
             rule_version_id, rule_set_code, rule_version, rule_checksum,
             school_year, config_key, reference_at, checked_at,
             overall_status, requires_staff_review, reason, conditions, corpus_source_ids,
             explanation, explanation_mode
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, 999, $9,
             '2025-2026', $10, $11, $11,
             'met', false, 'conditions_met', $12::jsonb, ARRAY['MOET-22-2021'],
             'Text', 'template_fallback'
           )`,
          [
            u1,
            s1,
            snap001.id,
            snap001.version,
            snap001.as_of,
            snap001.checksum,
            ruleV1.id,
            ruleV1.rule_set_code,
            ruleV1.checksum,
            ACADEMIC_EXPLANATION_CONFIG_KEY,
            now,
            JSON.stringify(validConditions),
          ],
        ),
        /rule_version_id metadata mismatch/,
      );

      // CHECK rejects malformed conditions & contradictory requires_staff_review / reason
      await assert.rejects(
        pool.query(
          `INSERT INTO public.thpt_academic_checks (
             user_id, config_key, reference_at, checked_at,
             overall_status, requires_staff_review, reason, conditions, corpus_source_ids,
             explanation, explanation_mode
           ) VALUES (
             $1, $2, $3, $3, 'insufficient_data', false, 'no_profile', '[null, null, null]'::jsonb, '{}'::text[],
             'Text', 'template_fallback'
           )`,
          [unlinkedUserId, ACADEMIC_EXPLANATION_CONFIG_KEY, now],
        ),
      );
      await assert.rejects(
        pool.query(
          `INSERT INTO public.thpt_academic_checks (
             user_id, config_key, reference_at, checked_at,
             overall_status, requires_staff_review, reason, conditions, corpus_source_ids,
             explanation, explanation_mode
           ) VALUES (
             $1, $2, $3, $3, 'insufficient_data', false, 'no_profile', $4::jsonb, '{}'::text[],
             'Text', 'template_fallback'
           )`,
          [
            unlinkedUserId,
            ACADEMIC_EXPLANATION_CONFIG_KEY,
            now,
            JSON.stringify([
              validConditions[1],
              validConditions[0],
              validConditions[2],
            ]),
          ],
        ),
      );
      await assert.rejects(
        pool.query(
          `INSERT INTO public.thpt_academic_checks (
             user_id, student_id,
             profile_version_id, profile_version, profile_as_of, profile_checksum,
             rule_version_id, rule_set_code, rule_version, rule_checksum,
             school_year, config_key, reference_at, checked_at,
             overall_status, requires_staff_review, reason, conditions, corpus_source_ids,
             explanation, explanation_mode
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             '2025-2026', $11, $12, $12,
             'insufficient_data', false, 'staff_review_required', $13::jsonb, ARRAY['MOET-22-2021'],
             'Text', 'template_fallback'
           )`,
          [
            u1,
            s1,
            snap001.id,
            snap001.version,
            snap001.as_of,
            snap001.checksum,
            ruleV1.id,
            ruleV1.rule_set_code,
            ruleV1.version,
            ruleV1.checksum,
            ACADEMIC_EXPLANATION_CONFIG_KEY,
            now,
            JSON.stringify(validConditions),
          ],
        ),
      );

      // Clean up test 1 rows so subsequent tests start cleanly
      await admin.query(
        "DELETE FROM public.thpt_academic_check_citations WHERE check_id = $1",
        [checkId],
      );
      await admin.query(
        "DELETE FROM public.thpt_academic_checks WHERE id = $1",
        [checkId],
      );
    },
  );

  await t.test(
    "2. All 18 T07 oracle cases (T07-001..T07-018) match deterministic evaluation and DB persistence",
    async () => {
      assert.equal(fixture.oracleCases.length, 18);
      const revCodeMap = new Map(
        Array.from(codeMap.entries(), ([orig, mapped]) => [mapped, orig]),
      );

      for (const [idx, oracle] of fixture.oracleCases.entries()) {
        const origCode = revCodeMap.get(oracle.studentCode)!;
        const userId = userIdByOrigCode.get(origCode)!;
        const refDate = new Date(oracle.referenceAt);
        const wallClock = new Date(
          Date.UTC(2026, 9, 25, 10, idx, 0), // 2026-10-25T10:idx:00Z, distinct from referenceAt
        );
        assert.notEqual(wallClock.toISOString(), refDate.toISOString());

        const dto = await checkEligibility(
          makeCtx(userId, "student", refDate),
          makeServices(pool, { now: () => wallClock }),
        );

        assert.equal(dto.referenceAt, refDate.toISOString(), oracle.caseId);
        assert.equal(dto.checkedAt, wallClock.toISOString(), oracle.caseId);
        assert.notEqual(dto.checkedAt, dto.referenceAt, oracle.caseId);
        assert.equal(
          dto.profileAsOf,
          oracle.expectedSnapshot
            ? normalizeIsoTimestamp(oracle.expectedSnapshot.asOf, "asOf")
            : null,
          oracle.caseId,
        );
        assert.equal(
          dto.profileVersion,
          oracle.expectedSnapshot?.version ?? null,
          oracle.caseId,
        );
        assert.equal(
          dto.ruleSetCode,
          oracle.expectedRule?.ruleSetCode ?? null,
          oracle.caseId,
        );
        assert.equal(
          dto.ruleVersion,
          oracle.expectedRule?.version ?? null,
          oracle.caseId,
        );
        assert.equal(dto.overallStatus, oracle.expectedOverall, oracle.caseId);
        assert.equal(
          dto.requiresStaffReview,
          oracle.requiresStaffReview,
          oracle.caseId,
        );
        assert.equal(dto.reason, oracle.reason, oracle.caseId);
        assert.deepEqual(
          dto.corpusSourceIds,
          oracle.corpusSourceIds,
          oracle.caseId,
        );
        assert.deepEqual(
          dto.conditions.map((c) => c.code),
          ["THPT-LEARNING", "THPT-CONDUCT", "THPT-ABSENCES"],
          oracle.caseId,
        );
        for (const cond of dto.conditions) {
          assert.equal(
            cond.status,
            oracle.expectedConditions[cond.code],
            `${oracle.caseId}:${cond.code}`,
          );
        }

        const persisted = (
          await pool.query<{
            reference_at: Date;
            checked_at: Date;
            profile_as_of: Date | null;
            rule_set_code: string | null;
            rule_version: number | null;
            overall_status: string;
            requires_staff_review: boolean;
            reason: string;
            corpus_source_ids: string[];
            config_key: string;
          }>(
            `SELECT reference_at, checked_at, profile_as_of, rule_set_code, rule_version,
                    overall_status, requires_staff_review, reason, corpus_source_ids, config_key
             FROM public.thpt_academic_checks WHERE id = $1`,
            [dto.id],
          )
        ).rows[0];
        assert.ok(persisted, oracle.caseId);
        assert.equal(
          persisted.reference_at.toISOString(),
          dto.referenceAt,
          oracle.caseId,
        );
        assert.equal(
          persisted.checked_at.toISOString(),
          dto.checkedAt,
          oracle.caseId,
        );
        assert.equal(
          persisted.profile_as_of
            ? persisted.profile_as_of.toISOString()
            : null,
          dto.profileAsOf,
          oracle.caseId,
        );
        assert.equal(persisted.rule_set_code, dto.ruleSetCode, oracle.caseId);
        assert.equal(persisted.rule_version, dto.ruleVersion, oracle.caseId);
        assert.equal(
          persisted.overall_status,
          dto.overallStatus,
          oracle.caseId,
        );
        assert.equal(
          persisted.requires_staff_review,
          dto.requiresStaffReview,
          oracle.caseId,
        );
        assert.equal(persisted.reason, dto.reason, oracle.caseId);
        assert.deepEqual(
          persisted.corpus_source_ids,
          dto.corpusSourceIds,
          oracle.caseId,
        );
        assert.equal(
          persisted.config_key,
          ACADEMIC_EXPLANATION_CONFIG_KEY,
          oracle.caseId,
        );
      }
    },
  );

  await t.test(
    "3. Sequential TT89 boundary transitions latestCheckStale=rule_changed and re-check clears staleness",
    async () => {
      const u1 = userIdByOrigCode.get("HS-LAB-001")!;
      await admin.query(
        "DELETE FROM public.thpt_academic_check_citations WHERE check_id IN (SELECT id FROM public.thpt_academic_checks WHERE user_id = $1)",
        [u1],
      );
      await admin.query(
        "DELETE FROM public.thpt_academic_checks WHERE user_id = $1",
        [u1],
      );

      const beforeBoundary = new Date("2026-11-30T23:59:59+07:00");
      const atBoundary = new Date("2026-12-01T00:00:00+07:00");

      const firstCheck = await checkEligibility(
        makeCtx(u1, "student", beforeBoundary),
        makeServices(pool, {
          now: () => new Date("2026-11-30T16:59:59.500Z"),
        }),
      );
      assert.equal(firstCheck.ruleVersion, 1);
      assert.equal(firstCheck.overallStatus, "met");
      assert.equal(firstCheck.reason, "conditions_met");

      const staleProfile = await getOwnAcademicProfile(
        makeCtx(u1, "student", atBoundary),
        { pool, env: {} },
      );
      assert.equal(staleProfile.latestCheck?.id, firstCheck.id);
      assert.equal(staleProfile.latestCheckStale, true);
      assert.equal(staleProfile.latestCheckStaleReason, "rule_changed");

      const secondCheck = await checkEligibility(
        makeCtx(u1, "student", atBoundary),
        makeServices(pool, {
          now: () => new Date("2026-11-30T17:01:00.000Z"),
        }),
      );
      assert.equal(secondCheck.ruleVersion, 2);
      assert.equal(secondCheck.overallStatus, "insufficient_data");
      assert.equal(secondCheck.requiresStaffReview, true);
      assert.equal(secondCheck.reason, "staff_review_required");
      assert.ok(secondCheck.warnings.includes("STAFF_REVIEW_REQUIRED"));

      const freshProfile = await getOwnAcademicProfile(
        makeCtx(u1, "student", atBoundary),
        { pool, env: {} },
      );
      assert.equal(freshProfile.latestCheck?.id, secondCheck.id);
      assert.equal(freshProfile.latestCheckStale, false);
      assert.equal(freshProfile.latestCheckStaleReason, null);
    },
  );

  await t.test(
    "4. Role isolation, unlinked user isolation (even with HS-LAB-013 unlinked in DB), and cross-student isolation",
    async () => {
      const refAt = new Date("2026-10-24T12:00:00+07:00");

      await assert.rejects(
        getOwnAcademicProfile(makeCtx(staffUserId, "staff", refAt), {
          pool,
          env: {},
        }),
        (err: unknown) =>
          err instanceof AcademicError && err.code === "FORBIDDEN",
      );
      await assert.rejects(
        checkEligibility(
          makeCtx(staffUserId, "staff", refAt),
          makeServices(pool),
        ),
        (err: unknown) =>
          err instanceof AcademicError && err.code === "FORBIDDEN",
      );

      // Unlink HS-LAB-013 in DB so an unlinked student record exists in thpt_students
      await admin.query(
        "UPDATE public.thpt_students SET user_id = NULL WHERE id = $1",
        [studentIdByOrigCode.get("HS-LAB-013")!],
      );

      const unlinkedProfile = await getOwnAcademicProfile(
        makeCtx(unlinkedUserId, "student", refAt),
        { pool, env: {} },
      );
      assert.equal(unlinkedProfile.linked, false);
      assert.equal(unlinkedProfile.student, null);
      assert.equal(unlinkedProfile.snapshot, null);

      let explainerCalls = 0;
      let retrieveCalls = 0;
      const unlinkedCheck = await checkEligibility(
        makeCtx(unlinkedUserId, "student", refAt),
        makeServices(pool, {
          getExplainer: () => {
            explainerCalls++;
            return makeEchoExplainer();
          },
          retrieve: async () => {
            retrieveCalls++;
            return [];
          },
        }),
      );
      assert.equal(unlinkedCheck.reason, "no_profile");
      assert.equal(unlinkedCheck.overallStatus, "insufficient_data");
      assert.equal(unlinkedCheck.profileVersionId, null);
      assert.equal(unlinkedCheck.ruleVersionId, null);
      assert.equal(unlinkedCheck.explanationMode, "template_fallback");
      assert.equal(explainerCalls, 0);
      assert.equal(retrieveCalls, 0);

      // Cross-student isolation: student 2 only sees student 2's profile and check
      const u1 = userIdByOrigCode.get("HS-LAB-001")!;
      const u2 = userIdByOrigCode.get("HS-LAB-002")!;
      const p1 = await getOwnAcademicProfile(makeCtx(u1, "student", refAt), {
        pool,
        env: {},
      });
      const p2 = await getOwnAcademicProfile(makeCtx(u2, "student", refAt), {
        pool,
        env: {},
      });
      assert.equal(p1.student?.studentCode, codeMap.get("HS-LAB-001"));
      assert.equal(p2.student?.studentCode, codeMap.get("HS-LAB-002"));
      assert.notEqual(p1.latestCheck?.id, p2.latestCheck?.id);
    },
  );

  await t.test(
    "5. Edge cases: no_rule, no_snapshot priority, ambiguous_rule, wrong school_year, and tampered checksums",
    async () => {
      const edgeUserId = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
           VALUES ($1, $2, 'Edge Student', 'student', true, $3)
           RETURNING id`,
          [issuer, `edge-${runTag}`, now],
        )
      ).rows[0].id;
      createdUserIds.push(edgeUserId);

      const edgeStudentCode = `HS-EDGE-${runTag}`;
      const edgeStudentId = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.thpt_students (
             student_code, full_name, grade_level, class_name, school_year, status, user_id, created_at
           ) VALUES ($1, 'Học sinh Edge', 10, '10A9', '2025-2026', 'active', $2, $3)
           RETURNING id`,
          [edgeStudentCode, edgeUserId, now],
        )
      ).rows[0].id;
      extraStudentIds.push(edgeStudentId);

      // Wrong school_year snapshot -> no_snapshot
      const wrongYearSnap = {
        studentCode: edgeStudentCode,
        schoolYear: "2024-2025",
        gradeLevel: 10 as const,
        version: 1,
        asOf: "2025-05-30T10:00:00.000Z",
        phase: "end_of_year" as const,
        learningRating: "tot" as const,
        conductRating: "tot" as const,
        absences: 0,
        snapshotComplete: true,
      };
      await admin.query(
        `INSERT INTO public.thpt_academic_snapshots (
           student_id, school_year, grade_level, version, as_of, phase,
           learning_rating, conduct_rating, absences, snapshot_complete, checksum, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          edgeStudentId,
          wrongYearSnap.schoolYear,
          wrongYearSnap.gradeLevel,
          wrongYearSnap.version,
          wrongYearSnap.asOf,
          wrongYearSnap.phase,
          wrongYearSnap.learningRating,
          wrongYearSnap.conductRating,
          wrongYearSnap.absences,
          wrongYearSnap.snapshotComplete,
          computeAcademicRecordChecksum(wrongYearSnap),
          now,
        ],
      );

      const wrongYearCheck = await checkEligibility(
        makeCtx(edgeUserId, "student", new Date("2026-10-24T12:00:00+07:00")),
        makeServices(pool),
      );
      assert.equal(wrongYearCheck.reason, "no_snapshot");
      assert.equal(wrongYearCheck.profileVersionId, null);

      // Snapshot dated before 2021-09-05 -> no_snapshot before snapshot, no_rule after snapshot & before rule v1
      const earlySnap = {
        studentCode: edgeStudentCode,
        schoolYear: "2025-2026",
        gradeLevel: 10 as const,
        version: 1,
        asOf: "2021-05-30T10:00:00.000Z",
        phase: "end_of_year" as const,
        learningRating: "tot" as const,
        conductRating: "tot" as const,
        absences: 0,
        snapshotComplete: true,
      };
      await admin.query(
        `INSERT INTO public.thpt_academic_snapshots (
           student_id, school_year, grade_level, version, as_of, phase,
           learning_rating, conduct_rating, absences, snapshot_complete, checksum, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          edgeStudentId,
          earlySnap.schoolYear,
          earlySnap.gradeLevel,
          earlySnap.version,
          earlySnap.asOf,
          earlySnap.phase,
          earlySnap.learningRating,
          earlySnap.conductRating,
          earlySnap.absences,
          earlySnap.snapshotComplete,
          computeAcademicRecordChecksum(earlySnap),
          now,
        ],
      );

      const beforeBothCheck = await checkEligibility(
        makeCtx(edgeUserId, "student", new Date("2021-05-01T00:00:00Z")),
        makeServices(pool),
      );
      assert.equal(beforeBothCheck.reason, "no_snapshot");
      assert.equal(beforeBothCheck.profileVersionId, null);
      assert.equal(beforeBothCheck.ruleVersionId, null);

      const noRuleCheck = await checkEligibility(
        makeCtx(edgeUserId, "student", new Date("2021-06-15T00:00:00Z")),
        makeServices(pool),
      );
      assert.equal(noRuleCheck.reason, "no_rule");
      assert.ok(noRuleCheck.profileVersionId !== null);
      assert.equal(noRuleCheck.ruleVersionId, null);
      assert.deepEqual(noRuleCheck.corpusSourceIds, []);

      // ambiguous_rule via overlapping admin-inserted rule (cleaned up in finally)
      const u1 = userIdByOrigCode.get("HS-LAB-001")!;
      const overlapRulePayload = {
        ruleSetCode: `THPT-OVL-${runTag}`,
        version: 1,
        applicableGrades: [10] as (10 | 11)[],
        effectiveFrom: "2026-10-01T00:00:00.000Z",
        effectiveTo: "2026-11-01T00:00:00.000Z",
        maxAbsences: 45,
        minLearningRating: "dat" as const,
        minConductRating: "dat" as const,
        requiresStaffReview: false,
        corpusSourceIds: ["MOET-22-2021"],
        verifiedBy: "tester",
        verifiedAt: "2026-10-01T00:00:00.000Z",
      };
      const overlapRuleId = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.thpt_rule_versions (
             rule_set_code, version, applicable_grades, effective_from, effective_to,
             max_absences, min_learning_rating, min_conduct_rating, requires_staff_review,
             corpus_source_ids, verified_by, verified_at, checksum, created_at
           ) VALUES ($1, $2, $3::smallint[], $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, now())
           RETURNING id`,
          [
            overlapRulePayload.ruleSetCode,
            overlapRulePayload.version,
            overlapRulePayload.applicableGrades,
            overlapRulePayload.effectiveFrom,
            overlapRulePayload.effectiveTo,
            overlapRulePayload.maxAbsences,
            overlapRulePayload.minLearningRating,
            overlapRulePayload.minConductRating,
            overlapRulePayload.requiresStaffReview,
            overlapRulePayload.corpusSourceIds,
            overlapRulePayload.verifiedBy,
            overlapRulePayload.verifiedAt,
            computeAcademicRecordChecksum(overlapRulePayload),
          ],
        )
      ).rows[0].id;
      extraRuleIds.push(overlapRuleId);

      try {
        const ambCheck = await checkEligibility(
          makeCtx(u1, "student", new Date("2026-10-24T12:00:00+07:00")),
          makeServices(pool),
        );
        assert.equal(ambCheck.reason, "ambiguous_rule");
        assert.equal(ambCheck.ruleVersionId, null);
        assert.deepEqual(ambCheck.corpusSourceIds, []);
      } finally {
        await admin.query(
          "DELETE FROM public.thpt_rule_versions WHERE id = $1",
          [overlapRuleId],
        );
      }

      // Tampered snapshot checksum -> DEPENDENCY_UNAVAILABLE
      try {
        await admin.query(
          "UPDATE public.thpt_academic_snapshots SET checksum = $2 WHERE id = $1",
          [snap001.id, "0".repeat(64)],
        );
        await assert.rejects(
          getOwnAcademicProfile(
            makeCtx(u1, "student", new Date("2026-10-24T12:00:00+07:00")),
            { pool, env: {} },
          ),
          (err: unknown) =>
            err instanceof AcademicError &&
            err.code === "DEPENDENCY_UNAVAILABLE",
        );
        await assert.rejects(
          checkEligibility(
            makeCtx(u1, "student", new Date("2026-10-24T12:00:00+07:00")),
            makeServices(pool),
          ),
          (err: unknown) =>
            err instanceof AcademicError &&
            err.code === "DEPENDENCY_UNAVAILABLE",
        );
      } finally {
        await admin.query(
          "UPDATE public.thpt_academic_snapshots SET checksum = $2 WHERE id = $1",
          [snap001.id, snap001.checksum],
        );
      }

      // Tampered rule checksum -> DEPENDENCY_UNAVAILABLE
      try {
        await admin.query(
          "UPDATE public.thpt_rule_versions SET checksum = $2 WHERE id = $1",
          [ruleV1.id, "f".repeat(64)],
        );
        await assert.rejects(
          getOwnAcademicProfile(
            makeCtx(u1, "student", new Date("2026-10-24T12:00:00+07:00")),
            { pool, env: {} },
          ),
          (err: unknown) =>
            err instanceof AcademicError &&
            err.code === "DEPENDENCY_UNAVAILABLE",
        );
        await assert.rejects(
          checkEligibility(
            makeCtx(u1, "student", new Date("2026-10-24T12:00:00+07:00")),
            makeServices(pool),
          ),
          (err: unknown) =>
            err instanceof AcademicError &&
            err.code === "DEPENDENCY_UNAVAILABLE",
        );
      } finally {
        await admin.query(
          "UPDATE public.thpt_rule_versions SET checksum = $2 WHERE id = $1",
          [ruleV1.id, ruleV1.checksum],
        );
      }
    },
  );

  await t.test(
    "6. Persistence-before-AI, fallbacks, post-commit UPDATE failures, citation revocation, and concurrency",
    async () => {
      const u1 = userIdByOrigCode.get("HS-LAB-001")!;
      const u3 = userIdByOrigCode.get("HS-LAB-003")!;
      const refBeforeTt89 = new Date("2026-10-24T12:00:00+07:00");
      const refAfterTt89 = new Date("2026-12-01T00:00:00+07:00");

      // 6a. Transaction 1 committed & PoolClient released BEFORE AI runs
      const singlePool = new Pool({
        connectionString: runtimeUrl,
        max: 1,
        connectionTimeoutMillis: 1000,
      });
      try {
        const preCheckTime = new Date("2026-12-01T01:00:00.000Z");
        let sawCommittedRowDuringAi = false;
        let poolWasFreeDuringAi = false;
        const result = await checkEligibility(
          makeCtx(u1, "student", refBeforeTt89),
          makeServices(singlePool, {
            now: () => preCheckTime,
            getExplainer: () =>
              makeEchoExplainer({
                onExplain: async () => {
                  const committed = await admin.query<{
                    explanation_mode: string;
                    overall_status: string;
                    reason: string;
                  }>(
                    `SELECT explanation_mode, overall_status, reason
                     FROM public.thpt_academic_checks
                     WHERE user_id = $1 AND checked_at = $2`,
                    [u1, preCheckTime],
                  );
                  sawCommittedRowDuringAi =
                    committed.rowCount === 1 &&
                    committed.rows[0].explanation_mode ===
                      "template_fallback" &&
                    committed.rows[0].overall_status === "met" &&
                    committed.rows[0].reason === "conditions_met";
                  assert.equal(singlePool.idleCount, 1);
                  await singlePool.query("SELECT 1");
                  poolWasFreeDuringAi = true;
                },
              }),
          }),
        );
        assert.equal(sawCommittedRowDuringAi, true);
        assert.equal(poolWasFreeDuringAi, true);
        assert.equal(result.explanationMode, "ai");
      } finally {
        await singlePool.end();
      }

      // 6b. Missing OPENAI_API_KEY / throwing getExplainer -> AI_EXPLANATION_UNAVAILABLE
      const missingKeyRes = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          getExplainer: () =>
            getAcademicExplanationProvider({ OPENAI_API_KEY: "" }),
        }),
      );
      assert.equal(missingKeyRes.explanationMode, "template_fallback");
      assert.deepEqual(missingKeyRes.warnings, ["AI_EXPLANATION_UNAVAILABLE"]);
      assert.equal(
        (
          await pool.query<{ ai_warning: string | null }>(
            "SELECT ai_warning FROM public.thpt_academic_checks WHERE id = $1",
            [missingKeyRes.id],
          )
        ).rows[0].ai_warning,
        "AI_EXPLANATION_UNAVAILABLE",
      );

      // 6c. Exhausted permits -> AI_EXPLANATION_UNAVAILABLE without calling getExplainer
      const permits = new GenerationPermitPool(1);
      const heldPermit = permits.acquire();
      assert.ok(heldPermit);
      let explainerCalledWhenBusy = 0;
      try {
        const permitRes = await checkEligibility(
          makeCtx(u1, "student", refBeforeTt89),
          makeServices(pool, {
            permits,
            getExplainer: () => {
              explainerCalledWhenBusy++;
              return makeEchoExplainer();
            },
          }),
        );
        assert.equal(explainerCalledWhenBusy, 0);
        assert.equal(permitRes.explanationMode, "template_fallback");
        assert.deepEqual(permitRes.warnings, ["AI_EXPLANATION_UNAVAILABLE"]);
      } finally {
        heldPermit();
      }

      // 6d. Retrieval failure keeps the rule result and calls no AI; staff chunk aborts fail-closed; timeout -> AI_EXPLANATION_UNAVAILABLE
      let explainerCallsWithoutRetrieval = 0;
      const noRetrievalAi = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          retrieve: async () => {
            throw new Error("Chroma offline");
          },
          getExplainer: () =>
            makeEchoExplainer({
              onExplain: () => {
                explainerCallsWithoutRetrieval++;
              },
            }),
        }),
      );
      assert.equal(explainerCallsWithoutRetrieval, 0);
      assert.equal(noRetrievalAi.overallStatus, "met");
      assert.equal(noRetrievalAi.explanationMode, "template_fallback");
      assert.deepEqual(noRetrievalAi.explanationCitations, []);
      assert.deepEqual(noRetrievalAi.warnings, ["AI_EXPLANATION_UNAVAILABLE"]);

      let providerCallsAfterStaffChunk = 0;
      const staffChunkRes = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          retrieve: async () => [
            {
              chunkId: randomUUID(),
              documentVersionId: randomUUID(),
              documentTitle: "Internal Staff Doc",
              accessLevel: "staff",
              text: "Internal only",
              page: 1,
              score: 0.99,
            },
          ],
          getExplainer: () => ({
            async countTokens() {
              providerCallsAfterStaffChunk++;
              return 100;
            },
            async explain() {
              providerCallsAfterStaffChunk++;
              throw new Error("must not call explain");
            },
          }),
        }),
      );
      assert.equal(providerCallsAfterStaffChunk, 0);
      assert.equal(staffChunkRes.explanationMode, "template_fallback");
      assert.deepEqual(staffChunkRes.warnings, ["AI_EXPLANATION_UNAVAILABLE"]);

      const timeoutRes = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          deadlineMs: 20,
          getExplainer: () =>
            makeEchoExplainer({
              onExplain: () =>
                new Promise((resolve) => setTimeout(resolve, 250)),
            }),
        }),
      );
      assert.equal(timeoutRes.explanationMode, "template_fallback");
      assert.deepEqual(timeoutRes.warnings, ["AI_EXPLANATION_UNAVAILABLE"]);

      // 6d-bis. Token budget loop drops sources iteratively and falls back if >7680 with 0 sources
      const tokenSizes: number[] = [];
      const extraSource: RetrievedChunk = {
        chunkId: randomUUID(),
        documentVersionId: randomUUID(),
        documentTitle: "Doc A",
        accessLevel: "public",
        text: "Chunk A",
        page: 1,
        score: 0.9,
      };
      const lowerSource: RetrievedChunk = {
        chunkId: randomUUID(),
        documentVersionId: randomUUID(),
        documentTitle: "Doc B",
        accessLevel: "public",
        text: "Chunk B",
        page: 2,
        score: 0.5,
      };
      const budgetOk = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          retrieve: async () => [lowerSource, extraSource],
          getExplainer: () => ({
            async countTokens(input) {
              tokenSizes.push(input.sources.length);
              if (input.sources.length === 2) {
                assert.equal(input.sources[0].chunkId, extraSource.chunkId);
                return 8000;
              }
              return 500;
            },
            async explain(input) {
              return makeEchoExplainer().explain(input);
            },
          }),
        }),
      );
      assert.deepEqual(tokenSizes, [2, 1]);
      assert.equal(budgetOk.explanationMode, "ai");

      const budgetExceeded = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          retrieve: async () => [extraSource],
          getExplainer: () => ({
            async countTokens() {
              return 9000;
            },
            async explain() {
              throw new Error(
                "must not call explain when token budget exceeded",
              );
            },
          }),
        }),
      );
      assert.equal(budgetExceeded.explanationMode, "template_fallback");
      assert.deepEqual(budgetExceeded.warnings, ["AI_EXPLANATION_UNAVAILABLE"]);

      // 6e. GENERATION_BLOCKED -> AI_EXPLANATION_BLOCKED
      const blockedRes = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          getExplainer: () => ({
            async countTokens() {
              return 100;
            },
            async explain() {
              throw new GenerationError("GENERATION_BLOCKED");
            },
          }),
        }),
      );
      assert.equal(blockedRes.explanationMode, "template_fallback");
      assert.deepEqual(blockedRes.warnings, ["AI_EXPLANATION_BLOCKED"]);

      // 6f. Contradictory AI output (AT-07: 46 absences vs "đủ điều kiện lên lớp") -> not_met + AI_EXPLANATION_INCONSISTENT
      const contradictRes = await checkEligibility(
        makeCtx(u3, "student", refBeforeTt89),
        makeServices(pool, {
          getExplainer: () => ({
            async countTokens() {
              return 100;
            },
            async explain(input) {
              return {
                declaredOverallStatus: "not_met",
                declaredRequiresStaffReview: false,
                declaredReason: "condition_not_met",
                conditionNotes: input.outcome.conditions.map((c) => ({
                  code: c.code,
                  declaredStatus: c.status,
                  note:
                    c.code === "THPT-ABSENCES"
                      ? "Học sinh nghỉ 46 buổi."
                      : `Trạng thái ${c.status}.`,
                })),
                summary: "Học sinh đủ điều kiện lên lớp theo quy định.",
                citedChunkIds: [],
                inputTokens: 100,
                outputTokens: 30,
                modelId: "gpt-6-luna",
              };
            },
          }),
        }),
      );
      assert.equal(contradictRes.overallStatus, "not_met");
      assert.equal(contradictRes.reason, "condition_not_met");
      assert.equal(contradictRes.explanationMode, "template_fallback");
      assert.deepEqual(contradictRes.warnings, ["AI_EXPLANATION_INCONSISTENT"]);

      // 6g. TT89 v2 + AI failure preserves BOTH STAFF_REVIEW_REQUIRED and AI_EXPLANATION_UNAVAILABLE
      const v2FailRes = await checkEligibility(
        makeCtx(u1, "student", refAfterTt89),
        makeServices(pool, {
          getExplainer: () => {
            throw new Error("Explainer unavailable");
          },
        }),
      );
      assert.equal(v2FailRes.overallStatus, "insufficient_data");
      assert.equal(v2FailRes.requiresStaffReview, true);
      assert.equal(v2FailRes.reason, "staff_review_required");
      assert.deepEqual(v2FailRes.warnings, [
        "STAFF_REVIEW_REQUIRED",
        "AI_EXPLANATION_UNAVAILABLE",
      ]);

      // 6h. Post-commit UPDATE failures (both Tx2 AI update failure & fallback warning UPDATE failure) return committedDto matching DB
      let connectCount = 0;
      const failTx2Pool = {
        connect: async () => {
          connectCount++;
          if (connectCount === 2) {
            throw new Error("Simulated Tx2 connect failure");
          }
          return pool.connect();
        },
        query: pool.query.bind(pool),
      } as unknown as Pool;
      const tx2FailedDto = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(failTx2Pool),
      );
      assert.equal(tx2FailedDto.explanationMode, "template_fallback");
      assert.deepEqual(tx2FailedDto.warnings, []);
      assert.deepEqual(tx2FailedDto.explanationCitations, []);
      const tx2DbRow = (
        await pool.query<{
          explanation_mode: string;
          ai_warning: string | null;
        }>(
          "SELECT explanation_mode, ai_warning FROM public.thpt_academic_checks WHERE id = $1",
          [tx2FailedDto.id],
        )
      ).rows[0];
      assert.equal(tx2DbRow.explanation_mode, "template_fallback");
      assert.equal(tx2DbRow.ai_warning, null);

      const failWarningUpdatePool = {
        connect: pool.connect.bind(pool),
        query: async (sql: string, params?: unknown[]) => {
          if (sql.includes("SET ai_warning")) {
            throw new Error("Simulated fallback UPDATE failure");
          }
          return pool.query(sql, params);
        },
      } as unknown as Pool;
      const warningFailDto = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(failWarningUpdatePool, {
          getExplainer: () => {
            throw new Error("AI down");
          },
        }),
      );
      assert.equal(warningFailDto.explanationMode, "template_fallback");
      assert.deepEqual(warningFailDto.warnings, []);
      const warningDbRow = (
        await pool.query<{
          explanation_mode: string;
          ai_warning: string | null;
        }>(
          "SELECT explanation_mode, ai_warning FROM public.thpt_academic_checks WHERE id = $1",
          [warningFailDto.id],
        )
      ).rows[0];
      assert.equal(warningDbRow.explanation_mode, "template_fallback");
      assert.equal(warningDbRow.ai_warning, null);

      // 6i. Citation revocation redacts explanationCitations & falls back to deterministic buildTemplateExplanation
      const docId = (
        await admin.query<{ id: string }>(
          "INSERT INTO public.documents (title, created_by, created_at) VALUES ('Thông tư 22/2021/TT-BGDĐT', $1, $2) RETURNING id",
          [staffUserId, now],
        )
      ).rows[0].id;
      createdDocIds.push(docId);
      const docVerId = (
        await admin.query<{ id: string }>(
          `INSERT INTO public.document_versions (
             document_id, version, status, access_level, source_url, original_filename,
             media_type, byte_length, sha256, storage_key, created_by, created_at,
             index_model, index_dimensions, index_chunk_count, index_manifest_sha256,
             indexed_at, published_by, published_at
           ) VALUES (
             $1, 1, 'published', 'public', 'https://example.edu.vn/tt22', 'tt22.txt',
             'text/plain', 20, $2, $3, $4, $5,
             'text-embedding-3-small', 1024, 1, $2, $5, $4, $5
           )
           RETURNING id`,
          [docId, "c".repeat(64), randomUUID(), staffUserId, now],
        )
      ).rows[0].id;
      const citedChunkId = (
        await admin.query<{ id: string }>(
          "INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256) VALUES ($1, 0, 'Điều 12 TT22/2021', 4, $2) RETURNING id",
          [docVerId, "d".repeat(64)],
        )
      ).rows[0].id;
      const citedSource: RetrievedChunk = {
        chunkId: citedChunkId,
        documentVersionId: docVerId,
        documentTitle: "Thông tư 22/2021/TT-BGDĐT",
        accessLevel: "public",
        text: "Điều 12 TT22/2021",
        page: 4,
        score: 0.95,
      };
      const citeCheckTime = new Date("2026-12-01T02:00:00.000Z");
      const citedDto = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          now: () => citeCheckTime,
          retrieve: async () => [citedSource],
          getExplainer: () =>
            makeEchoExplainer({ citedChunkIds: [citedChunkId] }),
        }),
      );
      assert.equal(citedDto.explanationMode, "ai");
      assert.equal(citedDto.explanationCitations.length, 1);
      assert.equal(citedDto.explanationCitations[0].chunkId, citedChunkId);

      const beforeRevokeProfile = await getOwnAcademicProfile(
        makeCtx(u1, "student", refBeforeTt89),
        { pool, env: {} },
      );
      assert.equal(beforeRevokeProfile.latestCheck?.id, citedDto.id);
      assert.equal(beforeRevokeProfile.latestCheck?.explanationMode, "ai");
      assert.equal(
        beforeRevokeProfile.latestCheck?.explanationCitations.length,
        1,
      );

      await admin.query(
        `UPDATE public.document_versions
         SET status = 'revoked', revision = revision + 1, revoked_by = $2, revoked_at = GREATEST(now(), published_at)
         WHERE id = $1`,
        [docVerId, staffUserId],
      );
      const afterRevokeProfile = await getOwnAcademicProfile(
        makeCtx(u1, "student", refBeforeTt89),
        { pool, env: {} },
      );
      assert.equal(afterRevokeProfile.latestCheck?.id, citedDto.id);
      assert.deepEqual(
        afterRevokeProfile.latestCheck?.explanationCitations,
        [],
      );
      assert.equal(
        afterRevokeProfile.latestCheck?.explanationMode,
        "template_fallback",
      );
      assert.equal(
        afterRevokeProfile.latestCheck?.explanation,
        buildTemplateExplanation({
          referenceAt: citedDto.referenceAt,
          schoolYear: citedDto.schoolYear,
          profileVersionId: citedDto.profileVersionId,
          profileVersion: citedDto.profileVersion,
          profileAsOf: citedDto.profileAsOf,
          profileChecksum: snap001.checksum,
          ruleVersionId: citedDto.ruleVersionId,
          ruleSetCode: citedDto.ruleSetCode,
          ruleVersion: citedDto.ruleVersion,
          ruleChecksum: ruleV1.checksum,
          maxAbsences: 45,
          overallStatus: citedDto.overallStatus,
          requiresStaffReview: citedDto.requiresStaffReview,
          reason: citedDto.reason,
          conditions: citedDto.conditions,
          corpusSourceIds: citedDto.corpusSourceIds,
          warnings: citedDto.warnings,
        }),
      );

      // 6j. Concurrent checkEligibility -> CHECK_BUSY; permits & inFlightActors released after errors
      const sharedInFlight = new Set<string>();
      const sharedPermits = new GenerationPermitPool(1);
      let signalAiEntered!: () => void;
      const aiEntered = new Promise<void>((resolve) => {
        signalAiEntered = resolve;
      });
      let releaseAi!: () => void;
      const aiGate = new Promise<void>((resolve) => {
        releaseAi = resolve;
      });

      const firstPromise = checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          inFlightActors: sharedInFlight,
          permits: sharedPermits,
          getExplainer: () =>
            makeEchoExplainer({
              onExplain: async () => {
                signalAiEntered();
                await aiGate;
              },
            }),
        }),
      );
      await aiEntered;
      try {
        await assert.rejects(
          checkEligibility(
            makeCtx(u1, "student", refBeforeTt89),
            makeServices(pool, {
              inFlightActors: sharedInFlight,
              permits: sharedPermits,
            }),
          ),
          (err: unknown) =>
            err instanceof AcademicError && err.code === "CHECK_BUSY",
        );
      } finally {
        releaseAi();
      }
      assert.equal((await firstPromise).explanationMode, "ai");
      assert.equal(sharedInFlight.size, 0);

      // Verify permit + inFlightActors release after an error inside explainer
      const errorRecovery = await checkEligibility(
        makeCtx(u1, "student", refBeforeTt89),
        makeServices(pool, {
          inFlightActors: sharedInFlight,
          permits: sharedPermits,
          getExplainer: () => ({
            async countTokens() {
              return 50;
            },
            async explain() {
              throw new Error("transient error");
            },
          }),
        }),
      );
      assert.equal(errorRecovery.explanationMode, "template_fallback");
      assert.equal(sharedInFlight.size, 0);
      const permitAfterError = sharedPermits.acquire();
      assert.ok(permitAfterError);
      permitAfterError();
    },
  );

  await t.test(
    "7. HTTP Route Handlers (/api/me/academic-profile & /api/me/eligibility-checks) with NextRequest + local startTestEmbeddingService()",
    async (sub) => {
      const embeddingService = await startTestEmbeddingService();
      sub.after(async () => {
        await embeddingService.close();
      });

      const u1 = userIdByOrigCode.get("HS-LAB-001")!;
      await admin.query(
        "DELETE FROM public.thpt_academic_check_citations WHERE check_id IN (SELECT id FROM public.thpt_academic_checks WHERE user_id = $1)",
        [u1],
      );
      await admin.query(
        "DELETE FROM public.thpt_academic_checks WHERE user_id = $1",
        [u1],
      );

      process.env.OPENAI_BASE_URL = embeddingService.url;
      process.env.OPENAI_API_KEY = "fixture-key";
      process.env.OPENAI_GENERATION_MODEL = "gpt-6-luna";
      process.env.ACADEMIC_REFERENCE_AT = "2026-10-24T12:00:00+07:00";
      // Retrieval has to succeed for the route to ask the model at all.
      const chromaUrl = new URL(
        process.env.CHROMA_URL ?? "http://127.0.0.1:8000",
      );
      const chroma = new ChromaClient({
        host: chromaUrl.hostname,
        port: Number(chromaUrl.port || 80),
        ssl: false,
      });
      const collection = `academic-http-${randomUUID()}`;
      await chroma.createCollection({
        name: collection,
        configuration: { hnsw: { space: "cosine" } },
        embeddingFunction: null,
      });
      process.env.CHROMA_URL = chromaUrl.origin;
      process.env.CHROMA_COLLECTION = collection;
      sub.after(async () => {
        await chroma.deleteCollection({ name: collection });
      });
      productionInFlightAcademicChecks.clear();

      const studentToken = randomBytes(32).toString("base64url");
      const staffToken = randomBytes(32).toString("base64url");
      const hashToken = (tok: string) =>
        createHash("sha256").update(tok).digest("hex");
      const sessionNow = new Date();
      const expiresAt = new Date(sessionNow.getTime() + 3_600_000);

      await admin.query(
        `INSERT INTO public.auth_sessions (
           token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed
         ) VALUES
           ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false),
           ($5, 'authenticated', $6, NULL, $3, $3, $4, NULL, false)`,
        [
          hashToken(studentToken),
          u1,
          sessionNow,
          expiresAt,
          hashToken(staffToken),
          staffUserId,
        ],
      );

      const authConfig = readAuthConfig();
      const studentCsrf = csrfToken(hashToken(studentToken), authConfig);
      const staffCsrf = csrfToken(hashToken(staffToken), authConfig);

      const assertNoStore = (res: Response) => {
        assert.equal(res.headers.get("cache-control"), "private, no-store");
      };

      type NextRequestInit = NonNullable<
        ConstructorParameters<typeof NextRequest>[1]
      >;

      const makeReq = (
        path: string,
        method: "GET" | "POST",
        options: {
          who?: "student" | "staff";
          origin?: string;
          csrf?: string;
          contentType?: string;
          contentLength?: string;
          body?: NextRequestInit["body"];
        } = {},
      ) => {
        const headers: Record<string, string> = {};
        if (options.who === "student") {
          headers.cookie = `doan2_session=${studentToken}`;
        } else if (options.who === "staff") {
          headers.cookie = `doan2_session=${staffToken}`;
        }
        if (options.origin !== undefined) headers.origin = options.origin;
        if (options.csrf !== undefined) headers["x-csrf-token"] = options.csrf;
        if (options.contentType !== undefined) {
          headers["content-type"] = options.contentType;
        }
        if (options.contentLength !== undefined) {
          headers["content-length"] = options.contentLength;
        }
        const init: NextRequestInit & { duplex?: "half" } = { method, headers };
        if (options.body !== undefined) {
          init.body = options.body;
          if (options.body instanceof ReadableStream) {
            init.duplex = "half";
          }
        }
        return new NextRequest(`${authConfig.appUrl.origin}${path}`, init);
      };

      // 401 UNAUTHENTICATED
      for (const res of [
        await profileRoute.GET(makeReq("/api/me/academic-profile", "GET")),
        await eligibilityRoute.POST(
          makeReq("/api/me/eligibility-checks", "POST"),
        ),
      ]) {
        assert.equal(res.status, 401);
        assertNoStore(res);
      }

      // 403 FORBIDDEN (staff role, bad Origin, bad/missing CSRF even with malformed/oversized body)
      const staffGetRes = await profileRoute.GET(
        makeReq("/api/me/academic-profile", "GET", { who: "staff" }),
      );
      assert.equal(staffGetRes.status, 403);
      assertNoStore(staffGetRes);

      const staffPostRes = await eligibilityRoute.POST(
        makeReq("/api/me/eligibility-checks", "POST", {
          who: "staff",
          origin: authConfig.appUrl.origin,
          csrf: staffCsrf,
          contentType: "application/json",
          body: "{}",
        }),
      );
      assert.equal(staffPostRes.status, 403);
      assertNoStore(staffPostRes);

      for (const badAuthOpts of [
        {
          who: "student" as const,
          origin: "https://evil.invalid",
          csrf: studentCsrf,
          contentType: "application/json",
          body: "{malformed",
        },
        {
          who: "student" as const,
          origin: authConfig.appUrl.origin,
          csrf: "bad-csrf",
          contentType: "application/json",
          body: "x".repeat(2048),
        },
        {
          who: "student" as const,
          origin: authConfig.appUrl.origin,
          csrf: "",
          contentType: "application/json",
          body: "{malformed",
        },
      ]) {
        const res = await eligibilityRoute.POST(
          makeReq("/api/me/eligibility-checks", "POST", badAuthOpts),
        );
        assert.equal(res.status, 403);
        assertNoStore(res);
      }

      // 400 INVALID_REQUEST (query strings, non-objects, malformed JSON, duplicate escaped keys, invalid UTF-8, wrong content-type)
      for (const path of [
        "/api/me/academic-profile?studentId=1",
        "/api/me/academic-profile?x=",
      ]) {
        const res = await profileRoute.GET(
          makeReq(path, "GET", { who: "student" }),
        );
        assert.equal(res.status, 400, path);
        assertNoStore(res);
      }

      const postQueryRes = await eligibilityRoute.POST(
        makeReq("/api/me/eligibility-checks?studentCode=HS-LAB-001", "POST", {
          who: "student",
          origin: authConfig.appUrl.origin,
          csrf: studentCsrf,
        }),
      );
      assert.equal(postQueryRes.status, 400);
      assertNoStore(postQueryRes);

      for (const [label, body, contentType] of [
        ["null", "null", "application/json"],
        ["array", "[]", "application/json"],
        ["string", '"text"', "application/json"],
        ["malformed", "{bad", "application/json"],
        ["duplicate-escaped", '{"a":1,"\\u0061":2}', "application/json"],
        [
          "invalid-utf8",
          new Uint8Array([0x7b, 0xff, 0x7d]),
          "application/json",
        ],
        ["wrong-content-type", "{}", "text/plain"],
      ] as const) {
        const res = await eligibilityRoute.POST(
          makeReq("/api/me/eligibility-checks", "POST", {
            who: "student",
            origin: authConfig.appUrl.origin,
            csrf: studentCsrf,
            contentType,
            body,
          }),
        );
        assert.equal(res.status, 400, label);
        assertNoStore(res);
      }

      // 413 INVALID_REQUEST (with Content-Length AND streamed > 1024 without Content-Length)
      const largeWithLengthRes = await eligibilityRoute.POST(
        makeReq("/api/me/eligibility-checks", "POST", {
          who: "student",
          origin: authConfig.appUrl.origin,
          csrf: studentCsrf,
          contentType: "application/json",
          contentLength: "2048",
          body: JSON.stringify({ pad: "a".repeat(2000) }),
        }),
      );
      assert.equal(largeWithLengthRes.status, 413);
      assertNoStore(largeWithLengthRes);

      const streamedBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(600).fill(0x20));
          controller.enqueue(new Uint8Array(600).fill(0x20));
          controller.close();
        },
      });
      const streamedReq = makeReq("/api/me/eligibility-checks", "POST", {
        who: "student",
        origin: authConfig.appUrl.origin,
        csrf: studentCsrf,
        contentType: "application/json",
        body: streamedBody,
      });
      assert.equal(streamedReq.headers.get("content-length"), null);
      const largeStreamRes = await eligibilityRoute.POST(streamedReq);
      assert.equal(largeStreamRes.status, 413);
      assertNoStore(largeStreamRes);

      // 422 INVALID_INPUT
      for (const payload of [
        '{"studentCode":"HS-LAB-001"}',
        '{"maxAbsences":100}',
      ]) {
        const res = await eligibilityRoute.POST(
          makeReq("/api/me/eligibility-checks", "POST", {
            who: "student",
            origin: authConfig.appUrl.origin,
            csrf: studentCsrf,
            contentType: "application/json",
            body: payload,
          }),
        );
        assert.equal(res.status, 422, payload);
        assertNoStore(res);
      }

      // 503 DEPENDENCY_UNAVAILABLE on invalid ACADEMIC_REFERENCE_AT
      process.env.ACADEMIC_REFERENCE_AT = "not-a-timestamp";
      try {
        const badEnvGet = await profileRoute.GET(
          makeReq("/api/me/academic-profile", "GET", { who: "student" }),
        );
        assert.equal(badEnvGet.status, 503);
        assertNoStore(badEnvGet);
      } finally {
        process.env.ACADEMIC_REFERENCE_AT = "2026-10-24T12:00:00+07:00";
      }

      // 200 GET /api/me/academic-profile
      const getRes = await profileRoute.GET(
        makeReq("/api/me/academic-profile", "GET", { who: "student" }),
      );
      assert.equal(getRes.status, 200);
      assertNoStore(getRes);
      const getJson = (await getRes.json()) as {
        data: { linked: boolean; student: { studentCode: string } };
        requestId: string;
      };
      assert.equal(getJson.data.linked, true);
      assert.equal(getJson.data.student.studentCode, codeMap.get("HS-LAB-001"));

      const healthBefore = (await (
        await originalGlobalFetch(`${embeddingService.url}/health`)
      ).json()) as { generationRequestCount: number };

      // 201 POST (0-byte body)
      const postZeroRes = await eligibilityRoute.POST(
        makeReq("/api/me/eligibility-checks", "POST", {
          who: "student",
          origin: authConfig.appUrl.origin,
          csrf: studentCsrf,
        }),
      );
      assert.equal(postZeroRes.status, 201);
      assertNoStore(postZeroRes);
      const postZeroJson = (await postZeroRes.json()) as {
        data: { overallStatus: string; explanationMode: string };
      };
      assert.equal(postZeroJson.data.overallStatus, "met");
      assert.equal(postZeroJson.data.explanationMode, "ai");

      // 201 POST ({} JSON body)
      const postEmptyObjRes = await eligibilityRoute.POST(
        makeReq("/api/me/eligibility-checks", "POST", {
          who: "student",
          origin: authConfig.appUrl.origin,
          csrf: studentCsrf,
          contentType: "application/json",
          body: "{}",
        }),
      );
      assert.equal(postEmptyObjRes.status, 201);
      assertNoStore(postEmptyObjRes);
      const postEmptyObjJson = (await postEmptyObjRes.json()) as {
        data: { overallStatus: string; explanationMode: string };
      };
      assert.equal(postEmptyObjJson.data.overallStatus, "met");
      assert.equal(postEmptyObjJson.data.explanationMode, "ai");

      const healthAfter = (await (
        await originalGlobalFetch(`${embeddingService.url}/health`)
      ).json()) as { generationRequestCount: number };
      assert.equal(
        healthAfter.generationRequestCount,
        healthBefore.generationRequestCount + 2,
      );

      // With retrieval down the route still answers, without asking the model.
      delete process.env.CHROMA_URL;
      const offlineRes = await eligibilityRoute.POST(
        makeReq("/api/me/eligibility-checks", "POST", {
          who: "student",
          origin: authConfig.appUrl.origin,
          csrf: studentCsrf,
        }),
      );
      assert.equal(offlineRes.status, 201);
      const offlineJson = (await offlineRes.json()) as {
        data: {
          overallStatus: string;
          explanationMode: string;
          warnings: string[];
        };
      };
      assert.equal(offlineJson.data.overallStatus, "met");
      assert.equal(offlineJson.data.explanationMode, "template_fallback");
      assert.ok(
        offlineJson.data.warnings.includes("AI_EXPLANATION_UNAVAILABLE"),
      );
      const healthOffline = (await (
        await originalGlobalFetch(`${embeddingService.url}/health`)
      ).json()) as { generationRequestCount: number };
      assert.equal(
        healthOffline.generationRequestCount,
        healthAfter.generationRequestCount,
      );
    },
  );
});
