export type AccessLevel = "public" | "staff";
export type DocumentMediaType = "application/pdf" | "text/plain";
export type DocumentVersionStatus = "draft";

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
  createdAt: string;
};
