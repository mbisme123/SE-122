import assert from "node:assert/strict";
import { test } from "node:test";
import {
  editedCase,
  ownNote,
} from "../../src/modules/test-generation/domain/case-edit.ts";

const fields = {
  title: "Đủ bốn cột thì có tổng kết",
  preconditions: "",
  steps: ["Nhập bốn cột điểm"],
  testData: "8, 7, 8, 9",
  expected: "Tổng kết là 8,40",
  note: "Phép tính: (8+7+3*8+5*9)/10 = 8,4",
  technique: "boundary",
};
const context = {
  techniques: ["boundary", "equivalence"] as const,
  segmentText: "Tổng kết = (miệng + 15 phút + 3 × giữa kỳ + 5 × cuối kỳ) / 10.",
  ruleTexts: ["Điểm từ 0 đến 10, tối đa 2 chữ số thập phân cho mỗi cột."],
};
const edit = (change: Partial<typeof fields>) =>
  editedCase({ ...fields, ...change }, context);

test("cảnh báo được tính lại theo đúng nội dung người dùng sửa", () => {
  assert.equal(edit({}).note, fields.note);
  assert.match(
    edit({ note: "Phép tính: (8+7+3*8+5*9)/10 = 8,6" }).note,
    /\nCần kiểm tra lại số: phép tính ghi 8,6, đúng là 8,4\.$/,
  );
  assert.match(
    edit({ expected: context.ruleTexts[0]!, note: "" }).note,
    /chép nguyên câu quy tắc/,
  );
  assert.match(
    edit({ expected: fields.title, note: "" }).note,
    /trùng tên test case/,
  );
});

test("ghi chú riêng của người dùng không bị coi là cảnh báo", () => {
  const mine = "Cần xem lại: hỏi giảng viên.\nĐã bỏ qua bước đăng nhập.";
  assert.equal(ownNote(mine), mine);
  assert.equal(
    ownNote(`${mine}\nCần xem lại: kết quả mong đợi trùng tên test case.`),
    mine,
  );
});

test("người dùng gõ câu giống cảnh báo thì vẫn được giữ", () => {
  const mine =
    "Cần xem lại: kết quả mong đợi trùng tên test case.\nĐã bỏ 2 bước sau bước 30.";
  const kept = edit({ note: mine, expected: "Hiện tổng kết" });
  assert.equal(kept.note, mine);
  assert.equal(kept.ownNote, mine);
  // The program's own warnings are worked out again and come after.
  const warned = edit({ note: "Hỏi lại.", expected: fields.title });
  assert.equal(warned.ownNote, "Hỏi lại.");
  assert.equal(
    warned.note,
    "Hỏi lại.\nCần xem lại: kết quả mong đợi trùng tên test case.",
  );
});

test("dữ liệu sửa được cắt khoảng trắng, che bí mật và bỏ ký tự điều khiển", () => {
  const saved = edit({
    title: "  Đăng nhập\u0000  ",
    steps: [" Mở trang ", "  ", "Bấm nút"],
    testData: "password: Matkhau@123",
  });
  assert.equal(saved.title, "Đăng nhập");
  assert.deepEqual(saved.steps, ["Mở trang", "Bấm nút"]);
  assert.equal(saved.testData, "password: [ĐÃ CHE]");
});

test("trống, quá dài hoặc kỹ thuật ngoài rules thì từ chối", () => {
  for (const change of [
    { title: " " },
    { title: "a".repeat(301) },
    { expected: "" },
    { expected: "a".repeat(2001) },
    { preconditions: "a".repeat(2001) },
    { testData: "a".repeat(2001) },
    { note: "a".repeat(3001) },
    { steps: [" "] },
    { steps: Array<string>(31).fill("x") },
    { steps: ["a".repeat(1001)] },
    { technique: "use_case" },
    // Too long as typed, though hiding the key would make it short.
    { title: `sk-${"a".repeat(400)}` },
    { testData: `sk-${"a".repeat(3000)}` },
    { note: `sk-${"a".repeat(4000)}` },
    { steps: [`sk-${"a".repeat(1500)}`] },
  ])
    assert.throws(() => edit(change), { code: "INVALID_INPUT" });
});
