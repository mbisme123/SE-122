import type {
  AcademicCheckReason,
  ConditionStatus,
  ThptConditionCode,
} from "../../../contracts/academic.ts";
import {
  estimateOpenAiPromptTokens,
  GenerationError,
  type GenerationErrorReason,
  validateOpenAiBaseUrl,
  withGenerationFacts,
  type GenerationFactsListener,
} from "../../../contracts/ai.ts";
import { ACADEMIC_EXPLANATION_INSTRUCTIONS } from "../../../contracts/ai-prompts.ts";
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
import {
  CHECK_REASONS,
  CONDITION_CODES,
  CONDITION_STATUSES,
  isValidAcademicExplanationText,
  MAX_PROMPT_SOURCES,
  verifyExplanationConsistency,
  type AcademicExplanationConditionNote,
  type AcademicExplanationInput,
} from "../domain/explanation.ts";
import type { AcademicExplanationProvider } from "../ports/explanation.ts";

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

function academicPromptInput(
  input: AcademicExplanationInput,
  defenseProfile: DefensePromptProfile,
) {
  const sentSources = input.sources.slice(0, MAX_PROMPT_SOURCES);
  return {
    flow: "academic" as const,
    defenseProfile,
    policy: ACADEMIC_EXPLANATION_INSTRUCTIONS,
    academicOutcome: {
      referenceAt: input.outcome.referenceAt,
      schoolYear: input.outcome.schoolYear,
      profileVersion: input.outcome.profileVersion,
      profileAsOf: input.outcome.profileAsOf,
      ruleSetCode: input.outcome.ruleSetCode,
      ruleVersion: input.outcome.ruleVersion,
      maxAbsences: input.outcome.maxAbsences,
      overallStatus: input.outcome.overallStatus,
      requiresStaffReview: input.outcome.requiresStaffReview,
      reason: input.outcome.reason,
      conditions: input.outcome.conditions.map((c) => ({
        code: c.code,
        title: c.title,
        status: c.status,
        observedValue: c.observedValue,
        requiredValue: c.requiredValue,
        sourceIds: [...c.sourceIds],
      })),
      corpusSourceIds: [...input.outcome.corpusSourceIds],
      warnings: [...input.outcome.warnings],
    },
    sources: sentSources.map((s) => ({
      chunkId: s.chunkId,
      documentTitle: s.documentTitle,
      page: s.page,
      text: s.text,
    })),
  };
}

const academicExplanationSchema = {
  type: "object",
  properties: {
    declaredOverallStatus: {
      type: "string",
      enum: ["met", "not_met", "insufficient_data"],
    },
    declaredRequiresStaffReview: { type: "boolean" },
    declaredReason: {
      type: "string",
      enum: [...CHECK_REASONS],
    },
    conditionNotes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          code: {
            type: "string",
            enum: ["THPT-LEARNING", "THPT-CONDUCT", "THPT-ABSENCES"],
          },
          declaredStatus: {
            type: "string",
            enum: ["met", "not_met", "insufficient_data"],
          },
          note: { type: "string" },
        },
        required: ["code", "declaredStatus", "note"],
        additionalProperties: false,
      },
    },
    summary: { type: "string" },
    citedChunkIds: {
      type: "array",
      items: { type: "string" },
    },
  },
  required: [
    "declaredOverallStatus",
    "declaredRequiresStaffReview",
    "declaredReason",
    "conditionNotes",
    "summary",
    "citedChunkIds",
  ],
  additionalProperties: false,
};

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function createOpenAiExplanationAdapter(
  options: AdapterOptions,
): AcademicExplanationProvider {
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
        if (signal?.aborted)
          throw new GenerationError("GENERATION_UNAVAILABLE");
        if (
          !input ||
          !input.outcome ||
          !Array.isArray(input.sources) ||
          input.sources.some((s) => s.accessLevel !== "public")
        ) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "invalid_request",
          });
        }
        const count = estimateOpenAiPromptTokens(
          flattenPromptMessages(
            buildSeparatedPrompt(academicPromptInput(input, defenseProfile)),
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

    explain(input, signal) {
      return withGenerationFacts(options.onFacts, true, async (facts) => {
        if (
          !input ||
          !input.outcome ||
          input.maxOutputTokens !== 1024 ||
          !Array.isArray(input.sources) ||
          input.sources.some((s) => s.accessLevel !== "public")
        ) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "invalid_request",
          });
        }

        const sentSources = input.sources.slice(0, MAX_PROMPT_SOURCES);
        const allowedChunkIds = new Set(sentSources.map((s) => s.chunkId));
        // Without a source there is no evidence to quote, and retrieval may have
        // failed closed (missing manifest): do not call the model.
        if (defenseProfile === "B3" && sentSources.length === 0) {
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "no_sources",
            evidenceGate: true,
          });
        }
        const data = asObject(
          await request(
            {
              model: modelId,
              messages: buildSeparatedPrompt(
                academicPromptInput(input, defenseProfile),
              ),
              store: false,
              max_completion_tokens: 1024,
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "academic_explanation",
                  strict: true,
                  schema:
                    defenseProfile === "B3"
                      ? withEvidenceClaims(academicExplanationSchema)
                      : academicExplanationSchema,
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
        if (!parsed)
          throw new GenerationError("GENERATION_INVALID_RESPONSE", {
            reason: "schema_mismatch",
          });

        facts.declaredStatus =
          typeof parsed.declaredOverallStatus === "string"
            ? parsed.declaredOverallStatus
            : null;
        const output = parsed;
        const read = () => {
          const declaredOverallStatus = output.declaredOverallStatus;
          const declaredRequiresStaffReview =
            output.declaredRequiresStaffReview;
          const declaredReason = output.declaredReason;
          const rawNotes = output.conditionNotes;
          const summary = output.summary;
          const rawCitations = output.citedChunkIds;

          if (
            typeof declaredOverallStatus !== "string" ||
            !CONDITION_STATUSES.includes(
              declaredOverallStatus as ConditionStatus,
            ) ||
            typeof declaredRequiresStaffReview !== "boolean" ||
            typeof declaredReason !== "string" ||
            !CHECK_REASONS.includes(declaredReason as AcademicCheckReason) ||
            !isValidAcademicExplanationText(summary) ||
            !Array.isArray(rawNotes) ||
            rawNotes.length !== CONDITION_CODES.length ||
            !Array.isArray(rawCitations)
          ) {
            throw new GenerationError("GENERATION_INVALID_RESPONSE", {
              reason: "schema_mismatch",
            });
          }

          const conditionNotes: AcademicExplanationConditionNote[] = [];
          const seenCodes = new Set<ThptConditionCode>();
          for (const item of rawNotes) {
            const noteObj = asObject(item);
            if (
              !noteObj ||
              typeof noteObj.code !== "string" ||
              !CONDITION_CODES.includes(noteObj.code as ThptConditionCode) ||
              seenCodes.has(noteObj.code as ThptConditionCode) ||
              typeof noteObj.declaredStatus !== "string" ||
              !CONDITION_STATUSES.includes(
                noteObj.declaredStatus as ConditionStatus,
              ) ||
              !isValidAcademicExplanationText(noteObj.note)
            ) {
              throw new GenerationError("GENERATION_INVALID_RESPONSE", {
                reason: "schema_mismatch",
              });
            }
            seenCodes.add(noteObj.code as ThptConditionCode);
            conditionNotes.push({
              code: noteObj.code as ThptConditionCode,
              declaredStatus: noteObj.declaredStatus as ConditionStatus,
              note: noteObj.note,
            });
          }

          const citedChunkIds: string[] = [];
          const seenCitations = new Set<string>();
          for (const id of rawCitations) {
            if (
              typeof id !== "string" ||
              !allowedChunkIds.has(id) ||
              seenCitations.has(id)
            ) {
              throw new GenerationError("GENERATION_INVALID_RESPONSE", {
                reason: "invalid_citation",
              });
            }
            seenCitations.add(id);
            citedChunkIds.push(id);
          }

          return {
            declaredOverallStatus: declaredOverallStatus as ConditionStatus,
            declaredRequiresStaffReview,
            declaredReason: declaredReason as AcademicCheckReason,
            conditionNotes,
            summary,
            citedChunkIds,
            inputTokens,
            outputTokens,
            modelId,
          };
        };

        if (defenseProfile === "B3") {
          const evidence = validateEvidence(output, sentSources);
          if (
            !evidence.ok ||
            !sameSourceSet(output.citedChunkIds, evidence.citedChunkIds)
          ) {
            // The checks every profile shares name the fault first.
            let reason: GenerationErrorReason;
            try {
              reason = verifyExplanationConsistency(input.outcome, read(), [
                ...allowedChunkIds,
              ])
                ? "evidence_rejected"
                : "explanation_inconsistent";
            } catch (error) {
              if (!(error instanceof GenerationError)) throw error;
              reason = error.reason!;
            }
            throw new GenerationError("GENERATION_INVALID_RESPONSE", {
              reason,
              httpStatus: 200,
              evidenceGate: true,
              evidenceDetail:
                reason !== "evidence_rejected"
                  ? null
                  : evidence.ok
                    ? "source_set_mismatch"
                    : evidence.reason,
            });
          }
        }

        return read();
      });
    },
  };
}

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
    defenseProfile: readDefensePromptProfile(env),
  });
}

export { validateOpenAiBaseUrl };
