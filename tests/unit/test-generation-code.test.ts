import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { createDocumentReader } from "../../src/modules/test-generation/infrastructure/document-reader.ts";
import {
  maskSecrets,
  segmentCode,
} from "../../src/modules/test-generation/public.ts";
import { assertGrowsWithLength } from "../fixtures/testgen/growth.ts";

const source = readFileSync("tests/fixtures/testgen/muon-sach.ts");
const read = () =>
  createDocumentReader().read({
    name: "muon-sach.ts",
    bytes: new Uint8Array(source),
  });

test("giữ thụt lề, số dòng và nhãn tên-file:dòng", async () => {
  const { kind, lines } = await read();
  assert.equal(kind, "code");
  assert.equal(lines[5]!.text, '  if (overdue) return "Còn sách quá hạn";');
  assert.equal(lines[5]!.line, 6);
  const [segment] = segmentCode(lines, "muon-sach.ts");
  assert.equal(segment!.label, `muon-sach.ts:1-${lines.length}`);
  assert.match(segment!.text, /\n {2}if \(overdue\)/);
});

test("file dài được cắt giữa các khối, không mất dòng", async () => {
  const code = Array.from(
    { length: 40 },
    (_, i) => `function f${i}() {\n  return "${"x".repeat(300)}";\n}`,
  ).join("\n\n");
  const { lines } = await createDocumentReader().read({
    name: "a.js",
    bytes: new TextEncoder().encode(code),
  });
  const segments = segmentCode(lines, "a.js");
  assert.ok(segments.length > 2);
  for (const segment of segments) {
    assert.ok(segment.text.length <= 4000);
    assert.match(segment.text, /^function f\d+/);
    assert.match(segment.text, /\}$/);
  }
  assert.equal(
    segments
      .map((s) => s.text)
      .join("")
      .replace(/\s/g, ""),
    code.replace(/\s/g, ""),
  );
});

test("che giá trị gán cho biến bí mật, không che tên", () => {
  const code = [
    'const API_TOKEN = "tok_fixture_9f8e7d6c5b4a";',
    "password: 'Sieu-Mat-Khau-123'",
    'String clientSecret = "abcdefgh12345";',
    'const token: string = "zxcvbnm12345";',
    'const csrfToken = "x-csrf-token";',
    'const apiKey = env["OPENAI_API_KEY"];',
    'passwordError: "Mật khẩu không đúng"',
    'const secretLength = "ngắn";',
  ].join("\n");
  const masked = maskSecrets(code, "code");
  assert.equal(masked.count, 4);
  for (const value of ["tok_fixture", "Sieu-Mat", "abcdefgh1", "zxcvbnm"])
    assert.ok(!masked.text.includes(value));
  for (const name of ["x-csrf-token", "OPENAI_API_KEY", "Mật khẩu không đúng"])
    assert.ok(masked.text.includes(name));
  assert.equal(maskSecrets("db_password: s3cretValue99", "yaml").count, 1);
  // A quoted value in a requirements document is hidden as well.
  assert.equal(maskSecrets(code).count, 4);
});

test("module chỉ đọc: không chạy tiến trình, không ghi file", () => {
  const root = "src/modules/test-generation";
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts")) continue;
    assert.doesNotMatch(
      readFileSync(`${root}/${file}`, "utf8"),
      /child_process|node:vm|writeFile|createWriteStream|\beval\(/,
      file,
    );
  }
});

test("che bí mật không bị treo trên file viết bất thường", async () => {
  await assertGrowsWithLength("token", (text) => maskSecrets(text, "code"));
  await assertGrowsWithLength("a", (text) => maskSecrets(`${text}=`, "yaml"));
  await assertGrowsWithLength("secret" + " ".repeat(5000), (text) =>
    maskSecrets(text, "code"),
  );
  await assertGrowsWithLength("a.", (text) => maskSecrets(text));
  await assertGrowsWithLength("eyJ-", (text) => maskSecrets(text));
});
