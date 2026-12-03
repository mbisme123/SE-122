import assert from "node:assert/strict";
import test from "node:test";
import {
  checkArchitecture,
  inspectModuleSource,
} from "../../scripts/check-architecture.ts";

test("module boundaries reject concrete dependencies, SQL and cross-module deep imports", () => {
  const file = "src/modules/tickets/application/service.ts";
  assert.equal(
    inspectModuleSource(
      file,
      'import type { TicketStore } from "../ports/store.ts";',
    ).length,
    0,
  );
  assert.ok(inspectModuleSource(file, 'import { Pool } from "pg";').length > 0);
  assert.ok(
    inspectModuleSource(
      file,
      'import { getPool } from "../../../server/db/pool.ts";',
    ).length > 0,
  );
  assert.ok(
    inspectModuleSource(
      file,
      'import { read } from "../../chat/infrastructure/postgres.ts";',
    ).length > 0,
  );
  assert.ok(
    inspectModuleSource(file, "const sql = `SELECT id FROM public.users`;")
      .length > 0,
  );
  assert.ok(
    inspectModuleSource(file, "const key = process.env.OPENAI_API_KEY;")
      .length > 0,
  );
  assert.ok(
    inspectModuleSource(
      "src/modules/tickets/domain/rules.ts",
      'import { save } from "../application/service.ts";',
    ).length > 0,
  );
});

test("declared public module APIs are allowed; reverse dependencies and re-exports are rejected", () => {
  assert.deepEqual(
    inspectModuleSource(
      "src/modules/chat/application/answer.ts",
      'import { retrieve } from "../../knowledge/public.ts";',
    ),
    [],
  );
  assert.ok(
    inspectModuleSource(
      "src/modules/identity/application/session.ts",
      'export { answer } from "../../chat/public.ts";',
    ).length,
  );
  assert.ok(
    inspectModuleSource(
      "src/modules/chat/application/answer.ts",
      'const api = import("../../knowledge/infrastructure/postgres.ts");',
    ).length,
  );
  assert.ok(
    inspectModuleSource(
      "src/modules/academic/domain/rules.ts",
      'import { read } from "../ports/records.ts";',
    ).length,
  );
  assert.deepEqual(
    inspectModuleSource(
      "src/modules/tickets/infrastructure/postgres.ts",
      'import { read } from "../../chat/infrastructure/public.ts";',
    ),
    [],
  );
  assert.ok(
    inspectModuleSource(
      "src/server/composition/chat.ts",
      'const sql = "SELECT id FROM public.users";',
    ).length,
  );
});

test("the checked-in module and composition sources respect architecture boundaries", () => {
  assert.deepEqual(checkArchitecture(), []);
});

test("module entry points cannot hide infrastructure behind public barrels or unclassified folders", () => {
  assert.ok(
    inspectModuleSource(
      "src/modules/tickets/public.ts",
      'export { save } from "./infrastructure/postgres.ts";',
    ).length,
  );
  assert.ok(
    inspectModuleSource(
      "src/modules/tickets/helpers/data.ts",
      'import { Pool } from "pg";',
    ).length,
  );
  assert.deepEqual(
    inspectModuleSource(
      "src/modules/tickets/public.ts",
      'export { save } from "./application/save.ts";',
    ),
    [],
  );
  assert.ok(
    inspectModuleSource(
      "src/modules/tickets/domain/rules.ts",
      'import { save } from "../public.ts";',
    ).length,
  );
  assert.ok(
    inspectModuleSource(
      "src/modules/tickets/public.ts",
      'export { getPool } from "../../server/db/pool.ts";',
    ).length,
  );
});

test("SQL checks include interpolated templates, advisory locks and unqualified updates", () => {
  const file = "src/modules/tickets/application/save.ts";
  for (const source of [
    "const sql = `SELECT ${fields} FROM public.advisory_tickets`;",
    'const sql = "SELECT pg_advisory_xact_lock($1)";',
    'const sql = "UPDATE advisory_tickets SET title = $1";',
  ])
    assert.ok(inspectModuleSource(file, source).length, source);
});
