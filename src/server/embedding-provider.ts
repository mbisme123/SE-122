import "server-only";
import {
  createOpenAiEmbeddingAdapter,
  validateOpenAiBaseUrl,
  type EmbeddingProvider,
} from "./embedding-adapter.ts";
export { validateOpenAiBaseUrl, type EmbeddingProvider };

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
