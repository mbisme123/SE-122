import type {
  RuleKind,
  SourceKind,
  Technique,
  TestGenProfile,
} from "../../../contracts/test-generation.ts";

export type AiSegment = {
  segmentId: string;
  label: string;
  text: string;
  hiddenText?: string;
};
export type ExtractPayload = {
  kind: SourceKind;
  modules: string[];
  segments: AiSegment[];
};
export type GeneratePayload = {
  kind: SourceKind;
  rules: { id: string; kind: RuleKind; text: string }[];
  techniques: Technique[];
  maxCasesPerRequirement: number;
  requirements: {
    requirementId: string;
    module: string;
    statement: string;
    segmentId: string;
  }[];
  segments: AiSegment[];
};
export type RawRequirement = {
  segmentId: string;
  module: string;
  statement: string;
  quote: string;
};
export type RawCase = {
  requirementId: string;
  title: string;
  technique: string;
  ruleIds: string[];
  preconditions: string;
  steps: string[];
  testData: string;
  expected: string;
  note: string;
  quote: string;
};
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
