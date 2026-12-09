export {
  createConfigVersion,
  freezeConfig,
  freezeCorpus,
  getConfigVersion,
  getCorpusVersion,
  listConfigVersions,
  verifyFrozenCorpus,
} from "./application/versions.ts";
export { EvaluationError, type EvaluationErrorCode } from "./domain/errors.ts";
export {
  canonicalJson,
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeVectorEmbeddingDigest,
  normalizeCorpusManifest,
  resolveConfigSettings,
  sha256Canonical,
} from "./domain/snapshot.ts";
export type {
  CorpusCatalogueReader,
  CorpusSourceChunkRecord,
  CorpusSourceSnapshot,
  CorpusSourceVersionRecord,
  EnvironmentCollector,
  EvaluationModuleServices,
  EvaluationStore,
  StoredCorpusForVerification,
  StoredCorpusLinkRecord,
} from "./ports/store.ts";
