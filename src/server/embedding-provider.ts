import "server-only";
import {
  createOllamaEmbeddingAdapter,
  type EmbeddingProvider,
} from "./embedding-adapter.ts";

export type { EmbeddingProvider };

const DEFAULT_MODEL = "qwen3-embedding:0.6b";
const DEFAULT_DIMENSIONS = 1024;

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

function validateOllamaUrl(rawUrl: string | undefined): URL {
  if (!rawUrl) {
    throw new Error("OLLAMA_URL is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Unsafe embedding URL");
  }

  if (
    parsed.protocol !== "http:" ||
    !LOOPBACK_HOSTNAMES.has(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error("Unsafe embedding URL");
  }

  return parsed;
}

export function getEmbeddingProvider(
  env: Record<string, string | undefined> = process.env,
): EmbeddingProvider {
  const url = validateOllamaUrl(env.OLLAMA_URL);
  const modelId = env.OLLAMA_EMBEDDING_MODEL || DEFAULT_MODEL;

  return createOllamaEmbeddingAdapter({
    endpoint: url.origin,
    modelId,
    dimensions: DEFAULT_DIMENSIONS,
  });
}
