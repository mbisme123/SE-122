import "server-only";
import type { Pool } from "pg";
import type {
  ConfigVersionDto,
  ConfigVersionListPageDto,
  CorpusVerificationResult,
  CorpusVersionDto,
} from "../../contracts/evaluation.ts";
import type { RequestContext } from "../../contracts/identity.ts";
import { createCorpusCatalogueReader } from "../../modules/evaluation/infrastructure/corpus-catalogue.ts";
import { collectEnvironmentMetadata } from "../../modules/evaluation/infrastructure/environment.ts";
import { createPostgresEvaluationStore } from "../../modules/evaluation/infrastructure/postgres.ts";
import {
  createConfigVersion as runCreateConfigVersion,
  freezeConfig as runFreezeConfig,
  freezeCorpus as runFreezeCorpus,
  getConfigVersion as runGetConfigVersion,
  getCorpusVersion as runGetCorpusVersion,
  listConfigVersions as runListConfigVersions,
  verifyFrozenCorpus as runVerifyFrozenCorpus,
  type CorpusCatalogueReader,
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
    beforeWriteTransaction: supplied?.beforeWriteTransaction,
    beforeSealCorpus: supplied?.beforeSealCorpus,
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
