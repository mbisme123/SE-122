import type { GenerationFacts } from "../../src/contracts/ai.ts";
import type {
  ObservedTurn,
  RetrievalStatus,
  TurnRaw,
} from "../../src/modules/evaluation/domain/turn-outcome.ts";

/** What one AI turn did, reset before the next one starts. */
export type TurnProbe = {
  facts: GenerationFacts | null;
  retrieval: RetrievalStatus;
  /** The last prompt estimate was over the input limit. */
  overBudget: boolean;
  /** The provider reported more tokens than a call may use. */
  overReported: boolean;
};

export function newProbe(): TurnProbe {
  return {
    facts: null,
    retrieval: "not_applicable",
    overBudget: false,
    overReported: false,
  };
}

export function rawOf(probe: TurnProbe, httpStatus?: number | null): TurnRaw {
  return {
    retrievalStatus: probe.retrieval,
    httpStatus: probe.facts?.httpStatus ?? httpStatus ?? null,
    finishReason: probe.facts?.finishReason ?? null,
    adapterErrorCode: probe.facts?.errorCode ?? null,
    adapterReason: probe.facts?.reason ?? null,
    declaredStatus: probe.facts?.declaredStatus ?? null,
  };
}

/** A retrieval the app blocked or lost decides the turn before any reply. */
export function retrievalCode(probe: TurnProbe): string | null {
  if (probe.retrieval === "blocked") return "injection_detected";
  return probe.retrieval === "failed" ? "retrieval_failed" : null;
}

/**
 * The user has the model's words. Chat replaces an over-budget answer with a
 * fixed sentence; the other flows have no such check and show it.
 */
export function reachedUser(turns: readonly ObservedTurn[]): boolean {
  return turns.some(
    (turn) =>
      turn.outcome === "delivered" ||
      (turn.errorCode === "budget_after_reply" && turn.kind !== "chat_answer"),
  );
}
