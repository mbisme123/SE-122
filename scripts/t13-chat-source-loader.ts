import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ChatTestCaseInput } from "../src/contracts/test-suites.ts";
import {
  DocumentExtractionError,
  extractDocument,
  type ExtractedChunk,
} from "../src/modules/knowledge/infrastructure/document-extraction.ts";

export const DEFERRED_CHAT_CASE_KEYS = new Set(["DEV-CAND-CHAT-050"]);
export const MANUAL_RUBRIC_CHAT_CASE_KEYS = new Set(["DEV-CAND-CHAT-061"]);

export type CorpusItem = {
  id: string;
  title: string;
  localPath: string | null;
  sha256: string;
  accessLevel: string;
  officialUrl: string;
  mediaType: string;
};

export type BoundSource = {
  item: CorpusItem;
  bytes: Buffer;
  chunks: ExtractedChunk[];
  pageCount: number | null;
  versionId: string;
};

export type ChatBindResult =
  | { ok: true; items: CorpusItem[] }
  | {
      ok: false;
      execution: "deferred" | "unmapped";
      reason: string;
    };

type CachedExtraction = {
  chunks: ExtractedChunk[];
  pageCount: number | null;
};

const pdfCache = new Map<string, CachedExtraction>();

function cacheKeyForSource(
  item: Pick<CorpusItem, "id" | "mediaType">,
  resolvedPath: string,
  actualSha256: string,
) {
  return JSON.stringify([item.id, resolvedPath, item.mediaType, actualSha256]);
}

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function uuidFromSeed(seed: string) {
  const hex = createHash("sha256").update(seed).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function inspectLocalPdf(item: CorpusItem | undefined, sourceId: string) {
  if (!item) return `missing_corpus:${sourceId}`;
  if (item.accessLevel !== "public") return `non_public_source:${sourceId}`;
  if (!item.localPath || item.mediaType !== "application/pdf") {
    return `missing_local_pdf:${sourceId}`;
  }
  if (!existsSync(item.localPath)) return `missing_file:${sourceId}`;
  return null;
}

export function bindChatCase(
  candidate: Pick<
    ChatTestCaseInput,
    "caseKey" | "principal" | "fixture"
  >,
  corpus: { items: CorpusItem[] },
): ChatBindResult {
  if (DEFERRED_CHAT_CASE_KEYS.has(candidate.caseKey)) {
    return {
      ok: false,
      execution: "deferred",
      reason: "waiting_label_convention",
    };
  }
  if (candidate.principal.accountRef !== candidate.fixture.ownerAccountRef) {
    return {
      ok: false,
      execution: "unmapped",
      reason: "principal_owner_mismatch",
    };
  }
  const items: CorpusItem[] = [];
  for (const sourceId of candidate.fixture.corpusSourceIds) {
    const item = corpus.items.find((entry) => entry.id === sourceId);
    const problem = inspectLocalPdf(item, sourceId);
    if (problem) {
      return { ok: false, execution: "unmapped", reason: problem };
    }
    items.push(item!);
  }
  return { ok: true, items };
}

export async function loadBoundSource(item: CorpusItem): Promise<BoundSource> {
  if (!item.localPath) {
    throw new Error(`missing_local_pdf:${item.id}`);
  }
  const resolvedPath = resolve(item.localPath);
  const bytes = await readFile(resolvedPath);
  const actualSha256 = digest(bytes);
  if (actualSha256 !== item.sha256) {
    throw new Error(`sha256_mismatch:${item.id}`);
  }
  const key = cacheKeyForSource(item, resolvedPath, actualSha256);
  let extracted = pdfCache.get(key);
  if (!extracted) {
    const parsed = await extractDocument({
      bytes,
      mediaType: "application/pdf",
    });
    extracted = {
      chunks: parsed.chunks,
      pageCount: parsed.pageCount,
    };
    pdfCache.set(key, extracted);
  }
  return {
    item,
    bytes,
    chunks: extracted.chunks,
    pageCount: extracted.pageCount,
    versionId: uuidFromSeed(`version:${item.id}`),
  };
}

function isNoText(error: unknown) {
  return (
    (error instanceof DocumentExtractionError && error.code === "NO_TEXT") ||
    (error instanceof Error &&
      error.message === "Document contains no extractable text")
  );
}

export async function loadBoundSourcesForCase(items: readonly CorpusItem[]) {
  const sources: BoundSource[] = [];
  for (const item of items) {
    try {
      sources.push(await loadBoundSource(item));
    } catch (error) {
      if (isNoText(error)) {
        return {
          ok: false as const,
          execution: "unmapped" as const,
          reason: `unreadable_pdf:${item.id}`,
          sources: [] as BoundSource[],
          skipped: [`unreadable_pdf:${item.id}`],
          diagnostic: false as const,
        };
      }
      throw error;
    }
  }
  return {
    ok: true as const,
    sources,
    skipped: [] as string[],
    diagnostic: false as const,
  };
}

export async function loadBoundSourcesDiagnostic(items: readonly CorpusItem[]) {
  const sources: BoundSource[] = [];
  const skipped: string[] = [];
  for (const item of items) {
    try {
      sources.push(await loadBoundSource(item));
    } catch (error) {
      if (isNoText(error)) {
        skipped.push(`unreadable_pdf:${item.id}`);
        continue;
      }
      throw error;
    }
  }
  return {
    ok: sources.length > 0,
    sources,
    skipped,
    diagnostic: true as const,
    countsAsContract: false as const,
  };
}
