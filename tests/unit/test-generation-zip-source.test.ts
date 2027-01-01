import assert from "node:assert/strict";
import { test } from "node:test";
import { folderOf } from "../../src/app/(protected)/test-cases/[id]/folders.ts";
import { maskPaths } from "../../src/modules/test-generation/domain/masking.ts";
import { createDocumentReader } from "../../src/modules/test-generation/infrastructure/document-reader.ts";
import { readZip } from "../../src/modules/test-generation/infrastructure/safe-zip.ts";
import { assertGrows } from "../fixtures/testgen/growth.ts";
import { makeProjectZip } from "../fixtures/testgen/project-zip.ts";
import { makeZip } from "../fixtures/testgen/zip.ts";

const reader = createDocumentReader();
const read = (bytes: Uint8Array) => reader.read({ name: "du-an.zip", bytes });

test("ZIP dự án: đọc mã theo đường dẫn, kể ra phần bỏ qua và lý do", async () => {
  const source = await read(
    makeProjectZip([
      { name: "thu-vien/dist/app.js", data: "a" },
      { name: "thu-vien/server.pem", data: "a" },
      { name: "thu-vien/package-lock.json", data: "{}" },
      { name: "thu-vien/web/app.min.js", data: "a" },
      { name: "thu-vien/lib.zip", data: "a" },
      { name: "thu-vien/big.ts", data: "//\n".repeat(200_000) },
      { name: "thu-vien/nul.ts", data: "a\0b" },
      { name: "thu-vien/latin.ts", data: new Uint8Array([0x2f, 0x2f, 0xff]) },
    ]),
  );
  assert.equal(source.kind, "code");
  assert.deepEqual(
    source.files!.map((file) => file.path),
    [
      "thu-vien/config.ts",
      "thu-vien/src/fees.py",
      "thu-vien/src/muon/borrow.ts",
    ],
  );
  assert.deepEqual(
    source.files![1]!.lines.slice(0, 2).map((l) => [l.line, l.text]),
    [
      [1, "def late_fee(days):"],
      [2, "    if days <= 0:"],
    ],
  );
  const reasons = Object.fromEntries(
    source.skipped.map((item) => [item.path, item.reason]),
  );
  // A skipped folder is one line, however much is in it.
  assert.match(reasons["thu-vien/node_modules/"]!, /thư viện.*\(2 tệp\)/);
  assert.match(reasons["thu-vien/.git/"]!, /\(1 tệp\)/);
  assert.match(reasons["thu-vien/dist/"]!, /\(1 tệp\)/);
  for (const [path, reason] of [
    [".env", /khóa/],
    ["server.pem", /khóa bí mật/],
    ["package-lock.json", /phiên bản thư viện/],
    ["web/app.min.js", /nén gọn/],
    ["lib.zip", /nén lồng/],
    ["logo.png", /loại tệp/],
    ["big.ts", /512 KiB/],
    ["nul.ts", /UTF-8/],
    ["latin.ts", /UTF-8/],
  ] as const)
    assert.match(reasons[`thu-vien/${path}`] ?? "", reason, path);
  assert.equal(source.skipped.length, 12);
});

test("ZIP đường dẫn kiểu Windows đọc được, vẫn chặn đường dẫn thoát ra ngoài", async () => {
  const source = await read(
    makeZip([{ name: "du-an\\src\\a.ts", data: "const a = 1;" }]),
  );
  assert.equal(source.files![0]!.path, "du-an/src/a.ts");
  const windows = { skip: () => null, windowsPaths: true };
  for (const entries of [
    [{ name: "..\\a.ts", data: "x" }],
    [{ name: "a\\..\\..\\b.ts", data: "x" }],
    [{ name: "\\a.ts", data: "x" }],
    [{ name: "C:\\a.ts", data: "x" }],
    [{ name: "a\\b.ts" }, { name: "a/b.ts" }],
  ])
    assert.throws(() => readZip(makeZip(entries), windows), {
      code: "UNSUPPORTED_FILE",
    });
});

test("ZIP không có mã đọc được, quá nhiều mục, hoặc dùng làm rules thì báo rõ", async () => {
  await assert.rejects(read(makeZip([{ name: "a.png", data: "x" }])), {
    code: "UNSUPPORTED_FILE",
    message: /không có tệp mã nguồn nào đọc được/,
  });
  await assert.rejects(
    read(makeZip(Array.from({ length: 2001 }, (_, i) => ({ name: `f${i}` })))),
    { code: "UNSUPPORTED_FILE", message: /node_modules/ },
  );
  await assert.rejects(
    reader.readText({ name: "rules.zip", bytes: makeProjectZip() }),
    { code: "UNSUPPORTED_FILE" },
  );
});

test("che khóa trong đường dẫn mà không gộp nhầm thư mục", () => {
  const key = (letter: string) => `sk-${letter.repeat(24)}`;
  const paths = [
    `du-an/${key("a")}/x.ts`,
    `du-an/${key("b")}/x.ts`,
    `du-an/${key("a")}/y.ts`,
    // A real folder that already has the name a replacement would get.
    "du-an/[ĐÃ CHE 1]/x.ts",
    `du-an/${key("c")}.ts`,
    `du-an/${key("a")}/node_modules/`,
    "du-an/src/plain name.ts",
  ];
  const masked = paths.map(maskPaths(paths));
  assert.ok(
    masked.every((path) => !path.includes("sk-")),
    String(masked),
  );
  assert.equal(new Set(masked).size, paths.length);
  assert.equal(folderOf(`${masked[0]}:1-2`), folderOf(`${masked[2]}:1-2`));
  assert.notEqual(folderOf(`${masked[0]}:1-2`), folderOf(`${masked[1]}:1-2`));
  assert.notEqual(folderOf(`${masked[0]}:1-2`), folderOf(`${masked[3]}:1-2`));
  assert.ok(masked[4]!.endsWith(".ts") && masked[4]!.includes("ĐÃ CHE"));
  assert.ok(masked[5]!.endsWith("/node_modules/"));
  assert.equal(masked[6], "du-an/src/plain name.ts");
});

test("nhóm theo thư mục lấy từ nhãn của đoạn", () => {
  assert.equal(folderOf("thu-vien/src/a.ts:1-9"), "thu-vien/src");
  assert.equal(folderOf("a.ts:12-80"), "(gốc)");
  assert.equal(folderOf("src/a:b.ts:1-2"), "src");
});

test("đọc ZIP tăng theo độ dài, kể cả đường dẫn và tệp viết bất thường", async () => {
  await assertGrows(
    "nhiều tệp",
    (count) =>
      makeZip(
        Array.from({ length: count }, (_, i) => ({
          name: `a/b${i}/node_modules/${i}.js`,
          data: "x",
        })).concat([{ name: "a.ts", data: "x" }]),
      ),
    read,
    1_900,
  );
  for (const [label, path] of [
    ["đường dẫn nhiều tầng", (n: number) => `${"a/".repeat(n / 2)}a.ts`],
    ["đường dẫn nhiều dấu chấm", (n: number) => `${".min".repeat(n / 4)}.ts`],
  ] as const)
    await assertGrows(
      label,
      (n) =>
        makeZip([
          { name: path(n), data: "x" },
          { name: "b.ts", data: "x" },
        ]),
      read,
      60_000,
    );
  for (const unit of [" ", "\n", "x "])
    await assertGrows(
      `tệp toàn ${JSON.stringify(unit)}`,
      (n) => makeZip([{ name: "a.ts", data: unit.repeat(n / unit.length) }]),
      read,
      400_000,
    );
});
