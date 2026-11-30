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

export type OpenAiEmbeddingAdapterOptions = {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly modelId?: string;
  readonly dimensions?: number;
  readonly timeoutMs?: number;
};

export type GeminiAdapterOptions = OpenAiEmbeddingAdapterOptions;

export function validateOpenAiBaseUrl(raw?: string): string {
  const value = raw?.trim() || "https://api.shopaikey.com/v1";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid OPENAI_BASE_URL");
  }
  const isLoopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback))
  ) {
    throw new Error("Unsafe OPENAI_BASE_URL");
  }
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  if (normalizedPath !== "" && normalizedPath !== "/v1")
    throw new Error("OPENAI_BASE_URL path must be / or /v1");
  return `${url.origin}${normalizedPath || "/v1"}`;
}

export function createOpenAiEmbeddingAdapter(
  options: OpenAiEmbeddingAdapterOptions,
): EmbeddingProvider {
  const modelId = options.modelId ?? "text-embedding-3-small";
  const dimensions = options.dimensions ?? DEFAULT_DIMENSIONS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > DEFAULT_TIMEOUT_MS
  ) {
    throw new RangeError("Embedding timeout must be between 1 and 15000 ms");
  }
  const base = options.endpoint.replace(/\/+$/, "");
  const embedUrl = base.endsWith("/v1")
    ? `${base}/embeddings`
    : `${base}/v1/embeddings`;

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
            Authorization: `Bearer ${options.apiKey}`,
          },
          body: JSON.stringify({
            model: modelId,
            input: [...texts],
            dimensions,
            encoding_format: "float",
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
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new EmbeddingError(
          "Invalid JSON received from embedding service",
        );
      }
      if (
        !payload ||
        typeof payload !== "object" ||
        !("data" in payload) ||
        !Array.isArray(payload.data) ||
        payload.data.length !== texts.length
      ) {
        throw new EmbeddingError("Invalid embedding response count");
      }
      const ordered = new Array<number[] | undefined>(texts.length);
      for (let i = 0; i < payload.data.length; i++) {
        const item = payload.data[i] as Record<string, unknown> | null;
        if (
          !item ||
          typeof item !== "object" ||
          !Array.isArray(item.embedding) ||
          item.embedding.length !== dimensions ||
          !item.embedding.every(
            (value: unknown) =>
              typeof value === "number" && Number.isFinite(value),
          )
        ) {
          throw new EmbeddingError("Invalid embedding vector");
        }
        const index =
          typeof item.index === "number" &&
          Number.isSafeInteger(item.index) &&
          item.index >= 0 &&
          item.index < texts.length
            ? item.index
            : i;
        if (ordered[index] !== undefined)
          throw new EmbeddingError("Duplicate embedding index");
        ordered[index] = item.embedding as number[];
      }
      if (ordered.some((vector) => vector === undefined))
        throw new EmbeddingError("Incomplete embedding vectors");
      return ordered as number[][];
    },
  };
}

export const createGeminiEmbeddingAdapter = createOpenAiEmbeddingAdapter;
