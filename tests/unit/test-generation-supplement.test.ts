import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractPayload,
  generatePayload,
} from "../../src/modules/test-generation/application/payloads.ts";
import { splitOversized } from "../../src/modules/test-generation/domain/batches.ts";
import type { StoredRun } from "../../src/modules/test-generation/ports/store.ts";

const rule = {
  id: "R1",
  kind: "business" as const,
  text: "Mượn tối đa 5 cuốn.",
};
const run = {
  sourceKind: "srs",
  profile: "B3",
  quarantinedRuleIds: [],
  rules: {
    items: [rule],
    techniques: ["boundary"],
    modules: [],
    excludedModules: [],
    maxCasesPerRequirement: 3,
    codePattern: "TC-{STT}",
    groupBy: "module",
    warnings: [],
  },
  segments: [{ ref: "S001", label: "UC-02", text: "x", hiddenText: "" }],
  requirements: [
    {
      code: "YC-001",
      module: "Mượn sách",
      statement: "Bạn đọc mượn tối đa 5 cuốn.",
      segmentRef: "S001",
      quote: "mượn tối đa 5 cuốn",
    },
  ],
  // The first half of a split batch has already tried this rule.
  cases: [
    {
      requirementCode: "YC-001",
      title: "Mượn 5 cuốn",
      ruleIds: ["R1"],
      preconditions: "",
      steps: [],
      testData: "5 cuốn",
      expected: "",
      note: "",
    },
    {
      requirementCode: "YC-001",
      title: "Ca người dùng đã xóa",
      ruleIds: ["R1"],
      preconditions: "",
      steps: [],
      testData: "6 cuốn",
      expected: "",
      note: "",
      removed: true,
    },
  ],
} as unknown as StoredRun;

test("lô bổ sung vẫn nêu rule của nó dù nửa trước đã thử đủ mốc", () => {
  const payload = generatePayload(run, ["YC-001", "rule:R1"]);
  assert.deepEqual(payload.focus, [{ ruleId: "R1", missingNumbers: [] }]);
  assert.deepEqual(payload.existingTitles, ["Mượn 5 cuốn"]);
  assert.deepEqual(
    payload.requirements.map((r) => r.requirementId),
    ["YC-001"],
  );
  assert.equal(generatePayload(run, ["YC-001"]).focus, undefined);
});

test("chia lô quá dài thì mã rule đi theo cả hai nửa", () => {
  const fits = (items: readonly string[]) => items.length <= 2;
  assert.deepEqual(splitOversized([["YC-001", "YC-002", "rule:R1"]], fits), {
    batches: [
      ["YC-001", "rule:R1"],
      ["YC-002", "rule:R1"],
    ],
    oversized: [],
  });
  // One requirement left: the rules are divided instead.
  assert.deepEqual(
    splitOversized([["YC-001", "rule:R1", "rule:R2"]], fits).batches,
    [
      ["rule:R1", "YC-001"],
      ["rule:R2", "YC-001"],
    ],
  );
  assert.deepEqual(
    splitOversized([["YC-001", "rule:R1"]], () => false).oversized,
    [["YC-001", "rule:R1"]],
  );
});

test("bật lại một đoạn hay yêu cầu không gỡ quy tắc loại trừ của lô", () => {
  const items = [
    { id: "NT-01", kind: "exclusion" as const, text: "Báo cáo" },
    { id: "NT-02", kind: "exclusion" as const, text: "Thống kê" },
  ];
  const requirement = run.requirements[0]!;
  const chosen = {
    ...run,
    rules: { ...run.rules, items, excludedModules: ["Báo cáo", "Thống kê"] },
    segments: [
      { ref: "S001", label: "Báo cáo", text: "x", hiddenText: "" },
      { ref: "S002", label: "Mượn sách", text: "x", hiddenText: "" },
    ],
    requirements: [
      { ...requirement, module: "Báo cáo" },
      { ...requirement, code: "YC-002", module: "Mượn sách" },
    ],
    cases: [],
  } as unknown as StoredRun;
  const all = ["Báo cáo", "Thống kê"];
  for (const refs of [["S001"], ["S002"], ["S001", "S002"]])
    assert.deepEqual(extractPayload(chosen, refs).excluded, all);
  for (const codes of [["YC-001"], ["YC-002"], ["YC-001", "YC-002"]])
    assert.deepEqual(generatePayload(chosen, codes).excluded, all);
});
