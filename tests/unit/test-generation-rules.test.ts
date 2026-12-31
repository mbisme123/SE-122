import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseRulesFile } from "../../src/modules/test-generation/public.ts";

const read = (path: string) => readFileSync(path, "utf8");
const fixture = (name: string) => read(`tests/fixtures/testgen/${name}`);
const invalid = (text: string) =>
  assert.throws(() => parseRulesFile(text), { code: "INVALID_RULES" });

test("đọc đúng file mẫu chính thức", () => {
  const r = parseRulesFile(read("public/templates/testgen-rules-mau.md"));
  assert.equal(r.techniques.length, 6);
  assert.equal(r.modules.length, 6);
  assert.deepEqual(r.modules[2], {
    name: "Phiếu tư vấn",
    refs: ["UC-07", "UC-08"],
  });
  assert.deepEqual(r.modules[3], {
    name: "Nhập, sửa và hủy điểm",
    refs: ["UC-20"],
  });
  assert.equal(r.excludedModules.length, 4);
  assert.equal(r.items.filter((i) => i.kind === "business").length, 13);
  assert.equal(r.codePattern, "TC-{MODULE}-{STT}");
  assert.equal(r.groupBy, "module");
  assert.equal(r.maxCasesPerRequirement, 5);
  assert.deepEqual(r.warnings, []);
  assert.ok(!r.items.some((i) => i.text.includes("nhóm tự soạn")));
  assert.equal(r.items.find((i) => i.kind === "technique")?.id, "KT-01");
  assert.equal(
    r.items.find((i) => i.kind === "technique")?.technique,
    "equivalence",
  );
});

test("file tự do: mỗi dòng là một quy tắc chung", () => {
  const r = parseRulesFile(fixture("rules-tu-do.txt"));
  assert.equal(r.items.length, 4);
  assert.ok(r.items.every((i) => i.kind === "general"));
  assert.deepEqual(r.modules, []);
  assert.deepEqual(r.techniques, ["boundary"]);
  assert.equal(r.codePattern, "TC-{STT}");
  assert.equal(r.groupBy, "requirement");
});

test("file tiếng Anh nhận đúng kỹ thuật", () => {
  const r = parseRulesFile(fixture("rules-english.md"));
  assert.deepEqual(r.techniques, ["boundary", "decision_table"]);
});

test("file thư viện: hộp đen bật đủ, module không mã mục", () => {
  const r = parseRulesFile(fixture("rules-thu-vien.md"));
  assert.equal(r.techniques.length, 6);
  assert.deepEqual(r.modules[0], { name: "Mượn sách", refs: [] });
  assert.deepEqual(r.modules[1], { name: "Trả sách", refs: ["UC-03"] });
  assert.deepEqual(r.excludedModules, ["Báo cáo"]);
  assert.equal(r.maxCasesPerRequirement, 3);
  assert.equal(r.groupBy, "requirement");
  assert.equal(r.codePattern, "LIB-{YC}-{STT}");
  assert.equal(r.warnings.length, 1);
});

test("cảnh báo và giá trị mặc định", () => {
  const none = parseRulesFile("- Viết rõ ràng");
  assert.equal(none.techniques.length, 6);
  assert.equal(none.warnings.length, 1);
  const white = parseRulesFile("## Kỹ thuật\n- Hộp đen\n- Kiểm thử hộp trắng");
  assert.ok(white.warnings.some((w) => w.includes("hộp trắng")));
  for (const value of ["0", "9", "nhiều"]) {
    const r = parseRulesFile(
      `- Hộp đen\n- Số test case tối đa mỗi yêu cầu: ${value}`,
    );
    assert.equal(r.maxCasesPerRequirement, 5);
    assert.equal(r.warnings.length, 1);
  }
});

test("từ chối file rỗng hoặc quá dài", () => {
  invalid("");
  invalid("# Chỉ có tiêu đề\n> ghi chú");
  invalid(`- ${"a".repeat(8001)}`);
  invalid(Array.from({ length: 101 }, (_, i) => `- quy tắc ${i}`).join("\n"));
});
