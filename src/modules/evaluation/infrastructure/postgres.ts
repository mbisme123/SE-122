import type { Pool, PoolClient } from "pg";
import type {
  ConfigEnvironmentSnapshot,
  ConfigVersionDto,
  ConfigVersionListPageDto,
  ConfigVersionListQuery,
  CorpusManifestSnapshot,
  CorpusVersionDto,
  ResolvedConfigSettings,
} from "../../../contracts/evaluation.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  lockAuthenticatedSessionForShare,
  lockUsersForShare,
  verifyReadActorSession,
} from "../../identity/infrastructure/public.ts";
import {
  readCorpusDocumentVersionsForManifest,
  type KnowledgeCorpusChunkRow,
  type KnowledgeCorpusVersionRow,
} from "../../knowledge/infrastructure/public.ts";
import { EvaluationError } from "../domain/errors.ts";
import type {
  CorpusSourceChunkRecord,
  CorpusSourceSnapshot,
  CorpusSourceVersionRecord,
  EvaluationStore,
  StoredCorpusForVerification,
  StoredCorpusLinkRecord,
} from "../ports/store.ts";

const SESSION_IDLE_TIMEOUT_MS = 30 * 60_000;

type ConfigVersionRow = {
  id: string;
  name: string;
  version: number;
  settings: ResolvedConfigSettings;
  environment: ConfigEnvironmentSnapshot;
  createdBy: string;
  createdAt: Date;
  sha256: string | null;
  frozenAt: Date | null;
};

type CorpusVersionRow = {
  id: string;
  name: string;
  version: number;
  manifest: CorpusManifestSnapshot;
  manifestSha256: string;
  indexVersion: string;
  documentCount: number;
  chunkCount: number;
  createdBy: string;
  createdAt: Date;
  frozenAt: Date | null;
};

function toConfigVersionDto(row: ConfigVersionRow): ConfigVersionDto {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    status: row.frozenAt && row.sha256 ? "frozen" : "draft",
    settings: row.settings,
    environment: row.environment,
    sha256: row.sha256,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    frozenAt: row.frozenAt?.toISOString() ?? null,
  };
}

function toCorpusVersionDto(row: CorpusVersionRow): CorpusVersionDto {
  if (!row.frozenAt) {
    throw new EvaluationError(
      "CORPUS_INTEGRITY_FAILED",
      "Corpus version is not sealed",
    );
  }
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    manifest: row.manifest,
    manifestSha256: row.manifestSha256,
    indexVersion: row.indexVersion,
    documentCount: row.documentCount,
    chunkCount: row.chunkCount,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    frozenAt: row.frozenAt.toISOString(),
  };
}

function mapKnowledgeVersion(
  row: KnowledgeCorpusVersionRow,
): CorpusSourceVersionRecord {
  return {
    documentId: row.documentId.toLowerCase(),
    versionId: row.versionId.toLowerCase(),
    title: row.title,
    version: row.version,
    status: row.status,
    accessLevel: row.accessLevel,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    sourceUrl: row.sourceUrl,
    originalFilename: row.originalFilename,
    mediaType: row.mediaType,
    byteLength: row.byteLength,
    sha256: row.sha256,
    storageKey: row.storageKey,
    revision: row.revision,
    pageCount: row.pageCount,
    indexModel: row.indexModel,
    indexDimensions: row.indexDimensions,
    indexChunkCount: row.indexChunkCount,
    indexManifestSha256: row.indexManifestSha256,
    extractionPipelineVersion: row.extractionPipelineVersion,
  };
}

function mapKnowledgeChunk(
  row: KnowledgeCorpusChunkRow,
): CorpusSourceChunkRecord {
  return {
    id: row.id.toLowerCase(),
    documentVersionId: row.documentVersionId.toLowerCase(),
    chunkIndex: row.chunkIndex,
    text: row.text,
    page: row.page,
    sha256: row.sha256,
  };
}

function snapshotsMatch(
  expected: CorpusSourceSnapshot,
  actual: CorpusSourceSnapshot,
): boolean {
  if (expected.versions.length !== actual.versions.length) return false;
  if (expected.chunks.length !== actual.chunks.length) return false;

  const expectedVersions = [...expected.versions].sort((a, b) =>
    a.versionId < b.versionId ? -1 : a.versionId > b.versionId ? 1 : 0,
  );
  const actualVersions = [...actual.versions].sort((a, b) =>
    a.versionId < b.versionId ? -1 : a.versionId > b.versionId ? 1 : 0,
  );

  for (let i = 0; i < expectedVersions.length; i++) {
    const e = expectedVersions[i]!;
    const a = actualVersions[i]!;
    if (
      e.versionId !== a.versionId ||
      e.documentId !== a.documentId ||
      e.revision !== a.revision ||
      e.status !== a.status ||
      e.accessLevel !== a.accessLevel ||
      (e.effectiveFrom?.getTime() ?? null) !==
        (a.effectiveFrom?.getTime() ?? null) ||
      (e.effectiveTo?.getTime() ?? null) !==
        (a.effectiveTo?.getTime() ?? null) ||
      e.sha256 !== a.sha256 ||
      e.byteLength !== a.byteLength ||
      e.storageKey !== a.storageKey ||
      e.extractionPipelineVersion !== a.extractionPipelineVersion ||
      e.indexModel !== a.indexModel ||
      e.indexDimensions !== a.indexDimensions ||
      e.indexChunkCount !== a.indexChunkCount ||
      e.indexManifestSha256 !== a.indexManifestSha256
    ) {
      return false;
    }
  }

  for (let i = 0; i < expected.chunks.length; i++) {
    const e = expected.chunks[i]!;
    const a = actual.chunks[i]!;
    if (
      e.id !== a.id ||
      e.documentVersionId !== a.documentVersionId ||
      e.chunkIndex !== a.chunkIndex ||
      e.page !== a.page ||
      e.sha256 !== a.sha256
    ) {
      return false;
    }
  }
  return true;
}

async function verifyWriteStaffSession(
  client: Pick<PoolClient, "query">,
  ctx: RequestContext,
  at: Date,
): Promise<void> {
  const session = await lockAuthenticatedSessionForShare(
    client,
    ctx.sessionBindingHash,
    ctx.actor.id,
  );
  if (!session) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  const checkMs = Math.max(ctx.now.getTime(), at.getTime());
  if (
    checkMs < session.createdAt.getTime() ||
    session.expiresAt.getTime() <= checkMs ||
    session.lastSeenAt.getTime() <= checkMs - SESSION_IDLE_TIMEOUT_MS
  ) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  const users = await lockUsersForShare(client, [ctx.actor.id]);
  const user = users[0];
  if (!user || !user.active) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (user.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

async function verifyReadStaffSession(
  client: Pick<PoolClient, "query">,
  ctx: RequestContext,
): Promise<void> {
  const status = await verifyReadActorSession(client, ctx, ctx.now);
  if (status === "unauthenticated") {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (status === "forbidden" || ctx.actor.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

const CONFIG_SELECT = `
  id,
  name,
  version,
  settings,
  environment,
  created_by AS "createdBy",
  created_at AS "createdAt",
  sha256,
  frozen_at AS "frozenAt"
`;

const CORPUS_SELECT = `
  id,
  name,
  version,
  manifest,
  manifest_sha256 AS "manifestSha256",
  index_version AS "indexVersion",
  document_count AS "documentCount",
  chunk_count AS "chunkCount",
  created_by AS "createdBy",
  created_at AS "createdAt",
  frozen_at AS "frozenAt"
`;

export function createPostgresEvaluationStore(
  getPoolOrPool: Pool | (() => Pool),
): EvaluationStore {
  const resolvePool = () =>
    typeof getPoolOrPool === "function" ? getPoolOrPool() : getPoolOrPool;

  async function withWriteTx<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    let client: PoolClient | undefined;
    let inTx = false;
    let commitUncertain = false;
    let destroy = false;
    try {
      client = await resolvePool().connect();
      await client.query("BEGIN");
      inTx = true;
      const result = await work(client);
      commitUncertain = true;
      await client.query("COMMIT");
      commitUncertain = false;
      inTx = false;
      return result;
    } catch (error) {
      if (inTx && !commitUncertain) {
        await client?.query("ROLLBACK").catch(() => {
          destroy = true;
        });
      }
      throw error;
    } finally {
      client?.release(commitUncertain || destroy);
    }
  }

  async function withReadTx<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    let client: PoolClient | undefined;
    let inTx = false;
    let destroy = false;
    try {
      client = await resolvePool().connect();
      await client.query("BEGIN READ ONLY");
      inTx = true;
      const result = await work(client);
      await client.query("COMMIT");
      inTx = false;
      return result;
    } finally {
      if (inTx) {
        await client?.query("ROLLBACK").catch(() => {
          destroy = true;
        });
      }
      client?.release(destroy);
    }
  }

  return {
    createConfigVersion(ctx, input) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, input.now);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`config_versions:${input.name}`],
        );
        const versionRes = await client.query<{ nextVersion: number }>(
          `SELECT COALESCE(MAX(version), 0) + 1 AS "nextVersion"
           FROM public.config_versions
           WHERE name = $1`,
          [input.name],
        );
        const nextVersion = Number(versionRes.rows[0]?.nextVersion ?? 1);
        const inserted = await client.query<ConfigVersionRow>(
          `INSERT INTO public.config_versions
           (name, version, settings, environment, created_by, created_at)
           VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)
           RETURNING ${CONFIG_SELECT}`,
          [
            input.name,
            nextVersion,
            JSON.stringify(input.settings),
            JSON.stringify(input.environment),
            ctx.actor.id,
            input.now,
          ],
        );
        const row = inserted.rows[0];
        if (!row) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toConfigVersionDto(row);
      });
    },

    listConfigVersions(
      ctx,
      query: ConfigVersionListQuery,
    ): Promise<ConfigVersionListPageDto> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const countRes = await client.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM public.config_versions`,
        );
        const totalItems = Number(countRes.rows[0]?.total ?? 0);
        const offset = (query.page - 1) * query.pageSize;
        const rowsRes = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           ORDER BY created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [query.pageSize, offset],
        );
        return {
          items: rowsRes.rows.map(toConfigVersionDto),
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            totalItems,
          },
        };
      });
    },

    getConfigVersion(ctx, id) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const res = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           WHERE id = $1`,
          [id],
        );
        return res.rows[0] ? toConfigVersionDto(res.rows[0]) : null;
      });
    },

    freezeConfigVersion(ctx, id, params) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        const locked = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           WHERE id = $1
           FOR UPDATE`,
          [id],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new EvaluationError("NOT_FOUND", "Config version not found");
        }
        if (row.frozenAt && row.sha256) {
          return toConfigVersionDto(row);
        }
        const sha256 = params.computeSha256(row.settings, row.environment);
        const frozenAt = new Date(
          Math.max(params.now.getTime(), row.createdAt.getTime()),
        );
        const updated = await client.query<ConfigVersionRow>(
          `UPDATE public.config_versions
           SET sha256 = $2,
               frozen_at = $3
           WHERE id = $1
           RETURNING ${CONFIG_SELECT}`,
          [id, sha256, frozenAt],
        );
        const saved = updated.rows[0];
        if (!saved) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toConfigVersionDto(saved);
      });
    },

    readCorpusSourceSnapshot(ctx, documentVersionIds) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const data = await readCorpusDocumentVersionsForManifest(
          client,
          documentVersionIds,
          { lockForShare: false },
        );
        return {
          versions: data.versions.map(mapKnowledgeVersion),
          chunks: data.chunks.map(mapKnowledgeChunk),
        };
      });
    },

    freezeCorpusVersion(ctx, params) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`corpus_versions:${params.name}`],
        );

        const docVersionIds = params.manifest.documents.map(
          (doc) => doc.documentVersionId,
        );
        const lockedKnowledge = await readCorpusDocumentVersionsForManifest(
          client,
          docVersionIds,
          { lockForShare: true },
        );
        const currentSnapshot: CorpusSourceSnapshot = {
          versions: lockedKnowledge.versions.map(mapKnowledgeVersion),
          chunks: lockedKnowledge.chunks.map(mapKnowledgeChunk),
        };

        if (!snapshotsMatch(params.expectedSnapshot, currentSnapshot)) {
          throw new EvaluationError(
            "CORPUS_INTEGRITY_FAILED",
            "Knowledge corpus state changed between index verification and commit",
          );
        }

        const existingRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE name = $1
             AND manifest_sha256 = $2
             AND index_version = $3`,
          [params.name, params.manifestSha256, params.indexVersion],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          if (!existing.frozenAt) {
            throw new EvaluationError("CONFLICT", "Corpus version is unsealed");
          }
          return toCorpusVersionDto(existing);
        }

        const versionRes = await client.query<{ nextVersion: number }>(
          `SELECT COALESCE(MAX(version), 0) + 1 AS "nextVersion"
           FROM public.corpus_versions
           WHERE name = $1`,
          [params.name],
        );
        const nextVersion = Number(versionRes.rows[0]?.nextVersion ?? 1);

        const insertedRes = await client.query<CorpusVersionRow>(
          `INSERT INTO public.corpus_versions
           (name, version, manifest, manifest_sha256, index_version,
            document_count, chunk_count, created_by, created_at, frozen_at)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, NULL)
           RETURNING ${CORPUS_SELECT}`,
          [
            params.name,
            nextVersion,
            JSON.stringify(params.manifest),
            params.manifestSha256,
            params.indexVersion,
            params.documentCount,
            params.chunkCount,
            ctx.actor.id,
            params.now,
          ],
        );
        const unsealed = insertedRes.rows[0];
        if (!unsealed) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }

        const linkCorpusIds: string[] = [];
        const linkDocVersionIds: string[] = [];
        const linkChunkIds: string[] = [];
        const linkChunkIndices: number[] = [];
        const linkChunkSha256s: string[] = [];

        for (const doc of params.manifest.documents) {
          for (const chunk of doc.chunks) {
            linkCorpusIds.push(unsealed.id);
            linkDocVersionIds.push(doc.documentVersionId);
            linkChunkIds.push(chunk.chunkId);
            linkChunkIndices.push(chunk.chunkIndex);
            linkChunkSha256s.push(chunk.sha256);
          }
        }

        await client.query(
          `INSERT INTO public.corpus_version_chunks
           (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
           SELECT *
           FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::int4[], $5::text[])`,
          [
            linkCorpusIds,
            linkDocVersionIds,
            linkChunkIds,
            linkChunkIndices,
            linkChunkSha256s,
          ],
        );

        if (params.beforeSealCorpus) {
          await params.beforeSealCorpus();
        }

        const sealedRes = await client.query<CorpusVersionRow>(
          `UPDATE public.corpus_versions
           SET frozen_at = $2
           WHERE id = $1
           RETURNING ${CORPUS_SELECT}`,
          [unsealed.id, params.now],
        );
        const sealed = sealedRes.rows[0];
        if (!sealed) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toCorpusVersionDto(sealed);
      });
    },

    getCorpusVersion(ctx, id) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const res = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE id = $1`,
          [id],
        );
        const row = res.rows[0];
        return row ? toCorpusVersionDto(row) : null;
      });
    },

    readFrozenCorpusForVerification(
      ctx,
      id,
    ): Promise<StoredCorpusForVerification | null> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const corpusRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE id = $1`,
          [id],
        );
        const row = corpusRes.rows[0];
        if (!row) return null;

        const linksRes = await client.query<StoredCorpusLinkRecord>(
          `SELECT document_version_id AS "documentVersionId",
                  chunk_id AS "chunkId",
                  chunk_index AS "chunkIndex",
                  chunk_sha256 AS "chunkSha256"
           FROM public.corpus_version_chunks
           WHERE corpus_version_id = $1
           ORDER BY document_version_id ASC, chunk_index ASC, chunk_id ASC`,
          [id],
        );

        const docVersionIds = Array.from(
          new Set([
            ...row.manifest.documents.map((d) => d.documentVersionId),
            ...linksRes.rows.map((l) => l.documentVersionId),
          ]),
        );
        const knowledge = await readCorpusDocumentVersionsForManifest(
          client,
          docVersionIds,
          { lockForShare: false },
        );

        return {
          corpus: {
            id: row.id,
            name: row.name,
            version: row.version,
            manifest: row.manifest,
            manifestSha256: row.manifestSha256,
            indexVersion: row.indexVersion,
            documentCount: row.documentCount,
            chunkCount: row.chunkCount,
            createdBy: row.createdBy,
            createdAt: row.createdAt.toISOString(),
            frozenAt: (row.frozenAt ?? row.createdAt).toISOString(),
          },
          frozen: row.frozenAt !== null,
          links: linksRes.rows.map((l) => ({
            documentVersionId: l.documentVersionId.toLowerCase(),
            chunkId: l.chunkId.toLowerCase(),
            chunkIndex: l.chunkIndex,
            chunkSha256: l.chunkSha256,
          })),
          currentSources: {
            versions: knowledge.versions.map(mapKnowledgeVersion),
            chunks: knowledge.chunks.map(mapKnowledgeChunk),
          },
        };
      });
    },
  };
}
