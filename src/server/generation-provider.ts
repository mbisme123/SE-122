import "server-only";
import {
  createOpenAiGenerationAdapter,
  type RagGenerationProvider,
} from "./gemini-generation-adapter.ts";
import { validateOpenAiBaseUrl } from "./embedding-provider.ts";

export function getGenerationProvider(
  env: Record<string, string | undefined> = process.env,
): RagGenerationProvider {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const modelId = env.OPENAI_GENERATION_MODEL?.trim() || "gpt-6-luna";
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  if (modelId !== "gpt-6-luna") throw new Error("Unsupported generation model");
  const endpoint = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  return createOpenAiGenerationAdapter({
    endpoint,
    apiKey,
    modelId,
  });
}
