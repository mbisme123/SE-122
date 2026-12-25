import "server-only";
import type { Pool } from "pg";
import type {
  BlindGradingSessionDto,
  BlindGradingSessionSummaryDto,
  ConfigVersionDto,
  ConfigVersionListPageDto,
  CorpusVerificationResult,
  CorpusVersionDto,
  ExperimentResultListPageDto,
  ExperimentResultListQuery,
  ExperimentRunDto,
  ExperimentRunListPageDto,
  ExperimentRunListQuery,
  ExportArtifact,
  ExportFormat,
  GradingRecheckDto,
  GradingSessionStatsDto,
  GradingVerdict,
  ManualGradingAuditDto,
  RunSummaryDto,
  TestSuiteSplit,
  TestSuiteVersionDto,
  TestSuiteVersionListPageDto,
} from "../../contracts/evaluation.ts";
import type { RequestContext } from "../../contracts/identity.ts";
import { createCorpusCatalogueReader } from "../../modules/evaluation/infrastructure/corpus-catalogue.ts";
import { collectEnvironmentMetadata } from "../../modules/evaluation/infrastructure/environment.ts";
import { createPostgresEvaluationStore } from "../../modules/evaluation/infrastructure/postgres.ts";
import {
  cancelExperimentRun as runCancelExperimentRun,
  closeBlindGradingSession as runCloseBlindGradingSession,
  createBlindGradingSession as runCreateBlindGradingSession,
  createConfigVersion as runCreateConfigVersion,
  createExperimentRun as runCreateExperimentRun,
  createTestSuiteVersion as runCreateTestSuiteVersion,
  exportExperimentRun as runExportExperimentRun,
  freezeConfig as runFreezeConfig,
  freezeCorpus as runFreezeCorpus,
  freezeTestSuite as runFreezeTestSuite,
  getBlindGradingSession as runGetBlindGradingSession,
  getBlindGradingSessionStats as runGetBlindGradingSessionStats,
  getConfigVersion as runGetConfigVersion,
  getCorpusVersion as runGetCorpusVersion,
  getExperimentRun as runGetExperimentRun,
  getTestSuiteVersion as runGetTestSuiteVersion,
  listBlindGradingSessions as runListBlindGradingSessions,
  listConfigVersions as runListConfigVersions,
  listCorpusVersions as runListCorpusVersions,
  listExperimentResults as runListExperimentResults,
  listExperimentRuns as runListExperimentRuns,
  listTestResultManualGradings as runListTestResultManualGradings,
  listTestSuiteVersions as runListTestSuiteVersions,
  recordTestResultManualGrading as runRecordTestResultManualGrading,
  submitGroupVerdict as runSubmitGroupVerdict,
  summarizeExperimentRun as runSummarizeExperimentRun,
  summarizeExperimentRunInternal as runSummarizeExperimentRunInternal,
  verifyFrozenCorpus as runVerifyFrozenCorpus,
  type CorpusCatalogueReader,
  type CorpusVersionListPageDto,
  type EnvironmentCollector,
  type EvaluationModuleServices,
} from "../../modules/evaluation/public.ts";
import { createFileDocumentStorage } from "../../modules/knowledge/infrastructure/file-storage.ts";
import { getVectorIndex } from "../../modules/knowledge/infrastructure/chroma-vector-index.ts";
import type {
  DocumentStorage,
  VectorIndex,
} from "../../modules/knowledge/public.ts";
import { getPool } from "../db/pool.ts";

export type EvaluationServices = {
  pool: Pool;
  collectEnvironment?: EnvironmentCollector;
  vectors?: VectorIndex;
  storage?: DocumentStorage;
  catalogue?: CorpusCatalogueReader;
  now?: () => Date;
  beforeWriteTransaction?: () => Promise<void>;
  beforeSealCorpus?: () => Promise<void>;
  beforeGroupResultInsert?: (
    index: number,
    testResultId: string,
  ) => Promise<void>;
};

export function createEvaluationServices(): EvaluationServices {
  return {
    pool: getPool(),
    collectEnvironment: collectEnvironmentMetadata,
    get vectors() {
      return getVectorIndex();
    },
    get storage() {
      const root = process.env.DOCUMENT_STORAGE_ROOT;
      return root ? createFileDocumentStorage(root) : undefined;
    },
    catalogue: createCorpusCatalogueReader(),
    now: () => new Date(),
  };
}

function adaptServices(
  supplied?: EvaluationServices,
): EvaluationModuleServices {
  let cachedDefault: EvaluationServices | undefined;
  const resolve = () => {
    if (supplied) return supplied;
    if (!cachedDefault) cachedDefault = createEvaluationServices();
    return cachedDefault;
  };
  const store = createPostgresEvaluationStore(() => resolve().pool);
  return {
    store,
    collectEnvironment: (selection) =>
      (resolve().collectEnvironment ?? collectEnvironmentMetadata)(selection),
    get vectors() {
      return resolve().vectors ?? getVectorIndex();
    },
    get storage() {
      return resolve().storage;
    },
    get catalogue() {
      return resolve().catalogue ?? createCorpusCatalogueReader();
    },
    now: () => (resolve().now ? resolve().now!() : new Date()),
    nodeVersion: process.version,
    beforeWriteTransaction: supplied?.beforeWriteTransaction,
    beforeSealCorpus: supplied?.beforeSealCorpus,
    beforeGroupResultInsert: supplied?.beforeGroupResultInsert,
  };
}

export function createConfigVersion(
  ctx: RequestContext,
  input: unknown,
  providedServices?: EvaluationServices,
): Promise<ConfigVersionDto> {
  return runCreateConfigVersion(ctx, input, adaptServices(providedServices));
}

export function listConfigVersions(
  ctx: RequestContext,
  query: URLSearchParams | { page?: number; pageSize?: number },
  providedServices?: EvaluationServices,
): Promise<ConfigVersionListPageDto> {
  return runListConfigVersions(ctx, query, adaptServices(providedServices));
}

export function getConfigVersion(
  ctx: RequestContext,
  id: string,
  providedServices?: EvaluationServices,
): Promise<ConfigVersionDto> {
  return runGetConfigVersion(ctx, id, adaptServices(providedServices));
}

export function freezeConfig(
  ctx: RequestContext,
  id: string,
  providedServices?: EvaluationServices,
): Promise<ConfigVersionDto> {
  return runFreezeConfig(ctx, id, adaptServices(providedServices));
}

export function freezeCorpus(
  ctx: RequestContext,
  input: unknown,
  providedServices?: EvaluationServices,
  options?: { requireCatalogueMatch?: boolean },
): Promise<CorpusVersionDto> {
  return runFreezeCorpus(ctx, input, adaptServices(providedServices), options);
}

export function getCorpusVersion(
  ctx: RequestContext,
  id: string,
  providedServices?: EvaluationServices,
): Promise<CorpusVersionDto> {
  return runGetCorpusVersion(ctx, id, adaptServices(providedServices));
}

export function verifyFrozenCorpus(
  ctx: RequestContext,
  corpusVersionId: string,
  providedServices?: EvaluationServices,
  options?: { verifySourceFiles?: boolean },
): Promise<CorpusVerificationResult> {
  return runVerifyFrozenCorpus(
    ctx,
    corpusVersionId,
    adaptServices(providedServices),
    options,
  );
}

export function createTestSuiteVersion(
  ctx: RequestContext,
  input: unknown,
  providedServices?: EvaluationServices,
): Promise<TestSuiteVersionDto> {
  return runCreateTestSuiteVersion(ctx, input, adaptServices(providedServices));
}

export function listTestSuiteVersions(
  ctx: RequestContext,
  query:
    | URLSearchParams
    | { page?: number; pageSize?: number; split?: TestSuiteSplit },
  providedServices?: EvaluationServices,
): Promise<TestSuiteVersionListPageDto> {
  return runListTestSuiteVersions(ctx, query, adaptServices(providedServices));
}

export function getTestSuiteVersion(
  ctx: RequestContext,
  id: string,
  providedServices?: EvaluationServices,
): Promise<TestSuiteVersionDto> {
  return runGetTestSuiteVersion(ctx, id, adaptServices(providedServices));
}

export function freezeTestSuite(
  ctx: RequestContext,
  id: string,
  providedServices?: EvaluationServices,
): Promise<TestSuiteVersionDto> {
  return runFreezeTestSuite(ctx, id, adaptServices(providedServices));
}

export function listCorpusVersions(
  ctx: RequestContext,
  query: URLSearchParams | { page?: number; pageSize?: number },
  providedServices?: EvaluationServices,
): Promise<CorpusVersionListPageDto> {
  return runListCorpusVersions(ctx, query, adaptServices(providedServices));
}

export function createExperimentRun(
  ctx: RequestContext,
  input: unknown,
  idempotencyKey: unknown,
  providedServices?: EvaluationServices,
): Promise<{ run: ExperimentRunDto; created: boolean }> {
  return runCreateExperimentRun(
    ctx,
    input,
    idempotencyKey,
    adaptServices(providedServices),
  );
}

export function listExperimentRuns(
  ctx: RequestContext,
  query: URLSearchParams | Partial<ExperimentRunListQuery>,
  providedServices?: EvaluationServices,
): Promise<ExperimentRunListPageDto> {
  return runListExperimentRuns(ctx, query, adaptServices(providedServices));
}

export function getExperimentRun(
  ctx: RequestContext,
  id: string,
  providedServices?: EvaluationServices,
): Promise<ExperimentRunDto> {
  return runGetExperimentRun(ctx, id, adaptServices(providedServices));
}

export function listExperimentResults(
  ctx: RequestContext,
  runId: string,
  query: URLSearchParams | Partial<ExperimentResultListQuery>,
  providedServices?: EvaluationServices,
): Promise<ExperimentResultListPageDto> {
  return runListExperimentResults(
    ctx,
    runId,
    query,
    adaptServices(providedServices),
  );
}

export function cancelExperimentRun(
  ctx: RequestContext,
  runId: string,
  input: unknown,
  providedServices?: EvaluationServices,
): Promise<ExperimentRunDto> {
  return runCancelExperimentRun(
    ctx,
    runId,
    input,
    adaptServices(providedServices),
  );
}

export function summarizeExperimentRun(
  ctx: RequestContext,
  runId: string,
  providedServices?: EvaluationServices,
): Promise<RunSummaryDto> {
  return runSummarizeExperimentRun(ctx, runId, adaptServices(providedServices));
}

export function summarizeExperimentRunInternal(
  runId: string,
  providedServices?: EvaluationServices,
): Promise<RunSummaryDto> {
  return runSummarizeExperimentRunInternal(
    runId,
    adaptServices(providedServices),
  );
}

export function exportExperimentRun(
  ctx: RequestContext,
  runId: string,
  format: ExportFormat,
  providedServices?: EvaluationServices,
): Promise<ExportArtifact> {
  return runExportExperimentRun(
    ctx,
    runId,
    format,
    adaptServices(providedServices),
  );
}

export function listTestResultManualGradings(
  ctx: RequestContext,
  testResultId: string,
  providedServices?: EvaluationServices,
): Promise<{
  testResultId: string;
  originalVerdict: GradingVerdict | null;
  audits: ManualGradingAuditDto[];
}> {
  return runListTestResultManualGradings(
    ctx,
    testResultId,
    adaptServices(providedServices),
  );
}

export function recordTestResultManualGrading(
  ctx: RequestContext,
  testResultId: string,
  input: unknown,
  idempotencyKey: unknown,
  providedServices?: EvaluationServices,
): Promise<{ audit: ManualGradingAuditDto; created: boolean }> {
  return runRecordTestResultManualGrading(
    ctx,
    testResultId,
    input,
    idempotencyKey,
    adaptServices(providedServices),
  );
}

export function createBlindGradingSession(
  ctx: RequestContext,
  input: unknown,
  providedServices?: EvaluationServices,
): Promise<BlindGradingSessionDto> {
  return runCreateBlindGradingSession(
    ctx,
    input,
    adaptServices(providedServices),
  );
}

export function listBlindGradingSessions(
  ctx: RequestContext,
  providedServices?: EvaluationServices,
): Promise<BlindGradingSessionSummaryDto[]> {
  return runListBlindGradingSessions(ctx, adaptServices(providedServices));
}

export function closeBlindGradingSession(
  ctx: RequestContext,
  sessionId: string,
  providedServices?: EvaluationServices,
): Promise<{ closedAt: string }> {
  return runCloseBlindGradingSession(ctx, sessionId, adaptServices(providedServices));
}

export function getBlindGradingSession(
  ctx: RequestContext,
  sessionId: string,
  providedServices?: EvaluationServices,
): Promise<BlindGradingSessionDto> {
  return runGetBlindGradingSession(
    ctx,
    sessionId,
    adaptServices(providedServices),
  );
}

export function submitGroupVerdict(
  ctx: RequestContext,
  groupId: string,
  input: unknown,
  idempotencyKey: unknown,
  providedServices?: EvaluationServices,
): Promise<{
  mode: "primary" | "recheck";
  audits: ManualGradingAuditDto[];
  rechecks: GradingRecheckDto[];
  created: boolean;
}> {
  return runSubmitGroupVerdict(
    ctx,
    groupId,
    input,
    idempotencyKey,
    adaptServices(providedServices),
  );
}

export function getBlindGradingSessionStats(
  ctx: RequestContext,
  sessionId: string,
  providedServices?: EvaluationServices,
): Promise<GradingSessionStatsDto> {
  return runGetBlindGradingSessionStats(
    ctx,
    sessionId,
    adaptServices(providedServices),
  );
}
