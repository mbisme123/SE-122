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
