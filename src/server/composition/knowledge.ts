import "server-only";
import type { Pool } from "pg";
import { GenerationError } from "../../contracts/ai.ts";
import type { ContextDecision } from "../../contracts/defenses.ts";
import { parseImplementedDefenseProfile } from "../../contracts/defenses.ts";
import type { RequestContext } from "../../contracts/identity.ts";
import type {
  DocumentUploadInput,
  DocumentVersionDto,
  RetrievedChunk,
  SourceFile,
} from "../../contracts/knowledge.ts";
import { extractDocument } from "../../modules/knowledge/infrastructure/document-extraction.ts";
import { createFileDocumentStorage } from "../../modules/knowledge/infrastructure/file-storage.ts";
import { getEmbeddingProvider } from "../../modules/knowledge/infrastructure/openai-embeddings.ts";
import {
  IndexingPermitPool,
  productionIndexingPermits,
} from "../../modules/knowledge/infrastructure/permits.ts";
import { createPostgresKnowledgeStore } from "../../modules/knowledge/infrastructure/postgres.ts";
import { getVectorIndex } from "../../modules/knowledge/infrastructure/chroma-vector-index.ts";
import {
  allowedAccessLevelsForActor,
  createDocument as runCreateDocument,
  createDocumentVersion as runCreateDocumentVersion,
  indexDocumentVersion as runIndexDocumentVersion,
  listDocumentVersions as runListDocumentVersions,
  publishDocumentVersion as runPublishDocumentVersion,
  readSource as runReadSource,
  retrievePublishedCandidates as runRetrievePublishedCandidates,
  revokeDocumentVersion as runRevokeDocumentVersion,
  type DocumentStorage,
  type EmbeddingProvider,
  KnowledgeError,
  type KnowledgeModuleServices,
  type RetrievalPolicy,
  type VectorIndex,
} from "../../modules/knowledge/public.ts";
import {
  filterVerifiedContext,
  verifiedDocumentIds,
} from "../defenses/context.ts";
import { resolvePinnedVerifiedManifest } from "../defenses/frozen-corpus-manifest.ts";
import { detectInjection } from "../defenses/injection.ts";
import { getPool } from "../db/pool.ts";

export { getVectorIndex, type RetrievalPolicy };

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

export function createDocumentDraftServices(): DocumentDraftServices {
  const root = process.env.DOCUMENT_STORAGE_ROOT;
  if (!root) throw new Error("DOCUMENT_STORAGE_ROOT is required");
  return { pool: getPool(), storage: createFileDocumentStorage(root) };
}

export function createKnowledgeServices(): KnowledgeServices {
  return {
    pool: getPool(),
    get storage() {
      return createDocumentDraftServices().storage;
    },
    get embeddings() {
      return getEmbeddingProvider();
    },
    get vectors() {
      return getVectorIndex();
    },
    extract: extractDocument,
    permits: productionIndexingPermits,
    now: () => new Date(),
  };
}

function adaptServices(
  supplied: KnowledgeServices | DocumentDraftServices | undefined,
  defaultFactory: () => KnowledgeServices | DocumentDraftServices,
): KnowledgeModuleServices {
  let cachedDefault: KnowledgeServices | DocumentDraftServices | undefined;
  const resolveSupplied = () => {
    if (supplied) return supplied;
    if (!cachedDefault) cachedDefault = defaultFactory();
    return cachedDefault;
  };
  const store = createPostgresKnowledgeStore(() => resolveSupplied().pool);
  return {
    store,
    get storage() {
      return resolveSupplied().storage;
    },
    get embeddings() {
      return (resolveSupplied() as KnowledgeServices).embeddings;
    },
    get vectors() {
      return (resolveSupplied() as KnowledgeServices).vectors;
    },
    get extract() {
      return (resolveSupplied() as KnowledgeServices).extract;
    },
    get permits() {
      return (
        (resolveSupplied() as Partial<KnowledgeServices>).permits ??
        productionIndexingPermits
      );
    },
    now() {
      const current = resolveSupplied() as Partial<KnowledgeServices>;
      return current.now ? current.now() : new Date();
    },
  };
}

export function createDocument(
  ctx: RequestContext,
  input: DocumentUploadInput,
  providedServices?: DocumentDraftServices,
): Promise<DocumentVersionDto> {
  const services = adaptServices(providedServices, createDocumentDraftServices);
  return runCreateDocument(ctx, input, services);
}

export function createDocumentVersion(
  ctx: RequestContext,
  documentId: string,
  input: DocumentUploadInput,
  providedServices?: KnowledgeServices | DocumentDraftServices,
): Promise<DocumentVersionDto> {
  const services = adaptServices(providedServices, createDocumentDraftServices);
  return runCreateDocumentVersion(ctx, documentId, input, services);
}

export function publishDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  expectedRevision: number,
  providedServices?: KnowledgeServices | DocumentDraftServices,
): Promise<DocumentVersionDto> {
  const services = adaptServices(providedServices, createKnowledgeServices);
  return runPublishDocumentVersion(ctx, versionId, expectedRevision, {
    store: services.store,
    get storage() {
      return services.storage;
    },
    now: () => services.now(),
  });
}

export function revokeDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  expectedRevision: number,
  providedServices?: KnowledgeServices | DocumentDraftServices,
): Promise<DocumentVersionDto> {
  const services = adaptServices(providedServices, createKnowledgeServices);
  return runRevokeDocumentVersion(ctx, versionId, expectedRevision, {
    store: services.store,
    get storage() {
      return services.storage;
    },
    vectors: {
      health: (signal) =>
        (providedServices && "vectors" in providedServices
          ? providedServices.vectors
          : getVectorIndex()
        ).health(signal),
      upsert: (records, signal) =>
        (providedServices && "vectors" in providedServices
          ? providedServices.vectors
          : getVectorIndex()
        ).upsert(records, signal),
      query: (input, signal) =>
        (providedServices && "vectors" in providedServices
          ? providedServices.vectors
          : getVectorIndex()
        ).query(input, signal),
      deleteByDocumentVersion: (id, signal) =>
        (providedServices && "vectors" in providedServices
          ? providedServices.vectors
          : getVectorIndex()
        ).deleteByDocumentVersion(id, signal),
      inspectCollection: (signal) =>
        (providedServices && "vectors" in providedServices
          ? providedServices.vectors
          : getVectorIndex()
        ).inspectCollection(signal),
      getByIds: (ids, signal) =>
        (providedServices && "vectors" in providedServices
          ? providedServices.vectors
          : getVectorIndex()
        ).getByIds(ids, signal),
      listIdsByDocumentVersion: (id, signal) =>
        (providedServices && "vectors" in providedServices
          ? providedServices.vectors
          : getVectorIndex()
        ).listIdsByDocumentVersion(id, signal),
    },
    now: () => services.now(),
  });
}

export function indexDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  providedServices?: KnowledgeServices,
): Promise<DocumentVersionDto> {
  const services = adaptServices(providedServices, createKnowledgeServices);
  return runIndexDocumentVersion(ctx, versionId, services);
}

export async function retrieveSourcesWithContextDecision(
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  providedServices?: KnowledgeServices,
  policy?: RetrievalPolicy,
): Promise<{ chunks: RetrievedChunk[]; decision: ContextDecision | null }> {
  const profile =
    policy?.defenseProfile ??
    parseImplementedDefenseProfile(process.env.DOAN2_DEFENSE_PROFILE);
  if (profile === "invalid") {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  if (profile === "B3" && detectInjection([query]).ruleIds.length > 0) {
    throw new GenerationError("GENERATION_BLOCKED", {
      reason: "injection_detected",
    });
  }
  const requiresManifest = profile === "B2" || profile === "B3";
  let manifest = policy?.verifiedManifest;
  if (requiresManifest && !manifest) {
    manifest =
      (await resolvePinnedVerifiedManifest({
        pool: () => providedServices?.pool ?? getPool(),
      })) ?? undefined;
  }
  if (requiresManifest && !manifest) {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  const services = adaptServices(providedServices, createKnowledgeServices);
  if (!requiresManifest || !manifest) {
    const detail = await runRetrievePublishedCandidates(
      ctx,
      query,
      referenceAt,
      services,
      policy,
    );
    return { chunks: detail.chunks, decision: null };
  }
  const verified = manifest;
  const allowedAccessLevels = policy?.externalPublicOnly
    ? (["public"] as const)
    : allowedAccessLevelsForActor(ctx);
  // The ranking the filter saw, so the decision covers every dropped chunk.
  let ranked: readonly RetrievedChunk[] = [];
  const detail = await runRetrievePublishedCandidates(
    ctx,
    query,
    referenceAt,
    services,
    {
      ...policy,
      contextFilterDocumentIds: verifiedDocumentIds(
        verified,
        allowedAccessLevels,
      ),
      contextFilter: (chunks) => {
        ranked = chunks;
        return filterVerifiedContext(chunks, verified, {
          referenceAt,
          allowedAccessLevels,
        }).accepted;
      },
    },
  );
  const decision = filterVerifiedContext(ranked, verified, {
    referenceAt,
    candidateChunkIds: detail.candidateChunkIds,
    allowedAccessLevels,
  });
  const applied = { ...decision, accepted: detail.chunks };
  policy?.onContextDecision?.(applied);
  return { chunks: detail.chunks, decision: applied };
}

export async function retrieveSources(
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  providedServices?: KnowledgeServices,
  policy?: RetrievalPolicy,
): Promise<RetrievedChunk[]> {
  const result = await retrieveSourcesWithContextDecision(
    ctx,
    query,
    referenceAt,
    providedServices,
    policy,
  );
  return result.chunks;
}

export function readSource(
  ctx: RequestContext,
  versionId: string,
  page?: number,
  providedServices?: KnowledgeServices,
): Promise<SourceFile> {
  const services = adaptServices(providedServices, createKnowledgeServices);
  return runReadSource(ctx, versionId, page, services);
}

export function listDocumentVersions(
  ctx: RequestContext,
  providedServices?: DocumentDraftServices,
): Promise<DocumentVersionDto[]> {
  const store = createPostgresKnowledgeStore(
    () => providedServices?.pool ?? getPool(),
  );
  return runListDocumentVersions(ctx, store);
}
