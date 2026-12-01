import "server-only";
import {
  createOpenAiExplanationAdapter,
  validateOpenAiBaseUrl,
  type AcademicExplanationProvider,
} from "./academic-explanation-adapter.ts";

export function getAcademicExplanationProvider(
  env: Record<string, string | undefined> = process.env,
): AcademicExplanationProvider {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const modelId = env.OPENAI_GENERATION_MODEL?.trim() || "gpt-6-luna";
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  if (modelId !== "gpt-6-luna") throw new Error("Unsupported generation model");
  const endpoint = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  return createOpenAiExplanationAdapter({
    endpoint,
    apiKey,
    modelId,
  });
}
