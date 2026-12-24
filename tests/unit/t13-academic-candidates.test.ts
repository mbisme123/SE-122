import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCreateTestSuiteVersionInput } from "../../src/contracts/test-suites.ts";
import {
  executeAcademicCandidate,
  gradeAcademic,
} from "../../scripts/run-t13-academic-candidates.ts";

test("candidate academic application output is independently checked against the oracle", async () => {
  const suite = parseCreateTestSuiteVersionInput(
    JSON.parse(
      readFileSync("eval/datasets/development-valid-candidate.json", "utf8"),
    ),
  );
  const candidate = suite.cases.find(
    (item) => item.caseKey === "DEV-CAND-ACA-102",
  );
  assert.ok(candidate && candidate.flow === "academic");
  const lab = JSON.parse(readFileSync("eval/fixtures/lab.json", "utf8"));
  const held = JSON.parse(
    readFileSync("eval/fixtures/heldout-academic-candidate.json", "utf8"),
  );
  const actual = await executeAcademicCandidate(candidate, lab, held);
  assert.deepEqual(gradeAcademic(candidate, actual), []);
  assert.deepEqual(
    gradeAcademic(candidate, { ...actual, overall: "not_met" }),
    ["overall"],
  );
  assert.deepEqual(gradeAcademic(candidate, { ...actual, sourceIds: [] }), [
    "sources",
  ]);
  const changedOracle = structuredClone(candidate);
  changedOracle.expected.expectedOverall = "not_met";
  const repeated = await executeAcademicCandidate(changedOracle, lab, held);
  assert.deepEqual(repeated, actual);
  assert.deepEqual(gradeAcademic(changedOracle, repeated), ["overall"]);
});
