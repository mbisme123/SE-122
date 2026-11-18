import "server-only";
import {
  createGeminiGenerationAdapter,
  type RagGenerationProvider,
} from "./gemini-generation-adapter.ts";
export function getGenerationProvider(
  env: Record<string, string | undefined> = process.env,
): RagGenerationProvider {
  const apiKey = env.GEMINI_API_KEY?.trim();
  const modelId =
    env.GEMINI_GENERATION_MODEL?.trim() || "gemini-3.1-flash-lite";
  if (!apiKey) throw new Error("GEMINI_API_KEY is required");
  if (modelId !== "gemini-3.1-flash-lite")
    throw new Error("Unsupported generation model");
  return createGeminiGenerationAdapter({
    endpoint: "https://generativelanguage.googleapis.com",
    apiKey,
    modelId,
  });
}
