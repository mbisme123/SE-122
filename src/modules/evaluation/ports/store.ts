import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  ConfigEnvironmentSnapshot,
  ConfigVersionDto,
  ConfigVersionListPageDto,
  ConfigVersionListQuery,
  CorpusManifestSnapshot,
  CorpusVersionDto,
  ResolvedConfigSettings,
} from "../../../contracts/evaluation.ts";
import type {
  AccessLevel,
  DocumentVersionStatus,
} from "../../../contracts/knowledge.ts";

export type EvaluationVectorCollectionInfo = {
  collection: string;
  space: "cosine";
};

export type EvaluationStoredVectorRecord = {
  chunkId: string;
  documentVersionId: string | null;
  accessLevel: string | null;
  modelId: string | null;
  dimensions: number | null;
  chunkIndex: number | null;
  page: number | null;
  sha256: string | null;
  text: string;
  embedding: number[];
};

export type EvaluationVectorInspector = {
  inspectCollection(
    signal?: AbortSignal,
  ): Promise<EvaluationVectorCollectionInfo>;
  getByIds(
    ids: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, EvaluationStoredVectorRecord>>;
  listIdsByDocumentVersion(
    documentVersionId: string,
    signal?: AbortSignal,
  ): Promise<string[]>;
};

export type EvaluationSourceStorage = {
  read(storageKey: string): Promise<Uint8Array>;
};

export type CorpusSourceVersionRecord = {
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  status: DocumentVersionStatus;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  sourceUrl: string;
  originalFilename: string;
  mediaType: "application/pdf" | "text/plain";
  byteLength: number;
  sha256: string;
  storageKey: string;
  revision: number;
  pageCount: number | null;
  indexModel: string | null;
  indexDimensions: number | null;
  indexChunkCount: number | null;
  indexManifestSha256: string | null;
  extractionPipelineVersion: string | null;
};

export type CorpusSourceChunkRecord = {
  id: string;
  documentVersionId: string;
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
};

export type CorpusSourceSnapshot = {
  versions: CorpusSourceVersionRecord[];
  chunks: CorpusSourceChunkRecord[];
};

export type StoredCorpusLinkRecord = {
  documentVersionId: string;
  chunkId: string;
  chunkIndex: number;
  chunkSha256: string;
};

export type StoredCorpusForVerification = {
  corpus: CorpusVersionDto;
  frozen: boolean;
  links: StoredCorpusLinkRecord[];
  currentSources: CorpusSourceSnapshot;
};

export type EnvironmentCollector = (selection: {
  generationProvider: string;
  generationModelId: string;
  embeddingProvider: string;
  embeddingModelId: string;
  embeddingDimensions: number;
}) => Promise<ConfigEnvironmentSnapshot>;

export type CorpusCatalogueReader = {
  findBySource(sha256: string, sourceUrl: string): Promise<string | null>;
};

export type EvaluationStore = {
  createConfigVersion(
    ctx: RequestContext,
    input: {
      name: string;
      settings: ResolvedConfigSettings;
      environment: ConfigEnvironmentSnapshot;
      now: Date;
    },
  ): Promise<ConfigVersionDto>;
  listConfigVersions(
    ctx: RequestContext,
    query: ConfigVersionListQuery,
  ): Promise<ConfigVersionListPageDto>;
  getConfigVersion(
    ctx: RequestContext,
    id: string,
  ): Promise<ConfigVersionDto | null>;
  freezeConfigVersion(
    ctx: RequestContext,
    id: string,
    params: {
      now: Date;
      computeSha256: (
        settings: ResolvedConfigSettings,
        environment: ConfigEnvironmentSnapshot,
      ) => string;
    },
  ): Promise<ConfigVersionDto>;
  readCorpusSourceSnapshot(
    ctx: RequestContext,
    documentVersionIds: readonly string[],
  ): Promise<CorpusSourceSnapshot>;
  freezeCorpusVersion(
    ctx: RequestContext,
    params: {
      name: string;
      manifest: CorpusManifestSnapshot;
      manifestSha256: string;
      indexVersion: string;
      documentCount: number;
      chunkCount: number;
      now: Date;
      expectedSnapshot: CorpusSourceSnapshot;
      beforeSealCorpus?: () => Promise<void>;
    },
  ): Promise<CorpusVersionDto>;
  getCorpusVersion(
    ctx: RequestContext,
    id: string,
  ): Promise<CorpusVersionDto | null>;
  readFrozenCorpusForVerification(
    ctx: RequestContext,
    id: string,
  ): Promise<StoredCorpusForVerification | null>;
};

export type EvaluationModuleServices = {
  store: EvaluationStore;
  collectEnvironment: EnvironmentCollector;
  vectors: EvaluationVectorInspector;
  storage?: EvaluationSourceStorage;
  catalogue?: CorpusCatalogueReader;
  now: () => Date;
  beforeWriteTransaction?: () => Promise<void>;
  beforeSealCorpus?: () => Promise<void>;
};
