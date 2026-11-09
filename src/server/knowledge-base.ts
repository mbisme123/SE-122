import "server-only";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../contracts/identity.ts";
import type {
  DocumentUploadInput,
  DocumentVersionDto,
  DocumentVersionStatus,
} from "../contracts/knowledge.ts";
import type { DocumentStorage } from "./private-document-storage.ts";
import { createFileDocumentStorage } from "./private-document-storage.ts";
import { getPool } from "./db/pool.ts";
import { requireRole } from "./identity-access.ts";

export type DocumentDraftServices = {
  pool: Pool;
  storage: DocumentStorage;
};

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid(): never {
  throw new Error("Invalid document");
}

function productionServices(): DocumentDraftServices {
  const root = process.env.DOCUMENT_STORAGE_ROOT;
  if (!root) throw new Error("DOCUMENT_STORAGE_ROOT is required");
  return { pool: getPool(), storage: createFileDocumentStorage(root) };
}

function instant(value: string | null): Date | null {
  if (value === null) return null;
  if (!UTC_INSTANT.test(value)) invalid();
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value)
    invalid();
  return parsed;
}

function validate(input: DocumentUploadInput) {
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
  const effectiveFrom = instant(input.effectiveFrom);
  const effectiveTo = instant(input.effectiveTo);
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

export async function createDocument(
  ctx: RequestContext,
  input: DocumentUploadInput,
  providedServices?: DocumentDraftServices,
): Promise<DocumentVersionDto> {
  requireRole(ctx, "staff");
  if (!(ctx.now instanceof Date) || !Number.isFinite(ctx.now.getTime()))
    invalid();
  const value = validate(input);
  const services = providedServices ?? productionServices();
  const sha256 = createHash("sha256").update(value.bytes).digest("hex");
  const storageKey = await services.storage.write(value.bytes);
  let client: PoolClient | undefined;
  try {
    client = await services.pool.connect();
    await client.query("BEGIN");
    const document = await client.query<{ id: string }>(
      `INSERT INTO public.documents (title, created_by, created_at)
       VALUES ($1, $2, $3) RETURNING id`,
      [value.title, ctx.actor.id, ctx.now],
    );
    const documentId = document.rows[0]?.id;
    if (!documentId) throw new Error("Document insert failed");
    const version = await client.query<{
      id: string;
      createdAt: Date;
    }>(
      `INSERT INTO public.document_versions
       (document_id, version, status, access_level, effective_from, effective_to,
        source_url, original_filename, media_type, byte_length, sha256, storage_key,
        created_by, created_at)
       VALUES ($1, 1, 'draft', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, created_at AS "createdAt"`,
      [
        documentId,
        value.accessLevel,
        value.effectiveFrom,
        value.effectiveTo,
        value.sourceUrl,
        value.originalFilename,
        value.mediaType,
        value.bytes.byteLength,
        sha256,
        storageKey,
        ctx.actor.id,
        ctx.now,
      ],
    );
    if (!version.rows[0]) throw new Error("Document version insert failed");
    const result: DocumentVersionDto = {
      documentId,
      versionId: version.rows[0].id,
      title: value.title,
      version: 1,
      status: "draft",
      accessLevel: value.accessLevel,
      effectiveFrom: value.effectiveFrom?.toISOString() ?? null,
      effectiveTo: value.effectiveTo?.toISOString() ?? null,
      sourceUrl: value.sourceUrl,
      originalFilename: value.originalFilename,
      mediaType: value.mediaType,
      byteLength: value.bytes.byteLength,
      sha256,
      revision: 0,
      pageCount: null,
      failureCode: null,
      indexedAt: null,
      publishedAt: null,
      revokedAt: null,
      createdAt: version.rows[0].createdAt.toISOString(),
    };
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (client) await client.query("ROLLBACK");
    await services.storage.remove(storageKey);
    throw error;
  } finally {
    client?.release();
  }
}

export async function listDocumentVersions(
  ctx: RequestContext,
  providedServices?: DocumentDraftServices,
): Promise<DocumentVersionDto[]> {
  requireRole(ctx, "staff");
  const services = providedServices ?? productionServices();
  const { rows } = await services.pool.query<{
    documentId: string;
    versionId: string;
    title: string;
    version: number;
    status: DocumentVersionStatus;
    accessLevel: "public" | "staff";
    effectiveFrom: Date | null;
    effectiveTo: Date | null;
    sourceUrl: string;
    originalFilename: string;
    mediaType: "application/pdf" | "text/plain";
    byteLength: number;
    sha256: string;
    revision: number;
    pageCount: number | null;
    failureCode: string | null;
    indexedAt: Date | null;
    publishedAt: Date | null;
    revokedAt: Date | null;
    createdAt: Date;
  }>(
    `SELECT d.id AS "documentId", v.id AS "versionId", d.title,
      v.version, v.status, v.access_level AS "accessLevel",
      v.effective_from AS "effectiveFrom", v.effective_to AS "effectiveTo",
      v.source_url AS "sourceUrl", v.original_filename AS "originalFilename",
      v.media_type AS "mediaType", v.byte_length AS "byteLength", v.sha256,
      v.revision, v.page_count AS "pageCount", v.failure_code AS "failureCode",
      v.indexed_at AS "indexedAt", v.published_at AS "publishedAt",
      v.revoked_at AS "revokedAt",
      v.created_at AS "createdAt"
     FROM public.documents d
     JOIN public.document_versions v ON v.document_id = d.id
     ORDER BY v.created_at DESC, v.id DESC
     LIMIT 200`,
  );
  return rows.map((row) => ({
    ...row,
    effectiveFrom: row.effectiveFrom?.toISOString() ?? null,
    effectiveTo: row.effectiveTo?.toISOString() ?? null,
    indexedAt: row.indexedAt?.toISOString() ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}
