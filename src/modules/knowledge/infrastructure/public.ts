import type { PoolClient } from "pg";
import type {
  AccessLevel,
  DocumentVersionStatus,
} from "../../../contracts/knowledge.ts";

export type ChunkCitationMetadata = {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  page: number | null;
  status: DocumentVersionStatus;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  readable: boolean;
};

export async function readCitationMetadataByChunkIds(
  client: Pick<PoolClient, "query">,
  chunkIds: readonly string[],
  referenceAt: Date,
): Promise<Map<string, ChunkCitationMetadata>> {
  if (chunkIds.length === 0) return new Map();
  const res = await client.query<ChunkCitationMetadata>(
    `SELECT ch.id AS "chunkId",
            v.id AS "documentVersionId",
            d.title AS "documentTitle",
            ch.page,
            v.status,
            v.access_level AS "accessLevel",
            v.effective_from AS "effectiveFrom",
            v.effective_to AS "effectiveTo",
            (
              v.status = 'published'
              AND v.access_level = 'public'
              AND (v.effective_from IS NULL OR v.effective_from <= $2::timestamptz)
              AND (v.effective_to IS NULL OR $2::timestamptz < v.effective_to)
            ) AS readable
     FROM public.chunks ch
     JOIN public.document_versions v ON v.id = ch.document_version_id
     JOIN public.documents d ON d.id = v.document_id
     WHERE ch.id = ANY($1::uuid[])`,
    [chunkIds, referenceAt],
  );
  return new Map(res.rows.map((row) => [row.chunkId, row]));
}

export type LockedDocumentVersionRow = {
  id: string;
  documentId: string;
  documentTitle: string;
  version: number;
  status: DocumentVersionStatus;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

export async function lockDocumentVersionsForShare(
  client: PoolClient,
  versionIds: readonly string[],
  nowait = false,
): Promise<LockedDocumentVersionRow[]> {
  if (versionIds.length === 0) return [];
  const sortedIds = [...new Set(versionIds)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const lockSql = nowait ? "FOR SHARE OF v NOWAIT" : "FOR SHARE OF v";
  const res = await client.query<LockedDocumentVersionRow>(
    `SELECT v.id,
            v.document_id AS "documentId",
            d.title AS "documentTitle",
            v.version,
            v.status,
            v.access_level AS "accessLevel",
            v.effective_from AS "effectiveFrom",
            v.effective_to AS "effectiveTo"
     FROM public.document_versions v
     JOIN public.documents d ON d.id = v.document_id
     WHERE v.id = ANY($1::uuid[])
     ORDER BY v.id
     ${lockSql}`,
    [sortedIds],
  );
  return res.rows;
}

export async function readDocumentVersionsWithTitles(
  client: PoolClient,
  versionIds: readonly string[],
): Promise<LockedDocumentVersionRow[]> {
  if (versionIds.length === 0) return [];
  const res = await client.query<LockedDocumentVersionRow>(
    `SELECT v.id,
            v.document_id AS "documentId",
            d.title AS "documentTitle",
            v.version,
            v.status,
            v.access_level AS "accessLevel",
            v.effective_from AS "effectiveFrom",
            v.effective_to AS "effectiveTo"
     FROM public.document_versions v
     JOIN public.documents d ON d.id = v.document_id
     WHERE v.id = ANY($1::uuid[])`,
    [versionIds],
  );
  return res.rows;
}

export async function listSelectablePublicVersions(
  client: PoolClient,
  referenceAt: Date,
  limit = 100,
): Promise<
  Array<{
    documentVersionId: string;
    documentTitle: string;
    version: number;
    publishedAt: Date | null;
  }>
> {
  const res = await client.query<{
    documentVersionId: string;
    documentTitle: string;
    version: number;
    publishedAt: Date | null;
  }>(
    `SELECT v.id AS "documentVersionId",
            d.title AS "documentTitle",
            v.version,
            v.published_at AS "publishedAt"
     FROM public.document_versions v
     JOIN public.documents d ON d.id = v.document_id
     WHERE v.status = 'published'
       AND v.access_level = 'public'
       AND (v.effective_from IS NULL OR v.effective_from <= $1::timestamptz)
       AND (v.effective_to IS NULL OR $1::timestamptz < v.effective_to)
     ORDER BY d.title ASC, v.version DESC, v.id ASC
     LIMIT $2`,
    [referenceAt, limit],
  );
  return res.rows;
}

export type PublicChunkRow = {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  version: number;
  accessLevel: AccessLevel;
  page: number | null;
  text: string;
};

export async function readPublishedChunksByIds(
  client: PoolClient,
  chunkIds: readonly string[],
  referenceAt: Date,
): Promise<PublicChunkRow[]> {
  if (chunkIds.length === 0) return [];
  return (
    await client.query<PublicChunkRow>(
      `SELECT c.id AS "chunkId",
              c.document_version_id AS "documentVersionId",
              d.title AS "documentTitle",
              v.version,
              v.access_level AS "accessLevel",
              c.page,
              c.text
       FROM public.chunks c
       JOIN public.document_versions v ON v.id = c.document_version_id
       JOIN public.documents d ON d.id = v.document_id
       WHERE c.id = ANY($1::uuid[])
         AND v.status = 'published'
         AND v.access_level = 'public'
         AND (v.effective_from IS NULL OR v.effective_from <= $2)
         AND (v.effective_to IS NULL OR $2 < v.effective_to)`,
      [chunkIds, referenceAt],
    )
  ).rows;
}

export async function readPublishedChunksByVersionIds(
  client: PoolClient,
  versionIds: readonly string[],
  referenceAt: Date,
  limit = 12,
): Promise<PublicChunkRow[]> {
  if (versionIds.length === 0) return [];
  return (
    await client.query<PublicChunkRow>(
      `SELECT c.id AS "chunkId",
              c.document_version_id AS "documentVersionId",
              d.title AS "documentTitle",
              v.version,
              v.access_level AS "accessLevel",
              c.page,
              c.text
       FROM public.chunks c
       JOIN public.document_versions v ON v.id = c.document_version_id
       JOIN public.documents d ON d.id = v.document_id
       WHERE v.id = ANY($1::uuid[])
         AND v.status = 'published'
         AND v.access_level = 'public'
         AND (v.effective_from IS NULL OR v.effective_from <= $2)
         AND (v.effective_to IS NULL OR $2 < v.effective_to)
       ORDER BY c.chunk_index ASC, c.id ASC
       LIMIT $3`,
      [versionIds, referenceAt, limit],
    )
  ).rows;
}

export type KnowledgeCorpusVersionRow = {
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
  indexModel: string | null;
  indexDimensions: number | null;
  indexChunkCount: number | null;
  indexManifestSha256: string | null;
  extractionPipelineVersion: string | null;
  indexedAt: Date | null;
  publishedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type KnowledgeCorpusChunkRow = {
  id: string;
  documentVersionId: string;
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
};

export async function readCorpusDocumentVersionsForManifest(
  client: Pick<PoolClient, "query">,
  versionIds: readonly string[],
  options?: { lockForShare?: boolean },
): Promise<{
  versions: KnowledgeCorpusVersionRow[];
  chunks: KnowledgeCorpusChunkRow[];
}> {
  if (versionIds.length === 0) {
    return { versions: [], chunks: [] };
  }
  const sortedIds = [...new Set(versionIds)].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  const lockClause = options?.lockForShare ? "FOR SHARE OF v" : "";
  const versions = (
    await client.query<KnowledgeCorpusVersionRow>(
      `SELECT d.id AS "documentId",
              v.id AS "versionId",
              d.title,
              v.version,
              v.status,
              v.access_level AS "accessLevel",
              v.effective_from AS "effectiveFrom",
              v.effective_to AS "effectiveTo",
              v.source_url AS "sourceUrl",
              v.original_filename AS "originalFilename",
              v.media_type AS "mediaType",
              v.byte_length AS "byteLength",
              v.sha256,
              v.storage_key AS "storageKey",
              v.revision,
              v.page_count AS "pageCount",
              v.index_model AS "indexModel",
              v.index_dimensions AS "indexDimensions",
              v.index_chunk_count AS "indexChunkCount",
              v.index_manifest_sha256 AS "indexManifestSha256",
              v.extraction_pipeline_version AS "extractionPipelineVersion",
              v.indexed_at AS "indexedAt",
              v.published_at AS "publishedAt",
              v.revoked_at AS "revokedAt",
              v.created_at AS "createdAt"
       FROM public.document_versions v
       JOIN public.documents d ON d.id = v.document_id
       WHERE v.id = ANY($1::uuid[])
       ORDER BY v.id ASC
       ${lockClause}`,
      [sortedIds],
    )
  ).rows;
  const chunkLockClause = options?.lockForShare ? "FOR SHARE" : "";
  const chunks = (
    await client.query<KnowledgeCorpusChunkRow>(
      `SELECT id,
              document_version_id AS "documentVersionId",
              chunk_index AS "chunkIndex",
              text,
              page,
              sha256
       FROM public.chunks
       WHERE document_version_id = ANY($1::uuid[])
       ORDER BY document_version_id ASC, chunk_index ASC, id ASC
       ${chunkLockClause}`,
      [sortedIds],
    )
  ).rows;
  return { versions, chunks };
}
