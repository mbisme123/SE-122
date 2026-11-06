import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";

test("knowledge draft schema and runtime boundary", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(
    adminUrl && runtimeUrl,
    "Set the dedicated loopback PostgreSQL test URLs; integration tests never skip",
  );
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
  const runtime = new Pool({ connectionString: runtimeUrl, connectionTimeoutMillis: 5000 });
  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
    await migrate(admin);

    await t.test("migration creates the T04 tables and remains repeatable", async () => {
      const { rows } = await admin.query(`SELECT
        to_regclass('public.documents')::text AS documents,
        to_regclass('public.document_versions')::text AS versions,
        to_regclass('public.chunks')::text AS chunks`);
      assert.deepEqual(rows[0], {
        documents: "documents",
        versions: "document_versions",
        chunks: "chunks",
      });
      assert.equal(
        (
          await admin.query(
            "SELECT count(*)::int AS count FROM public.schema_migrations WHERE version = '002-knowledge'",
          )
        ).rows[0].count,
        1,
      );
    });

    await t.test("runtime can use knowledge rows but not schema or identity authority", async () => {
      await assert.rejects(
        runtime.query("CREATE TABLE public.knowledge_forbidden (id integer)"),
        { code: "42501" },
      );
      await assert.rejects(runtime.query("UPDATE public.users SET role = 'staff'"), {
        code: "42501",
      });
      await assert.rejects(runtime.query("SELECT * FROM public.schema_migrations"), {
        code: "42501",
      });
      await runtime.query("SELECT 1 FROM public.documents LIMIT 0");
      await runtime.query("SELECT 1 FROM public.document_versions LIMIT 0");
      await runtime.query("SELECT 1 FROM public.chunks LIMIT 0");
    });
  } finally {
    await Promise.all([admin.end(), runtime.end()]);
  }
});
