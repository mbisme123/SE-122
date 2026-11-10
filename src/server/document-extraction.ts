import { createHash } from "node:crypto";
import {
  getDocument,
  PasswordException,
  VerbosityLevel,
} from "pdfjs-dist/legacy/build/pdf.mjs";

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
const PDF_EOF_MARKER = [0x25, 0x25, 0x45, 0x4f, 0x46] as const;

function normalizeText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
}

function chunkText(
  text: string,
  page: number | null,
  firstChunkIndex = 0,
): ExtractedChunk[] {
  const codePoints = Array.from(text);
  const chunks: ExtractedChunk[] = [];

  for (let start = 0; start < codePoints.length;) {
    const end = Math.min(start + MAX_CHUNK_CODE_POINTS, codePoints.length);
    const chunkText = codePoints.slice(start, end).join("");
    chunks.push({
      chunkIndex: firstChunkIndex + chunks.length,
      text: chunkText,
      page,
      sha256: createHash("sha256").update(chunkText, "utf8").digest("hex"),
    });
    if (end === codePoints.length) break;
    start = end - CHUNK_OVERLAP_CODE_POINTS;
  }

  return chunks;
}

function isPasswordError(error: unknown): boolean {
  return (
    error instanceof PasswordException ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "PasswordException")
  );
}

function hasPdfEofMarker(bytes: Uint8Array): boolean {
  let end = bytes.length - 1;
  while (
    end >= 0 &&
    (bytes[end] === 0x00 ||
      bytes[end] === 0x09 ||
      bytes[end] === 0x0a ||
      bytes[end] === 0x0c ||
      bytes[end] === 0x0d ||
      bytes[end] === 0x20)
  ) {
    end -= 1;
  }

  const start = end - PDF_EOF_MARKER.length + 1;
  return (
    start >= 0 &&
    PDF_EOF_MARKER.every((expected, index) => bytes[start + index] === expected)
  );
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractedDocument> {
  let loadingTask: ReturnType<typeof getDocument> | undefined;

  try {
    if (!hasPdfEofMarker(bytes)) {
      throw new DocumentExtractionError("INVALID_PDF");
    }
    loadingTask = getDocument({
      data: new Uint8Array(bytes),
      stopAtErrors: true,
      useWorkerFetch: false,
      useSystemFonts: false,
      useWasm: false,
      enableXfa: false,
      verbosity: VerbosityLevel.ERRORS,
    });
    const document = await loadingTask.promise;
    const { info } = await document.getMetadata();
    const encryptFilterName = (info as { EncryptFilterName?: string | null })
      .EncryptFilterName;
    if (encryptFilterName) {
      throw new DocumentExtractionError("ENCRYPTED_PDF");
    }
    if (document.numPages > 200) {
      throw new DocumentExtractionError("PAGE_LIMIT_EXCEEDED");
    }

    const chunks: ExtractedChunk[] = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        let source = "";
        for (const item of content.items) {
          if (!("str" in item)) continue;
          source += item.str;
          source += item.hasEOL ? "\n" : " ";
        }
        const normalized = normalizeText(source);
        if (normalized.length > 0) {
          chunks.push(...chunkText(normalized, pageNumber, chunks.length));
        }
      } finally {
        page.cleanup();
      }
    }

    if (chunks.length === 0) {
      throw new DocumentExtractionError("NO_TEXT");
    }
    return { pageCount: document.numPages, chunks };
  } catch (error) {
    if (error instanceof DocumentExtractionError) throw error;
    if (isPasswordError(error)) {
      throw new DocumentExtractionError("ENCRYPTED_PDF");
    }
    throw new DocumentExtractionError("INVALID_PDF");
  } finally {
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // Cleanup must not replace the stable extraction result/error contract.
      }
    }
  }
}

export async function extractDocument(input: {
  bytes: Uint8Array;
  mediaType: "application/pdf" | "text/plain";
}): Promise<ExtractedDocument> {
  if (input.mediaType === "application/pdf") {
    return extractPdf(input.bytes);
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
