export * from "../../contracts/test-generation.ts";
export {
  TestGenerationError,
  type TestGenerationErrorCode,
} from "./domain/errors.ts";
export { plain, normalizeForMatch } from "./domain/text.ts";
export { parseRulesFile } from "./domain/rules-file.ts";
export {
  segmentSource,
  matchScope,
  type Segment,
  type SourceLine,
} from "./domain/segments.ts";
export { maskSecrets } from "./domain/masking.ts";
export {
  packSegments,
  packRequirements,
  estimateCalls,
} from "./domain/batches.ts";
export {
  acceptRequirements,
  acceptCases,
  quoteMatches,
  OTHER_MODULE,
  type AcceptedRequirement,
  type AcceptedCase,
} from "./domain/results.ts";
export type {
  TestGenerationAi,
  TestGenerationGuard,
  ExtractPayload,
  GeneratePayload,
  RawRequirement,
  RawCase,
  AiResult,
} from "./ports/ai.ts";
