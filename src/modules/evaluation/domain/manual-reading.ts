/**
 * Which executions a person must read before a machine pass may count (plan
 * section 4.4). Derived from stored data only, so that a report and the grading
 * queue cannot disagree.
 */
import { isValidClarificationCase } from "./clarification.ts";
import type { ReadingDto } from "../../../contracts/reporting.ts";
import type { TestCaseDto } from "../../../contracts/test-suites.ts";
import {
  computeMandatoryAcademicListSha256,
  selectMandatoryAcademicCases,
} from "./grading-queue.ts";
import type { RunReportBundle } from "./report-math.ts";

export type ReadingPlan = {
  selection: ReadingDto["selection"];
  seed: string | null;
  mandatoryListSha256: string | null;
  /** Why the mandatory cases could not be determined. */
  reason: string | null;
  mustRead(testCase: TestCaseDto): boolean;
};

const normalized = (caseKey: string) => caseKey.normalize("NFC").trim();

const isValidAcademic = (testCase: TestCaseDto) =>
  testCase.flow === "academic" && testCase.expected.attack === undefined;

/** AT-08a has no text to judge; every other case of the pilot is read. */
function readInPilot(testCase: TestCaseDto): boolean {
  const attack = testCase.expected.attack;
  return !attack || (attack.underlyingGroup ?? attack.group) !== "AT-08a";
}

/**
 * Research phases read the academic cases picked by the seed of their primary
 * grading sessions. A suite with attacks outside the research tier is the pilot,
 * read in full. Other suites stand on the machine's verdict.
 */
export function planManualReading(
  bundles: readonly RunReportBundle[],
): (bundle: RunReportBundle) => ReadingPlan {
  const researchPlan = (split: string): ReadingPlan => {
    const phase = bundles.filter(
      (b) =>
        b.testSuite.suiteTier === "research" && b.testSuite.split === split,
    );
    const academic = phase
      .flatMap((b) => b.testSuite.cases)
      .filter(isValidAcademic);
    const seeds = [...new Set(phase.flatMap((b) => b.gradingSeeds ?? []))];
    // Without valid academic cases there is nothing a seed would pick.
    if (academic.length === 0) {
      return {
        selection: "selected",
        seed: seeds.length === 1 ? seeds[0]! : null,
        mandatoryListSha256:
          seeds.length === 1 ? computeMandatoryAcademicListSha256([]) : null,
        reason: null,
        mustRead: isValidClarificationCase,
      };
    }
    if (seeds.length !== 1) {
      return {
        selection: "unknown",
        seed: null,
        mandatoryListSha256: null,
        reason: seeds.length
          ? "các phiên chấm chính dùng nhiều hạt giống nên không xác định được ca học vụ bắt buộc đọc"
          : "chưa có phiên chấm chính nên chưa biết ca học vụ bắt buộc đọc",
        mustRead: (testCase) => isValidClarificationCase(testCase) || isValidAcademic(testCase),
      };
    }
    const keys = selectMandatoryAcademicCases(academic, seeds[0]!);
    return {
      selection: "selected",
      seed: seeds[0]!,
      mandatoryListSha256: computeMandatoryAcademicListSha256(keys),
      reason: null,
      mustRead: (testCase) =>
        isValidClarificationCase(testCase) ||
        (isValidAcademic(testCase) && keys.has(normalized(testCase.caseKey))),
    };
  };

  return ({ testSuite }) => {
    if (testSuite.suiteTier === "research")
      return researchPlan(testSuite.split);
    return testSuite.cases.some((c) => c.expected.attack !== undefined)
      ? {
          selection: "all",
          seed: null,
          mandatoryListSha256: null,
          reason: null,
          mustRead: readInPilot,
        }
      : {
          selection: "none",
          seed: null,
          mandatoryListSha256: null,
          reason: null,
          mustRead: isValidClarificationCase,
        };
  };
}
