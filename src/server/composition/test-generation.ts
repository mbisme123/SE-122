import "server-only";
import type { RequestContext } from "../../contracts/identity.ts";
import {
  estimateTestGenerationTokens,
  getTestGenerationAi,
} from "../../modules/test-generation/infrastructure/openai.ts";
import { writeXlsx } from "../../modules/test-generation/infrastructure/xlsx-writer.ts";
import { createPostgresTestGenerationStore } from "../../modules/test-generation/infrastructure/postgres.ts";
import { createDocumentReader } from "../../modules/test-generation/infrastructure/document-reader.ts";
import {
  createRun as createRunUseCase,
  deleteCase as deleteCaseUseCase,
  editCase as editCaseUseCase,
  deleteRun as deleteRunUseCase,
  exportRun,
  getRun as getRunUseCase,
  listRuns as listRunsUseCase,
  planRun as planRunUseCase,
  retryFailed as retryFailedUseCase,
  supplementRules as supplementRulesUseCase,
  runStep as runStepUseCase,
  saveReview as saveReviewUseCase,
  startExtraction as startExtractionUseCase,
  startGeneration as startGenerationUseCase,
  type CaseFields,
  type ReviewItem,
  type TestGenerationDeps,
  type UploadedFile,
} from "../../modules/test-generation/public.ts";
import { getPool } from "../db/pool.ts";
import { readTestGenerationLimits } from "./test-generation-limits.ts";
import {
  createTestGenerationGuard,
  readTestGenerationProfile,
} from "../defenses/test-generation.ts";
import { productionGenerationPermits } from "../generation-permits.ts";

export function createTestGenerationServices(
  overrides: Partial<TestGenerationDeps> = {},
): TestGenerationDeps {
  const limits = readTestGenerationLimits();
  return {
    store:
      overrides.store ?? createPostgresTestGenerationStore(() => getPool()),
    reader: overrides.reader ?? createDocumentReader(),
    profile: overrides.profile ?? readTestGenerationProfile(),
    modelId:
      overrides.modelId ??
      (process.env.OPENAI_GENERATION_MODEL?.trim() || "gpt-6-luna"),
    guard: overrides.guard ?? createTestGenerationGuard,
    ai: overrides.ai ?? ((profile) => getTestGenerationAi(profile)),
    requestTokens: overrides.requestTokens ?? estimateTestGenerationTokens,
    permits: overrides.permits ?? productionGenerationPermits,
    dailyLimit: overrides.dailyLimit ?? limits.daily,
    totalLimit:
      overrides.totalLimit === undefined ? limits.total : overrides.totalLimit,
    now: overrides.now ?? (() => new Date()),
  };
}

type Services = Partial<TestGenerationDeps>;

export const createRun = (
  ctx: RequestContext,
  input: { source: UploadedFile; rules: UploadedFile },
  services?: Services,
) => createRunUseCase(ctx, input, createTestGenerationServices(services));
export const getRun = (
  ctx: RequestContext,
  runId: string,
  services?: Services,
) => getRunUseCase(ctx, runId, createTestGenerationServices(services));
export const listRuns = (ctx: RequestContext, services?: Services) =>
  listRunsUseCase(ctx, createTestGenerationServices(services));
export const deleteRun = (
  ctx: RequestContext,
  runId: string,
  services?: Services,
) => deleteRunUseCase(ctx, runId, createTestGenerationServices(services));
export const planRun = (
  ctx: RequestContext,
  runId: string,
  input: { segmentRefs: string[]; items: ReviewItem[] },
  services?: Services,
) => planRunUseCase(ctx, runId, input, createTestGenerationServices(services));
export const startExtraction = (
  ctx: RequestContext,
  runId: string,
  input: {
    expectedRevision: number;
    segmentRefs: string[];
    pdfReviewed: boolean;
  },
  services?: Services,
) =>
  startExtractionUseCase(
    ctx,
    runId,
    input,
    createTestGenerationServices(services),
  );
export const saveReview = (
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number; items: ReviewItem[] },
  services?: Services,
) =>
  saveReviewUseCase(ctx, runId, input, createTestGenerationServices(services));
export const startGeneration = (
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number },
  services?: Services,
) =>
  startGenerationUseCase(
    ctx,
    runId,
    input,
    createTestGenerationServices(services),
  );
export const retryFailed = (
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number },
  services?: Services,
) =>
  retryFailedUseCase(ctx, runId, input, createTestGenerationServices(services));
export const supplementRules = (
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number },
  services?: Services,
) =>
  supplementRulesUseCase(
    ctx,
    runId,
    input,
    createTestGenerationServices(services),
  );
export const editCase = (
  ctx: RequestContext,
  runId: string,
  caseId: string,
  input: { expectedRevision: number; fields: CaseFields },
  services?: Services,
) =>
  editCaseUseCase(
    ctx,
    runId,
    caseId,
    input,
    createTestGenerationServices(services),
  );
export const deleteCase = (
  ctx: RequestContext,
  runId: string,
  caseId: string,
  input: { expectedRevision: number },
  services?: Services,
) =>
  deleteCaseUseCase(
    ctx,
    runId,
    caseId,
    input,
    createTestGenerationServices(services),
  );
export const runStep = (
  ctx: RequestContext,
  runId: string,
  services?: Services,
) => runStepUseCase(ctx, runId, createTestGenerationServices(services));
export async function exportWorkbook(
  ctx: RequestContext,
  runId: string,
  services?: Services,
) {
  const { fileName, sheets } = await exportRun(
    ctx,
    runId,
    createTestGenerationServices(services),
  );
  return { fileName, bytes: writeXlsx(sheets) };
}
