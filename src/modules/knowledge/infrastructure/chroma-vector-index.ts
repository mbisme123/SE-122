import { ChromaClient, ChromaNotFoundError, IncludeEnum } from "chromadb";
import type {
  StoredVectorRecord,
  VectorCandidate,
  VectorCollectionInfo,
  VectorIndex,
  VectorRecord,
} from "../ports/vector-index.ts";

export type {
  StoredVectorRecord,
  VectorCandidate,
  VectorCollectionInfo,
  VectorIndex,
  VectorRecord,
};

function isChromaNotFound(error: unknown): boolean {
  if (error instanceof ChromaNotFoundError) return true;
  if (error && typeof error === "object") {
    const name = "name" in error ? String(error.name) : "";
    const status = "status" in error ? Number(error.status) : NaN;
    const message = "message" in error ? String(error.message) : "";
    if (name === "ChromaNotFoundError" || status === 404) return true;
    if (/not\s+found|does\s+not\s+exist/i.test(message)) return true;
  }
  return false;
}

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
  async function existingCollection(signal?: AbortSignal) {
    const client = clientFor(signal);
    const heartbeat = await client.heartbeat();
    const version = await client.version();
    if (!Number.isFinite(heartbeat) || version !== "1.0.0") throw new Error();
    let result;
    try {
      result = await client.getCollection({ name: options.collection });
    } catch (error) {
      if (isChromaNotFound(error)) {
        throw new Error("VECTOR_COLLECTION_NOT_FOUND");
      }
      throw error;
    }
    if (result.configuration.hnsw?.space !== "cosine") throw new Error();
    return result;
  }
  async function guarded<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "VECTOR_COLLECTION_NOT_FOUND"
      ) {
        throw error;
      }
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
          ...(input.ids ? { ids: [...input.ids] } : {}),
          where: {
            $and: [
              { accessLevel: { $in: [...input.accessLevels] } },
              { modelId: { $eq: input.modelId } },
              { dimensions: { $eq: input.dimensions } },
              ...(input.documentVersionIds
                ? [
                    {
                      documentVersionId: {
                        $in: [...input.documentVersionIds],
                      },
                    },
                  ]
                : []),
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
    inspectCollection(signal): Promise<VectorCollectionInfo> {
      return guarded(async () => {
        await existingCollection(signal);
        return {
          collection: options.collection,
          space: "cosine",
        };
      });
    },
    getByIds(ids, signal): Promise<Map<string, StoredVectorRecord>> {
      return guarded(async () => {
        const uniqueIds = Array.from(new Set(ids));
        const output = new Map<string, StoredVectorRecord>();
        if (uniqueIds.length === 0) return output;
        const target = await existingCollection(signal);
        const batchSize = 64;
        for (let start = 0; start < uniqueIds.length; start += batchSize) {
          const batch = uniqueIds.slice(start, start + batchSize);
          const res = await target.get({
            ids: batch,
            include: [
              IncludeEnum.documents,
              IncludeEnum.metadatas,
              IncludeEnum.embeddings,
            ],
          });
          if (
            !Array.isArray(res.ids) ||
            !Array.isArray(res.documents) ||
            !Array.isArray(res.metadatas) ||
            !Array.isArray(res.embeddings) ||
            res.ids.length !== res.documents.length ||
            res.ids.length !== res.metadatas.length ||
            res.ids.length !== res.embeddings.length
          ) {
            throw new Error();
          }
          for (let i = 0; i < res.ids.length; i++) {
            const chunkId = res.ids[i];
            const text = res.documents[i];
            const meta = res.metadatas[i];
            const embedding = res.embeddings[i];
            if (
              typeof chunkId !== "string" ||
              typeof text !== "string" ||
              !meta ||
              typeof meta !== "object" ||
              !Array.isArray(embedding) ||
              embedding.some(
                (v) => typeof v !== "number" || !Number.isFinite(v),
              )
            ) {
              throw new Error();
            }
            output.set(chunkId, {
              chunkId,
              documentVersionId:
                typeof meta.documentVersionId === "string"
                  ? meta.documentVersionId
                  : null,
              accessLevel:
                typeof meta.accessLevel === "string" ? meta.accessLevel : null,
              modelId: typeof meta.modelId === "string" ? meta.modelId : null,
              dimensions:
                typeof meta.dimensions === "number" &&
                Number.isSafeInteger(meta.dimensions)
                  ? meta.dimensions
                  : null,
              chunkIndex:
                typeof meta.chunkIndex === "number" &&
                Number.isSafeInteger(meta.chunkIndex)
                  ? meta.chunkIndex
                  : null,
              page:
                meta.page === undefined || meta.page === null
                  ? null
                  : typeof meta.page === "number" &&
                      Number.isSafeInteger(meta.page)
                    ? meta.page
                    : -1,
              sha256: typeof meta.sha256 === "string" ? meta.sha256 : null,
              text,
              embedding: [...embedding],
            });
          }
        }
        return output;
      });
    },
    listIdsByDocumentVersion(documentVersionId, signal): Promise<string[]> {
      return guarded(async () => {
        if (!documentVersionId) throw new Error();
        const target = await existingCollection(signal);
        const ids = new Set<string>();
        const pageSize = 256;
        for (let offset = 0; ;) {
          const res = await target.get({
            where: { documentVersionId },
            include: [],
            limit: pageSize,
            offset,
          });
          if (!Array.isArray(res.ids)) throw new Error();
          for (const id of res.ids) {
            if (typeof id !== "string") throw new Error();
            ids.add(id);
          }
          if (res.ids.length < pageSize) break;
          offset += res.ids.length;
        }
        return Array.from(ids);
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
