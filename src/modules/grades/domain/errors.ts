import type { GradesErrorCode } from "../../../contracts/grades.ts";

export class GradesError extends Error {
  readonly code: GradesErrorCode;
  readonly fieldErrors?: Readonly<Record<string, string>>;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: GradesErrorCode,
    message: string,
    fieldErrors?: Readonly<Record<string, string>>,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "GradesError";
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.details = details;
  }
}
