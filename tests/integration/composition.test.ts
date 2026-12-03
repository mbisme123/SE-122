import assert from "node:assert/strict";
import test from "node:test";
import { Pool } from "pg";
import { resolveTicketServices } from "../../src/server/composition/tickets.ts";
import { createKnowledgeServices } from "../../src/server/composition/knowledge.ts";
import { GenerationPermitPool } from "../../src/server/generation-permits.ts";

test("composition preserves injected ticket dependencies without creating an AI provider", async () => {
  const pool = new Pool();
  let providerCreated = false;
  const supplied = {
    pool,
    draftProvider: () => {
      providerCreated = true;
      throw new Error("AI must remain lazy");
    },
    permits: new GenerationPermitPool(),
    inFlightActors: new Set<string>(),
    now: () => new Date("2026-12-02T00:00:00Z"),
    deadlineMs: 17,
  };
  try {
    const resolved = resolveTicketServices(supplied);
    for (const key of Object.keys(supplied) as Array<keyof typeof supplied>) {
      assert.equal(resolved[key], supplied[key]);
    }
    assert.equal(providerCreated, false);
  } finally {
    await pool.end();
  }
});

test("knowledge metadata composition does not require file storage or AI configuration", async () => {
  const previous = process.env.DOCUMENT_STORAGE_ROOT;
  delete process.env.DOCUMENT_STORAGE_ROOT;
  try {
    const services = createKnowledgeServices();
    assert.ok(services.pool);
    assert.equal(typeof services.extract, "function");
    assert.throws(() => services.storage, /DOCUMENT_STORAGE_ROOT is required/);
  } finally {
    if (previous === undefined) delete process.env.DOCUMENT_STORAGE_ROOT;
    else process.env.DOCUMENT_STORAGE_ROOT = previous;
    const { closePool } = await import("../../src/server/db/pool.ts");
    await closePool();
  }
});
