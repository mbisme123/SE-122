export {
  createDocument,
  createDocumentVersion,
  type DocumentDraftModuleServices,
} from "./application/documents.ts";
export {
  publishDocumentVersion,
  revokeDocumentVersion,
  type KnowledgeLifecycleServices,
} from "./application/lifecycle.ts";
export {
  indexDocumentVersion,
  type KnowledgeModuleServices,
} from "./application/indexing.ts";
export {
  listDocumentVersions,
  readSource,
  retrievePublishedCandidates,
  retrieveSources,
  type KnowledgeRetrievalServices,
  type KnowledgeSourceReadServices,
  type RetrievalPolicy,
  type RetrievedSourcesDetail,
} from "./application/retrieval.ts";
export {
  formatDocumentInput,
  formatGeminiDocumentInput,
  formatGeminiQuestionInput,
  formatQuestionInput,
} from "./domain/embedding-input.ts";
export {
  DocumentExtractionError,
  KnowledgeError,
  type DocumentExtractionErrorCode,
  type IndexFailureCode,
  type KnowledgeErrorCode,
} from "./domain/errors.ts";
export {
  allowedAccessLevelsForActor,
  checkTransitionRow,
  computeChunkManifestSha256,
  isValidUuid,
  isVersionReadable,
  normalizeVersionId,
  rankRetrievedChunks,
  toDocumentVersionDto,
  validateDocumentUploadInput,
  validateQueryText,
  type KnowledgeVersionRecord,
  type ValidatedUpload,
} from "./domain/lifecycle.ts";
export {
  CHUNK_OVERLAP_CODE_POINTS,
  EXTRACTION_NORMALIZATION,
  EXTRACTION_PIPELINE_VERSION,
  MAX_CHUNK_CODE_POINTS,
} from "./domain/extraction-config.ts";
export {
  EmbeddingError,
  type EmbeddingErrorCode,
  type EmbeddingProvider,
} from "./ports/embeddings.ts";
export type {
  DocumentExtractorPort,
  ExtractedChunk,
  ExtractedDocument,
} from "./ports/extractor.ts";
export type { IndexingPermitPort } from "./ports/permits.ts";
export type { DocumentStorage } from "./ports/storage.ts";
export type {
  CreateDocumentRecordInput,
  CreateDocumentVersionRecordInput,
  KnowledgeChunkVerificationRow,
  KnowledgeIndexingSession,
  KnowledgePersistedChunk,
  KnowledgeRetrievedChunkRow,
  KnowledgeStore,
} from "./ports/store.ts";
export type {
  StoredVectorRecord,
  VectorCandidate,
  VectorCollectionInfo,
  VectorIndex,
  VectorRecord,
} from "./ports/vector-index.ts";
