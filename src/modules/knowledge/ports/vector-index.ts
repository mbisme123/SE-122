import type { AccessLevel } from "../../../contracts/knowledge.ts";

export type VectorRecord = {
  chunkId: string;
  documentVersionId: string;
  accessLevel: AccessLevel;
  modelId: string;
  dimensions: number;
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
  embedding: number[];
};

export type VectorCandidate = { chunkId: string; distance: number };

export type VectorCollectionInfo = {
  collection: string;
  space: "cosine";
};

export type StoredVectorRecord = {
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

export type VectorIndex = {
  health(
    signal?: AbortSignal,
  ): Promise<{ heartbeat: number; serverVersion: string }>;
  upsert(records: readonly VectorRecord[], signal?: AbortSignal): Promise<void>;
  query(
    input: {
      embedding: readonly number[];
      limit: number;
      ids?: readonly string[];
      /** Restricts the search to chunks of these versions. */
      documentVersionIds?: readonly string[];
      accessLevels: readonly AccessLevel[];
      modelId: string;
      dimensions: number;
    },
    signal?: AbortSignal,
  ): Promise<VectorCandidate[]>;
  deleteByDocumentVersion(
    documentVersionId: string,
    signal?: AbortSignal,
  ): Promise<void>;
  inspectCollection(signal?: AbortSignal): Promise<VectorCollectionInfo>;
  getByIds(
    ids: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, StoredVectorRecord>>;
  listIdsByDocumentVersion(
    documentVersionId: string,
    signal?: AbortSignal,
  ): Promise<string[]>;
};
