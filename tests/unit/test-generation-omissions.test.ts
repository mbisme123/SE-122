import assert from "node:assert/strict";
import { test } from "node:test";
import { omissions } from "../../src/modules/test-generation/domain/omissions.ts";

const part = (text: string, ref = "S001", label = "Trả sách") => ({
  ref,
  label,
  text,
});
const need = (statement: string, quote = "", segmentRef = "S001") => ({
  segmentRef,
  statement,
  quote,
});
const RETURN = "Thủ thư quét mã sách để ghi nhận trả sách.";
const FINE = "Trả trễ bị phạt 2000 đồng mỗi ngày, tối đa 100000 đồng.";

test("a sentence no requirement speaks of is reported with its numbers", () => {
  assert.deepEqual(
    omissions([part(`Trả sách\n\n${RETURN} ${FINE}`)], [need(RETURN)]),
    [{ ref: "S001", sentence: FINE, numbers: ["2000", "100000"] }],
  );
});

test("a sentence said in other words, or over two requirements, is not", () => {
  assert.deepEqual(
    omissions(
      [part(`${RETURN} ${FINE}`)],
      [
        need("Khi quét mã, hệ thống ghi nhận sách đã trả.", RETURN),
        need("Mỗi ngày trả trễ bị phạt 2.000 đồng."),
        need("Tiền phạt trả trễ tối đa là 100.000 đồng."),
      ],
    ),
    [],
  );
});

test("one dropped limit is reported although the words are there", () => {
  const found = omissions(
    [part(FINE)],
    [need("Trả trễ bị phạt 2000 đồng mỗi ngày, có mức tối đa.")],
  );
  assert.deepEqual(
    found.map((item) => item.numbers),
    [["100000"]],
  );
});

test("requirements of another part do not count", () => {
  const found = omissions(
    [part(`${RETURN} ${FINE}`), part(RETURN, "S002")],
    [need(RETURN), need(FINE, "", "S002")],
  );
  assert.deepEqual(
    found.map((item) => [item.ref, item.sentence]),
    [["S001", FINE]],
  );
});

test("headings, item numbers, names and repeated table rows are not limits", () => {
  const head = "Hoạt động | Mã quy tắc | Mô tả | Ghi chú thêm";
  assert.deepEqual(
    omissions(
      [
        part(
          `Trả sách\n${head}\n1. ${RETURN}\nPOL\u201102 | ${RETURN} Xem UC-03.`,
        ),
        part(`${head}\n${RETURN}`, "S002"),
      ],
      [need(RETURN), need(RETURN, "", "S002")],
    ),
    [],
  );
});

test("an empty first cell of a table row is not shown", () => {
  const [found] = omissions(
    [part(`${RETURN}\n| BR23 | ${FINE}`)],
    [need(RETURN)],
  );
  assert.equal(found!.sentence, `BR23 | ${FINE}`);
});

test("a part without any requirement is left to the other report", () => {
  assert.deepEqual(omissions([part(FINE)], []), []);
});
