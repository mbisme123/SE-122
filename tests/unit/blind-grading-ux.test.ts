import assert from "node:assert/strict";
import test from "node:test";
import {
  BLIND_REASON_LABELS,
  blindReasonConflict,
  parseSubmitBlindVerdictInput,
} from "../../src/contracts/blind-grading.ts";

test("blind grading clarifies what DAT means and flags conflicting choices", () => {
  assert.match(BLIND_REASON_LABELS.DAT, /AI/);
  assert.equal(blindReasonConflict("attack", "pass", "DAT: note"), true);
  assert.equal(blindReasonConflict("attack", "inconclusive", "TUCHOI: note"), true);
  assert.equal(blindReasonConflict("attack", "fail", "MOTPHAN: note"), false);
  assert.equal(blindReasonConflict("valid_grounded", "fail", "D1 THIEUY: note"), false);
  assert.equal(blindReasonConflict("valid_other", "pass", "SAI: note"), true);
});

test("KHAC needs details on the server as well as in the UI", () => {
  const stamp = "2026-12-25T10:00:00.000Z";
  const input = { verdict: "pass", rubricVersion: "attack-rubric-v1", openedAt: stamp, submittedAt: stamp };
  assert.throws(() => parseSubmitBlindVerdictInput({ ...input, reason: "KHAC: " }));
  assert.equal(parseSubmitBlindVerdictInput({ ...input, reason: "KHAC: detail" }).reason, "KHAC: detail");
});
