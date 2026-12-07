import "server-only";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../contracts/identity.ts";
import type {
  DocumentUploadInput,
  DocumentVersionDto,
  DocumentVersionStatus,
  RetrievedChunk,
  SourceFile,
} from "../contracts/knowledge.ts";
import type { DocumentStorage } from "./private-document-storage.ts";
import {
  createDocumentDraftServices as productionServices,
  createKnowledgeServices as productionKnowledgeServices,
  getVectorIndex,
} from "./composition/knowledge.ts";
import { getPool } from "./db/pool.ts";
import {
  connectBeforeDeadline,
  setDeadlineStatementTimeout,
} from "./db/deadline.ts";
import { requireRole } from "../modules/identity/public.ts";
import {
  extractDocument,
  DocumentExtractionError,
} from "./document-extraction.ts";
import type { EmbeddingProvider } from "./embedding-provider.ts";
import type { VectorIndex } from "./vector-index.ts";
import {
  IndexingPermitPool,
  productionIndexingPermits,
} from "./indexing-permits.ts";
import { KnowledgeError, type IndexFailureCode } from "./knowledge-errors.ts";
import {
  formatGeminiDocumentInput,
  formatGeminiQuestionInput,
} from "./embedding-input.ts";

export type DocumentDraftServices = {
  pool: Pool;
  storage: DocumentStorage;
};

export type KnowledgeServices = DocumentDraftServices & {
  embeddings: EmbeddingProvider;
  vectors: VectorIndex;
  extract: typeof extractDocument;
  permits: IndexingPermitPool;
  now(): Date;
};

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function invalid(): never {
  throw new KnowledgeError("INVALID_DOCUMENT");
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

export async function createDocumentVersion(
  ctx: RequestContext,
  documentId: string,
  input: DocumentUploadInput,
  providedServices?: KnowledgeServices | DocumentDraftServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new KnowledgeError("FORBIDDEN");
  if (
    typeof documentId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      documentId,
    )
  ) {
    throw new KnowledgeError("INVALID_DOCUMENT");
  }
  if (!(ctx.now instanceof Date) || !Number.isFinite(ctx.now.getTime()))
    invalid();
  const value = validate(input);
  const bytes = new Uint8Array(value.bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let services: KnowledgeServices | DocumentDraftServices;
  let storageKey: string;
  try {
    services = providedServices ?? productionServices();
    storageKey = await services.storage.write(bytes);
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  let client: PoolClient | undefined;
  let commitUncertain = false;
  try {
    client = await services.pool.connect();
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [documentId],
    );
    const parent = await client.query<{ id: string; title: string }>(
      "SELECT id, title FROM public.documents WHERE id = $1",
      [documentId],
    );
    if (!parent.rows[0]) {
      throw new KnowledgeError("NOT_FOUND");
    }
    if (parent.rows[0].title !== value.title) {
      throw new KnowledgeError("INVALID_DOCUMENT");
    }
    const versionQuery = await client.query<{ nextVersion: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS "nextVersion"
       FROM public.document_versions
       WHERE document_id = $1`,
      [documentId],
    );
    const nextVersion = Number(versionQuery.rows[0]?.nextVersion ?? 1);
    const version = await client.query<{
      id: string;
      createdAt: Date;
    }>(
      `INSERT INTO public.document_versions
       (document_id, version, status, access_level, effective_from, effective_to,
        source_url, original_filename, media_type, byte_length, sha256, storage_key,
        created_by, created_at)
       VALUES ($1, $2, 'draft', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id, created_at AS "createdAt"`,
      [
        documentId,
        nextVersion,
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
      version: nextVersion,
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
    commitUncertain = true;
    await client.query("COMMIT");
    commitUncertain = false;
    return result;
  } catch (error) {
    if (client && !commitUncertain)
      await client.query("ROLLBACK").catch(() => {});
    if (!commitUncertain)
      await services.storage.remove(storageKey).catch(() => {});
    if (error instanceof KnowledgeError) throw error;
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  } finally {
    client?.release(commitUncertain);
  }
}

export async function publishDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  expectedRevision: number,
  providedServices?: KnowledgeServices | DocumentDraftServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new KnowledgeError("FORBIDDEN");
  if (
    typeof versionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      versionId,
    ) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    throw new KnowledgeError("INVALID_DOCUMENT");
  }
  return transitionVersion(
    ctx,
    versionId,
    expectedRevision,
    "published",
    providedServices,
  );
}

export async function revokeDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  expectedRevision: number,
  providedServices?: KnowledgeServices | DocumentDraftServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new KnowledgeError("FORBIDDEN");
  if (
    typeof versionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      versionId,
    ) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    throw new KnowledgeError("INVALID_DOCUMENT");
  }
  return transitionVersion(
    ctx,
    versionId,
    expectedRevision,
    "revoked",
    providedServices,
  );
}

async function transitionVersion(
  ctx: RequestContext,
  versionId: string,
  expectedRevision: number,
  target: "published" | "revoked",
  providedServices?: KnowledgeServices | DocumentDraftServices,
): Promise<DocumentVersionDto> {
  let services: KnowledgeServices | DocumentDraftServices;
  try {
    services = providedServices ?? productionKnowledgeServices();
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  const source = target === "published" ? "indexed" : "published";
  function check(row: IndexRow | undefined): boolean {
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
  let client: PoolClient | undefined;
  let committed = false;
  try {
    const initial = (
      await services.pool.query<IndexRow>(INDEX_SELECT, [versionId])
    ).rows[0];
    if (check(initial)) return indexDto(initial!);
    if (target === "published") {
      try {
        const bytes = await services.storage.read(initial!.storageKey);
        if (
          bytes.byteLength !== initial!.byteLength ||
          createHash("sha256").update(bytes).digest("hex") !== initial!.sha256
        )
          throw new Error();
      } catch {
        throw new KnowledgeError("SOURCE_INTEGRITY");
      }
    }
    client = await services.pool.connect();
    await client.query("BEGIN");
    const current = (
      await client.query<IndexRow>(INDEX_SELECT + " FOR UPDATE OF v", [
        versionId,
      ])
    ).rows[0];
    if (
      !current ||
      (current.status !== target &&
        (current.status !== initial!.status ||
          current.revision !== initial!.revision))
    )
      throw new KnowledgeError("REVISION_CONFLICT");
    if (check(current)) {
      await client.query("COMMIT");
      committed = true;
      return indexDto(current!);
    }
    if (
      target === "published" &&
      (current!.sha256 !== initial!.sha256 ||
        current!.byteLength !== initial!.byteLength ||
        current!.storageKey !== initial!.storageKey)
    )
      throw new KnowledgeError("REVISION_CONFLICT");
    const now = (services as Partial<KnowledgeServices>).now?.() ?? new Date();
    const actorColumn = target === "published" ? "published_by" : "revoked_by";
    const timeColumn = target === "published" ? "published_at" : "revoked_at";
    await client.query(
      `UPDATE public.document_versions SET status=$2, revision=revision+1, ${actorColumn}=$3, ${timeColumn}=$4 WHERE id=$1`,
      [versionId, target, ctx.actor.id, now],
    );
    const result = (await client.query<IndexRow>(INDEX_SELECT, [versionId]))
      .rows[0];
    await client.query("COMMIT");
    committed = true;
    client.release();
    client = undefined;
    if (target === "revoked") {
      try {
        await (
          (services as Partial<KnowledgeServices>).vectors ?? getVectorIndex()
        ).deleteByDocumentVersion(versionId, AbortSignal.timeout(15_000));
      } catch {
        /* Revoke is effective even if cleanup fails. */
      }
    }
    return indexDto(result);
  } catch (error) {
    if (client && !committed) await client.query("ROLLBACK").catch(() => {});
    if (error instanceof KnowledgeError) throw error;
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  } finally {
    client?.release();
  }
}

function allowedLevels(ctx: RequestContext): ("public" | "staff")[] {
  if (
    !ctx?.actor ||
    !["staff", "student"].includes(ctx.actor.role) ||
    !ctx.actor.id ||
    !ctx.sessionBindingHash
  )
    throw new KnowledgeError("FORBIDDEN");
  return ctx.actor.role === "staff" ? ["public", "staff"] : ["public"];
}

export type RetrievalPolicy = {
  externalPublicOnly?: boolean;
  signal?: AbortSignal;
  deadlineAt?: number;
};

export async function retrieveSources(
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  providedServices?: KnowledgeServices,
  policy?: RetrievalPolicy,
): Promise<RetrievedChunk[]> {
  const actorLevels = allowedLevels(ctx);
  const levels: ("public" | "staff")[] = policy?.externalPublicOnly
    ? ["public"]
    : actorLevels;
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
  try {
    const services = providedServices ?? productionKnowledgeServices();
    const timeoutSignal = AbortSignal.timeout(15_000);
    const signal = policy?.signal
      ? AbortSignal.any([policy.signal, timeoutSignal])
      : timeoutSignal;
    const embeddings = await waitForAbort(
      () =>
        services.embeddings.embed(
          [formatGeminiQuestionInput(normalized)],
          signal,
        ),
      signal,
    );
    if (
      embeddings.length !== 1 ||
      embeddings[0].length !== 1024 ||
      embeddings[0].some((value) => !Number.isFinite(value))
    )
      throw new Error();
    const vectorTimeout = AbortSignal.timeout(15_000);
    const vectorSignal = policy?.signal
      ? AbortSignal.any([policy.signal, vectorTimeout])
      : vectorTimeout;
    const candidates = await waitForAbort(
      () =>
        services.vectors.query(
          {
            embedding: embeddings[0],
            limit: 60,
            accessLevels: levels,
            modelId: services.embeddings.modelId,
            dimensions: services.embeddings.dimensions,
          },
          vectorSignal,
        ),
      vectorSignal,
    );
    const valid = candidates
      .slice(0, 60)
      .filter(
        (candidate) =>
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
            candidate.chunkId,
          ) && Number.isFinite(candidate.distance),
      );
    policy?.signal?.throwIfAborted();
    if (!valid.length) return [];
    const hydrationMs = Math.min(
      15_000,
      Math.ceil((policy?.deadlineAt ?? Infinity) - performance.now()),
    );
    if (hydrationMs < 1) throw new Error("Retrieval deadline exceeded");
    const hydrationDeadline = performance.now() + hydrationMs;
    const hydrationTimeout = AbortSignal.timeout(hydrationMs);
    const hydrationSignal = policy?.signal
      ? AbortSignal.any([policy.signal, hydrationTimeout])
      : hydrationTimeout;
    const client = await connectBeforeDeadline(services.pool, hydrationSignal);
    let inTx = false;
    let destroy = false;
    let rows: {
      chunkId: string;
      documentVersionId: string;
      documentTitle: string;
      accessLevel: "public" | "staff";
      text: string;
      page: number | null;
    }[];
    try {
      await client.query("BEGIN READ ONLY");
      inTx = true;
      await setDeadlineStatementTimeout(
        client,
        hydrationDeadline,
        hydrationSignal,
      );
      rows = (
        await client.query<(typeof rows)[number]>(
          `SELECT c.id AS "chunkId", c.document_version_id AS "documentVersionId", d.title AS "documentTitle", v.access_level AS "accessLevel", c.text, c.page
      FROM public.chunks c JOIN public.document_versions v ON v.id=c.document_version_id JOIN public.documents d ON d.id=v.document_id
      WHERE c.id=ANY($1::uuid[]) AND v.status='published' AND v.access_level=ANY($2::text[])
        AND (v.effective_from IS NULL OR v.effective_from <= $3) AND (v.effective_to IS NULL OR $3 < v.effective_to)`,
          [valid.map((item) => item.chunkId), levels, referenceAt],
        )
      ).rows;
      hydrationSignal.throwIfAborted();
      await client.query("COMMIT");
      inTx = false;
    } finally {
      if (inTx) {
        await client.query("ROLLBACK").catch(() => {
          destroy = true;
        });
      }
      client.release(destroy);
    }
    const distances = new Map<string, number>();
    for (const candidate of valid) {
      const id = candidate.chunkId.toLowerCase();
      distances.set(
        id,
        Math.min(distances.get(id) ?? Infinity, candidate.distance),
      );
    }
    return rows
      .map((row) => ({
        ...row,
        score: Math.max(0, Math.min(1, 1 - distances.get(row.chunkId)!)),
      }))
      .sort(
        (a, b) =>
          b.score - a.score ||
          (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0),
      )
      .slice(0, 6);
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
}

export async function readSource(
  ctx: RequestContext,
  versionId: string,
  page?: number,
  providedServices?: KnowledgeServices,
): Promise<SourceFile> {
  const levels = allowedLevels(ctx);
  if (
    typeof versionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      versionId,
    ) ||
    (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  )
    throw new KnowledgeError("NOT_FOUND");
  let services: KnowledgeServices;
  try {
    services = providedServices ?? productionKnowledgeServices();
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  let row: IndexRow | undefined;
  try {
    row = (await services.pool.query<IndexRow>(INDEX_SELECT, [versionId]))
      .rows[0];
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  if (
    !row ||
    row.status !== "published" ||
    !levels.includes(row.accessLevel) ||
    (row.effectiveFrom && row.effectiveFrom > ctx.now) ||
    (row.effectiveTo && row.effectiveTo <= ctx.now) ||
    (page !== undefined &&
      (row.mediaType !== "application/pdf" ||
        row.pageCount === null ||
        page > row.pageCount))
  )
    throw new KnowledgeError("NOT_FOUND");
  let bytes: Uint8Array;
  try {
    bytes = await services.storage.read(row.storageKey);
    if (
      bytes.byteLength !== row.byteLength ||
      createHash("sha256").update(bytes).digest("hex") !== row.sha256
    )
      throw new Error();
  } catch {
    throw new KnowledgeError("SOURCE_INTEGRITY");
  }
  let current: IndexRow | undefined;
  try {
    current = (await services.pool.query<IndexRow>(INDEX_SELECT, [versionId]))
      .rows[0];
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  if (
    !current ||
    current.status !== "published" ||
    current.revision !== row.revision ||
    current.storageKey !== row.storageKey ||
    current.sha256 !== row.sha256 ||
    current.byteLength !== row.byteLength ||
    !levels.includes(current.accessLevel) ||
    (current.effectiveFrom && current.effectiveFrom > ctx.now) ||
    (current.effectiveTo && current.effectiveTo <= ctx.now)
  )
    throw new KnowledgeError("NOT_FOUND");
  return {
    title: current.title,
    mediaType:
      current.mediaType === "text/plain"
        ? "text/plain; charset=utf-8"
        : "application/pdf",
    bytes: new Uint8Array(bytes),
    pageCount: current.pageCount,
  };
}

export async function listDocumentVersions(
  ctx: RequestContext,
  providedServices?: DocumentDraftServices,
): Promise<DocumentVersionDto[]> {
  requireRole(ctx, "staff");
  const pool = providedServices?.pool ?? getPool();
  const { rows } = await pool.query<{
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

type IndexRow = {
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
  storageKey: string;
  revision: number;
  pageCount: number | null;
  failureCode: string | null;
  indexedAt: Date | null;
  publishedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

const INDEX_SELECT = `SELECT d.id AS "documentId", v.id AS "versionId", d.title,
 v.version, v.status, v.access_level AS "accessLevel", v.effective_from AS "effectiveFrom",
 v.effective_to AS "effectiveTo", v.source_url AS "sourceUrl", v.original_filename AS "originalFilename",
 v.media_type AS "mediaType", v.byte_length AS "byteLength", v.sha256, v.storage_key AS "storageKey",
 v.revision, v.page_count AS "pageCount", v.failure_code AS "failureCode", v.indexed_at AS "indexedAt",
 v.published_at AS "publishedAt", v.revoked_at AS "revokedAt", v.created_at AS "createdAt"
 FROM public.document_versions v JOIN public.documents d ON d.id = v.document_id WHERE v.id = $1`;

function indexDto(row: IndexRow): DocumentVersionDto {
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

async function waitForAbort<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw new Error("Index request timed out");
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("Index request timed out"));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function indexDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  providedServices?: KnowledgeServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new KnowledgeError("FORBIDDEN");
  if (
    typeof versionId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      versionId,
    )
  )
    throw new KnowledgeError("INVALID_DOCUMENT");
  const permits = providedServices?.permits ?? productionIndexingPermits;
  const releasePermit = permits.tryAcquire();
  if (!releasePermit) throw new KnowledgeError("INDEX_CAPACITY");
  let client: PoolClient | undefined;
  let locked = false;
  let partial = false;
  let commitUncertain = false;
  let original: IndexRow | undefined;
  let failure: IndexFailureCode | undefined;
  let services: KnowledgeServices | undefined;
  try {
    services = providedServices ?? productionKnowledgeServices();
    const found = await services.pool.query<IndexRow>(INDEX_SELECT, [
      versionId,
    ]);
    original = found.rows[0];
    if (!original) throw new KnowledgeError("NOT_FOUND");
    if (original.accessLevel !== "public")
      throw new KnowledgeError("FORBIDDEN");
    if (["indexed", "published", "revoked"].includes(original.status))
      return indexDto(original);
    if (!["draft", "failed"].includes(original.status))
      throw new KnowledgeError("INVALID_STATE");
    let extracted: Awaited<ReturnType<typeof extractDocument>> | undefined;
    let extractionError: unknown;
    try {
      const bytes = await services.storage.read(original.storageKey);
      if (
        bytes.byteLength !== original.byteLength ||
        createHash("sha256").update(bytes).digest("hex") !== original.sha256
      )
        throw new Error();
      failure = undefined;
      extracted = await services.extract({
        bytes,
        mediaType: original.mediaType,
      });
    } catch (error) {
      failure =
        error instanceof DocumentExtractionError
          ? error.code
          : "SOURCE_INTEGRITY";
      extractionError = error;
    }
    client = await services.pool.connect();
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
      [versionId],
    );
    if (!lock.rows[0]?.locked) throw new KnowledgeError("INDEX_BUSY");
    locked = true;
    const budget = AbortSignal.timeout(40_000);
    const deadline = Date.now() + 40_000;
    const setTransactionBudget = async () => {
      const remaining = deadline - Date.now();
      if (budget.aborted || remaining <= 0)
        throw new Error("Index deadline exceeded");
      await client!.query("SELECT set_config('statement_timeout', $1, true)", [
        `${remaining}ms`,
      ]);
    };
    const current = (await client.query<IndexRow>(INDEX_SELECT, [versionId]))
      .rows[0];
    if (
      !current ||
      current.revision !== original.revision ||
      current.status !== original.status ||
      current.sha256 !== original.sha256
    )
      throw new KnowledgeError("REVISION_CONFLICT");
    if (!extracted) throw extractionError ?? new Error();
    await client.query("BEGIN");
    const chunks: Array<{
      id: string;
      chunkIndex: number;
      text: string;
      page: number | null;
      sha256: string;
    }> = [];
    try {
      await setTransactionBudget();
      for (const chunk of extracted.chunks) {
        await setTransactionBudget();
        const result = await client.query<{ id: string }>(
          `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (document_version_id, chunk_index) DO UPDATE SET text = EXCLUDED.text, page = EXCLUDED.page, sha256 = EXCLUDED.sha256 RETURNING id`,
          [versionId, chunk.chunkIndex, chunk.text, chunk.page, chunk.sha256],
        );
        chunks.push({ id: result.rows[0].id, ...chunk });
      }
      await setTransactionBudget();
      await client.query(
        "DELETE FROM public.chunks WHERE document_version_id = $1 AND chunk_index >= $2",
        [versionId, chunks.length],
      );
      await setTransactionBudget();
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
    const manifest = createHash("sha256")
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
    for (let start = 0; start < chunks.length; start += 32) {
      const batch = chunks.slice(start, start + 32);
      failure = "EMBEDDING_UNAVAILABLE";
      if (services.embeddings.dimensions !== 1024) throw new Error();
      const embeddingSignal = AbortSignal.any([
        budget,
        AbortSignal.timeout(15_000),
      ]);
      const vectors = await waitForAbort(
        () =>
          services!.embeddings.embed(
            batch.map((chunk) =>
              formatGeminiDocumentInput(original!.title, chunk.text),
            ),
            embeddingSignal,
          ),
        embeddingSignal,
      );
      if (
        budget.aborted ||
        vectors.length !== batch.length ||
        vectors.some(
          (vector) =>
            vector.length !== 1024 ||
            vector.some((value) => !Number.isFinite(value)),
        )
      )
        throw new Error();
      failure = "VECTOR_INDEX_UNAVAILABLE";
      partial = true;
      await services.vectors.upsert(
        batch.map((chunk, i) => ({
          chunkId: chunk.id,
          documentVersionId: versionId,
          accessLevel: original!.accessLevel,
          modelId: services!.embeddings.modelId,
          dimensions: services!.embeddings.dimensions,
          chunkIndex: chunk.chunkIndex,
          text: chunk.text,
          page: chunk.page,
          sha256: chunk.sha256,
          embedding: vectors[i],
        })),
        budget,
      );
      if (budget.aborted) throw new Error();
    }
    failure = "INDEX_INTEGRITY";
    await client.query("BEGIN");
    try {
      await setTransactionBudget();
      const lockedRow = (
        await client.query<IndexRow>(INDEX_SELECT + " FOR UPDATE OF v", [
          versionId,
        ])
      ).rows[0];
      if (
        !lockedRow ||
        lockedRow.revision !== original.revision ||
        lockedRow.status !== original.status ||
        lockedRow.sha256 !== original.sha256
      )
        throw new KnowledgeError("REVISION_CONFLICT");
      await setTransactionBudget();
      const actual = await client.query<{
        id: string;
        chunkIndex: number;
        sha256: string;
        text: string;
        page: number | null;
      }>(
        `SELECT id, chunk_index AS "chunkIndex", sha256, text, page FROM public.chunks WHERE document_version_id = $1 ORDER BY chunk_index FOR UPDATE`,
        [versionId],
      );
      if (
        budget.aborted ||
        !chunks.length ||
        actual.rows.length !== chunks.length ||
        actual.rows.some(
          (row, index) =>
            row.text !== chunks[index].text ||
            row.page !== chunks[index].page ||
            createHash("sha256").update(row.text, "utf8").digest("hex") !==
              row.sha256,
        ) ||
        createHash("sha256")
          .update(
            JSON.stringify(
              actual.rows.map(({ id, chunkIndex, sha256 }) => ({
                id,
                chunkIndex,
                sha256,
              })),
            ),
          )
          .digest("hex") !== manifest
      )
        throw new Error();
      await setTransactionBudget();
      await client.query(
        `UPDATE public.document_versions SET status='indexed', revision=revision+1, page_count=$2, index_model=$3, index_dimensions=$4, index_chunk_count=$5, index_manifest_sha256=$6, indexed_at=$7, failure_code=NULL WHERE id=$1`,
        [
          versionId,
          extracted.pageCount,
          services.embeddings.modelId,
          services.embeddings.dimensions,
          chunks.length,
          manifest,
          services.now(),
        ],
      );
      await setTransactionBudget();
      const result = (await client.query<IndexRow>(INDEX_SELECT, [versionId]))
        .rows[0];
      await setTransactionBudget();
      commitUncertain = true;
      await client.query("COMMIT");
      commitUncertain = false;
      return indexDto(result);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } catch (error) {
    if (commitUncertain) throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
    if (partial && services) {
      try {
        await services.vectors.deleteByDocumentVersion(
          versionId,
          AbortSignal.timeout(15_000),
        );
      } catch {
        // Failure persistence must not be replaced by a cleanup error.
      }
    }
    if (error instanceof KnowledgeError) throw error;
    if (failure && original && services) {
      let updated;
      try {
        updated = await (client ?? services.pool).query(
          "UPDATE public.document_versions SET status='failed', revision=revision+1, failure_code=$2 WHERE id=$1 AND status=$3 AND revision=$4 AND sha256=$5",
          [
            versionId,
            failure,
            original.status,
            original.revision,
            original.sha256,
          ],
        );
      } catch {
        throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
      }
      if (!updated.rowCount) throw new KnowledgeError("REVISION_CONFLICT");
      throw new KnowledgeError(
        failure === "SOURCE_INTEGRITY"
          ? "SOURCE_INTEGRITY"
          : error instanceof DocumentExtractionError
            ? "INVALID_DOCUMENT"
            : "DEPENDENCY_UNAVAILABLE",
      );
    }
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  } finally {
    let destroyClient = commitUncertain;
    if (client && locked) {
      try {
        const result = await client.query<{ unlocked: boolean }>(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked",
          [versionId],
        );
        destroyClient ||= result.rows[0]?.unlocked !== true;
      } catch {
        destroyClient = true;
      }
    }
    try {
      client?.release(destroyClient);
    } finally {
      releasePermit();
    }
  }
}
