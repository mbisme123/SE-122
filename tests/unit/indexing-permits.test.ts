import assert from "node:assert/strict";
import test from "node:test";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import { KnowledgeError } from "../../src/modules/knowledge/public.ts";

test("four permits reject a fifth and releases are idempotent", () => {
  const pool = new IndexingPermitPool();
  const permits = Array.from({ length: 4 }, () => pool.tryAcquire());
  assert.ok(permits.every(Boolean));
  assert.equal(pool.active, 4);
  assert.equal(pool.tryAcquire(), null);
  permits[1]!();
  permits[1]!();
  assert.equal(pool.active, 3);
  const replacement = pool.tryAcquire();
  assert.ok(replacement);
  permits[0]!();
  permits[2]!();
  permits[3]!();
  replacement();
  assert.equal(pool.active, 0);
});

test("knowledge errors expose only a safe fixed message", () => {
  const error = new KnowledgeError("INDEX_BUSY");
  assert.equal(error.code, "INDEX_BUSY");
  assert.equal(error.message, "Indexing is already in progress");
  assert.equal(error.cause, undefined);
});
