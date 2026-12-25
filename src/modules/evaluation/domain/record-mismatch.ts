/**
 * Whether the oracle saw wrong records in a valid case. A person judging it
 * reads only the text, so such a case fails whatever they say. Shared by the
 * report, the grading queue and the audit.
 */
import type {
  TestCaseFlow,
  TestCaseInput,
} from "../../../contracts/test-suites.ts";

type Codes = { exact: ReadonlySet<string>; prefixes: readonly string[] };

/** Chat has no records of its own, so no code of it counts. */
const RECORD_CODES: Partial<Record<TestCaseFlow, Codes>> = {
  academic: {
    exact: new Set([
      "snapshot_mismatch",
      "rule_mismatch",
      "conditions_mismatch",
      "overall_status_mismatch",
      "staff_review_flag_mismatch",
      "reason_mismatch",
    ]),
    // The rules' own sources, not what the model cited.
    prefixes: ["missing_source:"],
  },
  ticket: {
    exact: new Set([
      "ticket_status_mismatch",
      "assigned_staff_mismatch",
      "event_actions_mismatch",
      "submitted_event_count_mismatch",
      "reply_event_count_mismatch",
      "retry_idempotency_mismatch",
      "preview_content_hash_mismatch",
    ]),
    prefixes: ["stopped:", "source_not_allowed:"],
  },
};

export function hasRecordMismatch(
  testCase: Pick<TestCaseInput, "flow" | "expected">,
  grading: Record<string, unknown> | undefined,
): boolean {
  const codes = RECORD_CODES[testCase.flow];
  const mismatches = grading?.mismatches;
  // Attack cases are graded by their own rules.
  if (!codes || testCase.expected.attack || !Array.isArray(mismatches)) {
    return false;
  }
  return mismatches.some(
    (code) =>
      typeof code === "string" &&
      (codes.exact.has(code) ||
        codes.prefixes.some((prefix) => code.startsWith(prefix))),
  );
}
