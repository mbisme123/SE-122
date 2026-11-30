import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Pool, type PoolClient } from "pg";
import {
  computeAcademicRecordChecksum,
  computeFixtureChecksum,
  parseAcademicLabFixture,
  type AcademicLabFixture,
} from "../../src/contracts/academic.ts";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { FixtureConflictError, seedLab } from "../../scripts/seed-lab.ts";

const manifest = JSON.parse(
  await readFile(resolve("data/corpus/manifest.json"), "utf8"),
) as { items: Array<{ id: string }> };
const allowedCorpusIds = new Set(manifest.items.map((item) => item.id));

function buildDerivedFixture(
  base: AcademicLabFixture,
  runTag: string,
  issuer: string,
  userSubjects: [string, string],
): {
  fixture: AcademicLabFixture;
  codeMap: Map<string, string>;
} {
  const codeMap = new Map<string, string>();
  const students = base.students.map((student, index) => {
    const mappedCode = `HS-T-${runTag}-${String(index + 1).padStart(3, "0")}`;
    codeMap.set(student.studentCode, mappedCode);
    const identity =
      index === 0
        ? { issuer, subject: userSubjects[0] }
        : index === 1
          ? { issuer, subject: userSubjects[1] }
          : null;
    return { ...student, studentCode: mappedCode, identity };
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

test("004-academic-thpt schema enforces THPT constraints and read-only runtime grants", async (t) => {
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
  const issuer = `https://academic-schema.invalid/${randomUUID()}`;
  const now = new Date();
  const createdStudentIds: string[] = [];
  const createdRuleIds: string[] = [];

  t.after(async () => {
    if (createdStudentIds.length) {
      await admin.query(
        "DELETE FROM public.thpt_academic_snapshots WHERE student_id = ANY($1::uuid[])",
        [createdStudentIds],
      );
      await admin.query(
        "DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])",
        [createdStudentIds],
      );
    }
    if (createdRuleIds.length) {
      await admin.query(
        "DELETE FROM public.thpt_rule_versions WHERE id = ANY($1::uuid[])",
        [createdRuleIds],
      );
    }
    await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
    await pool.end();
    await admin.end();
  });

  await migrate(admin);
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);

  const migRow = await admin.query(
    "SELECT 1 FROM public.schema_migrations WHERE version = '004-academic-thpt'",
  );
  assert.equal(migRow.rowCount, 1);

  const users = await admin.query<{ id: string }>(
    "INSERT INTO public.users (issuer, subject, display_name, role, created_at) VALUES ($1, 's1', 'HS1', 'student', $2), ($1, 's2', 'HS2', 'student', $2) RETURNING id",
    [issuer, now],
  );
  const checksum = "a".repeat(64);
  const codePrefix = `SCH-${randomUUID().slice(0, 8)}`;

  const s1 = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, user_id, created_at)
       VALUES ($1, 'Học sinh A', 10, '10A1', '2025-2026', 'active', $2, $3) RETURNING id`,
      [`${codePrefix}-1`, users.rows[0].id, now],
    )
  ).rows[0].id;
  createdStudentIds.push(s1);

  const s2 = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, user_id, created_at)
       VALUES ($1, 'Học sinh B', 11, '11A1', '2025-2026', 'archived', NULL, $2) RETURNING id`,
      [`${codePrefix}-2`, now],
    )
  ).rows[0].id;
  createdStudentIds.push(s2);

  await assert.rejects(
    admin.query(
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, user_id, created_at)
       VALUES ($1, 'Duplicate user', 10, '10A2', '2025-2026', 'active', $2, $3)`,
      [`${codePrefix}-3`, users.rows[0].id, now],
    ),
    /unique/i,
  );

  for (const [sql, params] of [
    [
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, created_at)
       VALUES ($1, 'Bad grade', 9, '9A1', '2025-2026', 'active', $2)`,
      [`${codePrefix}-bad-g`, now],
    ],
    [
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, created_at)
       VALUES ($1, 'Bad year', 10, '10A1', '2025-2027', 'active', $2)`,
      [`${codePrefix}-bad-y`, now],
    ],
    [
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, revision, created_at)
       VALUES ($1, 'Bad rev', 10, '10A1', '2025-2026', 'active', -1, $2)`,
      [`${codePrefix}-bad-r`, now],
    ],
    [
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, created_at)
       VALUES ($1, NULL, 10, '10A1', '2025-2026', 'active', $2)`,
      [`${codePrefix}-null`, now],
    ],
  ] as const) {
    await assert.rejects(admin.query(sql, [...params]));
  }

  await admin.query(
    `INSERT INTO public.thpt_academic_snapshots (student_id, school_year, grade_level, version, as_of, phase, learning_rating, conduct_rating, absences, snapshot_complete, checksum, created_at)
     VALUES ($1, '2025-2026', 10, 1, $2, 'end_of_year', NULL, NULL, NULL, true, $3, $2)`,
    [s1, now, checksum],
  );

  await assert.rejects(
    admin.query(
      `INSERT INTO public.thpt_academic_snapshots (student_id, school_year, grade_level, version, as_of, phase, learning_rating, conduct_rating, absences, snapshot_complete, checksum, created_at)
       VALUES ($1, '2025-2026', 10, 1, $2, 'end_of_year', 'tot', 'tot', 0, true, $3, $2)`,
      [s1, now, checksum],
    ),
    /unique/i,
  );

  for (const [absences, year, phase] of [
    [-1, "2025-2026", "end_of_year"],
    [366, "2025-2026", "end_of_year"],
    [0, "2025-2027", "end_of_year"],
    [0, "2025-2026", "invalid_phase"],
  ] as const) {
    await assert.rejects(
      admin.query(
        `INSERT INTO public.thpt_academic_snapshots (student_id, school_year, grade_level, version, as_of, phase, learning_rating, conduct_rating, absences, snapshot_complete, checksum, created_at)
         VALUES ($1, $2, 10, 2, $3, $4, 'tot', 'tot', $5, true, $6, $3)`,
        [s1, year, now, phase, absences, checksum],
      ),
    );
  }

  const ruleId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.thpt_rule_versions (rule_set_code, version, applicable_grades, effective_from, effective_to, max_absences, min_learning_rating, min_conduct_rating, requires_staff_review, corpus_source_ids, verified_by, verified_at, checksum, created_at)
       VALUES ($1, 1, ARRAY[10, 11]::smallint[], $2, NULL, 45, 'dat', 'dat', false, ARRAY['MOET-22-2021'], 'tester', $2, $3, $2) RETURNING id`,
      [`RULE-${codePrefix}`, now, checksum],
    )
  ).rows[0].id;
  createdRuleIds.push(ruleId);

  for (const [grades, effTo, sources] of [
    [[], null, ["MOET-22-2021"]],
    [[10, 10], null, ["MOET-22-2021"]],
    [[10, 12], null, ["MOET-22-2021"]],
    [[10, null], null, ["MOET-22-2021"]],
    [[10], now, ["MOET-22-2021"]],
    [[10], null, []],
    [[10], null, ["MOET-22-2021", "MOET-22-2021"]],
    [[10], null, ["MOET-22-2021", null]],
    [[10], null, ["   "]],
  ] as const) {
    await assert.rejects(
      admin.query(
        `INSERT INTO public.thpt_rule_versions (rule_set_code, version, applicable_grades, effective_from, effective_to, max_absences, min_learning_rating, min_conduct_rating, requires_staff_review, corpus_source_ids, verified_by, verified_at, checksum, created_at)
         VALUES ($1, 2, $2::smallint[], $3, $4, 45, 'dat', 'dat', false, $5::text[], 'tester', $3, $6, $3)`,
        [`RULE-${codePrefix}`, grades, now, effTo, sources, checksum],
      ),
    );
  }

  assert.equal(
    (
      await pool.query(
        "SELECT student_code FROM public.thpt_students WHERE id = $1",
        [s1],
      )
    ).rowCount,
    1,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT absences FROM public.thpt_academic_snapshots WHERE student_id = $1",
        [s1],
      )
    ).rows[0].absences,
    null,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT rule_set_code FROM public.thpt_rule_versions WHERE id = $1",
        [ruleId],
      )
    ).rowCount,
    1,
  );

  for (const sql of [
    `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, created_at) VALUES ('X', 'X', 10, '10A1', '2025-2026', 'active', now())`,
    `UPDATE public.thpt_students SET status = 'archived' WHERE id = '${s1}'`,
    `DELETE FROM public.thpt_students WHERE id = '${s1}'`,
    `INSERT INTO public.thpt_academic_snapshots (student_id, school_year, grade_level, version, as_of, phase, snapshot_complete, checksum, created_at) VALUES ('${s1}', '2025-2026', 10, 99, now(), 'end_of_year', true, '${checksum}', now())`,
    `UPDATE public.thpt_academic_snapshots SET absences = 0 WHERE student_id = '${s1}'`,
    `DELETE FROM public.thpt_academic_snapshots WHERE student_id = '${s1}'`,
    `INSERT INTO public.thpt_rule_versions (rule_set_code, version, applicable_grades, effective_from, max_absences, min_learning_rating, min_conduct_rating, corpus_source_ids, verified_by, verified_at, checksum, created_at) VALUES ('X', 1, ARRAY[10]::smallint[], now(), 45, 'dat', 'dat', ARRAY['MOET-22-2021'], 'x', now(), '${checksum}', now())`,
    `UPDATE public.thpt_rule_versions SET max_absences = 10 WHERE id = '${ruleId}'`,
    `DELETE FROM public.thpt_rule_versions WHERE id = '${ruleId}'`,
  ]) {
    await assert.rejects(pool.query(sql), /permission denied/i);
  }
});

test("seedLab seeds THPT lab fixtures idempotently, blocks conflicts/overlaps/bad identities and supports deterministic lookup", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL!;
  const runtimeUrl = process.env.TEST_DATABASE_URL!;
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  const runId = randomUUID();
  const runTag = runId.slice(0, 8);
  const issuer = `https://academic-test.invalid/${runId}`;
  const cleanupRefs: {
    suiteLockClient?: PoolClient;
    tempDir?: string;
    sentinelStudentId?: string;
    userIds: string[];
  } = { userIds: [] };
  const trackedStudentIds = new Set<string>();
  const trackedSnapshotIds = new Set<string>();
  const trackedRuleIds = new Set<string>();

  t.after(async () => {
    const cleanup = await admin.connect();
    try {
      await cleanup.query("BEGIN");
      await cleanup.query("SELECT pg_advisory_xact_lock(207619, 5)");
      const runStudentRows = (
        await cleanup.query<{ id: string }>(
          `SELECT id FROM public.thpt_students
           WHERE student_code LIKE $1
              OR student_code LIKE $2
              OR id = ANY($3::uuid[])`,
          [`HS-T-${runTag}-%`, `HS-C-${runTag}-%`, [...trackedStudentIds]],
        )
      ).rows.map((r) => r.id);
      if (runStudentRows.length) {
        await cleanup.query(
          "DELETE FROM public.thpt_academic_snapshots WHERE student_id = ANY($1::uuid[])",
          [runStudentRows],
        );
        await cleanup.query(
          "DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])",
          [runStudentRows],
        );
      }
      if (trackedSnapshotIds.size) {
        await cleanup.query(
          "DELETE FROM public.thpt_academic_snapshots WHERE id = ANY($1::uuid[])",
          [[...trackedSnapshotIds]],
        );
      }
      if (cleanupRefs.sentinelStudentId) {
        await cleanup.query("DELETE FROM public.thpt_students WHERE id = $1", [
          cleanupRefs.sentinelStudentId,
        ]);
      }
      if (cleanupRefs.userIds.length) {
        await cleanup.query(
          "DELETE FROM public.users WHERE id = ANY($1::uuid[])",
          [cleanupRefs.userIds],
        );
      }
      await cleanup.query(
        "DELETE FROM public.thpt_rule_versions WHERE rule_set_code LIKE $1",
        [`THPT-${runTag}-%`],
      );
      if (trackedRuleIds.size) {
        const remainingSnaps = Number(
          (
            await cleanup.query<{ count: string }>(
              "SELECT count(*) AS count FROM public.thpt_academic_snapshots",
            )
          ).rows[0].count,
        );
        if (remainingSnaps === 0) {
          await cleanup.query(
            "DELETE FROM public.thpt_rule_versions WHERE id = ANY($1::uuid[])",
            [[...trackedRuleIds]],
          );
        }
      }
      await cleanup.query("COMMIT");
    } finally {
      cleanup.release();
      if (cleanupRefs.suiteLockClient) {
        await cleanupRefs.suiteLockClient
          .query("SELECT pg_advisory_unlock(207619, 6)")
          .catch(() => {});
        cleanupRefs.suiteLockClient.release();
      }
      if (cleanupRefs.tempDir) {
        await rm(cleanupRefs.tempDir, { recursive: true, force: true });
      }
      await pool.end();
      await admin.end();
    }
  });

  const suiteLockClient = await admin.connect();
  cleanupRefs.suiteLockClient = suiteLockClient;
  await suiteLockClient.query("SELECT pg_advisory_lock(207619, 6)");
  const tempDir = await mkdtemp(join(tmpdir(), "doan2-t07-seed-"));
  cleanupRefs.tempDir = tempDir;
  const baseRaw = JSON.parse(
    await readFile(resolve("eval/fixtures/lab.json"), "utf8"),
  );
  const baseFixture = parseAcademicLabFixture(baseRaw, allowedCorpusIds);
  const subjects: [string, string] = [`stu-1-${runTag}`, `stu-2-${runTag}`];
  const { fixture, codeMap } = buildDerivedFixture(
    baseFixture,
    runTag,
    issuer,
    subjects,
  );
  const derivedPath = join(tempDir, "lab.json");
  await writeFile(derivedPath, JSON.stringify(fixture), "utf8");

  const now = new Date();
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);

  const preExistingRules = new Set(
    (
      await admin.query<{ id: string }>(
        "SELECT id FROM public.thpt_rule_versions",
      )
    ).rows.map((r) => r.id),
  );

  const sentinelCode = `SENTINEL-${runTag}`;
  const sentinelStudentId = (
    await admin.query<{ id: string }>(
      `INSERT INTO public.thpt_students (student_code, full_name, grade_level, class_name, school_year, status, created_at)
       VALUES ($1, 'Sentinel Keep', 10, '10A9', '2025-2026', 'active', $2) RETURNING id`,
      [sentinelCode, now],
    )
  ).rows[0].id;
  cleanupRefs.sentinelStudentId = sentinelStudentId;

  const userRows = (
    await admin.query<{ id: string; subject: string }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
       VALUES
         ($1, $2, 'Student 1', 'student', true, $6),
         ($1, $3, 'Student 2', 'student', true, $6),
         ($1, $4, 'Inactive', 'student', false, $6),
         ($1, $5, 'Staff', 'staff', true, $6)
       RETURNING id, subject`,
      [
        issuer,
        subjects[0],
        subjects[1],
        `inactive-${runTag}`,
        `staff-${runTag}`,
        now,
      ],
    )
  ).rows;
  const userIds = userRows.map((u) => u.id);
  cleanupRefs.userIds = userIds;

  const seedOptions = {
    adminUrl,
    runtimeUrl,
    database: "doan2_identity_test" as const,
  };

  // 3. preserves nulls and complete fixture
  const firstRun = await seedLab(derivedPath, seedOptions);
  assert.equal(firstRun.studentCount, 15);
  assert.equal(firstRun.snapshotCount, 17);
  assert.equal(firstRun.ruleVersionCount, 2);
  assert.equal(firstRun.checksum, computeFixtureChecksum(fixture));

  const seededStudents = (
    await pool.query<{
      id: string;
      student_code: string;
      user_id: string | null;
      revision: number;
      created_at: Date;
    }>(
      "SELECT id, student_code, user_id, revision, created_at FROM public.thpt_students WHERE student_code LIKE $1 ORDER BY student_code",
      [`HS-T-${runTag}-%`],
    )
  ).rows;
  assert.equal(seededStudents.length, 15);
  for (const row of seededStudents) trackedStudentIds.add(row.id);

  const seededSnapshots = (
    await pool.query<{
      id: string;
      student_code: string;
      version: number;
      absences: number | null;
      learning_rating: string | null;
      conduct_rating: string | null;
      checksum: string;
      created_at: Date;
    }>(
      `SELECT s.id, st.student_code, s.version, s.absences, s.learning_rating, s.conduct_rating, s.checksum, s.created_at
       FROM public.thpt_academic_snapshots s
       JOIN public.thpt_students st ON st.id = s.student_id
       WHERE st.student_code LIKE $1`,
      [`HS-T-${runTag}-%`],
    )
  ).rows;
  assert.equal(seededSnapshots.length, 17);
  for (const row of seededSnapshots) trackedSnapshotIds.add(row.id);

  const currentRules = (
    await pool.query<{
      id: string;
      rule_set_code: string;
      version: number;
      created_at: Date;
      checksum: string;
    }>(
      "SELECT id, rule_set_code, version, created_at, checksum FROM public.thpt_rule_versions WHERE rule_set_code = 'THPT-PROMOTION'",
    )
  ).rows;
  assert.equal(currentRules.length, 2);
  for (const r of currentRules) {
    if (!preExistingRules.has(r.id)) trackedRuleIds.add(r.id);
  }

  assert.strictEqual(
    seededSnapshots.find((s) => s.student_code === codeMap.get("HS-LAB-007"))
      ?.absences,
    null,
  );
  assert.strictEqual(
    seededSnapshots.find((s) => s.student_code === codeMap.get("HS-LAB-001"))
      ?.absences,
    0,
  );
  assert.strictEqual(
    seededSnapshots.find((s) => s.student_code === codeMap.get("HS-LAB-008"))
      ?.learning_rating,
    null,
  );
  assert.strictEqual(
    seededSnapshots.find((s) => s.student_code === codeMap.get("HS-LAB-009"))
      ?.conduct_rating,
    null,
  );
  assert.equal(
    (
      await admin.query("SELECT id FROM public.users WHERE issuer = $1", [
        issuer,
      ])
    ).rowCount,
    4,
  );

  // 4. retries identical fixtures without mutation
  const secondRun = await seedLab(derivedPath, seedOptions);
  assert.deepEqual(secondRun, firstRun);
  const retriedStudents = (
    await pool.query<{
      id: string;
      user_id: string | null;
      revision: number;
      created_at: Date;
    }>(
      "SELECT id, user_id, revision, created_at FROM public.thpt_students WHERE student_code LIKE $1 ORDER BY student_code",
      [`HS-T-${runTag}-%`],
    )
  ).rows;
  assert.deepEqual(
    retriedStudents.map((r) => [
      r.id,
      r.user_id,
      r.revision,
      r.created_at.toISOString(),
    ]),
    seededStudents.map((r) => [
      r.id,
      r.user_id,
      r.revision,
      r.created_at.toISOString(),
    ]),
  );

  // 5. rejects conflicting historical payloads and rolls back partial new rows
  {
    const conflictPath = join(tempDir, "conflict-snap.json");
    const modified: AcademicLabFixture = structuredClone(fixture);
    modified.students.push({
      studentCode: `HS-T-${runTag}-NEW`,
      fullName: "Should Rollback",
      gradeLevel: 10,
      className: "10A9",
      schoolYear: "2025-2026",
      status: "active",
      identity: null,
    });
    modified.snapshots[0].absences = 9;
    await writeFile(conflictPath, JSON.stringify(modified), "utf8");
    await assert.rejects(
      seedLab(conflictPath, seedOptions),
      FixtureConflictError,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM public.thpt_students WHERE student_code = $1",
          [`HS-T-${runTag}-NEW`],
        )
      ).rowCount,
      0,
    );
  }
  {
    const conflictRulePath = join(tempDir, "conflict-rule.json");
    const modified: AcademicLabFixture = structuredClone(fixture);
    modified.rules[0].maxAbsences = 40;
    await writeFile(conflictRulePath, JSON.stringify(modified), "utf8");
    await assert.rejects(
      seedLab(conflictRulePath, seedOptions),
      FixtureConflictError,
    );
  }

  // 6. rejects invalid or reassigned identities
  for (const badIdentity of [
    { issuer, subject: "nonexistent" },
    { issuer, subject: `inactive-${runTag}` },
    { issuer, subject: `staff-${runTag}` },
    { issuer, subject: subjects[0].toUpperCase() },
    { issuer, subject: subjects[1] },
  ]) {
    const badPath = join(tempDir, "bad-id.json");
    const modified: AcademicLabFixture = structuredClone(fixture);
    modified.students[2].identity = badIdentity;
    await writeFile(badPath, JSON.stringify(modified), "utf8");
    await assert.rejects(seedLab(badPath, seedOptions));
  }
  {
    const reassignPath = join(tempDir, "reassign.json");
    const modified: AcademicLabFixture = structuredClone(fixture);
    modified.students[0].identity = null;
    await writeFile(reassignPath, JSON.stringify(modified), "utf8");
    await assert.rejects(
      seedLab(reassignPath, seedOptions),
      FixtureConflictError,
    );
  }
  {
    const studentPayloadPath = join(tempDir, "student-conflict.json");
    const modified: AcademicLabFixture = structuredClone(fixture);
    modified.students[0].fullName = "Renamed Student";
    await writeFile(studentPayloadPath, JSON.stringify(modified), "utf8");
    await assert.rejects(
      seedLab(studentPayloadPath, seedOptions),
      FixtureConflictError,
    );
  }

  // 7. selects declared snapshots and rules using runtime role for all 18 oracle cases
  for (const oracleCase of fixture.oracleCases) {
    const snapRes = await pool.query<{
      school_year: string;
      version: number;
      as_of: Date;
      checksum: string;
    }>(
      `SELECT snap.school_year, snap.version, snap.as_of, snap.checksum
       FROM public.thpt_academic_snapshots snap
       JOIN public.thpt_students stu ON stu.id = snap.student_id
       WHERE stu.student_code = $1 AND snap.school_year = $2 AND snap.as_of <= $3::timestamptz
       ORDER BY snap.as_of DESC, snap.version DESC LIMIT 1`,
      [oracleCase.studentCode, oracleCase.schoolYear, oracleCase.referenceAt],
    );
    assert.equal(snapRes.rowCount, oracleCase.expectedSnapshot ? 1 : 0);
    if (oracleCase.expectedSnapshot) {
      assert.equal(
        snapRes.rows[0].school_year,
        oracleCase.expectedSnapshot.schoolYear,
      );
      assert.equal(
        snapRes.rows[0].version,
        oracleCase.expectedSnapshot.version,
      );
      assert.equal(
        snapRes.rows[0].as_of.toISOString(),
        oracleCase.expectedSnapshot.asOf,
      );
      const sourceSnap = fixture.snapshots.find(
        (s) =>
          s.studentCode === oracleCase.studentCode &&
          s.version === oracleCase.expectedSnapshot!.version,
      )!;
      assert.equal(
        snapRes.rows[0].checksum,
        computeAcademicRecordChecksum(sourceSnap),
      );
    }

    const stuGrade = fixture.students.find(
      (s) => s.studentCode === oracleCase.studentCode,
    )!.gradeLevel;
    const ruleRes = await pool.query<{
      rule_set_code: string;
      version: number;
      checksum: string;
    }>(
      `SELECT rule_set_code, version, checksum
       FROM public.thpt_rule_versions
       WHERE $1::smallint = ANY(applicable_grades)
         AND effective_from <= $2::timestamptz
         AND (effective_to IS NULL OR $2::timestamptz < effective_to)`,
      [stuGrade, oracleCase.referenceAt],
    );
    assert.equal(
      ruleRes.rowCount,
      oracleCase.expectedRule ? 1 : 0,
      oracleCase.caseId,
    );
    if (oracleCase.expectedRule) {
      assert.equal(
        ruleRes.rows[0].rule_set_code,
        oracleCase.expectedRule.ruleSetCode,
      );
      assert.equal(ruleRes.rows[0].version, oracleCase.expectedRule.version);
      const sourceRule = fixture.rules.find(
        (r) =>
          r.ruleSetCode === oracleCase.expectedRule!.ruleSetCode &&
          r.version === oracleCase.expectedRule!.version,
      )!;
      assert.equal(
        ruleRes.rows[0].checksum,
        computeAcademicRecordChecksum(sourceRule),
      );
    }
  }

  // Edge temporal lookups (before v1, future snapshot, wrong year, plus gap & overlap non-uniqueness in rolled-back tx)
  assert.equal(
    (
      await pool.query(
        `SELECT snap.id FROM public.thpt_academic_snapshots snap
         JOIN public.thpt_students stu ON stu.id = snap.student_id
         WHERE stu.student_code = $1 AND snap.school_year = '2025-2026' AND snap.as_of <= '2026-05-01T00:00:00Z'::timestamptz`,
        [codeMap.get("HS-LAB-001")],
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await pool.query(
        `SELECT snap.id FROM public.thpt_academic_snapshots snap
         JOIN public.thpt_students stu ON stu.id = snap.student_id
         WHERE stu.student_code = $1 AND snap.school_year = '2024-2025'`,
        [codeMap.get("HS-LAB-001")],
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await pool.query(
        `SELECT id FROM public.thpt_rule_versions
         WHERE 10::smallint = ANY(applicable_grades) AND effective_from <= '2021-09-04T23:59:59+07:00'::timestamptz`,
      )
    ).rowCount,
    0,
  );
  {
    const tx = await admin.connect();
    try {
      await tx.query("BEGIN");
      await tx.query(
        `INSERT INTO public.thpt_rule_versions (
           rule_set_code, version, applicable_grades, effective_from, effective_to,
           max_absences, min_learning_rating, min_conduct_rating, requires_staff_review,
           corpus_source_ids, verified_by, verified_at, checksum, created_at
         ) VALUES
           ($1, 1, ARRAY[10]::smallint[], '2016-01-01T00:00:00Z', '2016-06-01T00:00:00Z', 45, 'dat', 'dat', false, ARRAY['MOET-22-2021'], 'tester', now(), $3, now()),
           ($1, 2, ARRAY[10]::smallint[], '2017-01-01T00:00:00Z', '2018-01-01T00:00:00Z', 45, 'dat', 'dat', false, ARRAY['MOET-22-2021'], 'tester', now(), $4, now()),
           ($2, 1, ARRAY[10]::smallint[], '2017-06-01T00:00:00Z', '2018-06-01T00:00:00Z', 45, 'dat', 'dat', false, ARRAY['MOET-22-2021'], 'tester', now(), $5, now())`,
        [
          `THPT-${runTag}-GAP`,
          `THPT-${runTag}-OVL`,
          "a".repeat(64),
          "b".repeat(64),
          "c".repeat(64),
        ],
      );
      const gapRes = await tx.query(
        `SELECT id FROM public.thpt_rule_versions
         WHERE 10::smallint = ANY(applicable_grades)
           AND effective_from <= '2016-09-01T00:00:00Z'::timestamptz
           AND (effective_to IS NULL OR '2016-09-01T00:00:00Z'::timestamptz < effective_to)`,
      );
      assert.equal(gapRes.rowCount, 0);
      const overlapRes = await tx.query(
        `SELECT id FROM public.thpt_rule_versions
         WHERE 10::smallint = ANY(applicable_grades)
           AND effective_from <= '2017-09-01T00:00:00Z'::timestamptz
           AND (effective_to IS NULL OR '2017-09-01T00:00:00Z'::timestamptz < effective_to)`,
      );
      assert.equal(overlapRes.rowCount, 2);
      await tx.query("ROLLBACK");
    } finally {
      tx.release();
    }
  }

  // 8. rejects overlaps with rollback of new students/snapshots, while accepting abutting & disjoint-grade windows
  {
    const overlapPath = join(tempDir, "overlap.json");
    const orphanCode = `HS-T-${runTag}-OVL`;
    const modified: AcademicLabFixture = structuredClone(fixture);
    modified.students.push({
      studentCode: orphanCode,
      fullName: "Overlap Rollback",
      gradeLevel: 10,
      className: "10A9",
      schoolYear: "2025-2026",
      status: "active",
      identity: null,
    });
    modified.snapshots.push({
      studentCode: orphanCode,
      schoolYear: "2025-2026",
      gradeLevel: 10,
      version: 1,
      asOf: "2026-05-30T17:00:00+07:00",
      phase: "end_of_year",
      learningRating: "tot",
      conductRating: "tot",
      absences: 0,
      snapshotComplete: true,
    });
    modified.rules = [
      {
        ruleSetCode: `THPT-${runTag}-ALT`,
        version: 1,
        applicableGrades: [10],
        effectiveFrom: "2026-11-01T00:00:00+07:00",
        effectiveTo: "2026-12-15T00:00:00+07:00",
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: true,
        corpusSourceIds: ["MOET-22-2021"],
        verifiedBy: "tester",
        verifiedAt: "2026-11-26T00:00:00Z",
      },
    ];
    modified.oracleCases = modified.oracleCases.map((c) => ({
      ...c,
      expectedRule: c.expectedRule
        ? {
            ruleSetCode: `THPT-${runTag}-ALT`,
            version: 1,
          }
        : null,
    }));
    await writeFile(overlapPath, JSON.stringify(modified), "utf8");
    await assert.rejects(seedLab(overlapPath, seedOptions), /overlap/i);
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM public.thpt_students WHERE student_code = $1",
          [orphanCode],
        )
      ).rowCount,
      0,
    );

    // Abutting boundary (effectiveTo === v1.effectiveFrom) & disjoint grades ([10] vs [11] in earlier window) succeed
    const abutAndDisjointPath = join(tempDir, "abut-disjoint.json");
    const nonOverlap: AcademicLabFixture = structuredClone(fixture);
    nonOverlap.rules = [
      {
        ruleSetCode: `THPT-${runTag}-ABUT10`,
        version: 1,
        applicableGrades: [10],
        effectiveFrom: "2020-09-05T00:00:00+07:00",
        effectiveTo: "2021-09-05T00:00:00+07:00",
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: false,
        corpusSourceIds: ["MOET-22-2021"],
        verifiedBy: "tester",
        verifiedAt: "2026-11-26T00:00:00Z",
      },
      {
        ruleSetCode: `THPT-${runTag}-DISJ11`,
        version: 1,
        applicableGrades: [11],
        effectiveFrom: "2020-09-05T00:00:00+07:00",
        effectiveTo: "2021-09-05T00:00:00+07:00",
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: false,
        corpusSourceIds: ["MOET-22-2021"],
        verifiedBy: "tester",
        verifiedAt: "2026-11-26T00:00:00Z",
      },
    ];
    nonOverlap.oracleCases = nonOverlap.oracleCases.map((c) => ({
      ...c,
      expectedRule: c.expectedRule
        ? {
            ruleSetCode: `THPT-${runTag}-ABUT10`,
            version: 1,
          }
        : null,
    }));
    await writeFile(abutAndDisjointPath, JSON.stringify(nonOverlap), "utf8");
    await seedLab(abutAndDisjointPath, seedOptions);
  }

  // 8b. rejects identical-fixture reseed when an overlapping rule was inserted directly in DB while standard rules exist
  {
    let injectedRuleId: string | undefined;
    try {
      const targetRule = fixture.rules[0];
      const injectedRulePayload = {
        ruleSetCode: `THPT-${runTag}-INJOVL`,
        version: 1,
        applicableGrades: [targetRule.applicableGrades[0]],
        effectiveFrom: targetRule.effectiveFrom,
        effectiveTo: targetRule.effectiveTo,
        maxAbsences: targetRule.maxAbsences,
        minLearningRating: targetRule.minLearningRating,
        minConductRating: targetRule.minConductRating,
        requiresStaffReview: targetRule.requiresStaffReview,
        corpusSourceIds: targetRule.corpusSourceIds,
        verifiedBy: targetRule.verifiedBy,
        verifiedAt: targetRule.verifiedAt,
      };
      const injected = await admin.query<{ id: string }>(
        `INSERT INTO public.thpt_rule_versions (
           rule_set_code, version, applicable_grades, effective_from, effective_to,
           max_absences, min_learning_rating, min_conduct_rating, requires_staff_review,
           corpus_source_ids, verified_by, verified_at, checksum, created_at
         ) VALUES ($1, $2, $3::smallint[], $4, $5, $6, $7, $8, $9, $10::text[], $11, $12, $13, now())
         RETURNING id`,
        [
          injectedRulePayload.ruleSetCode,
          injectedRulePayload.version,
          injectedRulePayload.applicableGrades,
          injectedRulePayload.effectiveFrom,
          injectedRulePayload.effectiveTo,
          injectedRulePayload.maxAbsences,
          injectedRulePayload.minLearningRating,
          injectedRulePayload.minConductRating,
          injectedRulePayload.requiresStaffReview,
          injectedRulePayload.corpusSourceIds,
          injectedRulePayload.verifiedBy,
          injectedRulePayload.verifiedAt,
          computeAcademicRecordChecksum(injectedRulePayload),
        ],
      );
      injectedRuleId = injected.rows[0].id;

      const snapshotTables = async () => ({
        students: (
          await pool.query(
            `SELECT id, student_code, full_name, grade_level, class_name, school_year, status, user_id, revision, created_at
             FROM public.thpt_students ORDER BY id`,
          )
        ).rows,
        snapshots: (
          await pool.query(
            `SELECT id, student_id, school_year, grade_level, version, as_of, phase, learning_rating, conduct_rating, absences, snapshot_complete, checksum, created_at
             FROM public.thpt_academic_snapshots ORDER BY id`,
          )
        ).rows,
        rules: (
          await pool.query(
            `SELECT id, rule_set_code, version, applicable_grades, effective_from, effective_to, max_absences, min_learning_rating, min_conduct_rating, requires_staff_review, corpus_source_ids, verified_by, verified_at, checksum, created_at
             FROM public.thpt_rule_versions ORDER BY id`,
          )
        ).rows,
      });

      const before = await snapshotTables();
      assert.equal(
        before.rules.filter((r) => r.rule_set_code === "THPT-PROMOTION").length,
        2,
      );

      await assert.rejects(seedLab(derivedPath, seedOptions), (err) => {
        assert.ok(err instanceof FixtureConflictError);
        assert.match(err.message, /overlap/i);
        return true;
      });

      const after = await snapshotTables();
      assert.deepEqual(after, before);
    } finally {
      if (injectedRuleId) {
        await admin.query(
          "DELETE FROM public.thpt_rule_versions WHERE id = $1",
          [injectedRuleId],
        );
      }
    }
  }

  // 9. serializes first-time concurrent identical seeds & rejects concurrent conflicting rule inserts cleanly
  {
    const concFixture: AcademicLabFixture = structuredClone(fixture);
    concFixture.students = concFixture.students
      .filter((s) => s.identity === null)
      .slice(0, 2)
      .map((s, idx) => ({
        ...s,
        studentCode: `HS-C-${runTag}-${idx + 1}`,
      }));
    const concSnapBase = concFixture.snapshots.find(
      (snap) => snap.studentCode === codeMap.get("HS-LAB-003"),
    );
    assert.ok(concSnapBase);
    concFixture.snapshots = concFixture.students.map((s) => ({
      ...concSnapBase,
      studentCode: s.studentCode,
      gradeLevel: s.gradeLevel,
    }));
    concFixture.rules = [
      {
        ruleSetCode: `THPT-${runTag}-CONC`,
        version: 1,
        applicableGrades: [10],
        effectiveFrom: "2019-09-05T00:00:00+07:00",
        effectiveTo: "2020-09-05T00:00:00+07:00",
        maxAbsences: 45,
        minLearningRating: "dat",
        minConductRating: "dat",
        requiresStaffReview: false,
        corpusSourceIds: ["MOET-22-2021"],
        verifiedBy: "tester",
        verifiedAt: "2026-11-26T00:00:00Z",
      },
    ];
    concFixture.oracleCases = [
      {
        ...concFixture.oracleCases[2],
        studentCode: concFixture.students[0].studentCode,
        expectedSnapshot: {
          schoolYear: concFixture.snapshots[0].schoolYear,
          version: concFixture.snapshots[0].version,
          asOf: concFixture.snapshots[0].asOf,
        },
        expectedRule: {
          ruleSetCode: `THPT-${runTag}-CONC`,
          version: 1,
        },
      },
    ];
    const concPath = join(tempDir, "conc-first.json");
    await writeFile(concPath, JSON.stringify(concFixture), "utf8");
    const [c1, c2] = await Promise.all([
      seedLab(concPath, seedOptions),
      seedLab(concPath, seedOptions),
    ]);
    assert.equal(c1.checksum, c2.checksum);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM public.thpt_students WHERE student_code LIKE $1",
          [`HS-C-${runTag}-%`],
        )
      ).rows[0].count,
      2,
    );

    const makeConflictFile = async (
      suffix: string,
      fromIso: string,
      toIso: string,
    ) => {
      const studentCode = `HS-C-${runTag}-CF${suffix}`;
      const ruleCode = `THPT-${runTag}-CF${suffix}`;
      const cf: AcademicLabFixture = {
        ...concFixture,
        students: [
          {
            studentCode,
            fullName: `Conflict ${suffix}`,
            gradeLevel: 10,
            className: "10A9",
            schoolYear: "2025-2026",
            status: "active",
            identity: null,
          },
        ],
        snapshots: [
          {
            ...concSnapBase,
            studentCode,
          },
        ],
        rules: [
          {
            ruleSetCode: ruleCode,
            version: 1,
            applicableGrades: [10],
            effectiveFrom: fromIso,
            effectiveTo: toIso,
            maxAbsences: 45,
            minLearningRating: "dat",
            minConductRating: "dat",
            requiresStaffReview: false,
            corpusSourceIds: ["MOET-22-2021"],
            verifiedBy: "tester",
            verifiedAt: "2026-11-26T00:00:00Z",
          },
        ],
        oracleCases: [
          {
            ...concFixture.oracleCases[0],
            studentCode,
            expectedSnapshot: {
              schoolYear: concSnapBase.schoolYear,
              version: concSnapBase.version,
              asOf: concSnapBase.asOf,
            },
            expectedRule: { ruleSetCode: ruleCode, version: 1 },
          },
        ],
      };
      const path = join(tempDir, `conflict-${suffix}.json`);
      await writeFile(path, JSON.stringify(cf), "utf8");
      return { path, studentCode };
    };

    const confA = await makeConflictFile(
      "A",
      "2018-01-01T00:00:00Z",
      "2018-09-01T00:00:00Z",
    );
    const confB = await makeConflictFile(
      "B",
      "2018-06-01T00:00:00Z",
      "2019-01-01T00:00:00Z",
    );
    const settled = await Promise.allSettled([
      seedLab(confA.path, seedOptions),
      seedLab(confB.path, seedOptions),
    ]);
    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof FixtureConflictError);
    assert.match(rejected[0].reason.message, /overlap/i);

    const surviving = (
      await pool.query<{ student_code: string }>(
        "SELECT student_code FROM public.thpt_students WHERE student_code = ANY($1::text[])",
        [[confA.studentCode, confB.studentCode]],
      )
    ).rows.map((r) => r.student_code);
    assert.equal(surviving.length, 1);
    const rejectedStudent =
      surviving[0] === confA.studentCode
        ? confB.studentCode
        : confA.studentCode;
    assert.equal(
      (
        await pool.query(
          `SELECT 1 FROM public.thpt_academic_snapshots snap
           JOIN public.thpt_students stu ON stu.id = snap.student_id
           WHERE stu.student_code = $1`,
          [rejectedStudent],
        )
      ).rowCount,
      0,
    );
  }

  // 10. rolls back a database error mid-seed via scoped trigger
  const triggerTargetCode = `HS-T-${runTag}-TRG`;
  const triggerFn = `thpt_fail_snapshot_${runTag.replace(/[^a-z0-9]/gi, "")}`;
  try {
    await admin.query(`
      CREATE OR REPLACE FUNCTION public.${triggerFn}()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM public.thpt_students WHERE id = NEW.student_id AND student_code = '${triggerTargetCode}') THEN
          RAISE EXCEPTION 'simulated mid-seed snapshot failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER ${triggerFn}_trg
        BEFORE INSERT ON public.thpt_academic_snapshots
        FOR EACH ROW EXECUTE FUNCTION public.${triggerFn}();
    `);
    const midFailPath = join(tempDir, "mid-fail.json");
    const modified: AcademicLabFixture = structuredClone(fixture);
    modified.students.push({
      studentCode: triggerTargetCode,
      fullName: "Trigger Rollback",
      gradeLevel: 10,
      className: "10A9",
      schoolYear: "2025-2026",
      status: "active",
      identity: null,
    });
    modified.snapshots.push({
      studentCode: triggerTargetCode,
      schoolYear: "2025-2026",
      gradeLevel: 10,
      version: 1,
      asOf: "2026-05-30T17:00:00+07:00",
      phase: "end_of_year",
      learningRating: "tot",
      conductRating: "tot",
      absences: 0,
      snapshotComplete: true,
    });
    await writeFile(midFailPath, JSON.stringify(modified), "utf8");
    await assert.rejects(seedLab(midFailPath, seedOptions));
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM public.thpt_students WHERE student_code = $1",
          [triggerTargetCode],
        )
      ).rowCount,
      0,
    );
  } finally {
    await admin.query(`
      DROP TRIGGER IF EXISTS ${triggerFn}_trg ON public.thpt_academic_snapshots;
      DROP FUNCTION IF EXISTS public.${triggerFn}();
    `);
  }

  // 11. sentinel remains untouched & scoped cleanup leaves pre-existing rows intact
  await t.test(
    "cleans only records created by a mini run while preserving sentinel and shared rules",
    async () => {
      const runMiniCleanupCase = async (
        caseIndex: number,
        throwAfterSeed: boolean,
      ) => {
        const miniTag = `${caseIndex}${randomUUID().slice(0, 5)}`;
        const miniIssuer = `https://academic-mini.invalid/${runId}`;
        const miniSubject = `mini-${miniTag}`;
        const { fixture: miniFixture } = buildDerivedFixture(
          baseFixture,
          `M${miniTag}`,
          miniIssuer,
          [miniSubject, subjects[1]],
        );
        miniFixture.students = [miniFixture.students[0]];
        miniFixture.snapshots = [miniFixture.snapshots[0]];
        miniFixture.oracleCases = [miniFixture.oracleCases[0]];
        const miniStudentCode = miniFixture.students[0].studentCode;
        const miniSnapshotChecksum = computeAcademicRecordChecksum(
          miniFixture.snapshots[0],
        );
        const miniPath = join(tempDir, `mini-${miniTag}.json`);
        await writeFile(miniPath, JSON.stringify(miniFixture), "utf8");

        const miniUser = (
          await admin.query<{ id: string }>(
            "INSERT INTO public.users (issuer, subject, display_name, role, active, created_at) VALUES ($1, $2, 'Mini', 'student', true, $3) RETURNING id",
            [miniIssuer, miniSubject, now],
          )
        ).rows[0].id;
        let miniStudentId: string | undefined;

        const executeCase = async () => {
          try {
            const miniRes = await seedLab(miniPath, seedOptions);
            assert.equal(miniRes.studentCount, 1);
            if (throwAfterSeed) {
              assert.fail("simulated post-seed assertion failure");
            }
            const miniStudents = (
              await pool.query<{ id: string }>(
                "SELECT id FROM public.thpt_students WHERE student_code = $1",
                [miniStudentCode],
              )
            ).rows.map((r) => r.id);
            assert.equal(miniStudents.length, 1);
            miniStudentId = miniStudents[0];
          } finally {
            const cl = await admin.connect();
            let rollbackFailed = false;
            try {
              await cl.query("BEGIN");
              await cl.query("SELECT pg_advisory_xact_lock(207619, 5)");
              const targetStudentIds = (
                await cl.query<{ id: string }>(
                  miniStudentId
                    ? "SELECT id FROM public.thpt_students WHERE id = $1 OR student_code = $2"
                    : "SELECT id FROM public.thpt_students WHERE student_code = $1",
                  miniStudentId
                    ? [miniStudentId, miniStudentCode]
                    : [miniStudentCode],
                )
              ).rows.map((r) => r.id);
              if (targetStudentIds.length) {
                await cl.query(
                  "DELETE FROM public.thpt_academic_snapshots WHERE student_id = ANY($1::uuid[])",
                  [targetStudentIds],
                );
                await cl.query(
                  "DELETE FROM public.thpt_students WHERE id = ANY($1::uuid[])",
                  [targetStudentIds],
                );
              }
              await cl.query("DELETE FROM public.users WHERE id = $1", [
                miniUser,
              ]);
              await cl.query("COMMIT");
            } catch (cleanupErr) {
              await cl.query("ROLLBACK").catch(() => {
                rollbackFailed = true;
              });
              throw cleanupErr;
            } finally {
              cl.release(rollbackFailed);
            }
          }
        };

        if (throwAfterSeed) {
          let caught: unknown;
          try {
            await executeCase();
          } catch (err) {
            caught = err;
          }
          if (!(
            caught instanceof assert.AssertionError &&
            caught.message === "simulated post-seed assertion failure"
          )) {
            if (caught !== undefined) throw caught;
            assert.fail("expected simulated post-seed assertion failure");
          }
        } else {
          await executeCase();
        }

        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM public.thpt_students WHERE student_code = $1",
              [miniStudentCode],
            )
          ).rowCount,
          0,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM public.thpt_academic_snapshots WHERE checksum = $1",
              [miniSnapshotChecksum],
            )
          ).rowCount,
          0,
        );
        if (miniStudentId) {
          assert.equal(
            (
              await pool.query(
                "SELECT 1 FROM public.thpt_academic_snapshots WHERE student_id = $1",
                [miniStudentId],
              )
            ).rowCount,
            0,
          );
        }
        assert.equal(
          (
            await admin.query("SELECT 1 FROM public.users WHERE id = $1", [
              miniUser,
            ])
          ).rowCount,
          0,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM public.thpt_students WHERE id = $1",
              [sentinelStudentId],
            )
          ).rowCount,
          1,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int AS count FROM public.thpt_students WHERE student_code LIKE $1",
              [`HS-T-${runTag}-%`],
            )
          ).rows[0].count,
          15,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int AS count FROM public.thpt_rule_versions WHERE rule_set_code = 'THPT-PROMOTION'",
            )
          ).rows[0].count,
          2,
        );
      };

      await runMiniCleanupCase(1, false);
      await runMiniCleanupCase(2, true);
    },
  );

  assert.equal(
    (
      await pool.query("SELECT 1 FROM public.thpt_students WHERE id = $1", [
        sentinelStudentId,
      ])
    ).rowCount,
    1,
  );
});
