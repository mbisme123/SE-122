import "server-only";
import {
  createGeminiEmbeddingAdapter,
  type EmbeddingProvider,
} from "./embedding-adapter.ts";
export type { EmbeddingProvider };

export function getEmbeddingProvider(
  env: Record<string, string | undefined> = process.env,
): EmbeddingProvider {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY is required");
  return createGeminiEmbeddingAdapter({
    endpoint: "https://generativelanguage.googleapis.com",
    apiKey,
    modelId: env.GEMINI_EMBEDDING_MODEL?.trim() || "gemini-embedding-2",
    dimensions: 1024,
  });
}
