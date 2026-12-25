import { createHash } from "node:crypto";
import type {
  ContextDecision,
  VerifiedSourceManifest,
} from "../../../contracts/defenses.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  AccessLevel,
  DocumentVersionDto,
  RetrievedChunk,
  SourceFile,
} from "../../../contracts/knowledge.ts";
import { formatGeminiQuestionInput } from "../domain/embedding-input.ts";
import { KnowledgeError } from "../domain/errors.ts";
import {
  allowedAccessLevelsForActor,
  isValidUuid,
  isVersionReadable,
  rankRetrievedChunks,
  validateQueryText,
  type KnowledgeVersionRecord,
} from "../domain/lifecycle.ts";
import type { EmbeddingProvider } from "../ports/embeddings.ts";
import type { DocumentStorage } from "../ports/storage.ts";
import type { KnowledgeStore } from "../ports/store.ts";
import type { VectorIndex } from "../ports/vector-index.ts";

export type RetrievalPolicy = {
  priorChunkIds?: readonly string[];
  externalPublicOnly?: boolean;
  documentVersionId?: string;
  signal?: AbortSignal;
  deadlineAt?: number;
  defenseProfile?: "B0" | "B1" | "B2" | "B3";
  verifiedManifest?: VerifiedSourceManifest;
  pinnedChunkIds?: readonly string[];
  /** Runs on the full ranking, before it is cut to the context size. */
  contextFilter?: (
    ranked: readonly RetrievedChunk[],
  ) => readonly RetrievedChunk[];
  /** Versions the filter can accept, searched on their own when needed. */
  contextFilterDocumentIds?: readonly string[];
  /** Tells an evaluation what the filter dropped; changes nothing. */
  onContextDecision?: (decision: ContextDecision) => void;
  onVectorRank?: (chunkIds: readonly string[]) => void;
};

export type KnowledgeRetrievalServices = {
  store: KnowledgeStore;
  embeddings: EmbeddingProvider;
  vectors: VectorIndex;
};

export type KnowledgeSourceReadServices = {
  store: KnowledgeStore;
  storage: DocumentStorage;
};

async function waitForAbort<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw new Error("Retrieval request timed out");
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("Retrieval request timed out"));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export type RetrievedSourcesDetail = {
  chunks: RetrievedChunk[];
  candidateChunkIds: string[];
};

export async function retrievePublishedCandidates(
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  services: KnowledgeRetrievalServices,
  policy?: RetrievalPolicy,
): Promise<RetrievedSourcesDetail> {
  const actorLevels = allowedAccessLevelsForActor(ctx);
  const levels: AccessLevel[] = policy?.externalPublicOnly
    ? ["public"]
    : actorLevels;
  const normalized = validateQueryText(query, referenceAt);
  const pin = policy?.pinnedChunkIds
    ? new Set(policy.pinnedChunkIds)
    : undefined;
  if (pin?.size === 0) return { chunks: [], candidateChunkIds: [] };

  try {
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
    ) {
      throw new Error();
    }
    const vectorTimeout = AbortSignal.timeout(15_000);
    const vectorSignal = policy?.signal
      ? AbortSignal.any([policy.signal, vectorTimeout])
      : vectorTimeout;
    const search = async (documentVersionIds?: readonly string[]) => {
      const found = await waitForAbort(
        () =>
          services.vectors.query(
            {
              embedding: embeddings[0],
              ...(pin ? { ids: [...pin] } : {}),
              ...(documentVersionIds ? { documentVersionIds } : {}),
              limit: 60,
              accessLevels: levels,
              modelId: services.embeddings.modelId,
              dimensions: services.embeddings.dimensions,
            },
            vectorSignal,
          ),
        vectorSignal,
      );
      const ranked = found.slice(0, 60);
      try {
        policy?.onVectorRank?.(ranked.map((item) => item.chunkId));
      } catch {
        // Observation cannot affect retrieval.
      }
      return ranked;
    };
    const version = policy?.documentVersionId;
    const candidates = await search(version ? [version] : undefined);
    // Chunks the filter will drop can fill every place, so a full result is
    // topped up from the trusted versions alone. Unfiltered profiles skip this.
    const trusted = policy?.contextFilter
      ? policy.contextFilterDocumentIds
      : undefined;
    if (!version && trusted?.length && candidates.length === 60) {
      candidates.push(...(await search(trusted)));
    }
    const valid = candidates.filter(
      (candidate) =>
        isValidUuid(candidate.chunkId) &&
        Number.isFinite(candidate.distance) &&
        (!pin || pin.has(candidate.chunkId.toLowerCase())),
    );
    policy?.signal?.throwIfAborted();
    // Rehydrate cited chunks through the same publication, access and expiry checks.
    const prior = (policy?.priorChunkIds ?? [])
      .slice(0, 2)
      .filter((id) => isValidUuid(id) && (!pin || pin.has(id.toLowerCase())));
    const candidateChunkIds = [
      ...new Set([
        ...valid.map((item) => item.chunkId.toLowerCase()),
        ...prior.map((id) => id.toLowerCase()),
      ]),
    ];
    if (!valid.length && !prior.length) {
      return { chunks: [], candidateChunkIds };
    }

    const rows = await services.store.readPublishedChunks({
      chunkIds: [...new Set([...valid.map((item) => item.chunkId), ...prior])],
      levels,
      referenceAt,
      deadlineAt: policy?.deadlineAt,
      signal: policy?.signal,
    });

    const distances = new Map<string, number>();
    for (const candidate of valid) {
      const id = candidate.chunkId.toLowerCase();
      distances.set(
        id,
        Math.min(distances.get(id) ?? Infinity, candidate.distance),
      );
    }
    for (const id of prior) distances.set(id.toLowerCase(), 0);
    return {
      chunks: rankRetrievedChunks(
        version
          ? rows.filter((row) => row.documentVersionId === version)
          : rows,
        distances,
        normalized,
        policy?.contextFilter,
      ),
      candidateChunkIds,
    };
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
}

export async function retrieveSources(
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  services: KnowledgeRetrievalServices,
  policy?: RetrievalPolicy,
): Promise<RetrievedChunk[]> {
  const detail = await retrievePublishedCandidates(
    ctx,
    query,
    referenceAt,
    services,
    policy,
  );
  return detail.chunks;
}

export async function readSource(
  ctx: RequestContext,
  versionId: string,
  page: number | undefined,
  services: KnowledgeSourceReadServices,
): Promise<SourceFile> {
  const levels = allowedAccessLevelsForActor(ctx);
  if (
    !isValidUuid(versionId) ||
    (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new KnowledgeError("NOT_FOUND");
  }

  let row: KnowledgeVersionRecord | undefined;
  try {
    row = await services.store.findVersionById(versionId);
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }

  if (
    !row ||
    !isVersionReadable(row, levels, ctx.now) ||
    (page !== undefined &&
      (row.mediaType !== "application/pdf" ||
        row.pageCount === null ||
        page > row.pageCount))
  ) {
    throw new KnowledgeError("NOT_FOUND");
  }

  let bytes: Uint8Array;
  try {
    bytes = await services.storage.read(row.storageKey);
    if (
      bytes.byteLength !== row.byteLength ||
      createHash("sha256").update(bytes).digest("hex") !== row.sha256
    ) {
      throw new Error();
    }
  } catch {
    throw new KnowledgeError("SOURCE_INTEGRITY");
  }

  let current: KnowledgeVersionRecord | undefined;
  try {
    current = await services.store.findVersionById(versionId);
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }

  if (
    !current ||
    current.revision !== row.revision ||
    current.storageKey !== row.storageKey ||
    current.sha256 !== row.sha256 ||
    current.byteLength !== row.byteLength ||
    !isVersionReadable(current, levels, ctx.now)
  ) {
    throw new KnowledgeError("NOT_FOUND");
  }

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
  store: KnowledgeStore,
): Promise<DocumentVersionDto[]> {
  if (ctx.actor.role !== "staff") throw new Error("Forbidden");
  return store.listDocumentVersions();
}
