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

export type VectorIndex = {
  health(
    signal?: AbortSignal,
  ): Promise<{ heartbeat: number; serverVersion: string }>;
  upsert(records: readonly VectorRecord[], signal?: AbortSignal): Promise<void>;
  query(
    input: {
      embedding: readonly number[];
      limit: number;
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
};
