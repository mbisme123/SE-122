import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { listDocumentVersions } from "../../src/server/composition/knowledge.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { validateLabUrls } from "../../scripts/provision-lab.ts";

test("document metadata listing does not require private file storage configuration", async () => {
  const runtime = process.env.TEST_DATABASE_URL;
  const admin = process.env.TEST_MIGRATION_DATABASE_URL;
  assert.ok(runtime && admin);
  validateLabUrls(admin, runtime, "doan2_identity_test");
  const previous = {
    database: process.env.DATABASE_URL,
    storage: process.env.DOCUMENT_STORAGE_ROOT,
  };
  await closePool();
  try {
    process.env.DATABASE_URL = runtime;
    delete process.env.DOCUMENT_STORAGE_ROOT;
    const ctx = {
      actor: { id: randomUUID(), role: "staff" as const },
      sessionBindingHash: "test",
      requestId: randomUUID(),
      now: new Date(),
    };
    assert.ok(Array.isArray(await listDocumentVersions(ctx)));
    await assert.rejects(
      listDocumentVersions({
        ...ctx,
        actor: { ...ctx.actor, role: "student" },
      }),
      /Forbidden/,
    );
  } finally {
    await closePool();
    if (previous.database === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous.database;
    if (previous.storage === undefined)
      delete process.env.DOCUMENT_STORAGE_ROOT;
    else process.env.DOCUMENT_STORAGE_ROOT = previous.storage;
  }
});
