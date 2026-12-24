import { validateOpenAiBaseUrl } from "../../../contracts/ai.ts";
import {
  EmbeddingError,
  type EmbeddingErrorCode,
  type EmbeddingProvider,
} from "../ports/embeddings.ts";

export {
  EmbeddingError,
  validateOpenAiBaseUrl,
  type EmbeddingErrorCode,
  type EmbeddingProvider,
};

const DEFAULT_DIMENSIONS = 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

export type OpenAiEmbeddingAdapterOptions = {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly modelId?: string;
  readonly dimensions?: number;
  readonly timeoutMs?: number;
  readonly fetch?: typeof fetch;
};

export type GeminiAdapterOptions = OpenAiEmbeddingAdapterOptions;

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
        response = await (options.fetch ?? fetch)(embedUrl, {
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

export function getEmbeddingProvider(
  env: Record<string, string | undefined> = process.env,
): EmbeddingProvider {
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  const endpoint = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  return createOpenAiEmbeddingAdapter({
    endpoint,
    apiKey,
    modelId: env.OPENAI_EMBEDDING_MODEL?.trim() || "text-embedding-3-small",
    dimensions: 1024,
  });
}
