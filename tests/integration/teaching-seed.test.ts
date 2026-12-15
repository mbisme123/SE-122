import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { validateLabUrls } from "../../scripts/provision-lab.ts";
import { seedTeaching } from "../../scripts/seed-teaching.ts";

test("fresh migrations and teaching seed are complete, atomic and repeatable", async () => {
  const { admin } = validateLabUrls(
    process.env.TEST_MIGRATION_DATABASE_URL ?? "",
    process.env.TEST_DATABASE_URL ?? "",
    "doan2_identity_test",
  );
  const server = new Pool({ connectionString: admin.href });
  const name = "doan2_seed_" + randomUUID().replaceAll("-", "");
  const url = new URL(admin);
  url.pathname = "/" + name;
  const pool = new Pool({ connectionString: url.href });
  let created = false;
  try {
    await server.query(`CREATE DATABASE ${name} TEMPLATE template0`);
    created = true;
    await migrate(pool);
    await migrate(pool);
    const files = (await readdir("migrations")).filter((f) =>
      /^\d.*\.ts$/.test(f),
    );
    const versions = await Promise.all(
      files.map(
        async (file) =>
          (await import("../../migrations/" + file)).version as string,
      ),
    );
    const applied = await pool.query(
      "SELECT version FROM public.schema_migrations",
    );
    assert.deepEqual(
      applied.rows.map((r) => r.version).sort(),
      versions.sort(),
    );

    await pool.query(`INSERT INTO public.users (issuer,subject,role,active,display_name,created_at)
      VALUES ('https://seed.invalid/doan2','t26-2026-2027','student',true,'Conflict',now())`);
    await assert.rejects(seedTeaching(pool), /Unexpected seed identity/);
    assert.equal(
      (await pool.query("SELECT id FROM public.thpt_students")).rowCount,
      0,
    );
    await pool.query(
      "DELETE FROM public.users WHERE issuer='https://seed.invalid/doan2'",
    );

    const results = await Promise.all([seedTeaching(pool), seedTeaching(pool)]);
    assert.deepEqual(
      results.sort((a, b) => b.teachersAdded - a.teachersAdded),
      [
        { teachersAdded: 12, assignmentsAdded: 36 },
        { teachersAdded: 0, assignmentsAdded: 0 },
      ],
    );
    const rows =
      await pool.query(`SELECT t.student_code, t.teacher_subject, s.label,
      array_agg(c.class_code ORDER BY c.class_code) classes
      FROM public.teaching_assignments a JOIN public.thpt_students t ON a.teacher_id=t.id
      JOIN public.thpt_classes c ON c.id=a.class_id
      JOIN public.thpt_subjects s ON s.code=a.subject_code
      WHERE NOT a.is_legacy AND a.school_year='2026-2027'
      GROUP BY t.student_code,t.teacher_subject,s.label ORDER BY t.student_code`);
    assert.equal(rows.rowCount, 12);
    for (const [i, row] of rows.rows.entries()) {
      assert.equal(row.student_code, "GV" + String(i + 1).padStart(3, "0"));
      assert.equal(row.teacher_subject, row.label);
      assert.deepEqual(
        row.classes,
        i % 2 ? ["10A2", "11A2", "12A2"] : ["10A1", "11A1", "12A1"],
      );
    }
    const {
      rows: [counts],
    } = await pool.query(`SELECT
       (SELECT count(*)::int FROM teaching_assignment_logs) logs,
       (SELECT count(*)::int FROM users WHERE active) active,
       (SELECT count(*)::int FROM timetable_versions) schedules,
       (SELECT count(*)::int FROM thpt_subject_grades) grades`);
    assert.deepEqual(counts, { logs: 36, active: 0, schedules: 0, grades: 0 });
    await pool.query(
      "UPDATE thpt_classes SET max_capacity=1 WHERE class_code='12A2' AND roster_managed",
    );
    await assert.rejects(seedTeaching(pool, true), /Class full: 12A2/);
    assert.equal(
      (await pool.query("SELECT id FROM thpt_students")).rowCount,
      12,
    );
    assert.equal(
      (await pool.query("SELECT class_id FROM class_homeroom_assignments"))
        .rowCount,
      0,
    );
    await pool.query(
      "UPDATE thpt_classes SET max_capacity=20 WHERE class_code='12A2' AND roster_managed",
    );
    assert.deepEqual(await seedTeaching(pool, true), {
      teachersAdded: 0,
      assignmentsAdded: 0,
      homeroomsAdded: 6,
      studentsAdded: 12,
    });
    assert.deepEqual(await seedTeaching(pool, true), {
      teachersAdded: 0,
      assignmentsAdded: 0,
      homeroomsAdded: 0,
      studentsAdded: 0,
    });
    assert.equal(
      (await pool.query("SELECT id FROM student_management_audit_logs"))
        .rowCount,
      18,
    );
    const roster = await pool.query(`SELECT c.class_code FROM thpt_classes c
      JOIN class_homeroom_assignments h ON h.class_id=c.id
      JOIN teaching_assignments a ON a.class_id=c.id AND a.teacher_id=h.teacher_id
      JOIN thpt_students s ON s.class_name=c.class_code AND s.school_year=c.school_year
      WHERE s.teacher_qualification IS NULL AND s.user_id IS NULL
      GROUP BY c.class_code HAVING count(*)=2`);
    assert.equal(roster.rowCount, 6);
    await pool.query(`UPDATE teaching_assignments SET teacher_id=(SELECT id FROM thpt_students WHERE student_code='GV002')
      WHERE subject_code='MATH' AND class_id=(SELECT id FROM thpt_classes WHERE class_code='10A1' AND school_year='2026-2027')`);
    await assert.rejects(seedTeaching(pool), /Conflicting assignment/);
    await pool.query(
      "UPDATE thpt_students SET full_name='Đã sửa' WHERE student_code='GV001'",
    );
    await assert.rejects(seedTeaching(pool), /Conflicting teacher profile/);
    assert.equal(
      (
        await pool.query(
          "SELECT id FROM thpt_students WHERE full_name='Đã sửa'",
        )
      ).rowCount,
      1,
    );
  } finally {
    await pool.end();
    if (created) await server.query(`DROP DATABASE ${name}`);
    await server.end();
  }
});
