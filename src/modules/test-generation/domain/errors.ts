export type TestGenerationErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_RULES"
  | "UNSUPPORTED_FILE"
  | "FILE_TOO_LARGE"
  | "SOURCE_TOO_LONG"
  | "REVISION_CONFLICT"
  | "INVALID_STATE"
  | "CALL_LIMIT"
  | "DAILY_LIMIT"
  | "CAPACITY"
  | "DEPENDENCY_UNAVAILABLE";

/** message is shown to the user, so it never carries uploaded content. */
export class TestGenerationError extends Error {
  readonly code: TestGenerationErrorCode;

  constructor(code: TestGenerationErrorCode, message?: string) {
    super(message ?? code);
    this.name = "TestGenerationError";
    this.code = code;
  }
}
