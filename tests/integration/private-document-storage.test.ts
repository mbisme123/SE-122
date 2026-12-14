import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createFileDocumentStorage } from "../../src/modules/knowledge/infrastructure/file-storage.ts";

test("T04 storage refuses relative and publicly served roots", () => {
  for (const root of [
    "relative-storage",
    resolve("public"),
    resolve("public", "uploads"),
    resolve("public", "nested", "..", "files"),
  ])
    assert.throws(() => createFileDocumentStorage(root));
});

test("T04 identical uploads remain independent and survive a storage restart", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "doan2-storage-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storage = createFileDocumentStorage(root);
  const bytes = new TextEncoder().encode("Tài liệu giả lập 😀");
  const expected = new Uint8Array(bytes);
  const [first, second] = await Promise.all([
    storage.write(bytes),
    storage.write(bytes),
  ]);
  assert.notEqual(first, second);
  bytes.fill(0);
  const restarted = createFileDocumentStorage(root);
  assert.deepEqual(await restarted.read(first), expected);
  const readCopy = await restarted.read(first);
  readCopy.fill(0);
  assert.deepEqual(await restarted.read(first), expected);
  await restarted.remove(first);
  await restarted.remove(first);
  await assert.rejects(restarted.read(first), { code: "ENOENT" });
  assert.deepEqual(await restarted.read(second), expected);
  assert.deepEqual(await readdir(root), [`${second}.bin`]);
});

test("T04 invalid object keys cannot read or delete another object", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "doan2-storage-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const storage = createFileDocumentStorage(root);
  const bytes = Uint8Array.of(0, 1, 255);
  const key = await storage.write(bytes);
  for (const invalid of [
    `../${key}`,
    `${key}.bin`,
    `/${key}`,
    `${key}\0`,
    "",
    "a".repeat(36),
  ]) {
    await assert.rejects(storage.read(invalid), /Invalid storage key/);
    await assert.rejects(storage.remove(invalid), /Invalid storage key/);
  }
  await storage.remove(randomUUID());
  assert.deepEqual(await storage.read(key), bytes);
  assert.deepEqual(await readdir(root), [`${key}.bin`]);
});
