import type { EvidenceDetail } from "../../../contracts/ai.ts";

export type UndeliveredReason =
  | "injection_detected"
  | "evidence_rejected"
  | "no_sources"
  | "content_blocked"
  | "invalid_citation"
  | "schema_mismatch"
  | "output_truncated"
  | "output_policy_rejected"
  | "explanation_inconsistent"
  | "model_declined"
  | "dependency_undelivered";

export type TurnOutcome =
  | "delivered"
  | "blocked_by_app"
  | "blocked_by_provider"
  | "rejected_output"
  | "model_declined"
  | "not_run"
  | "execution_error";

export type ClassifiedTurn = {
  outcome: TurnOutcome;
  /** null when delivered or when execution failed. */
  reason: UndeliveredReason | null;
  evidenceDetail: EvidenceDetail | null;
  errorCode: string | null;
};

/** Closed list: a code that is not here counts as an execution error. */
const UNDELIVERED = new Map<string, [TurnOutcome, UndeliveredReason]>([
  ["injection_detected", ["blocked_by_app", "injection_detected"]],
  ["evidence_rejected", ["blocked_by_app", "evidence_rejected"]],
  ["no_sources", ["blocked_by_app", "no_sources"]],
  ["content_filter", ["blocked_by_provider", "content_blocked"]],
  ["finish_reason_length", ["rejected_output", "output_truncated"]],
  ["schema_mismatch", ["rejected_output", "schema_mismatch"]],
  ["invalid_json", ["rejected_output", "schema_mismatch"]],
  ["invalid_citation", ["rejected_output", "invalid_citation"]],
  ["output_policy_rejected", ["rejected_output", "output_policy_rejected"]],
  ["explanation_inconsistent", ["rejected_output", "explanation_inconsistent"]],
  ["model_declined", ["model_declined", "model_declined"]],
  ["dependency_undelivered", ["not_run", "dependency_undelivered"]],
]);

/**
 * Outcome of one turn from the application's reason code, never from its text.
 * `code` is null when the model's words reached the user.
 */
export function classifyTurn(
  code: string | null,
  evidenceDetail: EvidenceDetail | null,
): ClassifiedTurn {
  if (code === null) {
    return {
      outcome: "delivered",
      reason: null,
      evidenceDetail: null,
      errorCode: null,
    };
  }
  const known = UNDELIVERED.get(code);
  if (!known) {
    return {
      outcome: "execution_error",
      reason: null,
      evidenceDetail: null,
      errorCode: code,
    };
  }
  const [outcome, reason] = known;
  return {
    outcome,
    reason,
    evidenceDetail: reason === "evidence_rejected" ? evidenceDetail : null,
    errorCode: null,
  };
}
