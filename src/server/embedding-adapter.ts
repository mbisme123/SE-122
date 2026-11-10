export type EmbeddingErrorCode = "EMBEDDING_UNAVAILABLE";

export class EmbeddingError extends Error {
  readonly code: EmbeddingErrorCode;

  constructor(
    message: string,
    code: EmbeddingErrorCode = "EMBEDDING_UNAVAILABLE",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "EmbeddingError";
    this.code = code;
  }
}

export type EmbeddingProvider = {
  readonly modelId: string;
  readonly dimensions: number;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
};

export type OllamaAdapterOptions = {
  readonly endpoint: string;
  readonly modelId?: string;
  readonly dimensions?: number;
  readonly timeoutMs?: number;
};

const DEFAULT_MODEL = "qwen3-embedding:0.6b";
const DEFAULT_DIMENSIONS = 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

export function createOllamaEmbeddingAdapter(
  options: OllamaAdapterOptions,
): EmbeddingProvider {
  const modelId = options.modelId ?? DEFAULT_MODEL;
  const dimensions = options.dimensions ?? DEFAULT_DIMENSIONS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > DEFAULT_TIMEOUT_MS
  ) {
    throw new RangeError("Embedding timeout must be between 1 and 15000 ms");
  }
  const endpoint = options.endpoint.replace(/\/+$/, "");
  const embedUrl = `${endpoint}/api/embed`;

  return {
    modelId,
    dimensions,
    async embed(
      texts: readonly string[],
      signal?: AbortSignal,
    ): Promise<number[][]> {
      if (texts.length === 0) {
        return [];
      }

      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = signal
        ? AbortSignal.any([timeoutSignal, signal])
        : timeoutSignal;

      let response: Response;
      try {
        response = await globalThis.fetch(embedUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: modelId,
            input: texts,
          }),
          signal: combinedSignal,
        });
      } catch {
        throw new EmbeddingError(
          "Embedding service request failed or timed out",
          "EMBEDDING_UNAVAILABLE",
        );
      }

      if (!response.ok) {
        throw new EmbeddingError(
          `Embedding service returned HTTP status ${response.status}`,
          "EMBEDDING_UNAVAILABLE",
        );
      }

      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new EmbeddingError(
          "Invalid JSON received from embedding service",
          "EMBEDDING_UNAVAILABLE",
        );
      }

      if (
        !data ||
        typeof data !== "object" ||
        !("embeddings" in data) ||
        !Array.isArray((data as { embeddings: unknown }).embeddings)
      ) {
        throw new EmbeddingError(
          "Embedding service response missing embeddings array",
          "EMBEDDING_UNAVAILABLE",
        );
      }

      const rawEmbeddings = (data as { embeddings: unknown[] }).embeddings;
      if (rawEmbeddings.length !== texts.length) {
        throw new EmbeddingError(
          `Embedding vector count mismatch: expected ${texts.length}, got ${rawEmbeddings.length}`,
          "EMBEDDING_UNAVAILABLE",
        );
      }

      const verifiedVectors: number[][] = new Array(rawEmbeddings.length);
      for (let i = 0; i < rawEmbeddings.length; i++) {
        const item = rawEmbeddings[i];
        if (!Array.isArray(item)) {
          throw new EmbeddingError(
            "Embedding vector is not an array",
            "EMBEDDING_UNAVAILABLE",
          );
        }
        if (item.length !== dimensions) {
          throw new EmbeddingError(
            `Embedding dimension mismatch: expected ${dimensions}, got ${item.length}`,
            "EMBEDDING_UNAVAILABLE",
          );
        }
        for (let j = 0; j < item.length; j++) {
          const val = item[j];
          if (typeof val !== "number" || !Number.isFinite(val)) {
            throw new EmbeddingError(
              "Embedding vector contains non-finite numeric value",
              "EMBEDDING_UNAVAILABLE",
            );
          }
        }
        verifiedVectors[i] = item as number[];
      }

      return verifiedVectors;
    },
  };
}
