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
  assert.match(warn("Điểm tổng kết là 6,83", "", inputs), /không kèm phép tính/);
  assert.match(
    warn("Điểm tổng kết là 6,83", "cộng lại chia mười", inputs),
    /không kiểm được/,
  );
  // Numbers the user typed, small counts and plain results need no sum.
  assert.equal(warn("Lưu điểm 10, tạo 1 dòng lịch sử", "", "điểm 10"), "");
  assert.equal(warn("Hệ thống từ chối và không lưu", "", inputs), "");
});
