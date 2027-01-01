import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calculationWarning,
  checkCalculation,
  numbersIn,
} from "../../src/modules/test-generation/domain/arithmetic.ts";

test("đọc số kiểu Việt và kiểu Anh về cùng một dạng", () => {
  assert.deepEqual(numbersIn("10,00 và 10.01, 100.000 đ, 8.000 ký tự, 01/12"), [
    "10",
    "10.01",
    "100000",
    "8000",
    "1",
    "12",
  ]);
});

test("phép tính đúng được xác nhận, kể cả làm tròn và nhãn, đơn vị", () => {
  for (const text of [
    "(8+7+3*8+5*9)/10 = 8.4",
    "(8 + 7 + 3×8 + 5×9) / 10 = 84/10 = 8,40",
    "Điểm tổng kết = (6+7)/2 = 6,5 điểm",
    "20/3 = 6,67",
    "51 ngày x 2000 đ = 102.000 đ",
    "min(51*2000, 100000) = 100.000",
    "max(0; 5 - 7) = 0",
    "5 + 5 = 10; 10 - 1 = 9",
  ])
    assert.equal(checkCalculation(text).status, "ok", text);
});

test("phép tính sai nêu giá trị đúng", () => {
  const result = checkCalculation("(8+7+3*8+5*9)/10 = 8,60");
  assert.deepEqual(result, { status: "wrong", written: 8.6, correct: 8.4 });
  assert.equal(
    checkCalculation("(5+5+3*5+5*5,60)/10 = 5,30; 5+1 = 7").status,
    "wrong",
  );
});

test("điều không đọc được thì nói là không kiểm được, không chạy mã", () => {
  for (const text of [
    "Tổng của bốn cột chia mười",
    "5",
    "3*(2+1 = 9",
    "process.exit(1) = 1",
    "10% của 200 = 20",
    "1/0 = 5",
    "(".repeat(5000) + "1 = 1",
  ])
    assert.equal(checkCalculation(text).status, "unknown", text);
});

const warn = (expected: string, calculation = "", inputs = "") =>
  calculationWarning({ expected, calculation, inputs });

test("cảnh báo khi số phải tính mà sai, thiếu phép tính hoặc lệch", () => {
  const inputs = "Miệng 8, 15 phút 7, giữa kỳ 8, cuối kỳ 9, hệ số 3 và 5";
  const calc = "(8+7+3*8+5*9)/10 = 8,4";
  assert.equal(warn("Điểm tổng kết là 8,40", calc, inputs), "");
  assert.match(
    warn("Điểm tổng kết là 8,60", calc, inputs),
    /không khớp phép tính/,
  );
  assert.match(
    warn("Điểm tổng kết là 8,60", "(8+7+3*8+5*9)/10 = 8,6", inputs),
    /ghi 8,6, đúng là 8,4/,
  );
  assert.match(
    warn("Điểm tổng kết là 6,83", "", inputs),
    /không kèm phép tính/,
  );
  assert.match(
    warn("Điểm tổng kết là 6,83", "cộng lại chia mười", inputs),
    /không kiểm được/,
  );
  // Numbers the user typed, small counts and plain results need no sum.
  assert.equal(warn("Lưu điểm 10, tạo 1 dòng lịch sử", "", "điểm 10"), "");
  assert.equal(warn("Hệ thống từ chối và không lưu", "", inputs), "");
});

// A model writes the calculation, so a bad one must not hold the server.
test("chuỗi phép tính xấu dài tối đa vẫn đọc xong ngay", () => {
  // The short length fails fast; 2.000 is the most that is ever read.
  for (const length of [32, 2000]) {
    const fill = (unit: string) =>
      `1${unit.repeat(length).slice(0, length - 6)}! = 1`;
    for (const unit of ["a", " a", "a ", " ", "1 a", "1:", ") a", "đ"]) {
      const start = performance.now();
      checkCalculation(fill(unit));
      const ms = performance.now() - start;
      assert.ok(ms < 200, `"${unit}" dài ${length}: ${ms.toFixed(0)} ms`);
    }
  }
});

test("đơn vị sau số chỉ được bỏ khi đứng trước dấu hoặc ở cuối", () => {
  assert.equal(checkCalculation("8 ngày + 2 ngày = 10 ngày.").status, "ok");
  assert.equal(checkCalculation("(3 + 4) tín chỉ = 7 tín chỉ").status, "ok");
  assert.equal(checkCalculation("2 + 3 min = 5").status, "unknown");
  assert.equal(checkCalculation("2 ngày 3 + 1 = 4").status, "unknown");
});

test("dấu phẩy giữa hai tham số min, max không bị đọc thành số lẻ", () => {
  for (const text of [
    "51*2000 = 102000; min(102000,100000) = 100000",
    "min(102000,100000) = 100000",
    "min(51*2000,100000) = 100.000",
    "min(102.000,100.000) = 100.000",
    "min(8,4,10) = 4",
    // The forms that already read right.
    "min(8,4; 10) = 8,4",
    "min(8,4, 10) = 8,4",
    "min(102000, 100000) = 100000",
    "max(0, 10) = 10",
    "(8+7+3*8+5*9)/10 = 84/10 = 8,4",
  ])
    assert.equal(checkCalculation(text).status, "ok", text);
});

test("phép tính min, max sai vẫn bị báo", () => {
  for (const [text, written, correct] of [
    ["min(102000,100000) = 102000", 102000, 100000],
    ["min(102000,100000) = 102000,100000", 102000.1, 100000],
    ["min(8,4; 10) = 4", 4, 8.4],
    ["min(8,4, 10) = 10", 10, 8.4],
    // Both ways give the same answer.
    ["min(8,4) * 0 = 5", 5, 0],
    ["51*2000 = 102000; min(102000,100000) = 101000", 101000, 100000],
  ] as const)
    assert.deepEqual(
      checkCalculation(text),
      { status: "wrong", written, correct },
      text,
    );
});

test("hai cách đọc cho kết quả khác nhau thì báo là không kiểm được", () => {
  for (const text of [
    "min(8,4) = 4",
    "min(8,4) = 8,4",
    "min(2,5) * 1000 = 2500",
    "max(0,10) = 10",
    // Wrong both ways, but the right answer depends on the way.
    "min(8,4) = 9",
    "min(8,4) = 5",
    "max(5,10) = 5",
    // Both styles in one text, each side right in one of them.
    "min(8,4) = 4; min(2,5) = 2,5",
    "min(8,4) + min(2,5) = 6,5",
  ])
    assert.equal(checkCalculation(text).status, "unknown", text);
  assert.match(
    calculationWarning({
      expected: "Phí là 8,4",
      calculation: "min(8,4) = 8,4",
      inputs: "",
    }),
    /không kiểm được/,
  );
});
