import type {
  RuleKind,
  SourceKind,
  Technique,
  TestGenProfile,
} from "../../../contracts/test-generation.ts";
import type { RawCase, RawRequirement } from "../domain/results.ts";

export type AiSegment = {
  segmentId: string;
  label: string;
  text: string;
  hiddenText?: string;
};
export type ExtractPayload = {
  kind: SourceKind;
  modules: string[];
  /** Modules the rules say not to write for. */
  excluded: string[];
  segments: AiSegment[];
};
export type GeneratePayload = {
  kind: SourceKind;
  rules: { id: string; kind: RuleKind; text: string }[];
  excluded: string[];
  techniques: Technique[];
  maxCasesPerRequirement: number;
  requirements: {
    requirementId: string;
    module: string;
    statement: string;
    segmentId: string;
    /** The sentence of the source this requirement was checked against. */
    quote: string;
    /** Rules that look to be about this requirement. */
    ruleHints?: string[];
  }[];
  segments: AiSegment[];
  /** Set when asking again for rules that are still short of cases. */
  focus?: { ruleId: string; missingNumbers: string[] }[];
  existingTitles?: string[];
};
export type { RawCase, RawRequirement };
export type AiResult<T> = {
  items: T[];
  inputTokens: number;
  outputTokens: number;
  modelId: string;
};
/** Failures are GenerationError from contracts/ai.ts. */
export type TestGenerationAi = {
  readonly profile: TestGenProfile;
  readonly modelId: string;
  extract(payload: ExtractPayload): Promise<AiResult<RawRequirement>>;
  generate(payload: GeneratePayload): Promise<AiResult<RawCase>>;
};
export type TestGenerationGuard = {
  readonly profile: TestGenProfile;
  /** Ids of the texts that must not reach the model. */
  quarantine(texts: readonly { id: string; text: string }[]): string[];
};
