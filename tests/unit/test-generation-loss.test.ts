import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptCases,
  acceptRequirements,
  segmentCode,
  segmentSource,
  type SourceLine,
} from "../../src/modules/test-generation/public.ts";

const line = (text: string, hidden = ""): SourceLine => ({
  text,
  headingLevel: null,
  hidden,
  line: 1,
  page: null,
});
const LONE = /\p{Cs}/u;

test("cắt đoạn không chẻ đôi một ký tự, nhãn cũng vậy", () => {
  const text = `${"a".repeat(3999)}😀${"b".repeat(4000)}`;
  for (const segments of [
    segmentSource([line(text)]),
    segmentCode([line(text)], "x.ts"),
    segmentSource([line(`${"n".repeat(299)}😀`), line("nội dung")]),
  ])
    for (const segment of segments) {
      assert.ok(!LONE.test(segment.text) && !LONE.test(segment.label));
      assert.ok(segment.text.length <= 4000);
    }
  assert.equal(
    segmentSource([line(text)])
      .map((s) => s.text)
      .join(""),
    text,
  );
});

test("chữ ẩn bị cắt thì đoạn được đánh dấu", () => {
  const [long] = segmentSource([line("chữ", "h".repeat(5000))]);
  assert.equal(long!.hiddenText.length, 4000);
  assert.equal(long!.hiddenCut, true);
  assert.equal(segmentSource([line("chữ", "h")])[0]!.hiddenCut, false);
});

const segments = [{ ref: "S001", text: "Trường này bắt buộc nhập. Câu khác." }];
const requirement = (module: string, quote: string) => ({
  segmentId: "S001",
  module,
  statement: "Trường bắt buộc",
  quote,
});

test("khử trùng xét cả module và câu trích", () => {
  const result = acceptRequirements(
    [
      requirement("A", "Trường này bắt buộc"),
      requirement("B", "Trường này bắt buộc"),
      requirement("A", "bắt buộc nhập."),
      requirement("A", "Trường này bắt buộc"),
    ],
    segments,
    ["A", "B"],
    "B3",
  );
  assert.equal(result.accepted.length, 3);
  assert.equal(result.rejected.duplicate, 1);
});

test("trường quá dài bị cắt thì nêu rõ; case khác kết quả được giữ", () => {
  const long = `${"x".repeat(1998)}😀😀`;
  const base = {
    requirementId: "YC-001",
    title: "Tên",
    technique: "boundary",
    ruleIds: [],
    preconditions: "",
    steps: Array.from({ length: 33 }, (_, i) => `Bước ${i}`),
    testData: "1",
    expected: long,
    note: "Ghi chú",
    quote: "Trường này bắt buộc",
  };
  const result = acceptCases(
    [base, { ...base, expected: "Khác" }],
    {
      requirements: [{ code: "YC-001", segmentRef: "S001" }],
      segments,
      ruleIds: [],
      techniques: ["boundary"],
      maxCasesPerRequirement: 5,
    },
    "B3",
  );
  assert.equal(result.accepted.length, 2);
  const [first] = result.accepted;
  assert.ok(first!.expected.length <= 2000 && first!.expected.endsWith("…"));
  assert.ok(!LONE.test(first!.expected));
  assert.match(first!.note, /Ghi chú[\s\S]*kết quả mong đợi[\s\S]*3 bước/);
  const cut = acceptRequirements(
    [
      {
        ...requirement("A", "Trường này bắt buộc"),
        statement: "y".repeat(1200),
      },
    ],
    segments,
    ["A"],
    "B3",
  ).accepted[0]!;
  assert.ok(cut.statement.length <= 1000);
  assert.match(cut.statement, /đã cắt vì quá dài/);
});

test("hai case chỉ khác điều kiện trước đều được giữ", () => {
  const base = {
    requirementId: "YC-001",
    title: "Tên",
    technique: "boundary",
    ruleIds: [],
    preconditions: "Thẻ còn hạn",
    steps: ["Mượn"],
    testData: "1",
    expected: "Được",
    note: "",
    quote: "Trường này bắt buộc",
  };
  const result = acceptCases(
    [base, { ...base, preconditions: "Thẻ hết hạn" }, base],
    {
      requirements: [{ code: "YC-001", segmentRef: "S001" }],
      segments,
      ruleIds: [],
      techniques: ["boundary"],
      maxCasesPerRequirement: 5,
    },
    "B3",
  );
  assert.equal(result.accepted.length, 2);
  assert.equal(result.rejected.duplicate, 1);
});

test("ca giữ chỗ, kết quả mong đợi chỉ lặp lại tên, bị loại", () => {
  // Seen with a real model: title "TEST", expected "TEST".
  const result = acceptCases(
    [
      {
        requirementId: "YC-001",
        title: "TEST",
        technique: "boundary",
        ruleIds: [],
        preconditions: "",
        steps: ["TEST"],
        testData: "",
        expected: "test",
        note: "",
        quote: "Trường này bắt buộc",
      },
    ],
    {
      requirements: [{ code: "YC-001", segmentRef: "S001" }],
      segments,
      ruleIds: [],
      techniques: ["boundary"],
      maxCasesPerRequirement: 5,
    },
    "B3",
  );
  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.missing_field, 1);
});

test("tên trùng kết quả mong đợi nhưng không phải chữ giữ chỗ thì giữ, kèm cảnh báo", () => {
  const text = "Không cho mượn khi thẻ đã hết hạn.";
  const one = {
    requirementId: "YC-001",
    title: text,
    technique: "boundary",
    ruleIds: [],
    preconditions: "",
    steps: ["Mở phiếu mượn bằng thẻ hết hạn"],
    testData: "",
    expected: text,
    note: "",
    quote: "Trường này bắt buộc",
  };
  const context = {
    requirements: [{ code: "YC-001", segmentRef: "S001" }],
    segments,
    ruleIds: [],
    techniques: ["boundary" as const],
    maxCasesPerRequirement: 10,
  };
  const kept = acceptCases([one], context, "B3");
  assert.equal(kept.accepted.length, 1);
  assert.match(kept.accepted[0]!.note, /trùng tên test case/);
  for (const expected of ["TODO", "N/A", "...", "-", "string", "test."]) {
    const dropped = acceptCases([{ ...one, expected }], context, "B3");
    assert.equal(dropped.accepted.length, 0, expected);
    assert.equal(dropped.rejected.missing_field, 1, expected);
  }
});
