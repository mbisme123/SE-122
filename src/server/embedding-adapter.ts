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

const DEFAULT_DIMENSIONS = 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

export type GeminiAdapterOptions = {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly modelId?: string;
  readonly dimensions?: number;
  readonly timeoutMs?: number;
};

export function createGeminiEmbeddingAdapter(
  options: GeminiAdapterOptions,
): EmbeddingProvider {
  const modelId = options.modelId ?? "gemini-embedding-2";
  const dimensions = options.dimensions ?? DEFAULT_DIMENSIONS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > DEFAULT_TIMEOUT_MS
  ) {
    throw new RangeError("Embedding timeout must be between 1 and 15000 ms");
  }
  const endpoint = options.endpoint.replace(/\/+$/, "");
  const embedUrl = `${endpoint}/v1beta/models/${encodeURIComponent(modelId)}:batchEmbedContents`;

  return {
    modelId,
    dimensions,
    async embed(texts, signal) {
      if (texts.length === 0) return [];
      if (texts.length > 100)
        throw new EmbeddingError("Embedding batch exceeds limit");
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      let response: Response;
      try {
        response = await fetch(embedUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": options.apiKey,
          },
          body: JSON.stringify({
            requests: texts.map((text) => ({
              model: `models/${modelId}`,
              content: { parts: [{ text }] },
              outputDimensionality: dimensions,
            })),
          }),
          signal: signal
            ? AbortSignal.any([timeoutSignal, signal])
            : timeoutSignal,
        });
      } catch {
        throw new EmbeddingError(
          "Embedding service request failed or timed out",
        );
      }
      if (!response.ok)
        throw new EmbeddingError(
          `Embedding service returned HTTP status ${response.status}`,
        );
      let data: unknown;
      try {
        data = await response.json();
      } catch {
        throw new EmbeddingError(
          "Invalid JSON received from embedding service",
        );
      }
      if (
        !data ||
        typeof data !== "object" ||
        !("embeddings" in data) ||
        !Array.isArray(data.embeddings) ||
        data.embeddings.length !== texts.length
      ) {
        throw new EmbeddingError("Invalid embedding response count");
      }
      return data.embeddings.map((item: unknown) => {
        if (
          !item ||
          typeof item !== "object" ||
          !("values" in item) ||
          !Array.isArray(item.values) ||
          item.values.length !== dimensions ||
          !item.values.every(
            (value: unknown) =>
              typeof value === "number" && Number.isFinite(value),
          )
        ) {
          throw new EmbeddingError("Invalid embedding vector");
        }
        return item.values as number[];
      });
    },
  };
}
