import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";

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

  const selected = await pool.query(
    "SELECT student_code FROM public.thpt_students WHERE id = $1",
    [s1],
  );
  assert.equal(selected.rowCount, 1);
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
