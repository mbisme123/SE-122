export type GenerationErrorCode =
  | "GENERATION_BLOCKED"
  | "GENERATION_RATE_LIMITED"
  | "GENERATION_UNAVAILABLE"
  | "GENERATION_INVALID_RESPONSE";

export class GenerationError extends Error {
  readonly code: GenerationErrorCode;

  constructor(code: GenerationErrorCode) {
    super(code);
    this.name = "GenerationError";
    this.code = code;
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
