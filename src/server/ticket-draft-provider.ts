import "server-only";
import {
  createOpenAiTicketDraftAdapter,
  validateOpenAiBaseUrl,
  type TicketDraftProvider,
} from "./ticket-draft-adapter.ts";

export function getTicketDraftProvider(
  env: Record<string, string | undefined> = process.env,
): TicketDraftProvider {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const modelId = env.OPENAI_GENERATION_MODEL?.trim() || "gpt-6-luna";
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  if (modelId !== "gpt-6-luna") throw new Error("Unsupported generation model");
  const endpoint = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  return createOpenAiTicketDraftAdapter({
    endpoint,
    apiKey,
    modelId,
  });
}
