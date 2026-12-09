import type {
  AccessLevel,
  DocumentVersionDto,
} from "../../../contracts/knowledge.ts";
import type { IndexFailureCode } from "../domain/errors.ts";
import type { KnowledgeVersionRecord } from "../domain/lifecycle.ts";
import type { ExtractedChunk } from "./extractor.ts";

export type CreateDocumentRecordInput = {
  title: string;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  sourceUrl: string;
  originalFilename: string;
  mediaType: "application/pdf" | "text/plain";
  byteLength: number;
  sha256: string;
  storageKey: string;
  actorId: string;
  now: Date;
  onRollback: () => Promise<void>;
};

export type CreateDocumentVersionRecordInput = CreateDocumentRecordInput & {
  documentId: string;
};

export type KnowledgePersistedChunk = {
  id: string;
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
};

export type KnowledgeChunkVerificationRow = {
  id: string;
  chunkIndex: number;
  sha256: string;
  text: string;
  page: number | null;
};

export type KnowledgeRetrievedChunkRow = {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  accessLevel: AccessLevel;
  text: string;
  page: number | null;
};

export type KnowledgeIndexingSession = {
  readCurrentVersion(): Promise<KnowledgeVersionRecord | undefined>;
  upsertChunksAndPrune(
    chunks: readonly ExtractedChunk[],
    deadlineMs: number,
    budgetSignal: AbortSignal,
  ): Promise<KnowledgePersistedChunk[]>;
  finalizeIndexedVersion(params: {
    original: KnowledgeVersionRecord;
    expectedChunks: readonly KnowledgePersistedChunk[];
    manifestSha256: string;
    pageCount: number | null;
    modelId: string;
    dimensions: number;
    extractionPipelineVersion?: string;
    now: Date;
    deadlineMs: number;
    budgetSignal: AbortSignal;
    verifyIntegrity: (
      actual: readonly KnowledgeChunkVerificationRow[],
    ) => boolean;
  }): Promise<KnowledgeVersionRecord>;
  markFailed(params: {
    failure: IndexFailureCode;
    original: KnowledgeVersionRecord;
  }): Promise<boolean>;
};

export type KnowledgeStore = {
  createDocument(input: CreateDocumentRecordInput): Promise<DocumentVersionDto>;
  createDocumentVersion(
    input: CreateDocumentVersionRecordInput,
  ): Promise<DocumentVersionDto>;
  transitionVersion(params: {
    versionId: string;
    expectedRevision: number;
    target: "published" | "revoked";
    actorId: string;
    now: () => Date;
    verifyBeforeLock?: (initial: KnowledgeVersionRecord) => Promise<void>;
  }): Promise<{ record: KnowledgeVersionRecord; transitioned: boolean }>;
  findVersionById(
    versionId: string,
  ): Promise<KnowledgeVersionRecord | undefined>;
  listDocumentVersions(): Promise<DocumentVersionDto[]>;
  readPublishedChunks(params: {
    chunkIds: readonly string[];
    levels: readonly AccessLevel[];
    referenceAt: Date;
    deadlineAt?: number;
    signal?: AbortSignal;
  }): Promise<KnowledgeRetrievedChunkRow[]>;
  withIndexingSession<T>(
    versionId: string,
    work: (session: KnowledgeIndexingSession) => Promise<T>,
  ): Promise<T>;
  markVersionFailedWithoutLock(params: {
    versionId: string;
    failure: IndexFailureCode;
    original: KnowledgeVersionRecord;
  }): Promise<boolean>;
};
