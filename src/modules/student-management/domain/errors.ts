import type { StudentManagementErrorCode } from "../../../contracts/students.ts";

export class StudentManagementError extends Error {
  readonly code: StudentManagementErrorCode;
  readonly fieldErrors?: Readonly<Record<string, string>>;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    code: StudentManagementErrorCode,
    message?: string,
    fieldErrors?: Readonly<Record<string, string>>,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message ?? code);
    this.name = "StudentManagementError";
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.details = details;
  }
}

export class StudentAvatarCommitUnknownError extends StudentManagementError {
  constructor() {
    super(
      "DEPENDENCY_UNAVAILABLE",
      "Chưa xác định được kết quả lưu hồ sơ. Kiểm tra danh sách hoặc thử lại phiên nhập.",
    );
  }
}
