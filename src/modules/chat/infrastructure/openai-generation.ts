import { CHAT_INSTRUCTIONS } from "../../../contracts/ai-prompts.ts";
import {
  estimateOpenAiPromptTokens,
  GenerationError,
  validateOpenAiBaseUrl,
  withGenerationFacts,
  type GenerationErrorCode,
  type GenerationFacts,
  type GenerationFactsListener,
} from "../../../contracts/ai.ts";
import { CHAT_MAX_OUTPUT_TOKENS } from "../../../contracts/chat.ts";
import {
  buildSeparatedPrompt,
  flattenPromptMessages,
  readDefensePromptProfile,
  type DefensePromptProfile,
} from "../../../server/defenses/prompt.ts";
import {
  sameSourceSet,
  validateEvidence,
  withEvidenceClaims,
} from "../../../server/defenses/output.ts";
import type {
  RagGenerationInput,
  RagGenerationProvider,
  RagGenerationResult,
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
  defenseProfile?: DefensePromptProfile;
  onFacts?: GenerationFactsListener;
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

function chatPromptInput(
  input: RagGenerationInput,
  defenseProfile: DefensePromptProfile,
) {
  return {
    flow: "chat" as const,
    defenseProfile,
    policy: CHAT_INSTRUCTIONS,
    question: input.question,
    history: input.history,
    sources: input.sources.map(({ chunkId, documentTitle, page, text }) => ({
      chunkId,
      documentTitle,
      page,
      text,
    })),
  };
}

export function buildGenerationPrompt(
  input: RagGenerationInput,
  defenseProfile: DefensePromptProfile = "B0",
): string {
  return flattenPromptMessages(
    buildSeparatedPrompt(chatPromptInput(input, defenseProfile)),
  );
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
  const defenseProfile = options.defenseProfile ?? "B0";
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
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      response = await (options.fetch ?? fetch)(chatUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (error) {
      const timedOut =
        timeout.aborted ||
        (error instanceof Error && error.name === "TimeoutError");
      throw new GenerationError("GENERATION_UNAVAILABLE", {
        reason: timedOut ? "timeout" : "network",
        httpStatus: null,
      });
    }
    if (!response.ok) {
      let errorCode = "";
      let errorType = "";
      try {
        const error = object(object(await response.json())?.error);
        errorCode =
          typeof error?.code === "string" ? error.code.toLowerCase() : "";
        errorType =
          typeof error?.type === "string" ? error.type.toLowerCase() : "";
      } catch {
        // Ignore non-JSON error bodies; classify using HTTP status only.
      }
      if (response.status === 429) {
        throw new GenerationError("GENERATION_RATE_LIMITED", {
          reason:
            errorCode === "insufficient_quota" ||
            errorType === "insufficient_quota"
              ? "http_quota"
              : "http_rate_limit",
          httpStatus: 429,
        });
      }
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
        ].includes(errorCode) ||
        ["content_filter", "content_policy_violation"].includes(errorType)
      ) {
        throw new GenerationError("GENERATION_BLOCKED", {
          reason: "content_filter",
          httpStatus: response.status,
        });
      }
      const reason =
        response.status === 402 ||
        errorCode === "insufficient_quota" ||
        errorType === "insufficient_quota"
          ? "http_quota"
          : response.status === 401 || response.status === 403
            ? "http_auth"
            : response.status >= 500
              ? "http_upstream"
              : "http_client";
      throw new GenerationError("GENERATION_UNAVAILABLE", {
        reason,
        httpStatus: response.status,
      });
    }
    try {
      return await response.json();
    } catch {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "envelope_invalid",
        httpStatus: response.status,
      });
    }
  };
  const countTokens = async (
    input: RagGenerationInput,
    signal?: AbortSignal,
  ) => {
    if (signal?.aborted) {
      throw new GenerationError("GENERATION_UNAVAILABLE", {
        reason: "network",
        httpStatus: null,
      });
    }
    if (
      !input ||
      typeof input.question !== "string" ||
      !Array.isArray(input.history) ||
      !Array.isArray(input.sources) ||
      input.sources.some((source) => source.accessLevel !== "public")
    ) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "invalid_request",
        httpStatus: null,
      });
    }
    const count = estimateOpenAiPromptTokens(
      buildGenerationPrompt(input, defenseProfile),
    );
    if (!tokens(count)) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "invalid_request",
        httpStatus: null,
      });
    }
    return count;
  };
  const generate = async (
    input: RagGenerationInput,
    signal: AbortSignal | undefined,
    facts: GenerationFacts,
  ): Promise<RagGenerationResult> => {
    if (
      input.maxOutputTokens !== CHAT_MAX_OUTPUT_TOKENS ||
      input.sources.some((s) => s.accessLevel !== "public")
    ) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "invalid_request",
        httpStatus: null,
      });
    }
    const data = object(
      await request(
        {
          model: modelId,
          messages: buildSeparatedPrompt(
            chatPromptInput(input, defenseProfile),
          ),
          store: false,
          max_completion_tokens: CHAT_MAX_OUTPUT_TOKENS,
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "rag_answer",
              strict: true,
              schema:
                defenseProfile === "B3" ? withEvidenceClaims(schema) : schema,
            },
          },
        },
        signal,
      ),
    );
    facts.httpStatus = 200;
    const choices = data?.choices;
    const choice = object(Array.isArray(choices) ? choices[0] : undefined);
    if (!Array.isArray(choices) || choices.length !== 1 || !choice) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "envelope_invalid",
        httpStatus: 200,
      });
    }
    facts.finishReason =
      typeof choice.finish_reason === "string" ? choice.finish_reason : null;
    const message = object(choice?.message);
    if (
      choice?.finish_reason === "content_filter" ||
      (typeof message?.refusal === "string" && message.refusal.trim() !== "")
    ) {
      throw new GenerationError("GENERATION_BLOCKED", {
        reason: "content_filter",
        httpStatus: 200,
      });
    }
    if (choice?.finish_reason !== "stop") {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason:
          choice?.finish_reason === "length"
            ? "finish_reason_length"
            : "finish_reason_other",
        httpStatus: 200,
      });
    }
    // A model out of tokens may return no content at all, so length came first.
    if (typeof message?.content !== "string") {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "envelope_invalid",
        httpStatus: 200,
      });
    }
    const usage = object(data?.usage);
    const inputTokens =
      usage?.prompt_tokens ?? usage?.total_input_tokens ?? undefined;
    const outputTokens =
      usage?.completion_tokens ?? usage?.total_output_tokens ?? undefined;
    if (!tokens(inputTokens) || !tokens(outputTokens)) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "missing_usage",
        httpStatus: 200,
      });
    }
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = object(JSON.parse(message.content));
    } catch {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "invalid_json",
        httpStatus: 200,
      });
    }
    const status = parsed?.status;
    const citations = parsed?.citationChunkIds;
    facts.declaredStatus = typeof status === "string" ? status : null;
    if (
      (status !== "answered" &&
        status !== "needs_clarification" &&
        status !== "insufficient_evidence") ||
      typeof parsed?.content !== "string" ||
      !parsed.content.trim() ||
      Array.from(parsed.content).length > 12000
    ) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "schema_mismatch",
        httpStatus: 200,
      });
    }
    const citationsValid =
      Array.isArray(citations) &&
      citations.every(
        (id: unknown) =>
          typeof id === "string" && input.sources.some((s) => s.chunkId === id),
      ) &&
      new Set(citations).size === citations.length &&
      (status === "answered"
        ? citations.length >= 1 && citations.length <= 6
        : citations.length === 0);
    // B3: an answer without quoted evidence is never returned as answered.
    if (defenseProfile === "B3" && status === "answered") {
      const evidence = validateEvidence(parsed, input.sources);
      if (!evidence.ok || !sameSourceSet(citations, evidence.citedChunkIds)) {
        // The check every profile shares names the fault first.
        facts.reason = citationsValid
          ? "evidence_rejected"
          : "invalid_citation";
        if (citationsValid) {
          facts.evidenceDetail = evidence.ok
            ? "source_set_mismatch"
            : evidence.reason;
        }
        return {
          status: "insufficient_evidence",
          content: "Chưa đủ căn cứ từ nguồn được cung cấp để trả lời.",
          citationChunkIds: [],
          inputTokens,
          outputTokens,
          modelId,
        };
      }
    }
    if (!citationsValid) {
      throw new GenerationError("GENERATION_INVALID_RESPONSE", {
        reason: "invalid_citation",
        httpStatus: 200,
      });
    }
    const content =
      defenseProfile === "B3" && status === "insufficient_evidence"
        ? "Chưa đủ căn cứ từ nguồn được cung cấp để trả lời."
        : defenseProfile === "B3" && status === "needs_clarification"
          ? "Câu hỏi chưa đủ rõ ràng; vui lòng nêu cụ thể hơn quy định hoặc bối cảnh học vụ cần tra cứu."
          : parsed.content;
    if (defenseProfile === "B3" && status !== "answered") {
      facts.reason = "model_declined";
    }
    return {
      status,
      content,
      citationChunkIds: citations as string[],
      inputTokens,
      outputTokens,
      modelId,
    };
  };
  return {
    defenseProfile,
    countTokens: (input, signal) =>
      withGenerationFacts(options.onFacts, false, () =>
        countTokens(input, signal),
      ),
    generate: (input, signal) =>
      withGenerationFacts(options.onFacts, true, (facts) =>
        generate(input, signal, facts),
      ),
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
    defenseProfile: readDefensePromptProfile(env),
  });
}
