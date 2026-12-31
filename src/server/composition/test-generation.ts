import "server-only";
import { TESTGEN_LIMITS } from "../../contracts/test-generation.ts";
import type { RequestContext } from "../../contracts/identity.ts";
import { getTestGenerationAi } from "../../modules/test-generation/infrastructure/openai.ts";
import { writeXlsx } from "../../modules/test-generation/infrastructure/xlsx-writer.ts";
import { createPostgresTestGenerationStore } from "../../modules/test-generation/infrastructure/postgres.ts";
import { createDocumentReader } from "../../modules/test-generation/infrastructure/document-reader.ts";
import {
  createRun as createRunUseCase,
  deleteRun as deleteRunUseCase,
  exportRun,
  getRun as getRunUseCase,
  listRuns as listRunsUseCase,
  retryFailed as retryFailedUseCase,
  runStep as runStepUseCase,
  saveReview as saveReviewUseCase,
  startExtraction as startExtractionUseCase,
  startGeneration as startGenerationUseCase,
  type ReviewItem,
  type TestGenerationDeps,
  type UploadedFile,
} from "../../modules/test-generation/public.ts";
import { getPool } from "../db/pool.ts";
import {
  createTestGenerationGuard,
  readTestGenerationProfile,
} from "../defenses/test-generation.ts";
import { productionGenerationPermits } from "../generation-permits.ts";

function dailyLimit(raw: string | undefined): number {
  const value = Number(raw?.trim() || TESTGEN_LIMITS.callsPerDay);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid DOAN2_TESTGEN_DAILY_CALLS");
  return value;
}

export function createTestGenerationServices(
  overrides: Partial<TestGenerationDeps> = {},
): TestGenerationDeps {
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
    permits: overrides.permits ?? productionGenerationPermits,
    dailyLimit:
      overrides.dailyLimit ?? dailyLimit(process.env.DOAN2_TESTGEN_DAILY_CALLS),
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
export const startExtraction = (
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number; segmentRefs: string[] },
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
