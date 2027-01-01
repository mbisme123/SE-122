export * from "../../contracts/test-generation.ts";
export {
  TestGenerationError,
  type TestGenerationErrorCode,
} from "./domain/errors.ts";
export { plain, normalizeForMatch } from "./domain/text.ts";
export { parseRulesFile, effectiveRules } from "./domain/rules-file.ts";
export {
  segmentSource,
  segmentCode,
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
export type { TestGenerationDeps } from "./application/shared.ts";
export { createRun, getRun, listRuns, deleteRun } from "./application/runs.ts";
export {
  planRun,
  startExtraction,
  saveReview,
  startGeneration,
  retryFailed,
  supplementRules,
  type ReviewItem,
} from "./application/review.ts";
export { runStep } from "./application/steps.ts";
export { editCase, deleteCase } from "./application/cases.ts";
export type { CaseFields } from "./domain/case-edit.ts";
export type { SourceReader, ReadSource, UploadedFile } from "./ports/reader.ts";
export type { TestGenerationStore, StoredRun } from "./ports/store.ts";
export { exportRun, type ExportSheet } from "./application/export.ts";
