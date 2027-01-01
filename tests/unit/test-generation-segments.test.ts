import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readMarkdownLines } from "../../src/modules/test-generation/infrastructure/text-reader.ts";
import {
  estimateCalls,
  maskSecrets,
  matchScope,
  normalizeForMatch,
  packRequirements,
  packSegments,
  parseRulesFile,
  segmentSource,
  type SourceLine,
} from "../../src/modules/test-generation/public.ts";

const toLines = (text: string): SourceLine[] =>
  text.split("\n").map((raw, index) => {
    const heading = /^(#{1,6})\s+(.*)$/.exec(raw);
    return {
      text: heading ? heading[2]! : raw,
      headingLevel: heading ? heading[1]!.length : null,
      hidden: "",
      line: index + 1,
      page: null,
    };
  });
const squash = (text: string) => text.replace(/\s/g, "");
const srs = readFileSync("tests/fixtures/testgen/srs-thu-vien.md", "utf8");

test("không mất chữ: có tiêu đề, không tiêu đề, dòng rất dài", () => {
  for (const source of [
    srs,
    "Đoạn một\nvẫn đoạn một\n\nĐoạn hai",
    "x".repeat(10_000),
  ]) {
    const lines = toLines(source);
    const segments = segmentSource(lines);
    assert.equal(
      squash(segments.map((s) => s.text).join("")),
      squash(lines.map((l) => l.text).join("")),
    );
    assert.ok(segments.every((s) => s.text.length <= 4000));
    assert.deepEqual(
      segments.map((s) => s.ref),
      segments.map((_, i) => `S${String(i + 1).padStart(3, "0")}`),
    );
  }
});

test("tiêu đề thành đường dẫn, bước đánh số không cắt use case", () => {
  const segments = segmentSource(toLines(srs));
  const register = segments.find((s) => s.label.includes("UC-01"))!;
  assert.match(register.label, /2\. Chức năng > UC-01/);
  assert.match(register.text, /2\. Thủ thư nhập thông tin/);
  assert.match(register.text, /báo trùng/);
});

test("văn bản thường nhận 3.2. và UC-01, không nhận 1.", () => {
  const segments = segmentSource(
    toLines(
      "3.2. Quy tắc\nNội dung\n1. Người dùng nhập điểm.\nUC-01 Đăng nhập\nMô tả",
    ),
  );
  assert.deepEqual(
    segments.map((s) => s.label),
    ["3.2. Quy tắc", "UC-01 Đăng nhập"],
  );
});

const rules = (scope: string) => parseRulesFile(`## Module\n${scope}`);
const seg = (label: string, ref: string) => ({
  ref,
  label,
  text: label,
  hiddenText: "",
  startLine: 1,
  endLine: 1,
  page: null,
});

test("chọn sẵn đoạn theo phạm vi", () => {
  const segments = [
    seg("UC‑01 Đăng nhập", "S001"),
    seg("UC-10 Khác", "S002"),
    seg("3.2. Quy tắc chung", "S003"),
    seg("13.2 Mục khác", "S004"),
    seg("3.2.1 Của mục khác", "S005"),
  ];
  assert.deepEqual(matchScope(segments, rules("- A: UC-01, 3.2, UC-99")), {
    selected: ["S001", "S003"],
    excluded: [],
    missingRefs: ["UC-99"],
    unmatched: [],
    unmatchedExclusions: [],
  });
  assert.deepEqual(matchScope(segments, rules("- A: UC-1")).selected, [
    "S001",
    "S002",
    "S003",
    "S004",
    "S005",
  ]);
  assert.equal(matchScope(segments, rules("- Mượn sách")).selected.length, 5);
  assert.deepEqual(
    matchScope(segments, rules("- Đăng nhập\n- B: UC-10")).selected,
    ["S001", "S002"],
  );
});

test("so khớp bỏ qua khoảng trắng, dạng Unicode, gạch và nháy", () => {
  assert.equal(
    normalizeForMatch("  Điểm\u00a0“0–10”\n".normalize("NFD")),
    normalizeForMatch('Điểm "0-10"'),
  );
  assert.equal(normalizeForMatch("UC‑01"), "UC-01");
});

test("che giá trị bí mật, giữ tên biến và header", () => {
  const key = `sk-${"a1".repeat(20)}`;
  const masked = maskSecrets(
    [
      `key: ${key}`,
      "Authorization: Bearer abcdefghijklmnop1234",
      "postgres://app:mat-khau-that@localhost/db",
      "-----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY-----",
    ].join("\n"),
  );
  assert.equal(masked.count, 4);
  for (const secret of [key, "abcdefghijklmnop", "mat-khau-that", "MIIabc"])
    assert.ok(!masked.text.includes(secret));
  assert.equal(masked.text.split("\n").length, 6);
  const names =
    "Header x-csrf-token, Idempotency-Key và biến OPENAI_API_KEY; Bearer token";
  assert.deepEqual(maskSecrets(names), { text: names, count: 0 });
});

test("gom lô không quá 4.000 ký tự, giữ thứ tự", () => {
  const segments = Array.from({ length: 7 }, (_, i) => ({
    ...seg("x", `S00${i + 1}`),
    text: "a".repeat(1500),
  }));
  const batches = packSegments(segments);
  assert.deepEqual(
    batches.flat(),
    segments.map((s) => s.ref),
  );
  assert.ok(batches.every((b) => b.length <= 2));
  assert.deepEqual(estimateCalls({ segments }), { extraction: 4 });
  const codes = ["a", "b", "c", "d"];
  // A large SRS must still fit in the 60 calls of one run.
  assert.equal(packRequirements(codes, 5)[0]!.length, 3);
  assert.equal(packRequirements(codes, 8)[0]!.length, 1);
  assert.equal(packRequirements(codes, 3)[0]!.length, 3);
});

test("dòng tiêu đề xấu rất dài vẫn đọc xong ngay", () => {
  const line = `# ${" ".repeat(50_000)}x\u2028y`;
  const start = performance.now();
  const [read] = readMarkdownLines(line);
  const ms = performance.now() - start;
  assert.ok(ms < 500, `${ms.toFixed(0)} ms`);
  assert.equal(read!.headingLevel, 1);
});

test("dòng bỏ module bỏ chọn tệp mã nguồn theo đường dẫn", () => {
  const segments = [
    seg("du-an/src/bao_cao/thong-ke.ts:1-5", "S001"),
    seg("du-an/src/muon/muon-sach.ts:1-17", "S002"),
    seg("du-an/app/BaoCaoThongKe.java:1-9", "S003"),
    seg("du-an/src/bao-cao.thong-ke/index.ts:1-2", "S004"),
  ];
  const left = (line: string) =>
    matchScope(segments, parseRulesFile(line)).excluded;
  assert.deepEqual(left("Không viết cho phần báo cáo thống kê"), [
    "S001",
    "S003",
    "S004",
  ]);
  assert.deepEqual(left("## Module không viết\n- Mượn sách"), ["S002"]);
  // The folder every file is in names the project, not one module.
  assert.deepEqual(left("Không viết cho phần dự án"), []);
});

test("module nêu rõ trong phạm vi không bị tên ngắn hơn loại mất", () => {
  const segments = [
    seg("3. Báo cáo thống kê lỗi nhập liệu", "S001"),
    seg("du-an/src/bao_cao/thong_ke_loi_nhap_lieu.ts:1-5", "S002"),
    seg("4. Báo cáo thống kê", "S003"),
  ];
  const scope = matchScope(
    segments,
    parseRulesFile(
      "## Module cần viết\n- Báo cáo thống kê lỗi nhập liệu\n## Module không viết\n- Báo cáo thống kê",
    ),
  );
  assert.deepEqual(scope.excluded, ["S003"]);
  // A path folder or file must be the name, not merely begin with it.
  assert.deepEqual(
    matchScope(segments, parseRulesFile("Không viết cho phần báo cáo thống kê"))
      .excluded,
    ["S001", "S003"],
  );
});

test("cùng một tên vừa cần viết vừa bị loại thì xử lý như cũ", () => {
  const segments = [
    seg("2. Báo cáo", "S001"),
    seg("du-an/src/bao_cao/tong_hop.ts:1-5", "S002"),
    seg("du-an/src/muon/muon.ts:1-5", "S003"),
  ];
  assert.deepEqual(
    matchScope(
      segments,
      parseRulesFile(
        "## Module cần viết\n- Báo cáo\n## Module không viết\n- Báo cáo",
      ),
    ).excluded,
    ["S001"],
  );
});
