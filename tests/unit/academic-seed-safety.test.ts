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

type FunctionRow = {
  name: string;
  arg_types: string;
  return_type: string;
  language: string;
  volatility: string;
  body: string;
};

type ConstraintRow = {
  table_name: string;
  constraint_name: string;
  constraint_type: "p" | "u" | "f" | "c";
  is_validated: boolean;
  referenced_schema: string | null;
  referenced_table: string | null;
  del_action: string | null;
  definition: string;
  index_valid: boolean;
};

type IndexRow = {
  table_name: string;
  index_name: string;
  access_method: string;
  is_unique: boolean;
  is_valid: boolean;
  is_ready: boolean;
  is_live: boolean;
  is_partial: boolean;
  total_atts: number;
  key_atts: number;
  index_def: string;
  key_columns: string[];
};

function makeValidFunctions(): FunctionRow[] {
  return [
    {
      name: "thpt_school_year_valid",
      arg_types: "text",
      return_type: "boolean",
      language: "sql",
      volatility: "i",
      body: `
  SELECT y IS NOT NULL
    AND y ~ '^\\d{4}-\\d{4}$'
    AND substring(y, 6, 4)::integer = substring(y, 1, 4)::integer + 1;
`,
    },
    {
      name: "thpt_grades_valid",
      arg_types: "smallint[]",
      return_type: "boolean",
      language: "sql",
      volatility: "i",
      body: `
  SELECT g IS NOT NULL
    AND array_ndims(g) = 1
    AND cardinality(g) BETWEEN 1 AND 2
    AND array_position(g, NULL) IS NULL
    AND (g <@ ARRAY[10, 11]::smallint[])
    AND (cardinality(g) = 1 OR g[1] <> g[2]);
`,
    },
    {
      name: "thpt_corpus_sources_valid",
      arg_types: "text[]",
      return_type: "boolean",
      language: "sql",
      volatility: "i",
      body: `
  SELECT s IS NOT NULL
    AND array_ndims(s) = 1
    AND cardinality(s) >= 1
    AND array_position(s, NULL) IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM unnest(s) AS elem
      WHERE length(btrim(elem)) = 0
    )
    AND (SELECT count(DISTINCT elem) FROM unnest(s) AS elem) = cardinality(s);
`,
    },
  ];
}

function makeValidConstraints(): ConstraintRow[] {
  return [
    // thpt_students
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_pkey",
      constraint_type: "p",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "PRIMARY KEY (id)",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_student_code_key",
      constraint_type: "u",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "UNIQUE (student_code)",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_student_code_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK ((((length(student_code) >= 1) AND (length(student_code) <= 32)) AND (student_code = btrim(student_code))))",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_full_name_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((length(btrim(full_name)) >= 1) AND (length(btrim(full_name)) <= 200)))",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_grade_level_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((grade_level = ANY (ARRAY[10, 11, 12])))",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_class_name_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((length(btrim(class_name)) >= 1) AND (length(btrim(class_name)) <= 32)))",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_school_year_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK (thpt_school_year_valid(school_year))",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_status_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK ((status = ANY (ARRAY['active'::text, 'archived'::text])))",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_user_id_key",
      constraint_type: "u",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "UNIQUE (user_id)",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_user_id_fkey",
      constraint_type: "f",
      is_validated: true,
      referenced_schema: "public",
      referenced_table: "users",
      del_action: "r",
      definition:
        "FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT",
      index_valid: true,
    },
    {
      table_name: "thpt_students",
      constraint_name: "thpt_students_revision_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((revision >= 0))",
      index_valid: true,
    },
    // thpt_academic_snapshots
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_pkey",
      constraint_type: "p",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "PRIMARY KEY (id)",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_student_id_fkey",
      constraint_type: "f",
      is_validated: true,
      referenced_schema: "public",
      referenced_table: "thpt_students",
      del_action: "r",
      definition:
        "FOREIGN KEY (student_id) REFERENCES thpt_students(id) ON DELETE RESTRICT",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_school_year_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK (public.thpt_school_year_valid(school_year))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_grade_level_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((grade_level = ANY (ARRAY[10, 11, 12])))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_version_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((version >= 1))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_phase_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK ((phase = ANY (ARRAY['end_of_year'::text, 'after_reassessment_and_summer'::text])))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_learning_rating_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((learning_rating IS NULL) OR (learning_rating = ANY (ARRAY['tot'::text, 'kha'::text, 'dat'::text, 'chua_dat'::text]))))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_conduct_rating_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((conduct_rating IS NULL) OR (conduct_rating = ANY (ARRAY['tot'::text, 'kha'::text, 'dat'::text, 'chua_dat'::text]))))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_absences_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((absences IS NULL) OR ((absences >= 0) AND (absences <= 365))))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name: "thpt_academic_snapshots_checksum_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((checksum ~ '^[0-9a-f]{64}$'::text))",
      index_valid: true,
    },
    {
      table_name: "thpt_academic_snapshots",
      constraint_name:
        "thpt_academic_snapshots_student_id_school_year_version_key",
      constraint_type: "u",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "UNIQUE (student_id, school_year, version)",
      index_valid: true,
    },
    // thpt_rule_versions
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_pkey",
      constraint_type: "p",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "PRIMARY KEY (id)",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_rule_set_code_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((length(btrim(rule_set_code)) >= 1) AND (length(btrim(rule_set_code)) <= 64)))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_version_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((version >= 1))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_applicable_grades_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK (thpt_grades_valid(applicable_grades))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_max_absences_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((max_absences > 0))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_min_learning_rating_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((min_learning_rating = 'dat'::text))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_min_conduct_rating_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((min_conduct_rating = 'dat'::text))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_corpus_source_ids_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK (public.thpt_corpus_sources_valid(corpus_source_ids))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_verified_by_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((length(btrim(verified_by)) >= 1) AND (length(btrim(verified_by)) <= 120)))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_checksum_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "CHECK ((checksum ~ '^[0-9a-f]{64}$'::text))",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_rule_set_code_version_key",
      constraint_type: "u",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition: "UNIQUE (rule_set_code, version)",
      index_valid: true,
    },
    {
      table_name: "thpt_rule_versions",
      constraint_name: "thpt_rule_versions_check",
      constraint_type: "c",
      is_validated: true,
      referenced_schema: null,
      referenced_table: null,
      del_action: null,
      definition:
        "CHECK (((effective_to IS NULL) OR (effective_to > effective_from)))",
      index_valid: true,
    },
  ];
}

function makeValidIndexes(): IndexRow[] {
  return [
    {
      table_name: "thpt_academic_snapshots",
      index_name: "thpt_academic_snapshots_lookup_idx",
      access_method: "btree",
      is_unique: false,
      is_valid: true,
      is_ready: true,
      is_live: true,
      is_partial: false,
      total_atts: 4,
      key_atts: 4,
      index_def:
        "CREATE INDEX thpt_academic_snapshots_lookup_idx ON public.thpt_academic_snapshots USING btree (student_id, school_year, as_of DESC, version DESC)",
      key_columns: [
        "student_id ASC",
        "school_year ASC",
        "as_of DESC",
        "version DESC",
      ],
    },
    {
      table_name: "thpt_rule_versions",
      index_name: "thpt_rule_versions_effective_idx",
      access_method: "btree",
      is_unique: false,
      is_valid: true,
      is_ready: true,
      is_live: true,
      is_partial: false,
      total_atts: 2,
      key_atts: 2,
      index_def:
        "CREATE INDEX thpt_rule_versions_effective_idx ON thpt_rule_versions USING btree (effective_from, effective_to)",
      key_columns: ["effective_from ASC", "effective_to ASC"],
    },
  ];
}

function buildPreflightMockClient(overrides: {
  db?: string;
  hasMigration?: boolean;
  columnsOk?: boolean;
  functions?: FunctionRow[];
  constraints?: ConstraintRow[];
  indexes?: IndexRow[];
  grantsOk?: boolean;
}) {
  type QueryCall = { sql: string; params?: unknown[] };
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
      if (sql.includes("pg_proc")) {
        const rows = overrides.functions ?? makeValidFunctions();
        return { rowCount: rows.length, rows };
      }
      if (sql.includes("pg_constraint")) {
        const rows = overrides.constraints ?? makeValidConstraints();
        return { rowCount: rows.length, rows };
      }
      if (sql.includes("pg_index")) {
        const rows = overrides.indexes ?? makeValidIndexes();
        return { rowCount: rows.length, rows };
      }
      if (sql.includes("has_table_privilege"))
        return {
          rowCount: 1,
          rows: [{ ok: overrides.grantsOk !== false }],
        };
      throw new Error(`Unhandled preflight query: ${sql}`);
    },
  };
  return { client, calls };
}

test("verifyAcademicSchemaAndGrants fails closed on missing migration, schema drift or writable runtime grants", async () => {
  for (const overrides of [
    { db: "wrong_db" },
    { hasMigration: false },
    { columnsOk: false },
    { functions: [] },
    { constraints: [] },
    { indexes: [] },
    { grantsOk: false },
  ]) {
    const { client, calls } = buildPreflightMockClient(overrides);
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

  const ok = buildPreflightMockClient({});
  await assert.doesNotReject(
    verifyAcademicSchemaAndGrants(ok.client as never, "doan2_identity_test"),
  );
});

test("verifyAcademicSchemaAndGrants rejects missing CHECK, wrong same-name constraint/index, invalid/unvalidated objects, and tampered helper functions", async () => {
  // 1. Missing CHECK constraint
  {
    const constraints = makeValidConstraints().filter(
      (c) => c.constraint_name !== "thpt_students_grade_level_check",
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic constraint mismatch: thpt_students/i,
    );
  }

  // 2. Wrong same-name CHECK constraint (weakened definition)
  {
    const constraints = makeValidConstraints().map((c) =>
      c.constraint_name === "thpt_rule_versions_check"
        ? { ...c, definition: "CHECK ((effective_to IS NULL))" }
        : c,
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic constraint mismatch: thpt_rule_versions/i,
    );
  }

  // 3. Wrong same-name constraint on wrong table
  {
    const constraints = makeValidConstraints().map((c) =>
      c.constraint_name === "thpt_students_grade_level_check"
        ? { ...c, table_name: "thpt_academic_snapshots" }
        : c,
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic constraint mismatch: thpt_students/i,
    );
  }

  // 4. Wrong same-name FK with ON DELETE CASCADE instead of RESTRICT
  {
    const constraints = makeValidConstraints().map((c) =>
      c.constraint_name === "thpt_students_user_id_fkey"
        ? {
            ...c,
            del_action: "c",
            definition:
              "FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE",
          }
        : c,
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic constraint mismatch: thpt_students FOREIGN KEY/i,
    );
  }

  // 5. Unvalidated CHECK constraint (convalidated = false)
  {
    const constraints = makeValidConstraints().map((c) =>
      c.constraint_name === "thpt_academic_snapshots_checksum_check"
        ? { ...c, is_validated: false }
        : c,
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic constraint mismatch: thpt_academic_snapshots/i,
    );
  }

  // 6. Invalid backing index for PK/UNIQUE constraint
  {
    const constraints = makeValidConstraints().map((c) =>
      c.constraint_name === "thpt_students_student_code_key"
        ? { ...c, index_valid: false }
        : c,
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic constraint mismatch: thpt_students UNIQUE/i,
    );
  }

  // 7. Wrong same-name index on wrong table
  {
    const indexes = makeValidIndexes().map((idx) =>
      idx.index_name === "thpt_academic_snapshots_lookup_idx"
        ? { ...idx, table_name: "thpt_rule_versions" }
        : idx,
    );
    const { client } = buildPreflightMockClient({ indexes });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic index mismatch: thpt_academic_snapshots_lookup_idx/i,
    );
  }

  // 8. Wrong same-name index with wrong sort direction / column order
  {
    const indexes = makeValidIndexes().map((idx) =>
      idx.index_name === "thpt_academic_snapshots_lookup_idx"
        ? {
            ...idx,
            index_def:
              "CREATE INDEX thpt_academic_snapshots_lookup_idx ON public.thpt_academic_snapshots USING btree (student_id, school_year, as_of, version DESC)",
            key_columns: [
              "student_id ASC",
              "school_year ASC",
              "as_of ASC",
              "version DESC",
            ],
          }
        : idx,
    );
    const { client } = buildPreflightMockClient({ indexes });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic index mismatch: thpt_academic_snapshots_lookup_idx/i,
    );
  }

  // 9. Invalid / unready / partial index
  for (const patch of [
    { is_valid: false },
    { is_ready: false },
    { is_partial: true },
  ]) {
    const indexes = makeValidIndexes().map((idx) =>
      idx.index_name === "thpt_rule_versions_effective_idx"
        ? { ...idx, ...patch }
        : idx,
    );
    const { client } = buildPreflightMockClient({ indexes });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic index mismatch: thpt_rule_versions_effective_idx/i,
    );
  }

  // 10. Tampered or non-immutable helper function
  for (const patch of [
    {
      body: "SELECT g IS NOT NULL AND (g <@ ARRAY[10, 11, 12]::smallint[]);",
    },
    { volatility: "v" },
  ]) {
    const functions = makeValidFunctions().map((fn) =>
      fn.name === "thpt_grades_valid" ? { ...fn, ...patch } : fn,
    );
    const { client } = buildPreflightMockClient({ functions });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic helper function mismatch: thpt_grades_valid/i,
    );
  }
});

test("verifyAcademicSchemaAndGrants accepts exact PostgreSQL 17 student_code CHECK and rejects changed length bound", async () => {
  const exactPg17Def =
    "CHECK ((((length(student_code) >= 1) AND (length(student_code) <= 32)) AND (student_code = btrim(student_code))))";
  const changedLengthDef =
    "CHECK ((((length(student_code) >= 1) AND (length(student_code) <= 33)) AND (student_code = btrim(student_code))))";

  {
    const constraints = makeValidConstraints().map((c) =>
      c.constraint_name === "thpt_students_student_code_check"
        ? { ...c, definition: exactPg17Def }
        : c,
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.doesNotReject(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
    );
  }

  {
    const constraints = makeValidConstraints().map((c) =>
      c.constraint_name === "thpt_students_student_code_check"
        ? { ...c, definition: changedLengthDef }
        : c,
    );
    const { client } = buildPreflightMockClient({ constraints });
    await assert.rejects(
      verifyAcademicSchemaAndGrants(client as never, "doan2_identity_test"),
      /Preflight academic constraint mismatch: thpt_students/i,
    );
  }
});
