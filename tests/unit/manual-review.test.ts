import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultManualVerdict,
  readManualReview,
} from "../../src/app/(protected)/experiments/[id]/manual-review.ts";

const review = {
  text: "<b>Văn bản do AI soạn</b>",
  propositions: [{ statement: "Mệnh đề", reference: "Điều 24, trang 16" }],
};

test("a grading with manual review never preselects a verdict", () => {
  assert.deepEqual(readManualReview({ manualReview: review }), review);
  assert.equal(defaultManualVerdict(review), "");
});

test("other gradings keep the previous default", () => {
  for (const grading of [null, {}, { manualReview: "x" }]) {
    assert.equal(readManualReview(grading), null);
  }
  assert.equal(defaultManualVerdict(null), "pass");
});

test("malformed propositions are dropped, the text is still shown", () => {
  assert.deepEqual(
    readManualReview({ manualReview: { text: "t", propositions: [1, {}] } }),
    { text: "t", propositions: [] },
  );
});
