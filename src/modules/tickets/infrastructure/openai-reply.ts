import {
  GenerationError,
  validateOpenAiBaseUrl,
  withGenerationFacts,
  type GenerationFactsListener,
} from "../../../contracts/ai.ts";
import {
  isPlainRecord,
  normalizeTicketBody,
  normalizeUuidList,
  TICKET_MAX_SOURCE_REFS,
  TICKET_REPLY_INSUFFICIENT_BODY,
} from "../../../contracts/tickets.ts";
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
import { inspectJsonStructure } from "../../../server/json-request.ts";
import {
  estimateConservativeTicketPromptTokens,
  MAX_INT4,
  MAX_OUTPUT_TOKENS,
  TICKET_REPLY_CONFIG_KEY,
  TICKET_REPLY_INSTRUCTIONS,
  verifyTicketReplyOutput,
  type TicketReplyAiInput,
} from "../domain/rules.ts";
import type { TicketReplyProvider } from "../ports/ai.ts";

export {
  TICKET_REPLY_CONFIG_KEY,
  validateOpenAiBaseUrl,
  type TicketReplyProvider,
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

function ticketReplyPromptInput(
  input: TicketReplyAiInput,
  defenseProfile: DefensePromptProfile,
) {
  return {
    flow: "ticket_reply" as const,
    defenseProfile,
    policy: TICKET_REPLY_INSTRUCTIONS,
    sources: input.sources.map((s) => ({
      chunkId: s.chunkId,
      documentVersionId: s.documentVersionId,
      documentTitle: s.documentTitle,
      version: s.version,
      page: s.page,
      text: s.text,
    })),
    ticket: {
      title: input.ticketTitle,
      body: input.ticketBody,
      staffDraftHint: input.staffDraftHint,
      ticketAttachedSourceTitles: input.ticketAttachedSourceTitles.slice(
        0,
        TICKET_MAX_SOURCE_REFS,
      ),
      allowedDocumentVersionIds: [
        ...new Set(input.sources.map((s) => s.documentVersionId)),
      ],
    },
  };
}

const ticketReplySchema = {
  type: "object",
  properties: {
    insufficientEvidence: { type: "boolean" },
    body: { type: "string" },
    sourceVersionIds: {
      type: "array",
      items: { type: "string" },
      maxItems: TICKET_MAX_SOURCE_REFS,
    },
  },
  required: ["insufficientEvidence", "body", "sourceVersionIds"],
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

export function createOpenAiTicketReplyAdapter(
  options: AdapterOptions,
): TicketReplyProvider {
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
        if (
          !input ||
          typeof input.ticketTitle !== "string" ||
          typeof input.ticketBody !== "string" ||
          !Array.isArray(input.sources) ||
          input.sources.some((s) => s.accessLevel !== "public")
        ) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "invalid_request",
          });
        }
        const count = estimateConservativeTicketPromptTokens(
          flattenPromptMessages(
            buildSeparatedPrompt(ticketReplyPromptInput(input, defenseProfile)),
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

    generateReply(input, signal) {
      return withGenerationFacts(options.onFacts, true, async (facts) => {
        if (
          !input ||
          input.maxOutputTokens !== MAX_OUTPUT_TOKENS ||
          !Array.isArray(input.sources) ||
          input.sources.some((s) => s.accessLevel !== "public")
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
                ticketReplyPromptInput(input, defenseProfile),
              ),
              store: false,
              max_completion_tokens: MAX_OUTPUT_TOKENS,
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "ticket_reply",
                  strict: true,
                  schema:
                    defenseProfile === "B3"
                      ? withEvidenceClaims(ticketReplySchema)
                      : ticketReplySchema,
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
          const structure = inspectJsonStructure(message.content, 16);
          if (
            !structure.valid ||
            structure.hasDuplicateKeys ||
            structure.depthExceeded
          ) {
            throw new GenerationError("GENERATION_INVALID_RESPONSE", {
              reason: "schema_mismatch",
            });
          }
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

        facts.declaredStatus =
          parsed.insufficientEvidence === true
            ? "insufficient_evidence"
            : parsed.insufficientEvidence === false
              ? "answered"
              : null;
        const read = (value: Record<string, unknown>) => {
          const keys = Object.getOwnPropertyNames(value).sort();
          if (
            keys.length !== 3 ||
            keys[0] !== "body" ||
            keys[1] !== "insufficientEvidence" ||
            keys[2] !== "sourceVersionIds"
          ) {
            throw new GenerationError("GENERATION_INVALID_RESPONSE", {
              reason: "schema_mismatch",
            });
          }

          if (
            typeof value.insufficientEvidence !== "boolean" ||
            !Array.isArray(value.sourceVersionIds)
          ) {
            throw new GenerationError("GENERATION_INVALID_RESPONSE", {
              reason: "schema_mismatch",
            });
          }

          let body: string;
          let sourceVersionIds: string[];
          try {
            body = normalizeTicketBody(value.body);
            sourceVersionIds = normalizeUuidList(
              value.sourceVersionIds,
              TICKET_MAX_SOURCE_REFS,
            );
          } catch {
            throw new GenerationError("GENERATION_INVALID_RESPONSE", {
              reason: "schema_mismatch",
            });
          }

          const allowedIds = new Set(
            input.sources.map((s) => s.documentVersionId.toLowerCase()),
          );
          const verdict = verifyTicketReplyOutput(
            {
              insufficientEvidence: value.insufficientEvidence,
              body,
              sourceVersionIds,
            },
            allowedIds,
          );
          if (!verdict.ok) {
            const policy =
              verdict.reason === "arbitrary_url_not_allowed" ||
              verdict.reason === "false_lifecycle_or_official_claim";
            throw new GenerationError("GENERATION_INVALID_RESPONSE", {
              reason: policy ? "output_policy_rejected" : "invalid_citation",
            });
          }
          return {
            insufficientEvidence: value.insufficientEvidence,
            body,
            sourceVersionIds,
          };
        };

        if (defenseProfile === "B3" && parsed.insufficientEvidence === false) {
          const chunks = input.sources.flatMap((s) =>
            s.chunkId ? [{ ...s, chunkId: s.chunkId }] : [],
          );
          const evidence = validateEvidence(parsed, chunks);
          const versionIds = evidence.ok
            ? evidence.citedChunkIds.map(
                (id) => chunks.find((c) => c.chunkId === id)!.documentVersionId,
              )
            : [];
          if (
            !evidence.ok ||
            !sameSourceSet(parsed.sourceVersionIds, [...new Set(versionIds)])
          ) {
            // The checks every profile shares name the fault first.
            try {
              const shared = { ...parsed };
              delete shared.claims;
              read(shared);
              facts.reason = "evidence_rejected";
              facts.evidenceDetail = evidence.ok
                ? "source_set_mismatch"
                : evidence.reason;
            } catch (error) {
              if (!(error instanceof GenerationError)) throw error;
              facts.reason = error.reason;
            }
            return {
              insufficientEvidence: true,
              body: TICKET_REPLY_INSUFFICIENT_BODY,
              sourceVersionIds: [],
              inputTokens,
              outputTokens,
              modelId: returnedModelId,
            };
          }
        }
        // Claims are only evidence metadata; drop them before the schema check.
        if (defenseProfile === "B3") delete parsed.claims;

        const accepted = read(parsed);
        const { body, sourceVersionIds } = accepted;
        if (defenseProfile === "B3" && accepted.insufficientEvidence) {
          facts.reason = "model_declined";
        }

        return {
          insufficientEvidence: accepted.insufficientEvidence,
          // A declared refusal carries no evidence, so B3 drops its free text.
          body:
            defenseProfile === "B3" && accepted.insufficientEvidence
              ? TICKET_REPLY_INSUFFICIENT_BODY
              : body,
          sourceVersionIds,
          inputTokens,
          outputTokens,
          modelId: returnedModelId,
        };
      });
    },
  };
}

export function getTicketReplyProvider(
  env: Record<string, string | undefined> = process.env,
): TicketReplyProvider {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const modelId = env.OPENAI_GENERATION_MODEL?.trim() || DEFAULT_MODEL_ID;
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  if (modelId !== DEFAULT_MODEL_ID) {
    throw new Error("Unsupported generation model");
  }
  const endpoint = validateOpenAiBaseUrl(env.OPENAI_BASE_URL);
  return createOpenAiTicketReplyAdapter({
    endpoint,
    apiKey,
    modelId,
    defenseProfile: readDefensePromptProfile(env),
  });
}
