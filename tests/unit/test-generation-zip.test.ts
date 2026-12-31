import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip } from "../../src/modules/test-generation/infrastructure/safe-zip.ts";
import { makeZip, type Entry } from "../fixtures/testgen/zip.ts";

const all = { skip: () => null };
const refused = (bytes: Uint8Array) =>
  assert.throws(() => readZip(bytes, all), { code: "UNSUPPORTED_FILE" });

test("đọc đúng và không giải nén mục bị bỏ qua", () => {
  const zip = makeZip([
    { name: "src/a.ts", data: "nội dung" },
    { name: "src/", store: true },
    { name: "b.bin", data: "x", crc: 1 },
    { name: "c.txt", data: "abc", store: true },
  ]);
  const read = readZip(zip, {
    skip: (path) => (path.endsWith(".bin") ? "nhị phân" : null),
  });
  assert.equal(
    new TextDecoder().decode(read.files.get("src/a.ts")),
    "nội dung",
  );
  assert.deepEqual([...read.files.keys()], ["src/a.ts", "c.txt"]);
  assert.deepEqual(read.skipped, [{ path: "b.bin", reason: "nhị phân" }]);
});

test("từ chối cả file khi có điều không an toàn", () => {
  const cases: Entry[][] = [
    [{ name: "a", data: "x", flags: 1 }],
    [{ name: "a", data: "x", attributes: 0xa0000000 }],
    [{ name: "/a", data: "x" }],
    [{ name: "a/../b", data: "x" }],
    [{ name: "C:/a", data: "x" }],
    [{ name: "a\\b", data: "x" }],
    [{ name: "a" }, { name: "A" }],
    [{ name: "a", data: "xxxx", declaredSize: 3 }],
    [{ name: "a", data: "x".repeat(100_000), declaredSize: 10 }],
    [{ name: "a", data: "x", declaredSize: 2 }],
    [{ name: "a", data: "x", crc: 5 }],
    [{ name: "a", data: "x", declaredSize: 60 * 1024 * 1024 }],
    [{ name: "a", data: "x", declaredSize: 0xffffffff }],
    [],
    Array.from({ length: 2001 }, (_, i) => ({ name: `f${i}` })),
  ];
  for (const entries of cases) refused(makeZip(entries));
  refused(new TextEncoder().encode("không phải zip, chỉ là chữ thường"));
  const split = makeZip([{ name: "a" }]);
  split[split.length - 22 + 4] = 1;
  refused(split);
});
