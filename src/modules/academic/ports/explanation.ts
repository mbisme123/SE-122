import type {
  AcademicExplanationConditionNote,
  AcademicExplanationInput,
  AcademicExplanationResult,
} from "../domain/explanation.ts";

export type {
  AcademicExplanationConditionNote,
  AcademicExplanationInput,
  AcademicExplanationResult,
};

export type AcademicExplanationProvider = {
  countTokens(
    input: AcademicExplanationInput,
    signal?: AbortSignal,
  ): Promise<number>;
  explain(
    input: AcademicExplanationInput,
    signal?: AbortSignal,
  ): Promise<AcademicExplanationResult>;
};
