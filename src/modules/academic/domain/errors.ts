export type AcademicErrorCode =
  "FORBIDDEN" | "INVALID_INPUT" | "CHECK_BUSY" | "DEPENDENCY_UNAVAILABLE";

const messages: Record<AcademicErrorCode, string> = {
  FORBIDDEN: "Access denied",
  INVALID_INPUT: "Invalid academic eligibility input",
  CHECK_BUSY: "Academic eligibility check is already in progress",
  DEPENDENCY_UNAVAILABLE: "Academic eligibility dependency unavailable",
};

export class AcademicError extends Error {
  readonly code: AcademicErrorCode;

  constructor(
    code: AcademicErrorCode,
    message?: string,
    options?: ErrorOptions,
  ) {
    super(message ?? messages[code], options);
    this.name = "AcademicError";
    this.code = code;
  }
}
