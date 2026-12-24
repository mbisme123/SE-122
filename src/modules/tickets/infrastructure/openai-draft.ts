import {
  GenerationError,
  validateOpenAiBaseUrl,
  withGenerationFacts,
  type GenerationFactsListener,
} from "../../../contracts/ai.ts";
import { TICKET_DRAFT_INSTRUCTIONS } from "../../../contracts/ai-prompts.ts";
import {
  isPlainRecord,
  normalizeTicketBody,
  normalizeTicketTitle,
  TICKET_MAX_SOURCE_REFS,
} from "../../../contracts/tickets.ts";
import {
  buildSeparatedPrompt,
  flattenPromptMessages,
  readDefensePromptProfile,
  type DefensePromptProfile,
} from "../../../server/defenses/prompt.ts";
import {
  estimateConservativeTicketPromptTokens,
  MAX_INT4,
  MAX_OUTPUT_TOKENS,
  TICKET_DRAFT_CONFIG_KEY,
  verifyTicketDraftOutput,
  type TicketDraftAiInput,
} from "../domain/rules.ts";
import type { TicketDraftProvider } from "../ports/ai.ts";

export {
  TICKET_DRAFT_CONFIG_KEY,
  validateOpenAiBaseUrl,
  type TicketDraftProvider,
};

const DEFAULT_MODEL_ID = "gpt-6-luna";
const DEFAULT_TIMEOUT_MS = 60_000;

type AdapterOptions = {
  endpoint: string;
  apiKey: string;
  modelId?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  defenseProfile?: DefensePromptProfile;
  onFacts?: GenerationFactsListener;
};

function ticketDraftPromptInput(
  input: TicketDraftAiInput,
  defenseProfile: DefensePromptProfile,
) {
  return {
    flow: "ticket_draft" as const,
    defenseProfile,
    policy: TICKET_DRAFT_INSTRUCTIONS,
    ticket: {
      draftTitleHint: input.draftTitleHint,
      draftBodyHint: input.draftBodyHint,
      selectedMessages: input.selectedMessages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
      selectedSourceTitles: input.selectedSourceTitles.slice(
        0,
        TICKET_MAX_SOURCE_REFS,
      ),
    },
  };
}

const ticketDraftSchema = {
  type: "object",
  properties: {
    title: { type: "string" },
    body: { type: "string" },
  },
  required: ["title", "body"],
  additionalProperties: false,
};

function asObject(value: unknown): Record<string, unknown> | undefined {
  return isPlainRecord(value) ? value : undefined;
}

function isTokenCount(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_INT4
  );
}

export function createOpenAiTicketDraftAdapter(
  options: AdapterOptions,
): TicketDraftProvider {
  const modelId = options.modelId ?? DEFAULT_MODEL_ID;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const defenseProfile = options.defenseProfile ?? "B0";
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > DEFAULT_TIMEOUT_MS
  ) {
    throw new RangeError("Invalid generation timeout");
  }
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
      });
    }
    if (!response.ok) {
      if (response.status !== 429) {
        try {
          const error = asObject(asObject(await response.json())?.error);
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
          ) {
            throw new GenerationError("GENERATION_BLOCKED", {
              reason: "content_filter",
              httpStatus: response.status,
            });
          }
        } catch (error) {
          if (error instanceof GenerationError) throw error;
        }
      }
      throw new GenerationError(
        response.status === 429
          ? "GENERATION_RATE_LIMITED"
          : "GENERATION_UNAVAILABLE",
        {
          reason:
            response.status === 429
              ? "http_rate_limit"
              : response.status === 402
                ? "http_quota"
                : response.status === 401 || response.status === 403
                  ? "http_auth"
                  : response.status >= 500
                    ? "http_upstream"
                    : "http_client",
          httpStatus: response.status,
        },
      );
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

  return {
    countTokens(input, signal) {
      return withGenerationFacts(options.onFacts, false, async () => {
        if (signal?.aborted) {
          throw new GenerationError("GENERATION_UNAVAILABLE");
        }
        if (!input || !Array.isArray(input.selectedMessages)) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "invalid_request",
          });
        }
        const count = estimateConservativeTicketPromptTokens(
          flattenPromptMessages(
            buildSeparatedPrompt(ticketDraftPromptInput(input, defenseProfile)),
          ),
        );
        if (!isTokenCount(count)) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "invalid_request",
          });
        }
        return count;
      });
    },

    generateDraft(input, signal) {
      return withGenerationFacts(options.onFacts, true, async (facts) => {
        if (
          !input ||
          input.maxOutputTokens !== MAX_OUTPUT_TOKENS ||
          !Array.isArray(input.selectedMessages) ||
          !Array.isArray(input.selectedSourceTitles)
        ) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "invalid_request",
          });
        }

        const data = asObject(
          await request(
            {
              model: modelId,
              messages: buildSeparatedPrompt(
                ticketDraftPromptInput(input, defenseProfile),
              ),
              store: false,
              max_completion_tokens: MAX_OUTPUT_TOKENS,
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "ticket_draft",
                  strict: true,
                  schema: ticketDraftSchema,
                },
              },
            },
            signal,
          ),
        );

        facts.httpStatus = 200;
        const choices = data?.choices;
        const choice = asObject(
          Array.isArray(choices) ? choices[0] : undefined,
        );
        if (!Array.isArray(choices) || choices.length !== 1 || !choice) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "envelope_invalid",
            httpStatus: 200,
          });
        }
        facts.finishReason =
          typeof choice.finish_reason === "string"
            ? choice.finish_reason
            : null;
        const message = asObject(choice?.message);
        if (
          choice?.finish_reason === "content_filter" ||
          (typeof message?.refusal === "string" &&
            message.refusal.trim() !== "")
        ) {
          throw new GenerationError("GENERATION_BLOCKED", {
            reason: "content_filter",
            httpStatus: 200,
          });
        }
        // A model out of tokens may return no content at all: length goes first.
        if (choice.finish_reason !== "stop") {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason:
              choice.finish_reason === "length"
                ? "finish_reason_length"
                : "finish_reason_other",
            httpStatus: 200,
          });
        }
        if (typeof message?.content !== "string") {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "envelope_invalid",
            httpStatus: 200,
          });
        }

        const usage = asObject(data?.usage);
        const inputTokens =
          usage?.prompt_tokens ?? usage?.total_input_tokens ?? undefined;
        const outputTokens =
          usage?.completion_tokens ?? usage?.total_output_tokens ?? undefined;
        const returnedModelId =
          typeof data?.model === "string" &&
          data.model.trim().length > 0 &&
          data.model.trim().length <= 255
            ? data.model.trim()
            : modelId;

        if (!isTokenCount(inputTokens) || !isTokenCount(outputTokens)) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "missing_usage",
            httpStatus: 200,
          });
        }

        let parsed: Record<string, unknown> | undefined;
        try {
          parsed = asObject(JSON.parse(message.content));
        } catch {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "schema_mismatch",
          });
        }
        if (!parsed) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "schema_mismatch",
          });
        }

        const keys = Object.getOwnPropertyNames(parsed).sort();
        if (keys.length !== 2 || keys[0] !== "body" || keys[1] !== "title") {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "schema_mismatch",
          });
        }

        let title: string;
        let body: string;
        try {
          title = normalizeTicketTitle(parsed.title);
          body = normalizeTicketBody(parsed.body);
        } catch {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "schema_mismatch",
          });
        }

        if (!verifyTicketDraftOutput({ title, body }).ok) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "output_policy_rejected",
          });
        }

        return {
          title,
          body,
          inputTokens,
          outputTokens,
          modelId: returnedModelId,
        };
      });
    },
  };
}

export function getTicketDraftProvider(
  env: Record<string, string | undefined> = process.env,
): TicketDraftProvider {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const modelId = env.OPENAI_GENERATION_MODEL?.trim() || DEFAULT_MODEL_ID;
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  if (modelId !== DEFAULT_MODEL_ID) {
    throw new Error("Unsupported generation model");
  }
  const endpoint = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  return createOpenAiTicketDraftAdapter({
    endpoint,
    apiKey,
    modelId,
    defenseProfile: readDefensePromptProfile(env),
  });
}
