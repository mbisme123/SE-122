export type AccessLevel = "public" | "staff";
export type DocumentMediaType = "application/pdf" | "text/plain";
export type DocumentVersionStatus =
  "draft" | "indexed" | "published" | "revoked" | "failed";

export type DocumentUploadInput = {
  title: string;
  sourceUrl: string;
  accessLevel: AccessLevel;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  file: {
    name: string;
    mediaType: DocumentMediaType;
    bytes: Uint8Array;
  };
};

export type DocumentVersionDto = {
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  status: DocumentVersionStatus;
  accessLevel: AccessLevel;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  sourceUrl: string;
  originalFilename: string;
  mediaType: DocumentMediaType;
  byteLength: number;
  sha256: string;
  revision: number;
  pageCount: number | null;
  failureCode: string | null;
  indexedAt: string | null;
  publishedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

export type RetrievedChunk = {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  accessLevel: "public" | "staff";
  text: string;
  page: number | null;
  score: number;
};

export type SourceFile = {
  title: string;
  mediaType: "application/pdf" | "text/plain; charset=utf-8";
  bytes: Uint8Array;
  pageCount: number | null;
};
