import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient } from "pg";
import {
  computeAcademicRecordChecksum,
  computeFixtureChecksum,
  parseAcademicLabFixture,
  type AcademicLabFixture,
  type ThptGradeLevel,
  type ThptPromotableGradeLevel,
  type ThptRating,
  type ThptSnapshotPhase,
  type ThptStudentStatus,
} from "../src/contracts/academic.ts";
import { validateLabUrls } from "./provision-lab.ts";

export class FixtureConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixtureConflictError";
  }
}

export type SeedLabOptions = {
  adminUrl?: string;
  runtimeUrl?: string;
  database?: "doan2_lab" | "doan2_identity_test";
};

export type SeedLabResult = {
  checksum: string;
  studentCount: number;
  snapshotCount: number;
  ruleVersionCount: number;
};

export function resolveCliSeedConfig(
  args: string[],
  env: Record<string, string | undefined>,
): {
  filePath: string;
  adminUrl: string;
  runtimeUrl: string;
  database: "doan2_lab";
} {
  let filePath = "eval/fixtures/lab.json";
  if (args.length === 2 && args[0] === "--file" && args[1].trim()) {
    filePath = args[1];
  } else if (args.length !== 0) {
    throw new Error("Usage: npm run lab:seed [-- --file <fixture-path>]");
  }
  const adminUrl = env.MIGRATION_DATABASE_URL;
  const runtimeUrl = env.DATABASE_URL;
  if (!adminUrl || !runtimeUrl) {
    throw new Error("MIGRATION_DATABASE_URL and DATABASE_URL are required");
  }
  validateLabUrls(adminUrl, runtimeUrl, "doan2_lab");
  return {
    filePath: resolve(process.cwd(), filePath),
    adminUrl,
    runtimeUrl,
    database: "doan2_lab",
  };
}

export async function verifyAcademicSchemaAndGrants(
  client: Pick<PoolClient, "query">,
  expectedDatabase: "doan2_lab" | "doan2_identity_test",
): Promise<void> {
  const dbRes = await client.query<{ db: string }>(
    "SELECT current_database() AS db",
  );
  if (dbRes.rows[0]?.db !== expectedDatabase) {
    throw new Error("Preflight database name mismatch");
  }

  const migRes = await client.query(
    "SELECT 1 AS ok FROM public.schema_migrations WHERE version = '004-academic-thpt'",
  );
  if (!migRes.rowCount) {
    throw new Error("Preflight missing migration 004-academic-thpt");
  }

  const colRes = await client.query<{ ok: boolean }>(
    `SELECT (
      (SELECT count(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND (
         (table_name = 'thpt_students' AND (
           (column_name = 'id' AND udt_name = 'uuid' AND is_nullable = 'NO') OR
           (column_name = 'student_code' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'full_name' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'grade_level' AND udt_name = 'int2' AND is_nullable = 'NO') OR
           (column_name = 'class_name' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'school_year' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'status' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'user_id' AND udt_name = 'uuid' AND is_nullable = 'YES') OR
           (column_name = 'revision' AND udt_name = 'int4' AND is_nullable = 'NO') OR
           (column_name = 'created_at' AND udt_name = 'timestamptz' AND is_nullable = 'NO')
         )) OR
         (table_name = 'thpt_academic_snapshots' AND (
           (column_name = 'id' AND udt_name = 'uuid' AND is_nullable = 'NO') OR
           (column_name = 'student_id' AND udt_name = 'uuid' AND is_nullable = 'NO') OR
           (column_name = 'school_year' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'grade_level' AND udt_name = 'int2' AND is_nullable = 'NO') OR
           (column_name = 'version' AND udt_name = 'int4' AND is_nullable = 'NO') OR
           (column_name = 'as_of' AND udt_name = 'timestamptz' AND is_nullable = 'NO') OR
           (column_name = 'phase' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'learning_rating' AND udt_name = 'text' AND is_nullable = 'YES') OR
           (column_name = 'conduct_rating' AND udt_name = 'text' AND is_nullable = 'YES') OR
           (column_name = 'absences' AND udt_name = 'int4' AND is_nullable = 'YES') OR
           (column_name = 'snapshot_complete' AND udt_name = 'bool' AND is_nullable = 'NO') OR
           (column_name = 'checksum' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'created_at' AND udt_name = 'timestamptz' AND is_nullable = 'NO')
         )) OR
         (table_name = 'thpt_rule_versions' AND (
           (column_name = 'id' AND udt_name = 'uuid' AND is_nullable = 'NO') OR
           (column_name = 'rule_set_code' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'version' AND udt_name = 'int4' AND is_nullable = 'NO') OR
           (column_name = 'applicable_grades' AND udt_name = '_int2' AND is_nullable = 'NO') OR
           (column_name = 'effective_from' AND udt_name = 'timestamptz' AND is_nullable = 'NO') OR
           (column_name = 'effective_to' AND udt_name = 'timestamptz' AND is_nullable = 'YES') OR
           (column_name = 'max_absences' AND udt_name = 'int4' AND is_nullable = 'NO') OR
           (column_name = 'min_learning_rating' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'min_conduct_rating' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'requires_staff_review' AND udt_name = 'bool' AND is_nullable = 'NO') OR
           (column_name = 'corpus_source_ids' AND udt_name = '_text' AND is_nullable = 'NO') OR
           (column_name = 'verified_by' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'verified_at' AND udt_name = 'timestamptz' AND is_nullable = 'NO') OR
           (column_name = 'checksum' AND udt_name = 'text' AND is_nullable = 'NO') OR
           (column_name = 'created_at' AND udt_name = 'timestamptz' AND is_nullable = 'NO')
         ))
       )) = 38
    ) AS ok`,
  );
  if (!colRes.rows[0]?.ok) {
    throw new Error("Preflight academic schema column mismatch");
  }

  const conRes = await client.query<{ ok: boolean }>(
    `SELECT (
      (SELECT count(*) FROM pg_constraint c
       JOIN pg_namespace n ON n.oid = c.connamespace
       WHERE n.nspname = 'public' AND c.conname IN (
         'thpt_students_student_code_key',
         'thpt_students_user_id_key',
         'thpt_students_user_id_fkey',
         'thpt_academic_snapshots_student_id_fkey',
         'thpt_academic_snapshots_student_id_school_year_version_key',
         'thpt_rule_versions_rule_set_code_version_key',
         'thpt_rule_versions_check'
       )) = 7
    ) AS ok`,
  );
  if (!conRes.rows[0]?.ok) {
    throw new Error("Preflight academic constraint mismatch");
  }

  const idxRes = await client.query<{ ok: boolean }>(
    `SELECT (
      (SELECT count(*) FROM pg_indexes
       WHERE schemaname = 'public' AND indexname IN (
         'thpt_academic_snapshots_lookup_idx',
         'thpt_rule_versions_effective_idx'
       )) = 2
    ) AS ok`,
  );
  if (!idxRes.rows[0]?.ok) {
    throw new Error("Preflight academic index mismatch");
  }

  const grantRes = await client.query<{ ok: boolean }>(
    `SELECT (
      has_schema_privilege('doan2_app', 'public', 'USAGE') AND
      has_table_privilege('doan2_app', 'public.thpt_students', 'SELECT') AND
      has_table_privilege('doan2_app', 'public.thpt_academic_snapshots', 'SELECT') AND
      has_table_privilege('doan2_app', 'public.thpt_rule_versions', 'SELECT') AND
      NOT has_table_privilege('doan2_app', 'public.thpt_students', 'INSERT, UPDATE, DELETE, TRUNCATE') AND
      NOT has_table_privilege('doan2_app', 'public.thpt_academic_snapshots', 'INSERT, UPDATE, DELETE, TRUNCATE') AND
      NOT has_table_privilege('doan2_app', 'public.thpt_rule_versions', 'INSERT, UPDATE, DELETE, TRUNCATE') AND
      NOT has_any_column_privilege('doan2_app', 'public.thpt_students', 'INSERT, UPDATE') AND
      NOT has_any_column_privilege('doan2_app', 'public.thpt_academic_snapshots', 'INSERT, UPDATE') AND
      NOT has_any_column_privilege('doan2_app', 'public.thpt_rule_versions', 'INSERT, UPDATE')
    ) AS ok`,
  );
  if (!grantRes.rows[0]?.ok) {
    throw new Error("Preflight runtime grant mismatch for doan2_app");
  }
}

async function loadAllowedCorpusIds(): Promise<Set<string>> {
  const manifestPath = fileURLToPath(
    new URL("../data/corpus/manifest.json", import.meta.url),
  );
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    items: Array<{ id: string }>;
  };
  return new Set(manifest.items.map((item) => item.id));
}

function windowsOverlap(
  aFromMs: number,
  aToMs: number,
  bFromMs: number,
  bToMs: number,
): boolean {
  return aFromMs < bToMs && bFromMs < aToMs;
}

export async function seedLab(
  filePath: string,
  options: SeedLabOptions = {},
): Promise<SeedLabResult> {
  const database = options.database ?? "doan2_lab";
  const adminUrl = options.adminUrl ?? process.env.MIGRATION_DATABASE_URL ?? "";
  const runtimeUrl = options.runtimeUrl ?? process.env.DATABASE_URL ?? "";
  validateLabUrls(adminUrl, runtimeUrl, database);

  const allowedCorpusIds = await loadAllowedCorpusIds();
  const rawFixture = JSON.parse(
    await readFile(resolve(process.cwd(), filePath), "utf8"),
  ) as unknown;
  const fixture: AcademicLabFixture = parseAcademicLabFixture(
    rawFixture,
    allowedCorpusIds,
  );

  const pool = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  let client: PoolClient | undefined;
  let inTx = false;
  try {
    client = await pool.connect();
    await verifyAcademicSchemaAndGrants(client, database);

    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    inTx = true;
    await client.query("SELECT pg_advisory_xact_lock(207619, 5)");

    // 1. Resolve & lock user identities in deterministic order.
    const identityUserMap = new Map<string, string>();
    const declaredIdentities = fixture.students
      .filter((s) => s.identity !== null)
      .map((s) => s.identity!);
    if (declaredIdentities.length > 0) {
      const candidateIds: string[] = [];
      for (const id of declaredIdentities) {
        const res = await client.query<{ id: string }>(
          "SELECT id FROM public.users WHERE issuer = $1 AND subject = $2",
          [id.issuer, id.subject],
        );
        if (res.rowCount !== 1) {
          throw new FixtureConflictError("Declared student identity not found");
        }
        candidateIds.push(res.rows[0].id);
      }
      const lockedUsers = await client.query<{
        id: string;
        issuer: string;
        subject: string;
        role: string;
        active: boolean;
      }>(
        "SELECT id, issuer, subject, role, active FROM public.users WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [candidateIds],
      );
      if (lockedUsers.rowCount !== candidateIds.length) {
        throw new FixtureConflictError("Declared student identity missing");
      }
      for (const user of lockedUsers.rows) {
        if (!user.active || user.role !== "student") {
          throw new FixtureConflictError(
            "Linked identity must be an active student user",
          );
        }
        identityUserMap.set(`${user.issuer}\0${user.subject}`, user.id);
      }
    }

    // 2. Seed students (no-op if identical, reject any conflict).
    const studentIdMap = new Map<string, string>();
    for (const student of fixture.students) {
      let targetUserId: string | null = null;
      if (student.identity) {
        const resolved = identityUserMap.get(
          `${student.identity.issuer}\0${student.identity.subject}`,
        );
        if (!resolved) {
          throw new FixtureConflictError("Declared student identity missing");
        }
        targetUserId = resolved;
      }
      const existing = await client.query<{
        id: string;
        student_code: string;
        full_name: string;
        grade_level: number;
        class_name: string;
        school_year: string;
        status: ThptStudentStatus;
        user_id: string | null;
      }>(
        `SELECT id, student_code, full_name, grade_level, class_name, school_year, status, user_id
         FROM public.thpt_students
         WHERE student_code = $1 OR ($2::uuid IS NOT NULL AND user_id = $2)
         ORDER BY id FOR UPDATE`,
        [student.studentCode, targetUserId],
      );
      if (existing.rows.length > 1) {
        throw new FixtureConflictError(
          `Student identity conflict for ${student.studentCode}`,
        );
      }
      const row = existing.rows[0];
      if (row) {
        if (
          row.student_code !== student.studentCode ||
          row.full_name !== student.fullName ||
          Number(row.grade_level) !== student.gradeLevel ||
          row.class_name !== student.className ||
          row.school_year !== student.schoolYear ||
          row.status !== student.status ||
          row.user_id !== targetUserId
        ) {
          throw new FixtureConflictError(
            `Conflicting student record for ${student.studentCode}`,
          );
        }
        studentIdMap.set(student.studentCode, row.id);
      } else {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.thpt_students
           (student_code, full_name, grade_level, class_name, school_year, status, user_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [
            student.studentCode,
            student.fullName,
            student.gradeLevel,
            student.className,
            student.schoolYear,
            student.status,
            targetUserId,
          ],
        );
        studentIdMap.set(student.studentCode, inserted.rows[0].id);
      }
    }

    // 3. Seed immutable academic snapshots.
    for (const snap of fixture.snapshots) {
      const studentId = studentIdMap.get(snap.studentCode);
      if (!studentId) {
        throw new Error(`Missing student ID for ${snap.studentCode}`);
      }
      const expectedChecksum = computeAcademicRecordChecksum(snap);
      const existing = await client.query<{
        school_year: string;
        grade_level: number;
        version: number;
        as_of: Date;
        phase: ThptSnapshotPhase;
        learning_rating: ThptRating | null;
        conduct_rating: ThptRating | null;
        absences: number | null;
        snapshot_complete: boolean;
        checksum: string;
      }>(
        `SELECT school_year, grade_level, version, as_of, phase, learning_rating, conduct_rating, absences, snapshot_complete, checksum
         FROM public.thpt_academic_snapshots
         WHERE student_id = $1 AND school_year = $2 AND version = $3
         FOR UPDATE`,
        [studentId, snap.schoolYear, snap.version],
      );
      const row = existing.rows[0];
      if (row) {
        const reconstructedChecksum = computeAcademicRecordChecksum({
          studentCode: snap.studentCode,
          schoolYear: row.school_year,
          gradeLevel: Number(row.grade_level) as ThptGradeLevel,
          version: Number(row.version),
          asOf: row.as_of.toISOString(),
          phase: row.phase,
          learningRating: row.learning_rating,
          conductRating: row.conduct_rating,
          absences: row.absences,
          snapshotComplete: row.snapshot_complete,
        });
        if (
          row.checksum !== expectedChecksum ||
          reconstructedChecksum !== expectedChecksum
        ) {
          throw new FixtureConflictError(
            `Conflicting snapshot for ${snap.studentCode} v${snap.version}`,
          );
        }
      } else {
        await client.query(
          `INSERT INTO public.thpt_academic_snapshots
           (student_id, school_year, grade_level, version, as_of, phase, learning_rating, conduct_rating, absences, snapshot_complete, checksum)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            studentId,
            snap.schoolYear,
            snap.gradeLevel,
            snap.version,
            snap.asOf,
            snap.phase,
            snap.learningRating,
            snap.conductRating,
            snap.absences,
            snap.snapshotComplete,
            expectedChecksum,
          ],
        );
      }
    }

    // 4. Seed immutable rules & verify zero overlaps across DB.
    const existingRules = (
      await client.query<{
        rule_set_code: string;
        version: number;
        applicable_grades: number[];
        effective_from: Date;
        effective_to: Date | null;
        max_absences: number;
        min_learning_rating: "dat";
        min_conduct_rating: "dat";
        requires_staff_review: boolean;
        corpus_source_ids: string[];
        verified_by: string;
        verified_at: Date;
        checksum: string;
      }>(
        `SELECT rule_set_code, version, applicable_grades, effective_from, effective_to,
                max_absences, min_learning_rating, min_conduct_rating, requires_staff_review,
                corpus_source_ids, verified_by, verified_at, checksum
         FROM public.thpt_rule_versions
         ORDER BY rule_set_code, version FOR UPDATE`,
      )
    ).rows;

    const existingRuleByKey = new Map(
      existingRules.map((r) => [`${r.rule_set_code}:${r.version}`, r]),
    );
    const rulesToInsert: Array<{
      rule: (typeof fixture.rules)[number];
      checksum: string;
    }> = [];

    for (const rule of fixture.rules) {
      const expectedChecksum = computeAcademicRecordChecksum(rule);
      const key = `${rule.ruleSetCode}:${rule.version}`;
      const existing = existingRuleByKey.get(key);
      if (existing) {
        const reconstructedChecksum = computeAcademicRecordChecksum({
          ruleSetCode: existing.rule_set_code,
          version: Number(existing.version),
          applicableGrades: existing.applicable_grades.map((g) =>
            Number(g),
          ) as ThptPromotableGradeLevel[],
          effectiveFrom: existing.effective_from.toISOString(),
          effectiveTo: existing.effective_to
            ? existing.effective_to.toISOString()
            : null,
          maxAbsences: Number(existing.max_absences),
          minLearningRating: existing.min_learning_rating,
          minConductRating: existing.min_conduct_rating,
          requiresStaffReview: existing.requires_staff_review,
          corpusSourceIds: existing.corpus_source_ids,
          verifiedBy: existing.verified_by,
          verifiedAt: existing.verified_at.toISOString(),
        });
        if (
          existing.checksum !== expectedChecksum ||
          reconstructedChecksum !== expectedChecksum
        ) {
          throw new FixtureConflictError(`Conflicting rule version ${key}`);
        }
      } else {
        const ruleFromMs = Date.parse(rule.effectiveFrom);
        const ruleToMs =
          rule.effectiveTo === null ? Infinity : Date.parse(rule.effectiveTo);
        for (const other of existingRules) {
          const otherGrades = other.applicable_grades.map((g) => Number(g));
          const sharesGrade = rule.applicableGrades.some((g) =>
            otherGrades.includes(g),
          );
          if (!sharesGrade) continue;
          const otherFromMs = other.effective_from.getTime();
          const otherToMs = other.effective_to
            ? other.effective_to.getTime()
            : Infinity;
          if (windowsOverlap(ruleFromMs, ruleToMs, otherFromMs, otherToMs)) {
            throw new FixtureConflictError(
              `Overlapping rule window with existing ${other.rule_set_code}:v${other.version}`,
            );
          }
        }
        rulesToInsert.push({ rule, checksum: expectedChecksum });
      }
    }

    for (const { rule, checksum } of rulesToInsert) {
      await client.query(
        `INSERT INTO public.thpt_rule_versions
         (rule_set_code, version, applicable_grades, effective_from, effective_to, max_absences, min_learning_rating, min_conduct_rating, requires_staff_review, corpus_source_ids, verified_by, verified_at, checksum)
         VALUES ($1, $2, $3::smallint[], $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13)`,
        [
          rule.ruleSetCode,
          rule.version,
          rule.applicableGrades,
          rule.effectiveFrom,
          rule.effectiveTo,
          rule.maxAbsences,
          rule.minLearningRating,
          rule.minConductRating,
          rule.requiresStaffReview,
          rule.corpusSourceIds,
          rule.verifiedBy,
          rule.verifiedAt,
          checksum,
        ],
      );
    }

    await client.query("COMMIT");
    inTx = false;

    return {
      checksum: computeFixtureChecksum(fixture),
      studentCount: fixture.students.length,
      snapshotCount: fixture.snapshots.length,
      ruleVersionCount: fixture.rules.length,
    };
  } catch (error) {
    if (client && inTx) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

if (import.meta.main) {
  try {
    const config = resolveCliSeedConfig(process.argv.slice(2), process.env);
    const result = await seedLab(config.filePath, {
      adminUrl: config.adminUrl,
      runtimeUrl: config.runtimeUrl,
      database: config.database,
    });
    console.log(JSON.stringify(result));
  } catch (error: unknown) {
    const safeMessages = new Set([
      "Usage: npm run lab:seed [-- --file <fixture-path>]",
      "MIGRATION_DATABASE_URL and DATABASE_URL are required",
      "Lab database must use an explicit loopback PostgreSQL URL without query options",
      "Lab database name is not allowed",
      "Lab admin/runtime targets must match the required database",
      "Use a separate doan2_app runtime role with a password of at least 16 characters",
    ]);
    console.error(
      error instanceof Error &&
        (safeMessages.has(error.message) ||
          error instanceof FixtureConflictError)
        ? error.message
        : "Academic lab seed failed; check local lab database, schema and fixture.",
    );
    process.exitCode = 1;
  }
}
