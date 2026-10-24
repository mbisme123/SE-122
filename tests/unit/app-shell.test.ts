import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("shell is server rendered in Vietnamese with a real source destination", async () => {
  const page = await readFile(
    new URL("../../src/app/page.tsx", import.meta.url),
    "utf8",
  );
  const layout = await readFile(
    new URL("../../src/app/layout.tsx", import.meta.url),
    "utf8",
  );
  assert.match(layout, /lang="vi"/);
  assert.match(page, /Trợ lý học vụ/);
  assert.match(page, /href="#nguon-tai-lieu"/);
  assert.match(page, /id="nguon-tai-lieu"/);
  assert.doesNotMatch(page, /["']use client["']/);
});
