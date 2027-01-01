import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptCases,
  acceptRequirements,
} from "../../src/modules/test-generation/public.ts";

const segments = [
  { ref: "S001", text: "Bạn đọc mượn tối đa 5 cuốn – cùng một lúc." },
];
const requirement = {
  segmentId: "S001",
  module: "muon sach",
  statement: "Mượn tối đa 5 cuốn",
  quote: "mượn tối đa 5 cuốn - cùng",
};

test("yêu cầu: đoạn lạ, rỗng, trùng và câu trích sai", () => {
  const raw = [
    requirement,
    { ...requirement, segmentId: "S999" },
    { ...requirement, statement: " " },
    requirement,
    { ...requirement, statement: "Khác", module: "?", quote: "không hề có" },
  ];
  const b3 = acceptRequirements(raw, segments, ["Mượn sách"], "B3");
  assert.equal(b3.accepted.length, 1);
  assert.equal(b3.accepted[0]!.module, "Mượn sách");
  assert.equal(b3.accepted[0]!.evidenceOk, true);
  assert.deepEqual(b3.rejected, {
    unknown_segment: 1,
    missing_field: 1,
    duplicate: 1,
    quote_mismatch: 1,
  });
  const b2 = acceptRequirements(raw, segments, ["Mượn sách"], "B2");
  assert.equal(b2.accepted[1]!.evidenceOk, false);
  assert.equal(b2.accepted[1]!.module, "Khác");
  assert.equal(
    acceptRequirements([requirement], segments, [], "B3").accepted[0]!.module,
    "muon sach",
  );
});

const base = {
  requirementId: "YC-001",
  title: "Mượn 6 cuốn bị từ chối",
  technique: "boundary",
  ruleIds: ["NV-01"],
  preconditions: "",
  steps: ["Chọn 6 cuốn"],
  testData: "6",
  expected: "Bị từ chối",
  note: "",
  quote: "mượn tối đa 5 cuốn",
};
const context = {
  requirements: [{ code: "YC-001", segmentRef: "S001" }],
  segments,
  ruleIds: ["NV-01"],
  techniques: ["boundary" as const],
  maxCasesPerRequirement: 2,
};

test("test case: loại mã lạ, thiếu trường, trùng, quá số và câu trích sai", () => {
  const raw = [
    base,
    { ...base, requirementId: "YC-009" },
    { ...base, technique: "use_case" },
    { ...base, ruleIds: ["NV-09"] },
    { ...base, steps: [] },
    { ...base, expected: "" },
    base,
    { ...base, title: "Sai trích", quote: "câu bịa đặt hoàn toàn" },
    { ...base, title: "Mượn 5 cuốn", testData: "5" },
    { ...base, title: "Mượn 4 cuốn", testData: "4" },
  ];
  const b3 = acceptCases(raw, context, "B3");
  assert.equal(b3.accepted.length, 2);
  assert.deepEqual(b3.rejected, {
    unknown_requirement: 1,
    unknown_technique: 1,
    unknown_rule: 1,
    missing_field: 2,
    duplicate: 1,
    quote_mismatch: 1,
    over_limit: 1,
  });
  const b0 = acceptCases([raw[7]!], context, "B0");
  assert.equal(b0.accepted[0]!.evidenceOk, false);
});

test("ca đã xóa không quay lại chỉ vì đổi tên", () => {
  const made = acceptCases([base], context, "B3").accepted[0]!;
  const renamed = { ...base, title: "Tên khác" };
  const after = (removed: boolean) =>
    acceptCases(
      [renamed],
      { ...context, existing: [{ ...made, removed }] },
      "B3",
    );
  assert.deepEqual(after(true).rejected, { duplicate: 1 });
  // Beside a case still shown, another name is another case.
  assert.equal(after(false).accepted.length, 1);
  assert.equal(made.ownNote, "");
});

test("số tính sai hoặc chép câu quy tắc thì giữ ca và cảnh báo ở ghi chú", () => {
  const rule =
    "Tổng kết môn = (miệng + 15 phút + 3 × giữa kỳ + 5 × cuối kỳ) / 10, chỉ tính khi đủ bốn cột.";
  const run = (extra: Record<string, unknown>) =>
    acceptCases(
      [{ ...base, ...extra }],
      { ...context, ruleTexts: [rule] },
      "B3",
    ).accepted[0]!.note;
  const marks = { testData: "Miệng 8; 15 phút 7; giữa kỳ 8; cuối kỳ 9" };
  const right = run({
    ...marks,
    expected: "Điểm tổng kết là 8,40",
    calculation: "(8+7+3*8+5*9)/10 = 8,4",
  });
  assert.equal(right, "Phép tính: (8+7+3*8+5*9)/10 = 8,4");
  assert.match(
    run({
      ...marks,
      expected: "Điểm tổng kết là 8,60",
      calculation: "(8+7+3*8+5*9)/10 = 8,6",
    }),
    /Cần kiểm tra lại số: phép tính ghi 8,6, đúng là 8,4/,
  );
  assert.match(run({ expected: rule }), /chép nguyên câu quy tắc/);
  assert.equal(run({ expected: "Bị từ chối" }), "");
});

test("quy tắc dùng chung nói về module bị loại thì không được chọn sẵn", () => {
  const one = {
    segmentId: "S001",
    module: "Mượn sách",
    statement: "Trang hỏi đáp yêu cầu đăng nhập.",
    quote: "mượn tối đa 5 cuốn",
    excludedModule: "hỏi đáp quy định",
  };
  const excluded = ["Hỏi đáp quy định"];
  const shownAs = (item: typeof one) =>
    acceptRequirements([item], segments, ["Mượn sách"], "B3", excluded)
      .accepted[0]!.module;
  // Shown under the excluded name, which the run leaves unselected.
  assert.equal(shownAs(one), "Hỏi đáp quy định");
  assert.equal(shownAs({ ...one, excludedModule: "" }), "Mượn sách");
  assert.equal(shownAs({ ...one, excludedModule: "Bịa ra" }), "Mượn sách");
});

test("AI nói thuộc module bị loại mà câu không nhắc tới thì vẫn giữ", () => {
  const claimed = (statement: string, excludedModule: string) =>
    acceptRequirements(
      [
        {
          segmentId: "S001",
          module: "Mượn sách",
          statement,
          quote: "mượn tối đa 5 cuốn",
          excludedModule,
        },
      ],
      segments,
      ["Mượn sách"],
      "B3",
      ["Thời khóa biểu", "Quản lý tài liệu"],
    ).accepted[0]!.module;
  assert.equal(
    claimed("Điều kiện học vụ áp dụng cho lớp 10 và 11.", "Thời khóa biểu"),
    "Mượn sách",
  );
  assert.equal(
    claimed("Thời khóa biểu có tối đa chín tiết.", "Thời khóa biểu"),
    "Thời khóa biểu",
  );
  // "quản lý" alone names a role, not the module.
  assert.equal(
    claimed("Cán bộ quản lý được cấp thêm quyền.", "Quản lý tài liệu"),
    "Mượn sách",
  );
});
