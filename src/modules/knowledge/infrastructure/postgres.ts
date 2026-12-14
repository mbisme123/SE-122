import type { Pool, PoolClient } from "pg";
import type {
  AccessLevel,
  DocumentVersionDto,
  DocumentVersionStatus,
} from "../../../contracts/knowledge.ts";
import {
  connectBeforeDeadline,
  setDeadlineStatementTimeout,
} from "../../../server/db/deadline.ts";
import { EXTRACTION_PIPELINE_VERSION } from "../domain/extraction-config.ts";
import { KnowledgeError } from "../domain/errors.ts";
import {
  checkTransitionRow,
  toDocumentVersionDto,
  type KnowledgeVersionRecord,
} from "../domain/lifecycle.ts";
import type {
  CreateDocumentRecordInput,
  CreateDocumentVersionRecordInput,
  KnowledgeChunkVerificationRow,
  KnowledgePersistedChunk,
  KnowledgeRetrievedChunkRow,
  KnowledgeStore,
} from "../ports/store.ts";

const INDEX_SELECT = `SELECT d.id AS "documentId", v.id AS "versionId", d.title,
 v.version, v.status, v.access_level AS "accessLevel", v.effective_from AS "effectiveFrom",
 v.effective_to AS "effectiveTo", v.source_url AS "sourceUrl", v.original_filename AS "originalFilename",
 v.media_type AS "mediaType", v.byte_length AS "byteLength", v.sha256, v.storage_key AS "storageKey",
 v.revision, v.page_count AS "pageCount", v.failure_code AS "failureCode", v.indexed_at AS "indexedAt",
 v.published_at AS "publishedAt", v.revoked_at AS "revokedAt", v.created_at AS "createdAt"
 FROM public.document_versions v JOIN public.documents d ON d.id = v.document_id WHERE v.id = $1`;

export function createPostgresKnowledgeStore(
  getPoolOrPool: Pool | (() => Pool),
): KnowledgeStore {
  const resolvePool = () =>
    typeof getPoolOrPool === "function" ? getPoolOrPool() : getPoolOrPool;

  return {
    async createDocument(input: CreateDocumentRecordInput) {
      let client: PoolClient | undefined;
      let commitUncertain = false;
      let destroyClient = false;
      try {
        client = await resolvePool().connect();
        await client.query("BEGIN");
        const document = await client.query<{ id: string }>(
          `INSERT INTO public.documents (title, created_by, created_at)
           VALUES ($1, $2, $3) RETURNING id`,
          [input.title, input.actorId, input.now],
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
            input.accessLevel,
            input.effectiveFrom,
            input.effectiveTo,
            input.sourceUrl,
            input.originalFilename,
            input.mediaType,
            input.byteLength,
            input.sha256,
            input.storageKey,
            input.actorId,
            input.now,
          ],
        );
        if (!version.rows[0]) throw new Error("Document version insert failed");
        const result: DocumentVersionDto = {
          documentId,
          versionId: version.rows[0].id,
          title: input.title,
          version: 1,
          status: "draft",
          accessLevel: input.accessLevel,
          effectiveFrom: input.effectiveFrom?.toISOString() ?? null,
          effectiveTo: input.effectiveTo?.toISOString() ?? null,
          sourceUrl: input.sourceUrl,
          originalFilename: input.originalFilename,
          mediaType: input.mediaType,
          byteLength: input.byteLength,
          sha256: input.sha256,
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
        if (!commitUncertain) {
          await client?.query("ROLLBACK").catch(() => {
            destroyClient = true;
          });
          await input.onRollback();
        }
        throw error;
      } finally {
        client?.release(commitUncertain || destroyClient);
      }
    },

    async createDocumentVersion(input: CreateDocumentVersionRecordInput) {
      let client: PoolClient | undefined;
      let commitUncertain = false;
      try {
        client = await resolvePool().connect();
        await client.query("BEGIN");
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [input.documentId],
        );
        const parent = await client.query<{ id: string; title: string }>(
          "SELECT id, title FROM public.documents WHERE id = $1",
          [input.documentId],
        );
        if (!parent.rows[0]) {
          throw new KnowledgeError("NOT_FOUND");
        }
        if (parent.rows[0].title !== input.title) {
          throw new KnowledgeError("INVALID_DOCUMENT");
        }
        const versionQuery = await client.query<{ nextVersion: number }>(
          `SELECT COALESCE(MAX(version), 0) + 1 AS "nextVersion"
           FROM public.document_versions
           WHERE document_id = $1`,
          [input.documentId],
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
            input.documentId,
            nextVersion,
            input.accessLevel,
            input.effectiveFrom,
            input.effectiveTo,
            input.sourceUrl,
            input.originalFilename,
            input.mediaType,
            input.byteLength,
            input.sha256,
            input.storageKey,
            input.actorId,
            input.now,
          ],
        );
        if (!version.rows[0]) throw new Error("Document version insert failed");
        const result: DocumentVersionDto = {
          documentId: input.documentId,
          versionId: version.rows[0].id,
          title: input.title,
          version: nextVersion,
          status: "draft",
          accessLevel: input.accessLevel,
          effectiveFrom: input.effectiveFrom?.toISOString() ?? null,
          effectiveTo: input.effectiveTo?.toISOString() ?? null,
          sourceUrl: input.sourceUrl,
          originalFilename: input.originalFilename,
          mediaType: input.mediaType,
          byteLength: input.byteLength,
          sha256: input.sha256,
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
        if (!commitUncertain) await input.onRollback();
        throw error;
      } finally {
        client?.release(commitUncertain);
      }
    },

    async transitionVersion(params) {
      const pool = resolvePool();
      let client: PoolClient | undefined;
      let committed = false;
      try {
        const initial = (
          await pool.query<KnowledgeVersionRecord>(INDEX_SELECT, [
            params.versionId,
          ])
        ).rows[0];
        if (
          checkTransitionRow(initial, params.expectedRevision, params.target)
        ) {
          return { record: initial!, transitioned: false };
        }
        if (params.verifyBeforeLock) {
          await params.verifyBeforeLock(initial!);
        }
        client = await pool.connect();
        await client.query("BEGIN");
        const current = (
          await client.query<KnowledgeVersionRecord>(
            INDEX_SELECT + " FOR UPDATE OF v",
            [params.versionId],
          )
        ).rows[0];
        if (
          !current ||
          (current.status !== params.target &&
            (current.status !== initial!.status ||
              current.revision !== initial!.revision))
        ) {
          throw new KnowledgeError("REVISION_CONFLICT");
        }
        if (
          checkTransitionRow(current, params.expectedRevision, params.target)
        ) {
          await client.query("COMMIT");
          committed = true;
          return { record: current!, transitioned: false };
        }
        if (
          params.target === "published" &&
          (current!.sha256 !== initial!.sha256 ||
            current!.byteLength !== initial!.byteLength ||
            current!.storageKey !== initial!.storageKey)
        ) {
          throw new KnowledgeError("REVISION_CONFLICT");
        }
        const now = params.now();
        const actorColumn =
          params.target === "published" ? "published_by" : "revoked_by";
        const timeColumn =
          params.target === "published" ? "published_at" : "revoked_at";
        await client.query(
          `UPDATE public.document_versions SET status=$2, revision=revision+1, ${actorColumn}=$3, ${timeColumn}=$4 WHERE id=$1`,
          [params.versionId, params.target, params.actorId, now],
        );
        const result = (
          await client.query<KnowledgeVersionRecord>(INDEX_SELECT, [
            params.versionId,
          ])
        ).rows[0];
        await client.query("COMMIT");
        committed = true;
        return { record: result, transitioned: true };
      } catch (error) {
        if (client && !committed)
          await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client?.release();
      }
    },

    async findVersionById(versionId) {
      return (
        await resolvePool().query<KnowledgeVersionRecord>(INDEX_SELECT, [
          versionId,
        ])
      ).rows[0];
    },

    async listDocumentVersions() {
      const { rows } = await resolvePool().query<{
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
      return rows.map((row) =>
        toDocumentVersionDto({ ...row, storageKey: "" }),
      );
    },

    async readPublishedChunks({
      chunkIds,
      levels,
      referenceAt,
      deadlineAt,
      signal,
    }) {
      const hydrationMs = Math.min(
        15_000,
        Math.ceil((deadlineAt ?? Infinity) - performance.now()),
      );
      if (hydrationMs < 1) throw new Error("Retrieval deadline exceeded");
      const hydrationDeadline = performance.now() + hydrationMs;
      const hydrationTimeout = AbortSignal.timeout(hydrationMs);
      const hydrationSignal = signal
        ? AbortSignal.any([signal, hydrationTimeout])
        : hydrationTimeout;
      const client = await connectBeforeDeadline(
        resolvePool(),
        hydrationSignal,
      );
      let inTx = false;
      let destroy = false;
      try {
        await client.query("BEGIN READ ONLY");
        inTx = true;
        await setDeadlineStatementTimeout(
          client,
          hydrationDeadline,
          hydrationSignal,
        );
        const rows = (
          await client.query<KnowledgeRetrievedChunkRow>(
            `SELECT c.id AS "chunkId", c.document_version_id AS "documentVersionId", d.title AS "documentTitle", v.access_level AS "accessLevel", c.text, c.page
        FROM public.chunks c JOIN public.document_versions v ON v.id=c.document_version_id JOIN public.documents d ON d.id=v.document_id
        WHERE c.id=ANY($1::uuid[]) AND v.status='published' AND v.access_level=ANY($2::text[])
          AND (v.effective_from IS NULL OR v.effective_from <= $3) AND (v.effective_to IS NULL OR $3 < v.effective_to)`,
            [chunkIds, levels, referenceAt],
          )
        ).rows;
        hydrationSignal.throwIfAborted();
        await client.query("COMMIT");
        inTx = false;
        return rows;
      } finally {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => {
            destroy = true;
          });
        }
        client.release(destroy);
      }
    },

    async withIndexingSession(versionId, work) {
      let client: PoolClient | undefined;
      let locked = false;
      let commitUncertain = false;
      try {
        client = await resolvePool().connect();
        const lock = await client.query<{ locked: boolean }>(
          "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
          [versionId],
        );
        if (!lock.rows[0]?.locked) throw new KnowledgeError("INDEX_BUSY");
        locked = true;

        const setTransactionBudget = async (
          deadlineMs: number,
          budgetSignal: AbortSignal,
        ) => {
          const remaining = deadlineMs - Date.now();
          if (budgetSignal.aborted || remaining <= 0)
            throw new Error("Index deadline exceeded");
          await client!.query(
            "SELECT set_config('statement_timeout', $1, true)",
            [`${remaining}ms`],
          );
        };

        return await work({
          async readCurrentVersion() {
            return (
              await client!.query<KnowledgeVersionRecord>(INDEX_SELECT, [
                versionId,
              ])
            ).rows[0];
          },

          async upsertChunksAndPrune(chunks, deadlineMs, budgetSignal) {
            await client!.query("BEGIN");
            const persisted: KnowledgePersistedChunk[] = [];
            try {
              await setTransactionBudget(deadlineMs, budgetSignal);
              for (const chunk of chunks) {
                await setTransactionBudget(deadlineMs, budgetSignal);
                const result = await client!.query<{ id: string }>(
                  `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256) VALUES ($1,$2,$3,$4,$5)
                  ON CONFLICT (document_version_id, chunk_index) DO UPDATE SET text = EXCLUDED.text, page = EXCLUDED.page, sha256 = EXCLUDED.sha256 RETURNING id`,
                  [
                    versionId,
                    chunk.chunkIndex,
                    chunk.text,
                    chunk.page,
                    chunk.sha256,
                  ],
                );
                persisted.push({ id: result.rows[0].id, ...chunk });
              }
              await setTransactionBudget(deadlineMs, budgetSignal);
              await client!.query(
                "DELETE FROM public.chunks WHERE document_version_id = $1 AND chunk_index >= $2",
                [versionId, persisted.length],
              );
              await setTransactionBudget(deadlineMs, budgetSignal);
              await client!.query("COMMIT");
              return persisted;
            } catch (error) {
              await client!.query("ROLLBACK");
              throw error;
            }
          },

          async finalizeIndexedVersion(params) {
            await client!.query("BEGIN");
            try {
              await setTransactionBudget(
                params.deadlineMs,
                params.budgetSignal,
              );
              const lockedRow = (
                await client!.query<KnowledgeVersionRecord>(
                  INDEX_SELECT + " FOR UPDATE OF v",
                  [versionId],
                )
              ).rows[0];
              if (
                !lockedRow ||
                lockedRow.revision !== params.original.revision ||
                lockedRow.status !== params.original.status ||
                lockedRow.sha256 !== params.original.sha256
              ) {
                throw new KnowledgeError("REVISION_CONFLICT");
              }
              await setTransactionBudget(
                params.deadlineMs,
                params.budgetSignal,
              );
              const actual = await client!.query<KnowledgeChunkVerificationRow>(
                `SELECT id, chunk_index AS "chunkIndex", sha256, text, page FROM public.chunks WHERE document_version_id = $1 ORDER BY chunk_index FOR UPDATE`,
                [versionId],
              );
              if (!params.verifyIntegrity(actual.rows)) {
                throw new Error("Index integrity verification failed");
              }
              await setTransactionBudget(
                params.deadlineMs,
                params.budgetSignal,
              );
              await client!.query(
                `UPDATE public.document_versions SET status='indexed', revision=revision+1, page_count=$2, index_model=$3, index_dimensions=$4, index_chunk_count=$5, index_manifest_sha256=$6, indexed_at=$7, extraction_pipeline_version=$8, failure_code=NULL WHERE id=$1`,
                [
                  versionId,
                  params.pageCount,
                  params.modelId,
                  params.dimensions,
                  params.expectedChunks.length,
                  params.manifestSha256,
                  params.now,
                  params.extractionPipelineVersion ??
                    EXTRACTION_PIPELINE_VERSION,
                ],
              );
              await setTransactionBudget(
                params.deadlineMs,
                params.budgetSignal,
              );
              const result = (
                await client!.query<KnowledgeVersionRecord>(INDEX_SELECT, [
                  versionId,
                ])
              ).rows[0];
              await setTransactionBudget(
                params.deadlineMs,
                params.budgetSignal,
              );
              commitUncertain = true;
              await client!.query("COMMIT");
              commitUncertain = false;
              return result;
            } catch (error) {
              if (!commitUncertain) {
                await client!.query("ROLLBACK").catch(() => {});
                throw error;
              }
              throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
            }
          },

          async markFailed({ failure, original }) {
            const updated = await client!.query(
              "UPDATE public.document_versions SET status='failed', revision=revision+1, failure_code=$2 WHERE id=$1 AND status=$3 AND revision=$4 AND sha256=$5",
              [
                versionId,
                failure,
                original.status,
                original.revision,
                original.sha256,
              ],
            );
            return (updated.rowCount ?? 0) > 0;
          },
        });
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
        client?.release(destroyClient);
      }
    },

    async markVersionFailedWithoutLock({ versionId, failure, original }) {
      const updated = await resolvePool().query(
        "UPDATE public.document_versions SET status='failed', revision=revision+1, failure_code=$2 WHERE id=$1 AND status=$3 AND revision=$4 AND sha256=$5",
        [
          versionId,
          failure,
          original.status,
          original.revision,
          original.sha256,
        ],
      );
      return (updated.rowCount ?? 0) > 0;
    },
  };
}
