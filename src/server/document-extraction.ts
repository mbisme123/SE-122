import { createHash } from "node:crypto";

/**
 * Deterministic, in-memory document extraction contract.
 *
 * PDF.js is pinned to v6.3.289 and follows its Node legacy entry point:
 * https://github.com/mozilla/pdf.js/releases/tag/v6.3.289
 * https://github.com/mozilla/pdf.js/blob/v6.3.289/examples/node/getinfo.mjs
 */

export type ExtractedChunk = {
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
};

export type ExtractedDocument = {
  pageCount: number | null;
  chunks: ExtractedChunk[];
};

export type DocumentExtractionErrorCode =
  | "INVALID_UTF8"
  | "INVALID_PDF"
  | "ENCRYPTED_PDF"
  | "PAGE_LIMIT_EXCEEDED"
  | "NO_TEXT";

const SAFE_ERROR_MESSAGES: Record<DocumentExtractionErrorCode, string> = {
  INVALID_UTF8: "Document text is not valid UTF-8",
  INVALID_PDF: "Document PDF is invalid",
  ENCRYPTED_PDF: "Encrypted PDF is not supported",
  PAGE_LIMIT_EXCEEDED: "PDF exceeds the 200-page limit",
  NO_TEXT: "Document contains no extractable text",
};

export class DocumentExtractionError extends Error {
  readonly code: DocumentExtractionErrorCode;

  constructor(code: DocumentExtractionErrorCode) {
    super(SAFE_ERROR_MESSAGES[code]);
    this.name = "DocumentExtractionError";
    this.code = code;
  }
}

const MAX_CHUNK_CODE_POINTS = 1200;
const CHUNK_OVERLAP_CODE_POINTS = 200;

function normalizeText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
}

function chunkText(text: string, page: number | null): ExtractedChunk[] {
  const codePoints = Array.from(text);
  const chunks: ExtractedChunk[] = [];

  for (let start = 0; start < codePoints.length;) {
    const end = Math.min(start + MAX_CHUNK_CODE_POINTS, codePoints.length);
    const chunkText = codePoints.slice(start, end).join("");
    chunks.push({
      chunkIndex: chunks.length,
      text: chunkText,
      page,
      sha256: createHash("sha256").update(chunkText, "utf8").digest("hex"),
    });
    if (end === codePoints.length) break;
    start = end - CHUNK_OVERLAP_CODE_POINTS;
  }

  return chunks;
}

export async function extractDocument(input: {
  bytes: Uint8Array;
  mediaType: "application/pdf" | "text/plain";
}): Promise<ExtractedDocument> {
  if (input.mediaType === "application/pdf") {
    throw new Error("NOT_IMPLEMENTED");
  }

  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(input.bytes);
  } catch {
    throw new DocumentExtractionError("INVALID_UTF8");
  }

  const normalized = normalizeText(decoded);
  if (normalized.length === 0) {
    throw new DocumentExtractionError("NO_TEXT");
  }

  return {
    pageCount: null,
    chunks: chunkText(normalized, null),
  };
}
