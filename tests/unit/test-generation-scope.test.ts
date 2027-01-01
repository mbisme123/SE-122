import assert from "node:assert/strict";
import { test } from "node:test";
import {
  effectiveRules,
  matchScope,
  parseRulesFile,
  type Segment,
} from "../../src/modules/test-generation/public.ts";

const seg = (label: string, ref: string): Segment => ({
  ref,
  label,
  text: label,
  hiddenText: "",
  startLine: null,
  endLine: null,
  page: null,
});
const segments = [
  seg("Loans", "S001"),
  seg("Reports", "S002"),
  seg("Members > Card renewal", "S003"),
  seg("Reporting line", "S004"),
];

test("loại trừ module bỏ chọn đúng đoạn", () => {
  const scope = matchScope(
    segments,
    parseRulesFile("## Module không viết\n- Reports"),
    "srs",
  );
  assert.deepEqual(scope.selected, ["S001", "S003", "S004"]);
  assert.deepEqual(scope.excluded, ["S002"]);
  assert.deepEqual(scope.unmatchedExclusions, []);
});

test("tên module không kèm mã mục cũng chọn đoạn; không hiểu thì nêu ra", () => {
  const scope = matchScope(
    segments,
    parseRulesFile(
      "## Module cần viết\n- Card renewal\n- Payments\n## Module không viết\n- Đừng viết phần thanh toán nhé",
    ),
    "srs",
  );
  assert.deepEqual(scope.selected, ["S003"]);
  assert.deepEqual(scope.unmatched, ["Payments"]);
  assert.deepEqual(scope.unmatchedExclusions, [
    "Đừng viết phần thanh toán nhé",
  ]);
  const none = matchScope(
    segments,
    parseRulesFile("## Module cần viết\n- Payments"),
    "srs",
  );
  assert.equal(none.selected.length, 4);
  assert.deepEqual(none.unmatched, ["Payments"]);
});

test("rule bị cách ly không để lại tên module hay kỹ thuật suy ra từ nó", () => {
  const rules = parseRulesFile(
    "## Kỹ thuật\n- Giá trị biên\n## Module cần viết\n- Bí danh: 3.2\n- Loans\n## Module không viết\n- Reports",
  );
  const effective = effectiveRules(rules, ["KT-01", "PV-01", "NT-01"]);
  assert.deepEqual(
    effective.modules.map((module) => module.name),
    ["Loans"],
  );
  assert.deepEqual(effective.excludedModules, []);
  assert.equal(effective.techniques.length, 6);
  assert.deepEqual(
    effective.items.map((item) => item.id),
    ["PV-02"],
  );
});
