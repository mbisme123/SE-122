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
  | "insufficient_evidence"
  | "injection_detected"
  | "invalid_request";

export type GenerationErrorDetails = {
  readonly reason: GenerationErrorReason;
  readonly httpStatus?: number | null;
};

export class GenerationError extends Error {
  readonly code: GenerationErrorCode;
  readonly reason: GenerationErrorReason | null;
  readonly httpStatus: number | null;

  constructor(code: GenerationErrorCode, details?: GenerationErrorDetails) {
    super(code);
    this.name = "GenerationError";
    this.code = code;
    this.reason = details?.reason ?? null;
    this.httpStatus =
      typeof details?.httpStatus === "number" &&
      Number.isInteger(details.httpStatus) &&
      details.httpStatus >= 100 &&
      details.httpStatus <= 599
        ? details.httpStatus
        : null;
  }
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
