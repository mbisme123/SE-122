export type EvaluationErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "INVALID_INPUT"
  | "UNSUPPORTED_CAPABILITY"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CORPUS_INTEGRITY_FAILED"
  | "TEST_SUITE_INTEGRITY_FAILED"
  | "RUN_INTEGRITY_FAILED"
  | "VECTOR_INDEX_MISMATCH"
  | "VECTOR_INDEX_UNAVAILABLE"
  | "DEPENDENCY_UNAVAILABLE";

export class EvaluationError extends Error {
  readonly code: EvaluationErrorCode;

  constructor(code: EvaluationErrorCode, message?: string) {
    super(message ?? code);
    this.name = "EvaluationError";
    this.code = code;
  }
}
