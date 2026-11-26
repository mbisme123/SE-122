import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  resolveCliSeedConfig,
  seedLab,
  verifyAcademicSchemaAndGrants,
} from "../../scripts/seed-lab.ts";

test("seedLab refuses unsafe targets and CLI defaults strictly to doan2_lab before connecting", async () => {
  const validAdmin =
    "postgresql://doan2_lab:adminpass1234567@127.0.0.1:5432/doan2_identity_test";
  const validRuntime =
    "postgresql://doan2_app:runtimepass123456@127.0.0.1:5432/doan2_identity_test";

  for (const [adminUrl, runtimeUrl] of [
    [
      "postgresql://doan2_lab:adminpass1234567@db.remote.invalid:5432/doan2_lab",
      "postgresql://doan2_app:runtimepass123456@db.remote.invalid:5432/doan2_lab",
    ],
    [
      "postgresql://doan2_lab:adminpass1234567@127.0.0.1:5432/production_db",
      "postgresql://doan2_app:runtimepass123456@127.0.0.1:5432/production_db",
    ],
    [
      "postgresql://doan2_lab:adminpass1234567@127.0.0.1:5432/doan2_lab",
      "postgresql://doan2_app:runtimepass123456@127.0.0.1:5433/doan2_lab",
    ],
    [
      "postgresql://doan2_lab:adminpass1234567@127.0.0.1:5432/doan2_lab?sslmode=disable",
      "postgresql://doan2_app:runtimepass123456@127.0.0.1:5432/doan2_lab",
    ],
    [
      validAdmin,
      "postgresql://other_role:runtimepass123456@127.0.0.1:5432/doan2_identity_test",
    ],
  ]) {
    await assert.rejects(
      seedLab("eval/fixtures/lab.json", {
        adminUrl,
        runtimeUrl,
        database: "doan2_identity_test",
      }),
      /Lab database|loopback|target|doan2_app/i,
    );
  }

  assert.throws(() =>
    resolveCliSeedConfig([], {
      MIGRATION_DATABASE_URL: validAdmin,
      DATABASE_URL: validRuntime,
    }),
  );
  const cli = resolveCliSeedConfig([], {
    MIGRATION_DATABASE_URL:
      "postgresql://doan2_lab:adminpass1234567@127.0.0.1:5432/doan2_lab",
    DATABASE_URL:
      "postgresql://doan2_app:runtimepass123456@127.0.0.1:5432/doan2_lab",
  });
  assert.equal(cli.database, "doan2_lab");

  const run = spawnSync(process.execPath, ["scripts/seed-lab.ts"], {
    encoding: "utf8",
    timeout: 5000,
    env: {
      ...process.env,
      MIGRATION_DATABASE_URL: validAdmin,
      DATABASE_URL: validRuntime,
    },
  });
  assert.equal(run.error, undefined);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Lab admin\/runtime targets must match/i);
  assert.doesNotMatch(run.stderr, /adminpass|runtimepass/);
});

test("verifyAcademicSchemaAndGrants fails closed on missing migration, schema drift or writable runtime grants", async () => {
  type QueryCall = { sql: string; params?: unknown[] };
  const expectedQueries = (overrides: {
    db?: string;
    hasMigration?: boolean;
    columnsOk?: boolean;
    constraintsOk?: boolean;
    indexesOk?: boolean;
    grantsOk?: boolean;
  }) => {
    const calls: QueryCall[] = [];
    const client = {
      async query(sql: string, params?: unknown[]) {
        calls.push({ sql, params });
        const sqlWithoutLiterals = sql.replace(/'[^']*'/g, "");
        if (
          /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE)\b/i.test(
            sqlWithoutLiterals,
          )
        )
          throw new Error(`Unexpected mutation during preflight: ${sql}`);
        if (sql.includes("current_database()"))
          return {
            rowCount: 1,
            rows: [{ db: overrides.db ?? "doan2_identity_test" }],
          };
        if (sql.includes("schema_migrations"))
          return {
            rowCount: overrides.hasMigration === false ? 0 : 1,
            rows: overrides.hasMigration === false ? [] : [{ ok: 1 }],
          };
        if (sql.includes("information_schema.columns"))
          return {
            rowCount: 1,
            rows: [{ ok: overrides.columnsOk !== false }],
          };
        if (sql.includes("pg_constraint"))
          return {
            rowCount: 1,
            rows: [{ ok: overrides.constraintsOk !== false }],
          };
        if (sql.includes("pg_indexes"))
          return {
            rowCount: 1,
            rows: [{ ok: overrides.indexesOk !== false }],
          };
        if (sql.includes("has_table_privilege"))
          return {
            rowCount: 1,
            rows: [{ ok: overrides.grantsOk !== false }],
          };
        throw new Error(`Unhandled preflight query: ${sql}`);
      },
    };
    return { client, calls };
  };

  for (const overrides of [
    { db: "wrong_db" },
    { hasMigration: false },
    { columnsOk: false },
    { constraintsOk: false },
    { indexesOk: false },
    { grantsOk: false },
  ]) {
    const { client, calls } = expectedQueries(overrides);
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /preflight|schema|database|migration|grant/i,
    );
    assert.ok(
      calls.every(
        (c) =>
          !/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|CREATE)\b/i.test(
            c.sql.replace(/'[^']*'/g, ""),
          ),
      ),
    );
  }

  const ok = expectedQueries({});
  await assert.doesNotReject(
    verifyAcademicSchemaAndGrants(ok.client as never, "doan2_identity_test"),
  );
});
