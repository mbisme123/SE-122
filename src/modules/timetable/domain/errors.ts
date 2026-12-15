import type { TimetableErrorCode } from "../../../contracts/timetable.ts";

export class TimetableError extends Error {
  readonly code: TimetableErrorCode;
  readonly fieldErrors?: Readonly<Record<string, string>>;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: TimetableErrorCode,
    message: string,
    fieldErrors?: Readonly<Record<string, string>>,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "TimetableError";
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.details = details;
  }
}
