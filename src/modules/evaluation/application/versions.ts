import { createHash } from "node:crypto";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  EvaluationContractError,
  VECTOR_DIGEST_VERSION,
  assertSupportedGenerationParameters,
  isValidUuid,
  parseConfigVersionListQuery,
  parseCorpusManifestInput,
  parseCreateConfigVersionInput,
  type ConfigVersionDto,
  type ConfigVersionListPageDto,
  type CorpusDocumentManifestEntry,
  type CorpusManifestSnapshot,
  type CorpusVerificationIssue,
  type CorpusVerificationResult,
  type CorpusVersionDto,
} from "../../../contracts/evaluation.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  CHUNK_OVERLAP_CODE_POINTS,
  EXTRACTION_NORMALIZATION,
  EXTRACTION_PIPELINE_VERSION,
  MAX_CHUNK_CODE_POINTS,
  computeChunkManifestSha256,
} from "../../knowledge/public.ts";
import { EvaluationError } from "../domain/errors.ts";
import {
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeVectorEmbeddingDigest,
  normalizeCorpusManifest,
  resolveConfigSettings,
} from "../domain/snapshot.ts";
import type {
  CorpusSourceChunkRecord,
  CorpusSourceSnapshot,
  CorpusSourceVersionRecord,
  EvaluationModuleServices,
  StoredCorpusForVerification,
} from "../ports/store.ts";

function assertStaffContext(ctx: RequestContext): void {
  if (
    !ctx?.actor?.id ||
    !isValidUuid(ctx.actor.id) ||
    !ctx.sessionBindingHash ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (ctx.actor.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

function mapContractError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof EvaluationContractError) {
      throw new EvaluationError(error.code, error.message);
    }
    throw error;
  }
}

function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function isVectorCollectionMissing(error: unknown): boolean {
  return (
    error instanceof Error && error.message === "VECTOR_COLLECTION_NOT_FOUND"
  );
}

export async function createConfigVersion(
  ctx: RequestContext,
  rawInput: unknown,
  services: Pick<
    EvaluationModuleServices,
    "store" | "collectEnvironment" | "now"
  >,
): Promise<ConfigVersionDto> {
  assertStaffContext(ctx);
  const parsed = mapContractError(() =>
    parseCreateConfigVersionInput(rawInput),
  );
  const resolved = resolveConfigSettings(parsed.settings);
  const environment = await services.collectEnvironment({
    generationProvider: resolved.generation.provider,
    generationModelId: resolved.generation.requestedModelId,
    embeddingProvider: resolved.embedding.provider,
    embeddingModelId: resolved.embedding.requestedModelId,
    embeddingDimensions: resolved.embedding.dimensions,
  });

  return services.store.createConfigVersion(ctx, {
    name: parsed.name,
    settings: resolved,
    environment,
    now: services.now(),
  });
}

export async function listConfigVersions(
  ctx: RequestContext,
  rawQuery: URLSearchParams | { page?: number; pageSize?: number },
  services: Pick<EvaluationModuleServices, "store">,
): Promise<ConfigVersionListPageDto> {
  assertStaffContext(ctx);
  const params =
    rawQuery instanceof URLSearchParams
      ? rawQuery
      : new URLSearchParams(
          Object.entries({
            ...(rawQuery.page !== undefined
              ? { page: String(rawQuery.page) }
              : {}),
            ...(rawQuery.pageSize !== undefined
              ? { pageSize: String(rawQuery.pageSize) }
              : {}),
          }),
        );
  const query = mapContractError(() => parseConfigVersionListQuery(params));
  return services.store.listConfigVersions(ctx, query);
}

export async function getConfigVersion(
  ctx: RequestContext,
  rawId: string,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<ConfigVersionDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid config version ID");
  }
  const found = await services.store.getConfigVersion(ctx, rawId.toLowerCase());
  if (!found) {
    throw new EvaluationError("NOT_FOUND", "Config version not found");
  }
  return found;
}

export async function freezeConfig(
  ctx: RequestContext,
  rawId: string,
  services: Pick<EvaluationModuleServices, "store" | "now">,
): Promise<ConfigVersionDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid config version ID");
  }
  return services.store.freezeConfigVersion(ctx, rawId.toLowerCase(), {
    now: services.now(),
    computeSha256(settings, environment) {
      mapContractError(() =>
        assertSupportedGenerationParameters(settings.generation),
      );
      return computeConfigSnapshotSha256(settings, environment);
    },
  });
}

function groupChunksByVersion(
  chunks: readonly CorpusSourceChunkRecord[],
): Map<string, CorpusSourceChunkRecord[]> {
  const byVersion = new Map<string, CorpusSourceChunkRecord[]>();
  for (const chunk of chunks) {
    const key = chunk.documentVersionId.toLowerCase();
    const list = byVersion.get(key) ?? [];
    list.push(chunk);
    byVersion.set(key, list);
  }
  for (const list of byVersion.values()) {
    list.sort(
      (a, b) =>
        a.chunkIndex - b.chunkIndex || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  }
  return byVersion;
}

function validateSourceVersionForFreeze(
  version: CorpusSourceVersionRecord,
  chunks: readonly CorpusSourceChunkRecord[],
): void {
  if (version.status !== "published") {
    throw new EvaluationError(
      "CORPUS_INTEGRITY_FAILED",
      `Document version ${version.versionId} must be published before freeze (status=${version.status})`,
    );
  }
  if (
    !version.extractionPipelineVersion ||
    version.extractionPipelineVersion !== EXTRACTION_PIPELINE_VERSION
  ) {
    throw new EvaluationError(
      "CORPUS_INTEGRITY_FAILED",
      `Document version ${version.versionId} lacks trusted extraction provenance and must be re-indexed into a new version before freeze`,
    );
  }
  if (
    version.indexModel !== "text-embedding-3-small" ||
    version.indexDimensions !== 1024 ||
    version.indexChunkCount === null ||
    !version.indexManifestSha256
  ) {
    throw new EvaluationError(
      "CORPUS_INTEGRITY_FAILED",
      `Document version ${version.versionId} has incomplete embedding/index metadata`,
    );
  }
  if (chunks.length === 0 || chunks.length !== version.indexChunkCount) {
    throw new EvaluationError(
      "CORPUS_INTEGRITY_FAILED",
      `Document version ${version.versionId} chunk count mismatch`,
    );
  }
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]!;
    if (chunk.chunkIndex !== i) {
      throw new EvaluationError(
        "CORPUS_INTEGRITY_FAILED",
        `Document version ${version.versionId} has non-contiguous chunk_index`,
      );
    }
    if (sha256Utf8(chunk.text) !== chunk.sha256) {
      throw new EvaluationError(
        "CORPUS_INTEGRITY_FAILED",
        `Chunk ${chunk.id} text SHA-256 mismatch`,
      );
    }
  }
  if (computeChunkManifestSha256(chunks) !== version.indexManifestSha256) {
    throw new EvaluationError(
      "CORPUS_INTEGRITY_FAILED",
      `Document version ${version.versionId} index_manifest_sha256 mismatch`,
    );
  }
}

export async function freezeCorpus(
  ctx: RequestContext,
  rawInput: unknown,
  services: EvaluationModuleServices,
  options?: { requireCatalogueMatch?: boolean },
): Promise<CorpusVersionDto> {
  assertStaffContext(ctx);
  const parsed = mapContractError(() => parseCorpusManifestInput(rawInput));
  const sortedVersionIds = [...parsed.documentVersionIds].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const snapshot: CorpusSourceSnapshot =
    await services.store.readCorpusSourceSnapshot(ctx, sortedVersionIds);

  const versionsById = new Map(
    snapshot.versions.map((v) => [v.versionId.toLowerCase(), v]),
  );
  const chunksByVersion = groupChunksByVersion(snapshot.chunks);

  const orderedVersions: CorpusSourceVersionRecord[] = [];
  for (const id of sortedVersionIds) {
    const found = versionsById.get(id);
    if (!found) {
      throw new EvaluationError(
        "NOT_FOUND",
        `Document version ${id} not found`,
      );
    }
    const versionChunks = chunksByVersion.get(id) ?? [];
    validateSourceVersionForFreeze(found, versionChunks);
    orderedVersions.push(found);
  }

  const indexModel = orderedVersions[0]!.indexModel!;
  const indexDimensions = orderedVersions[0]!.indexDimensions!;
  for (const v of orderedVersions) {
    if (v.indexModel !== indexModel || v.indexDimensions !== indexDimensions) {
      throw new EvaluationError(
        "CORPUS_INTEGRITY_FAILED",
        "All document versions in a frozen corpus must share embedding model and dimensions",
      );
    }
  }

  const catalogueIds = new Map<string, string | null>();
  for (const v of orderedVersions) {
    if (services.storage) {
      let bytes: Uint8Array;
      try {
        bytes = await services.storage.read(v.storageKey);
      } catch {
        throw new EvaluationError(
          "CORPUS_INTEGRITY_FAILED",
          `Source file missing for document version ${v.versionId}`,
        );
      }
      const actualHash = createHash("sha256").update(bytes).digest("hex");
      if (bytes.byteLength !== v.byteLength || actualHash !== v.sha256) {
        throw new EvaluationError(
          "CORPUS_INTEGRITY_FAILED",
          `Source file checksum mismatch for document version ${v.versionId}`,
        );
      }
    }
    const catId = services.catalogue
      ? await services.catalogue.findBySource(v.sha256, v.sourceUrl)
      : null;
    if (options?.requireCatalogueMatch && !catId) {
      throw new EvaluationError(
        "CORPUS_INTEGRITY_FAILED",
        `Document version ${v.versionId} does not match an entry in data/corpus/manifest.json`,
      );
    }
    catalogueIds.set(v.versionId, catId);
  }

  // Inspect Chroma collection and verify every chunk ID, metadata, text hash, and embedding digest.
  const chromaTimeout = AbortSignal.timeout(15_000);
  let collectionInfo;
  try {
    collectionInfo = await services.vectors.inspectCollection(chromaTimeout);
  } catch (error) {
    if (isVectorCollectionMissing(error)) {
      throw new EvaluationError(
        "VECTOR_INDEX_MISMATCH",
        "Chroma collection does not exist",
      );
    }
    throw new EvaluationError(
      "VECTOR_INDEX_UNAVAILABLE",
      "Chroma vector index is unavailable",
    );
  }

  const allChunkIds: string[] = [];
  for (const v of orderedVersions) {
    const expectedChunks = chunksByVersion.get(v.versionId) ?? [];
    const expectedSet = new Set(expectedChunks.map((c) => c.id.toLowerCase()));
    let actualIds: string[];
    try {
      actualIds = await services.vectors.listIdsByDocumentVersion(
        v.versionId,
        chromaTimeout,
      );
    } catch (error) {
      if (isVectorCollectionMissing(error)) {
        throw new EvaluationError(
          "VECTOR_INDEX_MISMATCH",
          "Chroma collection does not exist",
        );
      }
      throw new EvaluationError(
        "VECTOR_INDEX_UNAVAILABLE",
        "Failed to list Chroma records for document version",
      );
    }
    const normalizedActual = new Set(actualIds.map((id) => id.toLowerCase()));
    if (normalizedActual.size !== expectedSet.size) {
      throw new EvaluationError(
        "VECTOR_INDEX_MISMATCH",
        `Chroma chunk set count mismatch for document version ${v.versionId}`,
      );
    }
    for (const actualId of normalizedActual) {
      if (!expectedSet.has(actualId)) {
        throw new EvaluationError(
          "VECTOR_INDEX_MISMATCH",
          `Chroma contains unexpected chunk ${actualId} for document version ${v.versionId}`,
        );
      }
    }
    for (const chunk of expectedChunks) {
      allChunkIds.push(chunk.id.toLowerCase());
    }
  }

  let vectorMap;
  try {
    vectorMap = await services.vectors.getByIds(allChunkIds, chromaTimeout);
  } catch (error) {
    if (isVectorCollectionMissing(error)) {
      throw new EvaluationError(
        "VECTOR_INDEX_MISMATCH",
        "Chroma collection does not exist",
      );
    }
    throw new EvaluationError(
      "VECTOR_INDEX_UNAVAILABLE",
      "Failed to read Chroma records by ID",
    );
  }

  const documentEntries: CorpusDocumentManifestEntry[] = [];
  let totalChunks = 0;

  for (const v of orderedVersions) {
    const versionChunks = chunksByVersion.get(v.versionId) ?? [];
    const manifestChunks = versionChunks.map((chunk) => {
      const rec =
        vectorMap.get(chunk.id) ?? vectorMap.get(chunk.id.toLowerCase());
      if (!rec) {
        throw new EvaluationError(
          "VECTOR_INDEX_MISMATCH",
          `Chunk ${chunk.id} missing in Chroma`,
        );
      }
      if (
        rec.documentVersionId?.toLowerCase() !== v.versionId.toLowerCase() ||
        rec.accessLevel !== v.accessLevel ||
        rec.modelId !== v.indexModel ||
        rec.dimensions !== v.indexDimensions ||
        rec.chunkIndex !== chunk.chunkIndex ||
        rec.page !== chunk.page ||
        rec.sha256 !== chunk.sha256
      ) {
        throw new EvaluationError(
          "VECTOR_INDEX_MISMATCH",
          `Chroma metadata mismatch for chunk ${chunk.id}`,
        );
      }
      if (sha256Utf8(rec.text) !== chunk.sha256) {
        throw new EvaluationError(
          "VECTOR_INDEX_MISMATCH",
          `Chroma text hash mismatch for chunk ${chunk.id}`,
        );
      }
      const vectorSha256 = computeVectorEmbeddingDigest(
        rec.embedding,
        v.indexDimensions!,
      );
      totalChunks += 1;
      return {
        chunkId: chunk.id.toLowerCase(),
        chunkIndex: chunk.chunkIndex,
        page: chunk.page,
        sha256: chunk.sha256,
        vectorSha256,
      };
    });

    documentEntries.push({
      documentId: v.documentId,
      documentVersionId: v.versionId,
      title: v.title,
      version: v.version,
      revision: v.revision,
      accessLevel: v.accessLevel,
      effectiveFrom: v.effectiveFrom?.toISOString() ?? null,
      effectiveTo: v.effectiveTo?.toISOString() ?? null,
      sourceUrl: v.sourceUrl,
      mediaType: v.mediaType,
      byteLength: v.byteLength,
      sourceSha256: v.sha256,
      pageCount: v.pageCount,
      extractionPipelineVersion: v.extractionPipelineVersion!,
      indexModel: v.indexModel!,
      indexDimensions: v.indexDimensions!,
      indexChunkCount: v.indexChunkCount!,
      indexManifestSha256: v.indexManifestSha256!,
      catalogueItemId: catalogueIds.get(v.versionId) ?? null,
      chunks: manifestChunks,
    });
  }

  const indexVersion = computeCorpusIndexVersion({
    collection: collectionInfo.collection,
    space: collectionInfo.space,
    modelId: indexModel,
    dimensions: indexDimensions,
    documents: documentEntries,
  });

  const manifest: CorpusManifestSnapshot = normalizeCorpusManifest({
    schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
    extraction: {
      pipelineVersion: EXTRACTION_PIPELINE_VERSION,
      normalization: EXTRACTION_NORMALIZATION,
      maxChunkCodePoints: MAX_CHUNK_CODE_POINTS,
      chunkOverlapCodePoints: CHUNK_OVERLAP_CODE_POINTS,
    },
    embedding: {
      provider: "openai-compatible",
      modelId: indexModel as "text-embedding-3-small",
      dimensions: indexDimensions,
    },
    vectorIndex: {
      kind: "chroma",
      collection: collectionInfo.collection,
      space: collectionInfo.space,
      digestVersion: VECTOR_DIGEST_VERSION,
      indexVersion,
    },
    documents: documentEntries,
  });

  const manifestSha256 = computeCorpusManifestSha256(manifest);

  if (services.beforeWriteTransaction) {
    await services.beforeWriteTransaction();
  }

  return services.store.freezeCorpusVersion(ctx, {
    name: parsed.name,
    manifest,
    manifestSha256,
    indexVersion,
    documentCount: manifest.documents.length,
    chunkCount: totalChunks,
    now: services.now(),
    expectedSnapshot: snapshot,
    beforeSealCorpus: services.beforeSealCorpus,
  });
}

export async function getCorpusVersion(
  ctx: RequestContext,
  rawId: string,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<CorpusVersionDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid corpus version ID");
  }
  const found = await services.store.getCorpusVersion(ctx, rawId.toLowerCase());
  if (!found) {
    throw new EvaluationError("NOT_FOUND", "Corpus version not found");
  }
  return found;
}

export async function verifyFrozenCorpus(
  ctx: RequestContext,
  rawCorpusVersionId: string,
  services: Pick<EvaluationModuleServices, "store" | "vectors" | "storage">,
  options?: { verifySourceFiles?: boolean },
): Promise<CorpusVerificationResult> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawCorpusVersionId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid corpus version ID");
  }
  const corpusVersionId = rawCorpusVersionId.toLowerCase();
  const stored = await services.store.readFrozenCorpusForVerification(
    ctx,
    corpusVersionId,
  );
  if (!stored) {
    throw new EvaluationError("NOT_FOUND", "Corpus version not found");
  }
  return verifyStoredCorpus(stored, services, options);
}

/**
 * The checks alone, for a caller that read the corpus without a staff session.
 */
export async function verifyStoredCorpus(
  stored: StoredCorpusForVerification,
  services: Pick<EvaluationModuleServices, "vectors" | "storage">,
  options?: { verifySourceFiles?: boolean },
): Promise<CorpusVerificationResult> {
  const issues: CorpusVerificationIssue[] = [];
  const { corpus, frozen, links, currentSources } = stored;
  const manifest = corpus.manifest;

  if (!frozen) {
    issues.push({
      code: "UNSEALED",
      message: "Corpus version is not sealed",
    });
  }

  const expectedManifestSha = computeCorpusManifestSha256(manifest);
  if (expectedManifestSha !== corpus.manifestSha256) {
    issues.push({
      code: "MANIFEST_SHA256_MISMATCH",
      message: "Stored manifest_sha256 does not match recomputed SHA-256",
    });
  }

  const expectedIndexVersion = computeCorpusIndexVersion({
    collection: manifest.vectorIndex.collection,
    space: manifest.vectorIndex.space,
    modelId: manifest.embedding.modelId,
    dimensions: manifest.embedding.dimensions,
    documents: manifest.documents,
  });
  if (
    expectedIndexVersion !== corpus.indexVersion ||
    manifest.vectorIndex.indexVersion !== corpus.indexVersion
  ) {
    issues.push({
      code: "INDEX_VERSION_MISMATCH",
      message: "Stored index_version does not match recomputed index digest",
    });
  }

  // Verify corpus_version_chunks link table against manifest
  const expectedLinkMap = new Map<string, string>();
  for (const doc of manifest.documents) {
    for (const chunk of doc.chunks) {
      expectedLinkMap.set(
        `${doc.documentVersionId.toLowerCase()}:${chunk.chunkId.toLowerCase()}`,
        `${chunk.chunkIndex}:${chunk.sha256}`,
      );
    }
  }
  if (links.length !== expectedLinkMap.size) {
    issues.push({
      code: "CHUNK_LINK_MISMATCH",
      message: "corpus_version_chunks link count differs from manifest",
    });
  } else {
    for (const link of links) {
      const key = `${link.documentVersionId}:${link.chunkId}`;
      const expected = expectedLinkMap.get(key);
      if (expected !== `${link.chunkIndex}:${link.chunkSha256}`) {
        issues.push({
          code: "CHUNK_LINK_MISMATCH",
          message: `corpus_version_chunks entry mismatch for chunk ${link.chunkId}`,
          documentVersionId: link.documentVersionId,
          chunkId: link.chunkId,
        });
      }
    }
  }

  // Verify current T05 PostgreSQL state & optional storage files
  const currentVersionsById = new Map(
    currentSources.versions.map((v) => [v.versionId.toLowerCase(), v]),
  );
  const currentChunksByVersion = groupChunksByVersion(currentSources.chunks);

  for (const doc of manifest.documents) {
    const versionId = doc.documentVersionId.toLowerCase();
    const currentVersion = currentVersionsById.get(versionId);
    if (!currentVersion) {
      issues.push({
        code: "DOCUMENT_VERSION_MISSING",
        message: `Document version ${versionId} no longer exists`,
        documentVersionId: versionId,
      });
      continue;
    }
    if (currentVersion.status === "revoked") {
      issues.push({
        code: "DOCUMENT_REVOKED",
        message: `Document version ${versionId} has been revoked`,
        documentVersionId: versionId,
      });
    } else if (currentVersion.status !== "published") {
      issues.push({
        code: "DOCUMENT_NOT_PUBLISHED",
        message: `Document version ${versionId} is not published (${currentVersion.status})`,
        documentVersionId: versionId,
      });
    }
    if (currentVersion.sha256 !== doc.sourceSha256) {
      issues.push({
        code: "DOCUMENT_HASH_MISMATCH",
        message: `Document version ${versionId} source sha256 changed`,
        documentVersionId: versionId,
      });
    }
    if (!currentVersion.extractionPipelineVersion) {
      issues.push({
        code: "EXTRACTION_PROVENANCE_MISSING",
        message: `Document version ${versionId} lacks extraction_pipeline_version`,
        documentVersionId: versionId,
      });
    }

    if (services.storage && options?.verifySourceFiles !== false) {
      try {
        const bytes = await services.storage.read(currentVersion.storageKey);
        const actualHash = createHash("sha256").update(bytes).digest("hex");
        if (
          bytes.byteLength !== currentVersion.byteLength ||
          actualHash !== doc.sourceSha256
        ) {
          issues.push({
            code: "SOURCE_FILE_HASH_MISMATCH",
            message: `Source file bytes/hash mismatch for document version ${versionId}`,
            documentVersionId: versionId,
          });
        }
      } catch {
        issues.push({
          code: "SOURCE_FILE_MISSING",
          message: `Source file missing for document version ${versionId}`,
          documentVersionId: versionId,
        });
      }
    }

    const dbChunks = currentChunksByVersion.get(versionId) ?? [];
    const dbChunksById = new Map(dbChunks.map((c) => [c.id, c]));
    for (const expectedChunk of doc.chunks) {
      const dbChunk = dbChunksById.get(expectedChunk.chunkId.toLowerCase());
      if (!dbChunk) {
        issues.push({
          code: "CHUNK_MISSING",
          message: `Chunk ${expectedChunk.chunkId} missing from PostgreSQL`,
          documentVersionId: versionId,
          chunkId: expectedChunk.chunkId,
        });
        continue;
      }
      if (
        dbChunk.sha256 !== expectedChunk.sha256 ||
        sha256Utf8(dbChunk.text) !== expectedChunk.sha256 ||
        dbChunk.chunkIndex !== expectedChunk.chunkIndex ||
        dbChunk.page !== expectedChunk.page
      ) {
        issues.push({
          code: "CHUNK_HASH_MISMATCH",
          message: `Chunk ${expectedChunk.chunkId} content or metadata changed in PostgreSQL`,
          documentVersionId: versionId,
          chunkId: expectedChunk.chunkId,
        });
      }
    }
  }

  // Verify Chroma collection and vectors without ever creating a missing collection
  const signal = AbortSignal.timeout(15_000);
  let collectionAvailable = false;
  try {
    await services.vectors.inspectCollection(signal);
    collectionAvailable = true;
  } catch (error) {
    if (isVectorCollectionMissing(error)) {
      issues.push({
        code: "COLLECTION_MISSING",
        message: `Chroma collection "${manifest.vectorIndex.collection}" is missing and must be rebuilt`,
      });
    } else {
      issues.push({
        code: "VECTOR_INDEX_UNAVAILABLE",
        message: "Chroma vector index is unavailable during verification",
      });
    }
  }

  if (collectionAvailable) {
    const allChunkIds: string[] = [];
    for (const doc of manifest.documents) {
      const expectedSet = new Set(
        doc.chunks.map((c) => c.chunkId.toLowerCase()),
      );
      try {
        const actualIds = await services.vectors.listIdsByDocumentVersion(
          doc.documentVersionId,
          signal,
        );
        for (const actualId of actualIds) {
          const normalized = actualId.toLowerCase();
          if (!expectedSet.has(normalized)) {
            issues.push({
              code: "VECTOR_EXTRA_CHUNK",
              message: `Unexpected chunk ${normalized} found in Chroma for document version ${doc.documentVersionId}`,
              documentVersionId: doc.documentVersionId,
              chunkId: normalized,
            });
          }
        }
      } catch {
        issues.push({
          code: "VECTOR_INDEX_UNAVAILABLE",
          message: `Failed to inspect Chroma IDs for document version ${doc.documentVersionId}`,
          documentVersionId: doc.documentVersionId,
        });
      }
      for (const chunk of doc.chunks) {
        allChunkIds.push(chunk.chunkId.toLowerCase());
      }
    }

    try {
      const vectorMap = await services.vectors.getByIds(allChunkIds, signal);
      for (const doc of manifest.documents) {
        for (const chunk of doc.chunks) {
          const rec =
            vectorMap.get(chunk.chunkId) ??
            vectorMap.get(chunk.chunkId.toLowerCase());
          if (!rec) {
            issues.push({
              code: "VECTOR_CHUNK_MISSING",
              message: `Chunk ${chunk.chunkId} missing from Chroma`,
              documentVersionId: doc.documentVersionId,
              chunkId: chunk.chunkId,
            });
            continue;
          }
          if (
            rec.documentVersionId?.toLowerCase() !==
              doc.documentVersionId.toLowerCase() ||
            rec.accessLevel !== doc.accessLevel ||
            rec.modelId !== doc.indexModel ||
            rec.dimensions !== doc.indexDimensions ||
            rec.chunkIndex !== chunk.chunkIndex ||
            rec.page !== chunk.page ||
            rec.sha256 !== chunk.sha256
          ) {
            issues.push({
              code: "VECTOR_METADATA_MISMATCH",
              message: `Chroma metadata mismatch for chunk ${chunk.chunkId}`,
              documentVersionId: doc.documentVersionId,
              chunkId: chunk.chunkId,
            });
          }
          if (sha256Utf8(rec.text) !== chunk.sha256) {
            issues.push({
              code: "VECTOR_TEXT_HASH_MISMATCH",
              message: `Chroma document text hash mismatch for chunk ${chunk.chunkId}`,
              documentVersionId: doc.documentVersionId,
              chunkId: chunk.chunkId,
            });
          }
          try {
            const actualVectorDigest = computeVectorEmbeddingDigest(
              rec.embedding,
              manifest.embedding.dimensions,
            );
            if (actualVectorDigest !== chunk.vectorSha256) {
              issues.push({
                code: "VECTOR_DIGEST_MISMATCH",
                message: `Chroma embedding digest mismatch for chunk ${chunk.chunkId}`,
                documentVersionId: doc.documentVersionId,
                chunkId: chunk.chunkId,
              });
            }
          } catch {
            issues.push({
              code: "VECTOR_DIGEST_MISMATCH",
              message: `Chroma embedding vector invalid for chunk ${chunk.chunkId}`,
              documentVersionId: doc.documentVersionId,
              chunkId: chunk.chunkId,
            });
          }
        }
      }
    } catch {
      issues.push({
        code: "VECTOR_INDEX_UNAVAILABLE",
        message: "Failed to read Chroma records by ID during verification",
      });
    }
  }

  return {
    ok: issues.length === 0,
    runnable: issues.length === 0,
    corpusVersionId: corpus.id,
    name: corpus.name,
    version: corpus.version,
    manifestSha256: corpus.manifestSha256,
    indexVersion: corpus.indexVersion,
    documentCount: corpus.documentCount,
    chunkCount: corpus.chunkCount,
    issues,
  };
}
