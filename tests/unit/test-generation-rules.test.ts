import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  effectiveRules,
  isExcludedModule,
} from "../../src/modules/test-generation/domain/rules-file.ts";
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
  assert.deepEqual(
    r.items.map((i) => i.kind),
    ["general", "general", "general", "exclusion"],
  );
  assert.deepEqual(r.excludedModules, ["báo cáo thống kê"]);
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

test("dòng viết tự do bảo bỏ một module được nhận, lấy đúng tên", () => {
  const cases: [string, string][] = [
    ["Không viết cho phần báo cáo thống kê", "báo cáo thống kê"],
    ["- Không viết test case cho module Báo cáo thống kê.", "Báo cáo thống kê"],
    ["Bỏ qua chức năng Cấu hình", "Cấu hình"],
    ["Không kiểm thử phần Phí phạt (chưa làm xong)", "Phí phạt"],
    ["Loại trừ phân hệ Báo cáo nhé", "Báo cáo"],
    ["Đừng viết phần thống kê vì chưa làm xong", "thống kê"],
    ["## Ghi chú chung\n- **Không viết** cho phần báo cáo", "báo cáo"],
  ];
  for (const [line, name] of cases) {
    const r = parseRulesFile(line);
    assert.deepEqual(r.excludedModules, [name], line);
    assert.equal(r.items[0]!.id, "NT-01", line);
  }
});

test("quy tắc về cách viết không bị nhận nhầm là bỏ module", () => {
  for (const line of [
    "Không viết chung chung như điểm hợp lệ",
    "Không viết tên hàm trong các bước",
    "Không viết quá 5 ca cho mỗi yêu cầu",
    "Không viết cho phần ghi chú",
    "Không viết phần kết quả mong đợi quá dài",
    "Không viết phần mở đầu",
    "Không viết cho phần này",
    "Không viết cho chức năng ngoài phạm vi",
    "Không kiểm thử chức năng đăng nhập khi mất mạng",
    "Không kiểm thử chức năng xuất tệp của báo cáo",
    "Không viết cho phần báo cáo, chỉ viết phần mượn sách",
    "Không viết cho báo cáo thống kê",
    "Bỏ qua phần trăm lẻ khi làm tròn",
    "Không tạo chức năng mới trong dữ liệu thử",
    "Không viết phần mượn sách (trừ gia hạn)",
    "Không viết phần mượn sách vì đã kiểm, chỉ viết phần trả",
    "Không viết cho phần mô tả bằng tiếng Anh",
    "Không viết phần tiêu đề dài dòng",
  ]) {
    const r = parseRulesFile(line);
    assert.deepEqual(r.excludedModules, [], line);
    assert.equal(r.items[0]!.kind, "general", line);
  }
});

test("dòng bỏ module bị cách ly không để lại tên", () => {
  const r = parseRulesFile(
    "Viết ngắn gọn\nKhông viết cho phần báo cáo thống kê",
  );
  assert.deepEqual(effectiveRules(r, ["NT-01"]).excludedModules, []);
});

test("tên module AI đặt hơi khác vẫn bị loại, tên chưa chắc thì giữ", () => {
  const out = (module: string) =>
    isExcludedModule(["báo cáo thống kê"], module);
  for (const name of [
    "Báo cáo thống kê",
    "Báo cáo và thống kê",
    "Báo cáo - Thống kê",
    "Module Báo cáo thống kê",
    "Chức năng báo cáo, thống kê",
  ])
    assert.equal(out(name), true, name);
  for (const name of [
    "Báo cáo",
    "Thống kê",
    "Mượn sách",
    "Thống kê mượn",
    // A longer name is another module until a reader says otherwise.
    "Báo cáo thống kê lỗi nhập liệu",
    "Báo cáo thống kê lượt mượn",
  ])
    assert.equal(out(name), false, name);
  assert.equal(isExcludedModule(["Báo cáo"], "Báo cáo sự cố"), false);
  assert.equal(isExcludedModule(["Phân quyền"], "Quyền"), false);
});

test("dòng nằm trong mục đã rõ nghĩa giữ nguyên loại của mục", () => {
  for (const [heading, kind] of [
    ["Cách viết", "style"],
    ["Kỹ thuật", "technique"],
    ["Ràng buộc nghiệp vụ", "business"],
    ["Module cần viết", "scope"],
  ]) {
    const r = parseRulesFile(
      `## ${heading}\n- Không viết phần giả định kỹ thuật`,
    );
    assert.equal(r.items[0]!.kind, kind, heading);
    assert.deepEqual(r.excludedModules, [], heading);
  }
});

test("tên cần viết thắng khớp gần đúng, trùng đúng tên thì vẫn loại", () => {
  const out = (excluded: string, module: string, wanted: string[]) =>
    isExcludedModule([excluded], module, wanted);
  assert.equal(
    out("Báo cáo", "Chức năng báo cáo", ["Chức năng báo cáo"]),
    false,
  );
  assert.equal(out("Báo cáo", "Chức năng báo cáo", []), true);
  assert.equal(out("Báo cáo", "Báo cáo", ["Báo cáo"]), true);
});

test("dòng thiếu chữ phần hoặc liệt kê nhiều phần chỉ áp dụng khi tài liệu có tên", () => {
  const known = (name: string) =>
    ["báo cáo thống kê", "cấu hình"].includes(name.toLowerCase());
  for (const [line, names] of [
    ["Không viết cho báo cáo thống kê", ["báo cáo thống kê"]],
    ["Không viết test case cho Cấu hình.", ["Cấu hình"]],
    [
      "Không viết cho phần báo cáo thống kê, phần cấu hình",
      ["báo cáo thống kê", "cấu hình"],
    ],
    [
      "Không kiểm thử module Cấu hình, Báo cáo thống kê",
      ["Cấu hình", "Báo cáo thống kê"],
    ],
  ] as const) {
    const r = parseRulesFile(line, known);
    assert.deepEqual(r.excludedModules, names, line);
    assert.equal(r.items[0]!.id, "NT-01", line);
  }
  // Without the document, or with a name it does not have, the line stays.
  for (const [line, speaksOf] of [
    ["Không viết cho báo cáo thống kê", undefined],
    ["Không viết cho thanh toán trực tuyến", known],
    ["Không viết cho phần báo cáo thống kê, thanh toán", known],
  ] as const) {
    const r = parseRulesFile(line, speaksOf);
    assert.equal(r.items[0]!.kind, "general", line);
    assert.equal(r.items[0]!.unapplied, true, line);
  }
});

test("quy tắc cách viết thông thường không bị coi là dòng chưa áp dụng", () => {
  for (const line of [
    "Không viết chung chung như điểm hợp lệ",
    "Không viết tên hàm trong các bước",
    "Không viết quá 5 ca cho mỗi yêu cầu",
    "Không viết cho phần ghi chú",
    "Không viết test case cho mỗi bước",
    "Không viết cho trường hợp hợp lệ",
    "Không viết cho người dùng cuối",
    "Không viết cho giá trị âm",
    "Không viết cho hệ thống",
    "Không viết cho đủ số lượng",
    "Không viết cho xong việc",
    "Bỏ qua khoảng trắng thừa",
  ]) {
    const r = parseRulesFile(line, () => true);
    assert.equal(r.items[0]!.kind, "general", line);
    assert.equal(r.items[0]!.unapplied, undefined, line);
  }
});
