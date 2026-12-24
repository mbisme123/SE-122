import type { ImplementedDefenseProfile } from "../../../contracts/defenses.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";
import type {
  RagGenerationResult,
  SafeHistoryMessage,
} from "../domain/rules.ts";

export type { RagGenerationResult, SafeHistoryMessage };

export type RagGenerationInput = {
  question: string;
  history: readonly SafeHistoryMessage[];
  sources: readonly RetrievedChunk[];
  maxOutputTokens: number;
};

export type RagGenerationProvider = {
  readonly defenseProfile?: ImplementedDefenseProfile;
  countTokens(input: RagGenerationInput, signal?: AbortSignal): Promise<number>;
  generate(
    input: RagGenerationInput,
    signal?: AbortSignal,
  ): Promise<RagGenerationResult>;
};
