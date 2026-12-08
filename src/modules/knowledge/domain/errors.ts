export type DocumentExtractionErrorCode =
  | "INVALID_UTF8"
  | "INVALID_PDF"
  | "ENCRYPTED_PDF"
  | "PAGE_LIMIT_EXCEEDED"
  | "NO_TEXT";

const EXTRACTION_ERROR_MESSAGES: Record<DocumentExtractionErrorCode, string> = {
  INVALID_UTF8: "Document text is not valid UTF-8",
  INVALID_PDF: "Document PDF is invalid",
  ENCRYPTED_PDF: "Encrypted PDF is not supported",
  PAGE_LIMIT_EXCEEDED: "PDF exceeds the 200-page limit",
  NO_TEXT: "Document contains no extractable text",
};

export class DocumentExtractionError extends Error {
  readonly code: DocumentExtractionErrorCode;

  constructor(code: DocumentExtractionErrorCode) {
    super(EXTRACTION_ERROR_MESSAGES[code]);
    this.name = "DocumentExtractionError";
    this.code = code;
  }
}

export type KnowledgeErrorCode =
  | "INVALID_DOCUMENT"
  | "INVALID_QUERY"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_STATE"
  | "REVISION_CONFLICT"
  | "INDEX_BUSY"
  | "INDEX_CAPACITY"
  | "DEPENDENCY_UNAVAILABLE"
  | "SOURCE_INTEGRITY";

export type IndexFailureCode =
  | DocumentExtractionErrorCode
  | "SOURCE_INTEGRITY"
  | "EMBEDDING_UNAVAILABLE"
  | "VECTOR_INDEX_UNAVAILABLE"
  | "INDEX_INTEGRITY";

const messages: Record<KnowledgeErrorCode, string> = {
  INVALID_DOCUMENT: "Invalid document",
  INVALID_QUERY: "Invalid query",
  FORBIDDEN: "Access denied",
  NOT_FOUND: "Not found",
  INVALID_STATE: "Invalid state",
  REVISION_CONFLICT: "Revision conflict",
  INDEX_BUSY: "Indexing is already in progress",
  INDEX_CAPACITY: "Indexing capacity reached",
  DEPENDENCY_UNAVAILABLE: "Dependency unavailable",
  SOURCE_INTEGRITY: "Source integrity check failed",
};

export class KnowledgeError extends Error {
  readonly code: KnowledgeErrorCode;

  constructor(code: KnowledgeErrorCode) {
    super(messages[code]);
    this.name = "KnowledgeError";
    this.code = code;
  }
}
