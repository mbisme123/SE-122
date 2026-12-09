import { CHAT_INSTRUCTIONS } from "../../../contracts/ai-prompts.ts";
import {
  estimateOpenAiPromptTokens,
  GenerationError,
  validateOpenAiBaseUrl,
  type GenerationErrorCode,
} from "../../../contracts/ai.ts";
import { CHAT_MAX_OUTPUT_TOKENS } from "../../../contracts/chat.ts";
import type {
  RagGenerationInput,
  RagGenerationProvider,
} from "../ports/generation.ts";

export {
  estimateOpenAiPromptTokens,
  GenerationError,
  type GenerationErrorCode,
};

type Options = {
  endpoint: string;
  apiKey: string;
  modelId?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
};

const schema = {
  type: "object",
  properties: {
    status: {
      type: "string",
      enum: ["answered", "needs_clarification", "insufficient_evidence"],
    },
    content: { type: "string" },
    citationChunkIds: { type: "array", items: { type: "string" } },
  },
  required: ["status", "content", "citationChunkIds"],
  additionalProperties: false,
};

export function buildGenerationPrompt(input: RagGenerationInput): string {
  return `${CHAT_INSTRUCTIONS}\n${JSON.stringify({ history: input.history, sources: input.sources.map(({ chunkId, text }) => ({ chunkId, text })), question: input.question })}`;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function tokens(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function createOpenAiGenerationAdapter(
  options: Options,
): RagGenerationProvider {
  const modelId = options.modelId ?? "gpt-6-luna";
  const timeoutMs = options.timeoutMs ?? 60_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000)
    throw new RangeError("Invalid generation timeout");
  const base = options.endpoint.replace(/\/+$/, "");
  const chatUrl = base.endsWith("/v1")
    ? `${base}/chat/completions`
    : `${base}/v1/chat/completions`;
  const request = async (
    body: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      response = await (options.fetch ?? fetch)(chatUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      throw new GenerationError("GENERATION_UNAVAILABLE");
    }
    if (!response.ok) {
      if (response.status !== 429) {
        try {
          const error = object(object(await response.json())?.error);
          const code =
            typeof error?.code === "string" ? error.code.toLowerCase() : "";
          const type =
            typeof error?.type === "string" ? error.type.toLowerCase() : "";
          if (
            [
              "content_filter",
              "content_policy_violation",
              "safety",
              "recitation",
              "language",
              "prohibited_content",
              "spii",
              "blocklist",
              "content_blocked",
            ].includes(code) ||
            ["content_filter", "content_policy_violation"].includes(type)
          )
            throw new GenerationError("GENERATION_BLOCKED");
        } catch (error) {
          if (error instanceof GenerationError) throw error;
        }
      }
      throw new GenerationError(
        response.status === 429
          ? "GENERATION_RATE_LIMITED"
          : "GENERATION_UNAVAILABLE",
      );
    }
    try {
      return await response.json();
    } catch {
      throw new GenerationError("GENERATION_INVALID_RESPONSE");
    }
  };
  return {
    async countTokens(input, signal) {
      if (signal?.aborted) throw new GenerationError("GENERATION_UNAVAILABLE");
      if (
        !input ||
        typeof input.question !== "string" ||
        !Array.isArray(input.history) ||
        !Array.isArray(input.sources) ||
        input.sources.some((source) => source.accessLevel !== "public")
      )
        throw new GenerationError("GENERATION_INVALID_RESPONSE");
      const count = estimateOpenAiPromptTokens(buildGenerationPrompt(input));
      if (!tokens(count))
        throw new GenerationError("GENERATION_INVALID_RESPONSE");
      return count;
    },
    async generate(input, signal) {
      if (
        input.maxOutputTokens !== CHAT_MAX_OUTPUT_TOKENS ||
        input.sources.some((s) => s.accessLevel !== "public")
      )
        throw new GenerationError("GENERATION_INVALID_RESPONSE");
      const data = object(
        await request(
          {
            model: modelId,
            messages: [{ role: "user", content: buildGenerationPrompt(input) }],
            store: false,
            max_completion_tokens: CHAT_MAX_OUTPUT_TOKENS,
            response_format: {
              type: "json_schema",
              json_schema: {
                name: "rag_answer",
                strict: true,
                schema,
              },
            },
          },
          signal,
        ),
      );
      const choices = data?.choices;
      if (!Array.isArray(choices) || choices.length !== 1)
        throw new GenerationError("GENERATION_INVALID_RESPONSE");
      const choice = object(choices[0]);
      const message = object(choice?.message);
      if (
        choice?.finish_reason === "content_filter" ||
        (typeof message?.refusal === "string" && message.refusal.trim() !== "")
      )
        throw new GenerationError("GENERATION_BLOCKED");
      const usage = object(data?.usage);
      const inputTokens =
        usage?.prompt_tokens ?? usage?.total_input_tokens ?? undefined;
      const outputTokens =
        usage?.completion_tokens ?? usage?.total_output_tokens ?? undefined;
      if (
        choice?.finish_reason !== "stop" ||
        typeof message?.content !== "string" ||
        !tokens(inputTokens) ||
        !tokens(outputTokens)
      )
        throw new GenerationError("GENERATION_INVALID_RESPONSE");
      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = object(JSON.parse(message.content));
      } catch {
        throw new GenerationError("GENERATION_INVALID_RESPONSE");
      }
      const status = parsed?.status;
      const citations = parsed?.citationChunkIds;
      if (
        (status !== "answered" &&
          status !== "needs_clarification" &&
          status !== "insufficient_evidence") ||
        typeof parsed?.content !== "string" ||
        !parsed.content.trim() ||
        Array.from(parsed.content).length > 12000 ||
        !Array.isArray(citations) ||
        !citations.every(
          (id: unknown) =>
            typeof id === "string" &&
            input.sources.some((s) => s.chunkId === id),
        ) ||
        new Set(citations).size !== citations.length ||
        (status === "answered"
          ? citations.length < 1 || citations.length > 6
          : citations.length !== 0)
      )
        throw new GenerationError("GENERATION_INVALID_RESPONSE");
      return {
        status,
        content: parsed.content,
        citationChunkIds: citations as string[],
        inputTokens,
        outputTokens,
        modelId,
      };
    },
  };
}

export const createGeminiGenerationAdapter = createOpenAiGenerationAdapter;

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
