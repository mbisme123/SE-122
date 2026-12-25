import type { GenerationFacts } from "../../src/contracts/ai.ts";
import type {
  ObservedTurn,
  TurnSourceStages,
  RetrievalStatus,
  TurnRaw,
} from "../../src/modules/evaluation/domain/turn-outcome.ts";

/** What one AI turn did, reset before the next one starts. */
export type TurnProbe = {
  facts: GenerationFacts | null;
  sourceStages: TurnSourceStages;
  consistencyFailure?: string;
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
    sourceStages: { retrieved: [] },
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
    ...(probe.consistencyFailure
      ? { consistencyFailure: probe.consistencyFailure }
      : {}),
    sourceStages: probe.sourceStages,
  };
}

export function rankedChunkIds(chunkIds: readonly string[]) {
  return chunkIds.flatMap((chunkId, index) =>
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(chunkId)
      ? [{ chunkId, rank: index + 1 }]
      : [],
  );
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
