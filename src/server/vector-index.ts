import "server-only";
import { ChromaClient, IncludeEnum } from "chromadb";
import type { AccessLevel } from "../contracts/knowledge.ts";

export type VectorRecord = {
  chunkId: string;
  documentVersionId: string;
  accessLevel: AccessLevel;
  modelId: string;
  dimensions: number;
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
  embedding: number[];
};

export type VectorCandidate = { chunkId: string; distance: number };

export type VectorIndex = {
  health(
    signal?: AbortSignal,
  ): Promise<{ heartbeat: number; serverVersion: string }>;
  upsert(records: readonly VectorRecord[], signal?: AbortSignal): Promise<void>;
  query(
    input: {
      embedding: readonly number[];
      limit: number;
      accessLevels: readonly AccessLevel[];
      modelId: string;
      dimensions: number;
    },
    signal?: AbortSignal,
  ): Promise<VectorCandidate[]>;
  deleteByDocumentVersion(
    documentVersionId: string,
    signal?: AbortSignal,
  ): Promise<void>;
};

export function createChromaVectorIndex(options: {
  origin: string;
  collection: string;
}): VectorIndex {
  function clientFor(signal?: AbortSignal) {
    const url = new URL(options.origin);
    const timeout = AbortSignal.timeout(15_000);
    return new ChromaClient({
      host: url.hostname,
      port: Number(url.port || 80),
      ssl: false,
      fetchOptions: {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      },
    });
  }
  const validEmbedding = (embedding: readonly number[]) =>
    embedding.length === 1024 && embedding.every(Number.isFinite);
  async function collection(signal?: AbortSignal) {
    const client = clientFor(signal);
    const heartbeat = await client.heartbeat();
    const version = await client.version();
    if (!Number.isFinite(heartbeat) || version !== "1.0.0") throw new Error();
    const result = await client.getOrCreateCollection({
      name: options.collection,
      configuration: { hnsw: { space: "cosine" } },
      embeddingFunction: null,
    });
    if (result.configuration.hnsw?.space !== "cosine") throw new Error();
    return result;
  }
  async function guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch {
      throw new Error("VECTOR_INDEX_UNAVAILABLE");
    }
  }
  return {
    async health(signal) {
      const client = clientFor(signal);
      try {
        const heartbeat = await client.heartbeat();
        const serverVersion = await client.version();
        if (
          !Number.isFinite(heartbeat) ||
          typeof serverVersion !== "string" ||
          serverVersion.trim() === ""
        )
          throw new Error();
        return { heartbeat, serverVersion };
      } catch {
        throw new Error("VECTOR_INDEX_UNAVAILABLE");
      }
    },
    upsert(records, signal) {
      return guarded(async () => {
        if (
          !records.length ||
          records.some(
            (r) =>
              !r.chunkId ||
              !r.documentVersionId ||
              !validEmbedding(r.embedding) ||
              !r.modelId ||
              r.dimensions !== r.embedding.length ||
              !["public", "staff"].includes(r.accessLevel) ||
              !Number.isSafeInteger(r.chunkIndex) ||
              r.chunkIndex < 0,
          )
        )
          throw new Error();
        const target = await collection(signal);
        await target.upsert({
          ids: records.map((r) => r.chunkId),
          embeddings: records.map((r) => r.embedding),
          documents: records.map((r) => r.text),
          metadatas: records.map((r) => ({
            documentVersionId: r.documentVersionId,
            accessLevel: r.accessLevel,
            modelId: r.modelId,
            dimensions: r.dimensions,
            chunkIndex: r.chunkIndex,
            ...(r.page === null ? {} : { page: r.page }),
            sha256: r.sha256,
          })),
        });
      });
    },
    query(input, signal) {
      return guarded(async () => {
        if (
          !validEmbedding(input.embedding) ||
          !input.modelId ||
          input.dimensions !== input.embedding.length ||
          !Number.isSafeInteger(input.limit) ||
          input.limit < 1 ||
          input.limit > 60 ||
          !input.accessLevels.length ||
          input.accessLevels.some(
            (level) => !["public", "staff"].includes(level),
          )
        )
          throw new Error();
        const target = await collection(signal);
        const result = await target.query({
          queryEmbeddings: [[...input.embedding]],
          nResults: input.limit,
          where: {
            $and: [
              { accessLevel: { $in: [...input.accessLevels] } },
              { modelId: { $eq: input.modelId } },
              { dimensions: { $eq: input.dimensions } },
            ],
          },
          include: [IncludeEnum.distances],
        });
        const ids = result.ids?.[0];
        const distances = result.distances?.[0];
        if (
          !ids ||
          !distances ||
          ids.length !== distances.length ||
          ids.some((id) => typeof id !== "string") ||
          distances.some(
            (distance) =>
              typeof distance !== "number" || !Number.isFinite(distance),
          )
        )
          throw new Error();
        return ids.map((chunkId, i) => {
          const distance = distances[i];
          if (typeof distance !== "number") throw new Error();
          return { chunkId, distance };
        });
      });
    },
    deleteByDocumentVersion(documentVersionId, signal) {
      return guarded(async () => {
        if (!documentVersionId) throw new Error();
        const target = await collection(signal);
        await target.delete({ where: { documentVersionId } });
      });
    },
  };
}

export function getVectorIndex(
  env: Record<string, string | undefined> = process.env,
): VectorIndex {
  if (!env.CHROMA_URL) throw new Error("CHROMA_URL is required");
  let url: URL;
  try {
    url = new URL(env.CHROMA_URL);
  } catch {
    throw new Error("Unsafe Chroma URL");
  }
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("Unsafe Chroma URL");
  }
  const collection = env.CHROMA_COLLECTION ?? "doan2-knowledge";
  if (!/^[a-z0-9][a-z0-9_-]{2,62}$/.test(collection))
    throw new Error("Invalid Chroma collection");
  return createChromaVectorIndex({ origin: url.origin, collection });
}
