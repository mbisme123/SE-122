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
