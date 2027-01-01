import {
  GenerationError,
  httpGenerationError,
  validateOpenAiBaseUrl,
  type GenerationErrorReason,
} from "../../../contracts/ai.ts";
import {
  TESTGEN_LIMITS,
  type TestGenProfile,
} from "../../../contracts/test-generation.ts";
import { buildTestGenerationPrompt } from "../../../server/defenses/test-generation.ts";
import type {
  AiResult,
  ExtractPayload,
  GeneratePayload,
  RawCase,
  RawRequirement,
  TestGenerationAi,
} from "../ports/ai.ts";

const DEFAULT_MODEL_ID = "gpt-6-luna";
const MAX_INT4 = 2_147_483_647;

const text = { type: "string" };
const object = (properties: Record<string, unknown>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const list = (name: string, item: Record<string, unknown>) =>
  object({ [name]: { type: "array", items: object(item) } });

const requirementSchema = list("requirements", {
  segmentId: text,
  module: text,
  statement: text,
  quote: text,
  excludedModule: text,
});
const caseSchema = (techniques: readonly string[]) =>
  list("cases", {
    requirementId: text,
    title: text,
    technique: { type: "string", enum: techniques },
    ruleIds: { type: "array", items: text },
    preconditions: text,
    steps: { type: "array", items: text },
    testData: text,
    expected: text,
    calculation: text,
    note: text,
    quote: text,
  });

type Record_ = Record<string, unknown>;
const record = (value: unknown): Record_ | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record_)
    : undefined;
const str = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) =>
  Array.isArray(value) ? value.map(str).filter(Boolean) : [];
const tokens = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= MAX_INT4;

const invalid = (reason: GenerationErrorReason, httpStatus?: number) =>
  new GenerationError("GENERATION_INVALID_RESPONSE", { reason, httpStatus });

/**
 * Counts the whole request, envelope and schema included, at two bytes a
 * token: deliberately high, so that the input limit also bounds the price.
 */
const requestTokens = (body: string) =>
  Math.ceil(new TextEncoder().encode(body).length / 2) + 64;

function requestBody(
  profile: TestGenProfile,
  modelId: string,
  stage: "extract" | "generate",
  payload: ExtractPayload | GeneratePayload,
): string {
  return JSON.stringify({
    model: modelId,
    messages: buildTestGenerationPrompt(profile, stage, payload),
    store: false,
    max_completion_tokens: TESTGEN_LIMITS.outputTokens,
    // Thinking is billed inside that limit and counts against the time limit:
    // even at "low" real calls ran past it or came back with nothing.
    reasoning_effort: "none",
    response_format: {
      type: "json_schema",
      json_schema: {
        name: stage === "extract" ? "testgen_requirements" : "testgen_cases",
        strict: true,
        schema:
          "techniques" in payload
            ? caseSchema(payload.techniques)
            : requirementSchema,
      },
    },
  });
}

/** The same count the adapter checks, for planning batches without a key. */
export const estimateTestGenerationTokens = (
  profile: TestGenProfile,
  stage: "extract" | "generate",
  payload: ExtractPayload | GeneratePayload,
) => requestTokens(requestBody(profile, DEFAULT_MODEL_ID, stage, payload));

export function createOpenAiTestGenerationAdapter(options: {
  endpoint: string;
  apiKey: string;
  profile: TestGenProfile;
  modelId?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}): TestGenerationAi {
  const modelId = options.modelId ?? DEFAULT_MODEL_ID;
  const timeoutMs = options.timeoutMs ?? TESTGEN_LIMITS.timeoutMs;
  const base = options.endpoint.replace(/\/+$/, "");
  const url = base.endsWith("/v1")
    ? `${base}/chat/completions`
    : `${base}/v1/chat/completions`;

  async function call(
    stage: "extract" | "generate",
    payload: ExtractPayload | GeneratePayload,
    key: string,
  ): Promise<AiResult<Record_>> {
    const body = requestBody(options.profile, modelId, stage, payload);
    if (requestTokens(body) > TESTGEN_LIMITS.inputTokens)
      throw invalid("invalid_request");
    const signal = AbortSignal.timeout(timeoutMs);
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${options.apiKey}`,
        },
        body,
        signal,
      });
    } catch {
      throw new GenerationError("GENERATION_UNAVAILABLE", {
        reason: signal.aborted ? "timeout" : "network",
      });
    }
    if (!response.ok) throw await httpGenerationError(response);
    let data: Record_ | undefined;
    try {
      data = record(await response.json());
    } catch {
      throw signal.aborted
        ? new GenerationError("GENERATION_UNAVAILABLE", { reason: "timeout" })
        : invalid("envelope_invalid", response.status);
    }
    const choices = data?.choices;
    const choice = record(Array.isArray(choices) ? choices[0] : undefined);
    const message = record(choice?.message);
    if (!choice) throw invalid("envelope_invalid", 200);
    if (choice.finish_reason === "content_filter" || str(message?.refusal))
      throw new GenerationError("GENERATION_BLOCKED", {
        reason: "content_filter",
        httpStatus: 200,
      });
    // A model out of tokens may return no content at all: length goes first.
    if (choice.finish_reason !== "stop")
      throw invalid(
        choice.finish_reason === "length"
          ? "finish_reason_length"
          : "finish_reason_other",
        200,
      );
    if (typeof message?.content !== "string")
      throw invalid("envelope_invalid", 200);
    const usage = record(data?.usage);
    const inputTokens = usage?.prompt_tokens ?? usage?.total_input_tokens;
    const outputTokens = usage?.completion_tokens ?? usage?.total_output_tokens;
    if (!tokens(inputTokens) || !tokens(outputTokens))
      throw invalid("missing_usage", 200);
    let items: unknown;
    try {
      items = record(JSON.parse(message.content))?.[key];
    } catch {
      throw invalid("invalid_json", 200);
    }
    if (!Array.isArray(items)) throw invalid("schema_mismatch", 200);
    // Seen with a real gateway: the whole budget spent, "stop", and an empty
    // list. Treated as a cut answer, so that the batch is halved and retried.
    if (!items.length && outputTokens >= TESTGEN_LIMITS.outputTokens)
      throw invalid("finish_reason_length", 200);
    return {
      items: items.map((item) => record(item) ?? {}),
      inputTokens,
      outputTokens,
      modelId: str(data?.model).trim().slice(0, 255) || modelId,
    };
  }

  return {
    profile: options.profile,
    modelId,
    async extract(payload) {
      const result = await call("extract", payload, "requirements");
      const items: RawRequirement[] = result.items.map((item) => ({
        segmentId: str(item.segmentId),
        module: str(item.module),
        statement: str(item.statement),
        quote: str(item.quote),
        excludedModule: str(item.excludedModule),
      }));
      return { ...result, items };
    },
    async generate(payload) {
      const result = await call("generate", payload, "cases");
      const items: RawCase[] = result.items.map((item) => ({
        requirementId: str(item.requirementId),
        title: str(item.title),
        technique: str(item.technique),
        ruleIds: strings(item.ruleIds),
        preconditions: str(item.preconditions),
        steps: strings(item.steps),
        testData: str(item.testData),
        expected: str(item.expected),
        calculation: str(item.calculation),
        note: str(item.note),
        quote: str(item.quote),
      }));
      return { ...result, items };
    },
  };
}

export function getTestGenerationAi(
  profile: TestGenProfile,
  env: Record<string, string | undefined> = process.env,
): TestGenerationAi {
  const apiKey = env.OPENAI_API_KEY?.trim();
  const modelId = env.OPENAI_GENERATION_MODEL?.trim() || DEFAULT_MODEL_ID;
  if (!apiKey) throw new Error("OPENAI_API_KEY is required");
  if (modelId !== DEFAULT_MODEL_ID)
    throw new Error("Unsupported generation model");
  return createOpenAiTestGenerationAdapter({
    endpoint: validateOpenAiBaseUrl(env.OPENAI_BASE_URL),
    apiKey,
    modelId,
    profile,
  });
}
