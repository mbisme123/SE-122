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

type ExpectedAcademicFunction = {
  name: string;
  argTypes: string;
  returnType: string;
  language: string;
  volatility: string;
  body: string;
};

type ExpectedAcademicConstraint = {
  tableName: "thpt_students" | "thpt_academic_snapshots" | "thpt_rule_versions";
  type: "p" | "u" | "f" | "c";
  definition: string;
  referencedTable?: string;
  delAction?: string;
};

type ExpectedAcademicIndex = {
  tableName: "thpt_academic_snapshots" | "thpt_rule_versions";
  indexName: string;
  keyColumns: readonly string[];
  indexDef: string;
};

const EXPECTED_ACADEMIC_FUNCTIONS: readonly ExpectedAcademicFunction[] = [
  {
    name: "thpt_school_year_valid",
    argTypes: "text",
    returnType: "boolean",
    language: "sql",
    volatility: "i",
    body: "SELECT y IS NOT NULL AND y ~ '^\\d{4}-\\d{4}$' AND substring(y, 6, 4)::integer = substring(y, 1, 4)::integer + 1",
  },
  {
    name: "thpt_grades_valid",
    argTypes: "smallint[]",
    returnType: "boolean",
    language: "sql",
    volatility: "i",
    body: "SELECT g IS NOT NULL AND array_ndims(g) = 1 AND cardinality(g) BETWEEN 1 AND 2 AND array_position(g, NULL) IS NULL AND (g <@ ARRAY[10, 11]::smallint[]) AND (cardinality(g) = 1 OR g[1] <> g[2])",
  },
  {
    name: "thpt_corpus_sources_valid",
    argTypes: "text[]",
    returnType: "boolean",
    language: "sql",
    volatility: "i",
    body: "SELECT s IS NOT NULL AND array_ndims(s) = 1 AND cardinality(s) >= 1 AND array_position(s, NULL) IS NULL AND NOT EXISTS (SELECT 1 FROM unnest(s) AS elem WHERE length(btrim(elem)) = 0) AND (SELECT count(DISTINCT elem) FROM unnest(s) AS elem) = cardinality(s)",
  },
];

const EXPECTED_ACADEMIC_CONSTRAINTS: readonly ExpectedAcademicConstraint[] = [
  // thpt_students
  {
    tableName: "thpt_students",
    type: "p",
    definition: "PRIMARY KEY (id)",
  },
  {
    tableName: "thpt_students",
    type: "u",
    definition: "UNIQUE (student_code)",
  },
  {
    tableName: "thpt_students",
    type: "c",
    definition:
      "CHECK ((length(student_code) >= 1 AND length(student_code) <= 32) AND student_code = btrim(student_code))",
  },
  {
    tableName: "thpt_students",
    type: "c",
    definition:
      "CHECK (length(btrim(full_name)) >= 1 AND length(btrim(full_name)) <= 200)",
  },
  {
    tableName: "thpt_students",
    type: "c",
    definition: "CHECK (grade_level = ANY (ARRAY[10, 11, 12]))",
  },
  {
    tableName: "thpt_students",
    type: "c",
    definition:
      "CHECK (length(btrim(class_name)) >= 1 AND length(btrim(class_name)) <= 32)",
  },
  {
    tableName: "thpt_students",
    type: "c",
    definition: "CHECK (thpt_school_year_valid(school_year))",
  },
  {
    tableName: "thpt_students",
    type: "c",
    definition: "CHECK (status = ANY (ARRAY['active', 'archived']))",
  },
  {
    tableName: "thpt_students",
    type: "u",
    definition: "UNIQUE (user_id)",
  },
  {
    tableName: "thpt_students",
    type: "f",
    referencedTable: "users",
    delAction: "r",
    definition: "FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT",
  },
  {
    tableName: "thpt_students",
    type: "c",
    definition: "CHECK (revision >= 0)",
  },
  // thpt_academic_snapshots
  {
    tableName: "thpt_academic_snapshots",
    type: "p",
    definition: "PRIMARY KEY (id)",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "f",
    referencedTable: "thpt_students",
    delAction: "r",
    definition:
      "FOREIGN KEY (student_id) REFERENCES thpt_students(id) ON DELETE RESTRICT",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition: "CHECK (thpt_school_year_valid(school_year))",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition: "CHECK (grade_level = ANY (ARRAY[10, 11, 12]))",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition: "CHECK (version >= 1)",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition:
      "CHECK (phase = ANY (ARRAY['end_of_year', 'after_reassessment_and_summer']))",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition:
      "CHECK (learning_rating IS NULL OR learning_rating = ANY (ARRAY['tot', 'kha', 'dat', 'chua_dat']))",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition:
      "CHECK (conduct_rating IS NULL OR conduct_rating = ANY (ARRAY['tot', 'kha', 'dat', 'chua_dat']))",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition:
      "CHECK (absences IS NULL OR (absences >= 0 AND absences <= 365))",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "c",
    definition: "CHECK (checksum ~ '^[0-9a-f]{64}$')",
  },
  {
    tableName: "thpt_academic_snapshots",
    type: "u",
    definition: "UNIQUE (student_id, school_year, version)",
  },
  // thpt_rule_versions
  {
    tableName: "thpt_rule_versions",
    type: "p",
    definition: "PRIMARY KEY (id)",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition:
      "CHECK (length(btrim(rule_set_code)) >= 1 AND length(btrim(rule_set_code)) <= 64)",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (version >= 1)",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (thpt_grades_valid(applicable_grades))",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (max_absences > 0)",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (min_learning_rating = 'dat')",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (min_conduct_rating = 'dat')",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (thpt_corpus_sources_valid(corpus_source_ids))",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition:
      "CHECK (length(btrim(verified_by)) >= 1 AND length(btrim(verified_by)) <= 120)",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (checksum ~ '^[0-9a-f]{64}$')",
  },
  {
    tableName: "thpt_rule_versions",
    type: "u",
    definition: "UNIQUE (rule_set_code, version)",
  },
  {
    tableName: "thpt_rule_versions",
    type: "c",
    definition: "CHECK (effective_to IS NULL OR effective_to > effective_from)",
  },
];

const EXPECTED_ACADEMIC_INDEXES: readonly ExpectedAcademicIndex[] = [
  {
    tableName: "thpt_academic_snapshots",
    indexName: "thpt_academic_snapshots_lookup_idx",
    keyColumns: [
      "student_id ASC",
      "school_year ASC",
      "as_of DESC",
      "version DESC",
    ],
    indexDef:
      "CREATE INDEX thpt_academic_snapshots_lookup_idx ON thpt_academic_snapshots USING btree (student_id, school_year, as_of DESC, version DESC)",
  },
  {
    tableName: "thpt_rule_versions",
    indexName: "thpt_rule_versions_effective_idx",
    keyColumns: ["effective_from ASC", "effective_to ASC"],
    indexDef:
      "CREATE INDEX thpt_rule_versions_effective_idx ON thpt_rule_versions USING btree (effective_from, effective_to)",
  },
];

function splitQuotedSegments(
  sql: string,
): Array<{ quoted: boolean; text: string }> {
  const segments: Array<{ quoted: boolean; text: string }> = [];
  let i = 0;
  let plainStart = 0;
  while (i < sql.length) {
    if (sql[i] === "'") {
      if (i > plainStart) {
        segments.push({ quoted: false, text: sql.slice(plainStart, i) });
      }
      let end = i + 1;
      while (end < sql.length) {
        if (sql[end] === "'") {
          if (sql[end + 1] === "'") {
            end += 2;
            continue;
          }
          end += 1;
          break;
        }
        end += 1;
      }
      segments.push({ quoted: true, text: sql.slice(i, end) });
      i = end;
      plainStart = end;
    } else {
      i += 1;
    }
  }
  if (plainStart < sql.length) {
    segments.push({ quoted: false, text: sql.slice(plainStart) });
  }
  return segments;
}

function normalizeSqlWhitespace(sql: string): string {
  const joined = splitQuotedSegments(sql)
    .map((seg) =>
      seg.quoted
        ? seg.text
        : seg.text
            .replace(/\s+/g, " ")
            .replace(/\s*,\s*/g, ", ")
            .replace(/\(\s+/g, "(")
            .replace(/\s+\)/g, ")")
            .replace(/\[\s+/g, "[")
            .replace(/\s+\]/g, "]")
            .replace(/\bARRAY\s+\[/g, "ARRAY[")
            .replace(/\bANY\s*\(/g, "ANY ("),
    )
    .join("");
  return joined.trim();
}

function normalizeSqlBody(sql: string): string {
  return normalizeSqlWhitespace(sql).replace(/;\s*$/, "").trim();
}

function unwrapRedundantCheckParens(expr: string): string {
  let current = expr.trim();
  for (;;) {
    const pairs: Array<{ open: number; close: number }> = [];
    const stack: number[] = [];
    let i = 0;
    while (i < current.length) {
      if (current[i] === "'") {
        i += 1;
        while (i < current.length) {
          if (current[i] === "'") {
            if (current[i + 1] === "'") {
              i += 2;
              continue;
            }
            i += 1;
            break;
          }
          i += 1;
        }
        continue;
      }
      if (current[i] === "(") {
        stack.push(i);
      } else if (current[i] === ")") {
        const open = stack.pop();
        if (open !== undefined) {
          pairs.push({ open, close: i });
        }
      }
      i += 1;
    }

    const toDelete = new Set<number>();
    for (const { open, close } of pairs) {
      if (open === 0 && close === current.length - 1) {
        toDelete.add(open);
        toDelete.add(close);
        continue;
      }
      const before = current.slice(0, open);
      if (
        /[a-zA-Z0-9_]$/.test(before) ||
        /\b(?:ANY|ALL|SOME|EXISTS|IN|NOT)\s*$/i.test(before)
      ) {
        continue;
      }

      // Check for top-level AND/OR inside this paren pair (outside quotes and deeper parens).
      let depth = 0;
      let hasTopLevelBoolOp = false;
      let j = open + 1;
      let chunkStart = j;
      const checkChunk = (chunk: string) => {
        if (/\b(?:AND|OR)\b/i.test(chunk)) {
          hasTopLevelBoolOp = true;
        }
      };
      while (j < close && !hasTopLevelBoolOp) {
        const ch = current[j];
        if (ch === "'") {
          if (depth === 0 && j > chunkStart) {
            checkChunk(current.slice(chunkStart, j));
          }
          j += 1;
          while (j < close) {
            if (current[j] === "'") {
              if (current[j + 1] === "'") {
                j += 2;
                continue;
              }
              j += 1;
              break;
            }
            j += 1;
          }
          chunkStart = j;
          continue;
        }
        if (ch === "(") {
          if (depth === 0 && j > chunkStart) {
            checkChunk(current.slice(chunkStart, j));
          }
          depth += 1;
        } else if (ch === ")") {
          depth -= 1;
          if (depth === 0) {
            chunkStart = j + 1;
          }
        }
        j += 1;
      }
      if (!hasTopLevelBoolOp && depth === 0 && close > chunkStart) {
        checkChunk(current.slice(chunkStart, close));
      }
      if (!hasTopLevelBoolOp) {
        toDelete.add(open);
        toDelete.add(close);
      }
    }

    if (toDelete.size === 0) break;
    let rebuilt = "";
    for (let k = 0; k < current.length; k += 1) {
      if (!toDelete.has(k)) rebuilt += current[k];
    }
    const next = normalizeSqlWhitespace(rebuilt);
    if (next === current) break;
    current = next;
  }
  return current;
}

function normalizeConstraintDef(def: string): string {
  const segments = splitQuotedSegments(def);
  const transformed = segments
    .map((seg, idx) => {
      if (seg.quoted) return seg.text;
      let s = seg.text;
      if (idx > 0 && segments[idx - 1].quoted) {
        s = s.replace(
          /^\s*::(?:text|character varying|varchar|integer|int4|smallint|int2)(?:\[\])?\b/i,
          "",
        );
      }
      s = s
        .replace(
          /(\b\d+|\])\s*::(?:integer|int4|smallint|int2|text)(?:\[\])?\b/gi,
          "$1",
        )
        .replace(
          /\bpublic\.(?=(?:thpt_school_year_valid|thpt_grades_valid|thpt_corpus_sources_valid|users|thpt_students|thpt_academic_snapshots|thpt_rule_versions)\b)/g,
          "",
        );
      return s;
    })
    .join("");

  const normalized = normalizeSqlWhitespace(transformed);
  if (/^CHECK\s*\(/i.test(normalized) && normalized.endsWith(")")) {
    const openIdx = normalized.indexOf("(");
    const inner = normalized.slice(openIdx + 1, -1);
    return `CHECK (${unwrapRedundantCheckParens(inner)})`;
  }
  return normalized;
}

function normalizeIndexDef(def: string): string {
  const cleaned = splitQuotedSegments(def)
    .map((seg) =>
      seg.quoted
        ? seg.text
        : seg.text.replace(
            /\bON\s+public\.(?=(?:thpt_students|thpt_academic_snapshots|thpt_rule_versions)\b)/gi,
            "ON ",
          ),
    )
    .join("");
  return normalizeSqlWhitespace(cleaned);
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

  const fnRes = await client.query<{
    name: string;
    arg_types: string;
    return_type: string;
    language: string;
    volatility: string;
    body: string;
  }>(
    `SELECT
       p.proname AS name,
       oidvectortypes(p.proargtypes) AS arg_types,
       pg_get_function_result(p.oid) AS return_type,
       l.lanname AS language,
       p.provolatile AS volatility,
       p.prosrc AS body
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     JOIN pg_language l ON l.oid = p.prolang
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'thpt_school_year_valid',
         'thpt_grades_valid',
         'thpt_corpus_sources_valid'
       )`,
  );
  for (const expected of EXPECTED_ACADEMIC_FUNCTIONS) {
    const matched = fnRes.rows.filter(
      (row) =>
        row.name === expected.name &&
        row.arg_types === expected.argTypes &&
        row.return_type === expected.returnType &&
        row.language === expected.language &&
        row.volatility === expected.volatility &&
        normalizeSqlBody(row.body) === expected.body,
    );
    if (matched.length !== 1) {
      throw new Error(
        `Preflight academic helper function mismatch: ${expected.name}`,
      );
    }
  }

  const conRes = await client.query<{
    table_name: string;
    constraint_name: string;
    constraint_type: string;
    is_validated: boolean;
    referenced_schema: string | null;
    referenced_table: string | null;
    del_action: string | null;
    definition: string;
    index_valid: boolean;
  }>(
    `SELECT
       tbl.relname AS table_name,
       c.conname AS constraint_name,
       c.contype AS constraint_type,
       c.convalidated AS is_validated,
       ref_ns.nspname AS referenced_schema,
       ref_tbl.relname AS referenced_table,
       c.confdeltype AS del_action,
       pg_get_constraintdef(c.oid) AS definition,
       CASE
         WHEN c.contype IN ('p', 'u') THEN COALESCE(idx.indisvalid AND idx.indisready AND idx.indislive, false)
         ELSE true
       END AS index_valid
     FROM pg_constraint c
     JOIN pg_namespace con_ns ON con_ns.oid = c.connamespace
     JOIN pg_class tbl ON tbl.oid = c.conrelid
     JOIN pg_namespace tbl_ns ON tbl_ns.oid = tbl.relnamespace
     LEFT JOIN pg_class ref_tbl ON ref_tbl.oid = c.confrelid
     LEFT JOIN pg_namespace ref_ns ON ref_ns.oid = ref_tbl.relnamespace
     LEFT JOIN pg_index idx ON idx.indexrelid = c.conindid AND c.conindid <> 0
     WHERE con_ns.nspname = 'public'
       AND tbl_ns.nspname = 'public'
       AND tbl.relname IN (
         'thpt_students',
         'thpt_academic_snapshots',
         'thpt_rule_versions'
       )
       AND c.contype IN ('p', 'u', 'f', 'c')`,
  );
  for (const expected of EXPECTED_ACADEMIC_CONSTRAINTS) {
    const matched = conRes.rows.some(
      (row) =>
        row.table_name === expected.tableName &&
        row.constraint_type === expected.type &&
        row.is_validated === true &&
        row.index_valid === true &&
        (expected.type !== "f" ||
          (row.referenced_schema === "public" &&
            row.referenced_table === expected.referencedTable &&
            row.del_action === expected.delAction)) &&
        normalizeConstraintDef(row.definition) === expected.definition,
    );
    if (!matched) {
      throw new Error(
        `Preflight academic constraint mismatch: ${expected.tableName} ${expected.definition}`,
      );
    }
  }

  const idxRes = await client.query<{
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
  }>(
    `SELECT
       tbl.relname AS table_name,
       idx.relname AS index_name,
       am.amname AS access_method,
       i.indisunique AS is_unique,
       i.indisvalid AS is_valid,
       i.indisready AS is_ready,
       i.indislive AS is_live,
       i.indpred IS NOT NULL AS is_partial,
       i.indnatts AS total_atts,
       i.indnkeyatts AS key_atts,
       pg_get_indexdef(i.indexrelid) AS index_def,
       ARRAY(
         SELECT
           CASE
             WHEN att.attname IS NULL THEN pg_get_indexdef(i.indexrelid, gs.pos, true)
             ELSE att.attname
           END ||
           CASE (i.indoption[gs.pos - 1] & 3)
             WHEN 0 THEN ' ASC'
             WHEN 3 THEN ' DESC'
             WHEN 1 THEN ' DESC NULLS LAST'
             WHEN 2 THEN ' ASC NULLS FIRST'
           END
         FROM generate_series(1, i.indnkeyatts) AS gs(pos)
         LEFT JOIN pg_attribute att
           ON att.attrelid = i.indrelid
          AND att.attnum = i.indkey[gs.pos - 1]
         ORDER BY gs.pos
       ) AS key_columns
     FROM pg_index i
     JOIN pg_class idx ON idx.oid = i.indexrelid
     JOIN pg_namespace idx_ns ON idx_ns.oid = idx.relnamespace
     JOIN pg_class tbl ON tbl.oid = i.indrelid
     JOIN pg_namespace tbl_ns ON tbl_ns.oid = tbl.relnamespace
     JOIN pg_am am ON am.oid = idx.relam
     WHERE idx_ns.nspname = 'public'
       AND tbl_ns.nspname = 'public'
       AND tbl.relname IN (
         'thpt_students',
         'thpt_academic_snapshots',
         'thpt_rule_versions'
       )`,
  );
  for (const expected of EXPECTED_ACADEMIC_INDEXES) {
    const matched = idxRes.rows.some(
      (row) =>
        row.table_name === expected.tableName &&
        row.index_name === expected.indexName &&
        row.access_method === "btree" &&
        row.is_unique === false &&
        row.is_valid === true &&
        row.is_ready === true &&
        row.is_live === true &&
        row.is_partial === false &&
        Number(row.total_atts) === expected.keyColumns.length &&
        Number(row.key_atts) === expected.keyColumns.length &&
        Array.isArray(row.key_columns) &&
        row.key_columns.length === expected.keyColumns.length &&
        expected.keyColumns.every((col, idx) => row.key_columns[idx] === col) &&
        normalizeIndexDef(row.index_def) === expected.indexDef,
    );
    if (!matched) {
      throw new Error(
        `Preflight academic index mismatch: ${expected.indexName}`,
      );
    }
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

type RuleWindowCandidate = {
  key: string;
  grades: number[];
  fromMs: number;
  toMs: number;
  label: string;
};

function findOverlappingRuleLabel(
  rule: AcademicLabFixture["rules"][number],
  candidates: readonly RuleWindowCandidate[],
  skipKey: string | null,
): string | null {
  const ruleFromMs = Date.parse(rule.effectiveFrom);
  const ruleToMs =
    rule.effectiveTo === null ? Infinity : Date.parse(rule.effectiveTo);
  for (const candidate of candidates) {
    if (skipKey !== null && candidate.key === skipKey) continue;
    if (!rule.applicableGrades.some((g) => candidate.grades.includes(g))) {
      continue;
    }
    if (
      windowsOverlap(ruleFromMs, ruleToMs, candidate.fromMs, candidate.toMs)
    ) {
      return candidate.label;
    }
  }
  return null;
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
    const validatedRuleWindows: RuleWindowCandidate[] = existingRules.map(
      (r) => ({
        key: `${r.rule_set_code}:${r.version}`,
        grades: r.applicable_grades.map((g) => Number(g)),
        fromMs: r.effective_from.getTime(),
        toMs: r.effective_to ? r.effective_to.getTime() : Infinity,
        label: `existing ${r.rule_set_code}:v${r.version}`,
      }),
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
      }

      const overlappingLabel = findOverlappingRuleLabel(
        rule,
        validatedRuleWindows,
        existing ? key : null,
      );
      if (overlappingLabel !== null) {
        throw new FixtureConflictError(
          `Overlapping rule window with ${overlappingLabel}`,
        );
      }

      if (!existing) {
        rulesToInsert.push({ rule, checksum: expectedChecksum });
        validatedRuleWindows.push({
          key,
          grades: [...rule.applicableGrades],
          fromMs: Date.parse(rule.effectiveFrom),
          toMs:
            rule.effectiveTo === null ? Infinity : Date.parse(rule.effectiveTo),
          label: `${rule.ruleSetCode}:v${rule.version}`,
        });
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
