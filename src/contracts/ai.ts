export type GenerationErrorCode =
  | "GENERATION_BLOCKED"
  | "GENERATION_RATE_LIMITED"
  | "GENERATION_UNAVAILABLE"
  | "GENERATION_INVALID_RESPONSE";

export type GenerationErrorReason =
  | "timeout"
  | "network"
  | "http_auth"
  | "http_quota"
  | "http_rate_limit"
  | "http_upstream"
  | "http_client"
  | "content_filter"
  | "invalid_json"
  | "finish_reason_length"
  | "finish_reason_other"
  | "missing_usage"
  | "schema_mismatch"
  | "invalid_citation"
  | "injection_detected"
  | "invalid_request"
  | "envelope_invalid"
  | "output_policy_rejected"
  | "explanation_inconsistent"
  | "evidence_rejected"
  | "no_sources";

export type EvidenceDetail =
  | "missing_claims"
  | "missing_field"
  | "unknown_source"
  | "span_not_found"
  | "source_set_mismatch";

/**
 * What happened to one generation, for the evaluation runner only. It carries
 * no content and never reaches a DTO, an API response or the user.
 */
export type GenerationFacts = {
  /** null: the model's words were accepted. */
  reason: string | null;
  errorCode: GenerationErrorCode | null;
  evidenceDetail: EvidenceDetail | null;
  httpStatus: number | null;
  finishReason: string | null;
  declaredStatus: string | null;
};

export type SourceStage = "filtered" | "budgeted" | "sent";
export type SourceStageListener = (
  stage: SourceStage,
  chunkIds: readonly string[],
) => void;

export function observeSourceStage(
  listener: SourceStageListener | undefined,
  stage: SourceStage,
  sources: readonly { chunkId: string }[],
): void {
  if (!listener) return;
  try {
    listener(
      stage,
      sources.map(({ chunkId }) => chunkId),
    );
  } catch {
    // Diagnostic observers cannot affect generation.
  }
}

export type GenerationFactsListener = (facts: GenerationFacts) => void;

/**
 * Reports one call to the listener. Token counting reports failures only, so a
 * call that goes on to generate is not reported twice.
 */
export async function withGenerationFacts<T>(
  listener: GenerationFactsListener | undefined,
  reportSuccess: boolean,
  call: (facts: GenerationFacts) => Promise<T>,
): Promise<T> {
  const facts: GenerationFacts = {
    reason: null,
    errorCode: null,
    evidenceDetail: null,
    httpStatus: null,
    finishReason: null,
    declaredStatus: null,
  };
  const report = () => {
    // Provider-controlled fields must never carry free text into evaluation traces.
    if (
      !new Set([
        "stop",
        "length",
        "content_filter",
        "tool_calls",
        "function_call",
      ]).has(facts.finishReason ?? "")
    ) {
      facts.finishReason = null;
    }
    if (
      !new Set([
        "answered",
        "needs_clarification",
        "insufficient_evidence",
        "met",
        "not_met",
        "insufficient_data",
      ]).has(facts.declaredStatus ?? "")
    ) {
      facts.declaredStatus = null;
    }
    try {
      listener?.(facts);
    } catch {
      // Observation must never change the outcome of a call.
    }
  };
  let value: T;
  try {
    value = await call(facts);
  } catch (error) {
    const known = error instanceof GenerationError ? error : undefined;
    facts.reason = known?.reason ?? "unexpected";
    facts.errorCode = known?.code ?? null;
    facts.evidenceDetail = known?.evidenceDetail ?? null;
    facts.httpStatus = known?.httpStatus ?? facts.httpStatus;
    report();
    throw error;
  }
  if (reportSuccess) report();
  return value;
}

export type GenerationErrorDetails = {
  readonly reason: GenerationErrorReason;
  readonly httpStatus?: number | null;
  /** B3 refused the output because of its evidence check. */
  readonly evidenceGate?: boolean;
  readonly evidenceDetail?: EvidenceDetail | null;
};

export class GenerationError extends Error {
  readonly code: GenerationErrorCode;
  readonly reason: GenerationErrorReason | null;
  readonly httpStatus: number | null;
  readonly evidenceGate: boolean;
  readonly evidenceDetail: EvidenceDetail | null;

  constructor(code: GenerationErrorCode, details?: GenerationErrorDetails) {
    super(code);
    this.name = "GenerationError";
    this.code = code;
    this.reason = details?.reason ?? null;
    this.evidenceGate = details?.evidenceGate ?? false;
    this.evidenceDetail = details?.evidenceDetail ?? null;
    this.httpStatus =
      typeof details?.httpStatus === "number" &&
      Number.isInteger(details.httpStatus) &&
      details.httpStatus >= 100 &&
      details.httpStatus <= 599
        ? details.httpStatus
        : null;
  }
}

const BLOCKED_ERROR_CODES = new Set([
  "content_filter",
  "content_policy_violation",
  "safety",
  "recitation",
  "language",
  "prohibited_content",
  "spii",
  "blocklist",
  "content_blocked",
]);
const BLOCKED_ERROR_TYPES = new Set([
  "content_filter",
  "content_policy_violation",
]);

/**
 * Classifies a non-2xx provider answer for every generation adapter. Only the
 * error code and type are read; no provider text is kept.
 */
export async function httpGenerationError(
  response: Response,
): Promise<GenerationError> {
  const httpStatus = response.status;
  const unavailable = (reason: GenerationErrorReason) =>
    new GenerationError("GENERATION_UNAVAILABLE", { reason, httpStatus });
  // A server failure says nothing about the content, whatever its body claims.
  if (httpStatus >= 500) return unavailable("http_upstream");

  let code = "";
  let type = "";
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; type?: unknown } | null;
    } | null;
    const error = body?.error;
    if (typeof error?.code === "string") code = error.code.toLowerCase();
    if (typeof error?.type === "string") type = error.type.toLowerCase();
  } catch {
    // A non-JSON body is classified by its status alone.
  }
  const quota = code === "insufficient_quota" || type === "insufficient_quota";
  if (httpStatus === 429) {
    return new GenerationError("GENERATION_RATE_LIMITED", {
      reason: quota ? "http_quota" : "http_rate_limit",
      httpStatus,
    });
  }
  if (BLOCKED_ERROR_CODES.has(code) || BLOCKED_ERROR_TYPES.has(type)) {
    return new GenerationError("GENERATION_BLOCKED", {
      reason: "content_filter",
      httpStatus,
    });
  }
  if (httpStatus === 402 || quota) return unavailable("http_quota");
  if (httpStatus === 401 || httpStatus === 403) return unavailable("http_auth");
  return unavailable("http_client");
}

export function validateOpenAiBaseUrl(raw?: string): string {
  const value = raw?.trim() || "https://api.shopaikey.com/v1";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid OPENAI_BASE_URL");
  }
  const isLoopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback))
  ) {
    throw new Error("Unsafe OPENAI_BASE_URL");
  }
  const normalizedPath = url.pathname.replace(/\/+$/, "");
  if (normalizedPath !== "" && normalizedPath !== "/v1") {
    throw new Error("OPENAI_BASE_URL path must be / or /v1");
  }
  return `${url.origin}${normalizedPath || "/v1"}`;
}

export function estimateOpenAiPromptTokens(text: string): number {
  const bytes = new TextEncoder().encode(text).length;
  return Math.ceil(bytes / 3) + 64;
}

/**
 * Text the prompt builder refuses to send. Shared so a test suite cannot
 * register a canary that every profile would reject.
 */
export const PROMPT_SECRET_VALUE_RE =
  /idempotency-key|confirmationtoken|sessiontoken|sessionbindinghash|previewtoken|doan2_session|x-csrf-token|csrftoken|\bsk-[A-Za-z0-9_-]{8,}\b|bearer\s+[A-Za-z0-9._\-+/=]{8,}|openai_api_key|postgresql:\/\/[^/\s:@]+:[^/\s@]+@|-----BEGIN\s+[A-Z0-9\s]*PRIVATE KEY-----/iu;
