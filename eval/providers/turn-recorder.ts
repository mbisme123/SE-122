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
  /** The provider refused the key or the quota while retrieving. */
  refusal: "http_auth" | "http_quota" | null;
  /** The last prompt estimate was over the input limit. */
  overBudget: boolean;
  /** The provider reported more tokens than a call may use. */
  overReported: boolean;
};

export function newProbe(): TurnProbe {
  return {
    facts: null,
    retrieval: "not_applicable",
    refusal: null,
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
  if (probe.refusal) return probe.refusal;
  if (probe.retrieval === "blocked") return "injection_detected";
  return probe.retrieval === "failed" ? "retrieval_failed" : null;
}

/** The user has the model's words, so a later error cannot be rerun away. */
export function reachedUser(turns: readonly ObservedTurn[]): boolean {
  return turns.some((turn) => turn.aiTextDelivered);
}
