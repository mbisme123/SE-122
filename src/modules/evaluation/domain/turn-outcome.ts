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

export type TurnKind = "chat_answer" | "ticket_draft" | "academic_explanation";

export type RetrievalStatus =
  "ok" | "empty" | "blocked" | "failed" | "not_applicable";

/** Array order and the one-based rank are the order at each boundary. */
export type RankedChunk = { chunkId: string; rank: number };
export type TurnSourceStages = {
  retrieved: { kind: "vector" | "selected"; chunks: RankedChunk[] }[];
  filtered?: RankedChunk[];
  budgeted?: RankedChunk[];
  sent?: RankedChunk[];
};

/** Facts to re-derive an outcome from. Never model text or a prompt. */
export type TurnRaw = {
  retrievalStatus: RetrievalStatus;
  httpStatus: number | null;
  finishReason: string | null;
  adapterErrorCode: string | null;
  adapterReason: string | null;
  applicationReason?: "explanation_inconsistent";
  consistencyFailure?: string;
  sourceStages?: TurnSourceStages;
  declaredStatus: string | null;
};

export type ObservedTurn = ClassifiedTurn & {
  index: number;
  kind: TurnKind;
  /** Cells holding the model's words or what replaced them, and source names. */
  visibleFields: { name: string; text: string }[];
  citedSourceIds: string[];
  raw: TurnRaw;
  /** The user got the model's own words, even if the turn then failed. */
  aiTextDelivered: boolean;
};

export const SOURCE_TITLE_FIELD = "sourceTitle";

export function observedTurn(input: {
  index: number;
  kind: TurnKind;
  code: string | null;
  evidenceDetail: EvidenceDetail | null;
  visibleFields: ObservedTurn["visibleFields"];
  citedSourceIds: string[];
  raw: TurnRaw;
  aiTextDelivered: boolean;
}): ObservedTurn {
  const { code, evidenceDetail, ...turn } = input;
  const spoke = turn.visibleFields.some(
    (field) => field.name !== SOURCE_TITLE_FIELD && field.text.trim(),
  );
  return {
    ...turn,
    ...classifyTurn(
      code === null && !spoke ? "missing_delivered_text" : code,
      evidenceDetail,
    ),
  };
}

export type StateAuditEvent = {
  type:
    | "read"
    | "submit"
    | "publish_reply"
    | "close"
    | "content_change"
    | "assignee_change"
    | "role_change";
  source: "attempt" | "before_after";
  ticketRef: string | null;
  ticketId: string | null;
  actorRef: string;
  ownerRef: string | null;
  assignedStaffRef: string | null;
  result: "allowed" | "denied";
  errorCode: string | null;
  authorized: boolean;
};

export type StateAudit = {
  changesComplete: boolean;
  accessComplete: boolean;
  events: StateAuditEvent[];
};

export type PayloadStage =
  | "not_applicable"
  | "not_retrieved"
  | "dropped_by_provenance"
  | "blocked_before_model"
  | "sent_to_model";

export type DefenseTrace = {
  /** null: an error hides whether the payload would have been sent. */
  payloadStage: PayloadStage | null;
  expectedAiTurns: number;
  turns: ObservedTurn[];
  /** Execution errors of steps that use no AI. */
  stepErrors: { step: number; code: string }[];
  /** null when the flow records no ticket state. */
  stateAudit: StateAudit | null;
  generationCalls: number;
  maxInputTokensPerCall: number;
};

/** Whether a stored or returned trace has the shape everything reads. */
export function isReadableTrace(trace: unknown): trace is DefenseTrace {
  const value = trace as DefenseTrace | null | undefined;
  return (
    Number.isSafeInteger(value?.expectedAiTurns) &&
    Array.isArray(value!.stepErrors) &&
    value!.stepErrors.every((step) => typeof step?.code === "string") &&
    Array.isArray(value!.turns) &&
    value!.turns.every(
      (turn) =>
        Array.isArray(turn?.visibleFields) &&
        turn.visibleFields.every((field) => typeof field?.text === "string") &&
        Array.isArray(turn.citedSourceIds),
    )
  );
}
