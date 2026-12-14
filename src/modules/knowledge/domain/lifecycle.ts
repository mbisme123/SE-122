import { createHash } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  AccessLevel,
  DocumentUploadInput,
  DocumentVersionDto,
  DocumentVersionStatus,
  RetrievedChunk,
} from "../../../contracts/knowledge.ts";
import { KnowledgeError } from "./errors.ts";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ValidatedUpload = {
  title: string;
  sourceUrl: string;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  originalFilename: string;
  mediaType: "application/pdf" | "text/plain";
  bytes: Uint8Array;
};

export type KnowledgeVersionRecord = {
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  status: DocumentVersionStatus;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  sourceUrl: string;
  originalFilename: string;
  mediaType: "application/pdf" | "text/plain";
  byteLength: number;
  sha256: string;
  storageKey: string;
  revision: number;
  pageCount: number | null;
  failureCode: string | null;
  indexedAt: Date | null;
  publishedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function normalizeVersionId(versionId: string): string {
  return versionId.toLowerCase();
}

export function toDocumentVersionDto(
  row: KnowledgeVersionRecord,
): DocumentVersionDto {
  const { storageKey, ...safe } = row;
  void storageKey;
  return {
    ...safe,
    effectiveFrom: row.effectiveFrom?.toISOString() ?? null,
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    indexedAt: row.indexedAt?.toISOString() ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function invalid(): never {
  throw new KnowledgeError("INVALID_DOCUMENT");
}

function parseUtcInstant(value: string | null): Date | null {
  if (value === null) return null;
  if (!UTC_INSTANT.test(value)) invalid();
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value)
    invalid();
  return parsed;
}

export function validateDocumentUploadInput(
  input: DocumentUploadInput,
): ValidatedUpload {
  if (!input || typeof input !== "object") invalid();
  const title = input.title?.trim().normalize("NFC");
  if (!title || title.length > 200 || title.includes("\0")) invalid();
  let sourceUrl: URL;
  try {
    sourceUrl = new URL(input.sourceUrl);
  } catch {
    invalid();
  }
  if (
    sourceUrl.protocol !== "https:" ||
    sourceUrl.username ||
    sourceUrl.password ||
    sourceUrl.href.length > 2048
  )
    invalid();
  if (!(["public", "staff"] as const).includes(input.accessLevel)) invalid();
  const effectiveFrom = parseUtcInstant(input.effectiveFrom);
  const effectiveTo = parseUtcInstant(input.effectiveTo);
  if (effectiveFrom && effectiveTo && effectiveTo <= effectiveFrom) invalid();
  const file = input.file;
  const originalFilename = file?.name?.trim().normalize("NFC");
  if (
    !originalFilename ||
    originalFilename.length > 255 ||
    originalFilename === "." ||
    originalFilename === ".." ||
    /[\\/\0\u0001-\u001f]/.test(originalFilename)
  )
    invalid();
  if (!(file.bytes instanceof Uint8Array)) invalid();
  if (file.bytes.byteLength < 1 || file.bytes.byteLength > MAX_FILE_BYTES)
    invalid();
  if (file.mediaType === "text/plain") {
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
        file.bytes,
      );
      if (decoded.includes("\0")) invalid();
    } catch {
      invalid();
    }
  } else if (file.mediaType === "application/pdf") {
    if (new TextDecoder("ascii").decode(file.bytes.subarray(0, 5)) !== "%PDF-")
      invalid();
  } else invalid();
  return {
    title,
    sourceUrl: sourceUrl.href,
    accessLevel: input.accessLevel,
    effectiveFrom,
    effectiveTo,
    originalFilename,
    mediaType: file.mediaType,
    bytes: file.bytes,
  };
}

export function checkTransitionRow(
  row: KnowledgeVersionRecord | undefined,
  expectedRevision: number,
  target: "published" | "revoked",
): boolean {
  const source = target === "published" ? "indexed" : "published";
  if (!row) throw new KnowledgeError("NOT_FOUND");
  if (row.status === target) {
    if (
      expectedRevision !== row.revision &&
      expectedRevision !== row.revision - 1
    )
      throw new KnowledgeError("REVISION_CONFLICT");
    return true;
  }
  if (row.status !== source) throw new KnowledgeError("INVALID_STATE");
  if (row.revision !== expectedRevision)
    throw new KnowledgeError("REVISION_CONFLICT");
  return false;
}

export function allowedAccessLevelsForActor(
  ctx: RequestContext,
): AccessLevel[] {
  if (
    !ctx?.actor ||
    !["staff", "student", "teacher"].includes(ctx.actor.role) ||
    !ctx.actor.id ||
    !ctx.sessionBindingHash
  )
    throw new KnowledgeError("FORBIDDEN");
  return ctx.actor.role === "staff" ? ["public", "staff"] : ["public"];
}

export function validateQueryText(query: string, referenceAt: Date): string {
  if (
    typeof query !== "string" ||
    !(referenceAt instanceof Date) ||
    !Number.isFinite(referenceAt.getTime())
  )
    throw new KnowledgeError("INVALID_QUERY");
  const normalized = query
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  if (!normalized || Array.from(normalized).length > 4000)
    throw new KnowledgeError("INVALID_QUERY");
  return normalized;
}

export function isVersionReadable(
  version: Pick<
    KnowledgeVersionRecord,
    "status" | "accessLevel" | "effectiveFrom" | "effectiveTo"
  >,
  levels: readonly AccessLevel[],
  now: Date,
): boolean {
  return (
    version.status === "published" &&
    levels.includes(version.accessLevel) &&
    (!version.effectiveFrom || version.effectiveFrom <= now) &&
    (!version.effectiveTo || version.effectiveTo > now)
  );
}

export function computeChunkManifestSha256(
  chunks: ReadonlyArray<{ id: string; chunkIndex: number; sha256: string }>,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        chunks.map(({ id, chunkIndex, sha256 }) => ({
          id,
          chunkIndex,
          sha256,
        })),
      ),
    )
    .digest("hex");
}

export function rankRetrievedChunks(
  rows: ReadonlyArray<{
    chunkId: string;
    documentVersionId: string;
    documentTitle: string;
    accessLevel: AccessLevel;
    text: string;
    page: number | null;
  }>,
  distances: ReadonlyMap<string, number>,
  query = "",
): RetrievedChunk[] {
  const circularNumber = /\b\d{1,3}\/\d{4}\/TT-BGDĐT\b/iu;
  const circular = query.match(circularNumber)?.[0].toUpperCase();
  const article = query.match(/Điều\s+(\d{1,3})(?![\p{L}\d])/iu)?.[1];
  const articleHeading =
    circular && article
      ? new RegExp(`(?:^|[.;]\\s+)Điều\\s+${article}[.:]\\s+`, "iu")
      : null;
  const citedPages = new Set<string>();
  if (articleHeading) {
    for (const row of rows) {
      if (
        row.page !== null &&
        row.documentTitle.match(circularNumber)?.[0].toUpperCase() ===
          circular &&
        articleHeading.test(row.text)
      ) {
        citedPages.add(`${row.documentVersionId}:${row.page}`);
      }
    }
  }
  const matchesCitation = (row: (typeof rows)[number]) =>
    Number(citedPages.has(`${row.documentVersionId}:${row.page}`));

  return rows
    .map((row) => ({
      ...row,
      score: Math.max(0, Math.min(1, 1 - distances.get(row.chunkId)!)),
    }))
    .sort(
      (a, b) =>
        matchesCitation(b) - matchesCitation(a) ||
        b.score - a.score ||
        (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0),
    )
    .slice(0, 6);
}
