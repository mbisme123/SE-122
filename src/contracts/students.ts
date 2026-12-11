export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_ZIP_BYTES = 25 * 1024 * 1024;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 250;
export const MAX_ZIP_ROWS = 100;
export const IMPORT_TTL_MS = 30 * 60 * 1000;
export const PROJECT_TIMEZONE = "Asia/Ho_Chi_Minh";

export type StudentGender = "nam" | "nu" | "khac" | "khong_cung_cap";
export type StudentAdmissionSource = "fixture" | "manual" | "zip_import";
export type StudentProvisioningStatus =
  "not_provisioned" | "provisioning" | "provisioned" | "retry_required";

export type StudentAvatarMediaType = "image/jpeg" | "image/png";

export type TeacherDetails = { qualification: string; subject: string };

export function validateTeacherDetails(input: TeacherDetails) {
  const qualification = input.qualification.normalize("NFC").trim();
  const subject = input.subject.normalize("NFC").trim();
  const fieldErrors: Record<string, string> = {};
  if (
    !qualification ||
    qualification.length > 120 ||
    /[\u0000-\u001f\u007f]/.test(qualification)
  )
    fieldErrors.qualification = "Bằng cấp phải có từ 1 đến 120 ký tự hợp lệ.";
  if (!subject || subject.length > 120 || /[\u0000-\u001f\u007f]/.test(subject))
    fieldErrors.subject = "Môn học phải có từ 1 đến 120 ký tự hợp lệ.";
  return { value: { qualification, subject }, fieldErrors };
}

export type KeycloakLockStatus =
  | "not_applicable"
  | "pending"
  | "processing"
  | "locked"
  | "retry_required"
  | "failed";

export type StudentManagementErrorCode =
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_REQUEST"
  | "INVALID_STUDENT"
  | "INVALID_AVATAR"
  | "AVATAR_TOO_LARGE"
  | "AVATAR_LOCKED"
  | "DUPLICATE_STUDENT_CODE"
  | "DUPLICATE_EMAIL"
  | "EMAIL_LOCKED"
  | "PROFILE_ARCHIVED"
  | "TEACHER_HAS_HOMEROOM"
  | "ARCHIVE_BLOCKED_PROVISIONING"
  | "CANNOT_ARCHIVE_PRIVILEGED_ACCOUNT"
  | "STUDENT_NOT_IN_CLASS"
  | "KEYCLOAK_LOCK_INVALID_STATE"
  | "INVALID_CLASS"
  | "INVALID_ZIP"
  | "ZIP_TOO_LARGE"
  | "IMPORT_EXPIRED"
  | "IMPORT_INVALID_STATE"
  | "EMAIL_CONFLICT"
  | "PROVISIONING_IN_PROGRESS"
  | "KEYCLOAK_UNAVAILABLE"
  | "DEPENDENCY_UNAVAILABLE"
  | "HOMEROOM_TEACHER_REQUIRED"
  | "HOMEROOM_TEACHER_CONFLICT"
  | "CLASS_CAPACITY_EXCEEDED"
  | "CLASS_TRANSFER_CONFIRMATION_REQUIRED"
  | "CLASS_GRADE_MISMATCH"
  | "CLASS_YEAR_MISMATCH"
  | "UNASSIGNED_CLASS_POOL_NOT_FOUND"
  | "INVALID_TEACHER"
  | "INVALID_CSV"
  | "CSV_TOO_LARGE"
  | "ROSTER_IMPORT_EXPIRED"
  | "ROSTER_IMPORT_INVALID_STATE"
  | "CONFLICT";

export interface StudentClassOption {
  classCode: string;
  schoolYear: string;
  gradeLevel: 10 | 11 | 12;
  rosterManaged?: boolean;
  isUnassignedPool?: boolean;
  maxCapacity?: number | null;
}

export interface StudentRecordDto {
  teacher?: TeacherDetails;
  id: string;
  studentCode: string;
  email: string | null;
  fullName: string;
  birthYear: number | null;
  gender: StudentGender | null;
  gradeLevel: 10 | 11 | 12;
  className: string;
  schoolYear: string;
  status: "active" | "archived";
  admissionSource: StudentAdmissionSource;
  accountProvisioningStatus: StudentProvisioningStatus;
  userId: string | null;
  hasAvatar: boolean;
  avatarLocked: boolean;
  avatarUrl: string | null;
  revision: number;
  createdAt: string;
  archivedAt?: string | null;
  archiveReason?: string | null;
  keycloakLockStatus?: KeycloakLockStatus;
  keycloakLockJobId?: string | null;
  keycloakLockErrorCode?: string | null;
  emailEditable?: boolean;
  emailLockedReason?: string | null;
}

export interface UpdateStudentProfileInput {
  expectedRevision: number;
  fullName?: string;
  birthYear?: number;
  gender?: StudentGender;
  email?: string;
  qualification?: string;
  subject?: string;
}

export interface ArchiveStudentProfileInput {
  expectedRevision: number;
  reason: string;
}

export interface ArchiveStudentProfileResultDto {
  student: StudentRecordDto;
  keycloakLockStatus: KeycloakLockStatus;
  releasedClassCode: string | null;
}

export interface KeycloakDeactivationRetryResultDto {
  student: StudentRecordDto;
  keycloakLockStatus: KeycloakLockStatus;
}

export interface CreateSingleStudentInput {
  teacher?: TeacherDetails;
  studentCode: string;
  email: string;
  fullName: string;
  birthYear: string | number;
  gender: string;
  classCode: string;
  schoolYear: string;
  avatar: {
    name: string;
    mediaType: string;
    bytes: Uint8Array;
  };
}

export type ImportRowOutcome =
  "pending" | "created" | "already_exists" | "failed" | "skipped_invalid";

export interface StudentImportPreviewRowDto {
  teacher?: TeacherDetails;
  rowNumber: number;
  studentCode: string;
  email: string;
  fullName: string;
  birthYear: number | null;
  gender: StudentGender | null;
  classCode: string;
  schoolYear: string;
  gradeLevel: 10 | 11 | 12 | null;
  avatarFile: string;
  previewValid: boolean;
  fieldErrors: Record<string, string>;
  previewAvatarUrl: string | null;
  outcome: ImportRowOutcome;
  outcomeCode: string | null;
  createdStudentId: string | null;
}

export interface StudentImportBatchDto {
  id: string;
  status: "previewed" | "confirming" | "completed" | "expired";
  sourceFilename: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  createdCount: number;
  alreadyExistsCount: number;
  failedCount: number;
  expiresAt: string;
  confirmedAt: string | null;
  rows: StudentImportPreviewRowDto[];
}

export interface ProvisionAccountResultDto {
  studentId: string;
  status: "provisioned";
  alreadyProvisioned: boolean;
  userId: string;
}

export interface BatchProvisionAccountItemDto {
  studentId: string;
  outcome:
    | "provisioned"
    | "already_provisioned"
    | "conflict"
    | "retry_required"
    | "not_found";
  code: string | null;
  userId: string | null;
}

export interface BatchProvisionAccountsResultDto {
  total: number;
  provisionedCount: number;
  alreadyProvisionedCount: number;
  conflictCount: number;
  retryRequiredCount: number;
  failedCount: number;
  results: BatchProvisionAccountItemDto[];
}

const VALID_GENDERS: readonly StudentGender[] = [
  "nam",
  "nu",
  "khac",
  "khong_cung_cap",
];

const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function currentYearInProjectTimezone(now: Date = new Date()): number {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: PROJECT_TIMEZONE,
    year: "numeric",
  }).format(now);
  return Number(formatted);
}

export function normalizeStudentCode(
  value: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string" || value.includes("\0")) {
    return { ok: false, error: "Mã học sinh không hợp lệ." };
  }
  const trimmed = value.normalize("NFC").trim();
  if (trimmed.length < 1 || trimmed.length > 32) {
    return { ok: false, error: "Mã học sinh phải có từ 1 đến 32 ký tự." };
  }
  if (/[\r\n\t]/.test(trimmed)) {
    return {
      ok: false,
      error: "Mã học sinh không được chứa ký tự điều khiển.",
    };
  }
  return { ok: true, value: trimmed };
}

export function normalizeStudentEmail(
  value: unknown,
):
  | { ok: true; email: string; normalized: string }
  | { ok: false; error: string } {
  if (typeof value !== "string" || value.includes("\0")) {
    return { ok: false, error: "Email không hợp lệ." };
  }
  const trimmed = value.normalize("NFC").trim();
  const normalized = trimmed.toLowerCase();
  if (
    normalized.length < 3 ||
    normalized.length > 254 ||
    /\s/.test(normalized) ||
    !EMAIL_PATTERN.test(normalized)
  ) {
    return { ok: false, error: "Email phải đúng định dạng hợp lệ." };
  }
  return { ok: true, email: trimmed, normalized };
}

export function normalizeFullName(
  value: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string" || value.includes("\0")) {
    return { ok: false, error: "Họ và tên không hợp lệ." };
  }
  const normalized = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  const length = Array.from(normalized).length;
  if (length < 1 || length > 200) {
    return { ok: false, error: "Họ và tên phải có từ 1 đến 200 ký tự." };
  }
  return { ok: true, value: normalized };
}

export function parseBirthYear(
  value: unknown,
  now: Date = new Date(),
): { ok: true; value: number } | { ok: false; error: string } {
  const maxYear = currentYearInProjectTimezone(now);
  let year: number;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      return { ok: false, error: "Năm sinh phải là số nguyên 4 chữ số." };
    }
    year = value;
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d{4}$/.test(trimmed)) {
      return { ok: false, error: "Năm sinh phải là số nguyên 4 chữ số." };
    }
    year = Number(trimmed);
  } else {
    return { ok: false, error: "Năm sinh không hợp lệ." };
  }
  if (year < 1900 || year > maxYear) {
    return {
      ok: false,
      error: `Năm sinh phải nằm trong khoảng 1900 đến ${maxYear}.`,
    };
  }
  return { ok: true, value: year };
}

export function normalizeGender(
  value: unknown,
  options?: { allowEmptyAsUnspecified?: boolean },
): { ok: true; value: StudentGender } | { ok: false; error: string } {
  if (typeof value !== "string" || value.includes("\0")) {
    return { ok: false, error: "Giới tính không hợp lệ." };
  }
  const normalized = value.normalize("NFC").trim().toLowerCase();
  if (!normalized && options?.allowEmptyAsUnspecified) {
    return { ok: true, value: "khong_cung_cap" };
  }
  if (VALID_GENDERS.includes(normalized as StudentGender)) {
    return { ok: true, value: normalized as StudentGender };
  }
  return {
    ok: false,
    error: "Giới tính phải là nam, nu, khac hoặc khong_cung_cap.",
  };
}

export function normalizeClassAndSchoolYear(
  classCode: unknown,
  schoolYear: unknown,
):
  | { ok: true; classCode: string; schoolYear: string }
  | { ok: false; field: "class_code" | "school_year"; error: string } {
  if (typeof classCode !== "string" || classCode.includes("\0")) {
    return { ok: false, field: "class_code", error: "Mã lớp không hợp lệ." };
  }
  const trimmedClass = classCode.normalize("NFC").trim();
  if (trimmedClass.length < 1 || trimmedClass.length > 32) {
    return {
      ok: false,
      field: "class_code",
      error: "Mã lớp phải có từ 1 đến 32 ký tự.",
    };
  }
  if (typeof schoolYear !== "string" || schoolYear.includes("\0")) {
    return {
      ok: false,
      field: "school_year",
      error: "Năm học phải đúng định dạng YYYY-YYYY.",
    };
  }
  const trimmedYear = schoolYear.trim();
  if (!/^\d{4}-\d{4}$/.test(trimmedYear)) {
    return {
      ok: false,
      field: "school_year",
      error: "Năm học phải đúng định dạng YYYY-YYYY.",
    };
  }
  const start = Number(trimmedYear.slice(0, 4));
  const end = Number(trimmedYear.slice(5, 9));
  if (end !== start + 1) {
    return {
      ok: false,
      field: "school_year",
      error: "Năm học phải gồm hai năm liên tiếp.",
    };
  }
  return { ok: true, classCode: trimmedClass, schoolYear: trimmedYear };
}

export interface ValidatedStudentFields {
  studentCode: string;
  email: string;
  emailNormalized: string;
  fullName: string;
  birthYear: number;
  gender: StudentGender;
  classCode: string;
  schoolYear: string;
}

export function validateStudentFields(
  input: {
    studentCode: unknown;
    email: unknown;
    fullName: unknown;
    birthYear: unknown;
    gender: unknown;
    classCode: unknown;
    schoolYear: unknown;
  },
  options?: { allowEmptyGender?: boolean; now?: Date },
):
  | { ok: true; value: ValidatedStudentFields }
  | { ok: false; fieldErrors: Record<string, string> } {
  const fieldErrors: Record<string, string> = {};
  const codeRes = normalizeStudentCode(input.studentCode);
  if (!codeRes.ok) fieldErrors.student_code = codeRes.error;

  const emailRes = normalizeStudentEmail(input.email);
  if (!emailRes.ok) fieldErrors.email = emailRes.error;

  const nameRes = normalizeFullName(input.fullName);
  if (!nameRes.ok) fieldErrors.full_name = nameRes.error;

  const yearRes = parseBirthYear(input.birthYear, options?.now);
  if (!yearRes.ok) fieldErrors.birth_year = yearRes.error;

  const genderRes = normalizeGender(input.gender, {
    allowEmptyAsUnspecified: options?.allowEmptyGender,
  });
  if (!genderRes.ok) fieldErrors.gender = genderRes.error;

  const classRes = normalizeClassAndSchoolYear(
    input.classCode,
    input.schoolYear,
  );
  if (!classRes.ok) fieldErrors[classRes.field] = classRes.error;

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, fieldErrors };
  }

  return {
    ok: true,
    value: {
      studentCode: (codeRes as { ok: true; value: string }).value,
      email: (emailRes as { ok: true; email: string; normalized: string })
        .email,
      emailNormalized: (
        emailRes as { ok: true; email: string; normalized: string }
      ).normalized,
      fullName: (nameRes as { ok: true; value: string }).value,
      birthYear: (yearRes as { ok: true; value: number }).value,
      gender: (genderRes as { ok: true; value: StudentGender }).value,
      classCode: (
        classRes as { ok: true; classCode: string; schoolYear: string }
      ).classCode,
      schoolYear: (
        classRes as { ok: true; classCode: string; schoolYear: string }
      ).schoolYear,
    },
  };
}

const PATCH_AVATAR_LOCKED_KEYS = new Set([
  "avatar",
  "avatarStorageKey",
  "avatar_storage_key",
  "avatarMediaType",
  "avatar_media_type",
  "avatarByteSize",
  "avatar_byte_size",
  "avatarSha256",
  "avatar_sha256",
  "avatarLockedAt",
  "avatar_locked_at",
]);

const PATCH_LOCKED_PROFILE_KEYS = new Set([
  "studentCode",
  "student_code",
  "classCode",
  "class_code",
  "className",
  "class_name",
  "schoolYear",
  "school_year",
  "gradeLevel",
  "grade_level",
  "status",
  "role",
  "teacher",
  "admissionSource",
  "admission_source",
  "userId",
  "user_id",
  "accountProvisioningStatus",
  "account_provisioning_status",
]);

const PATCH_ALLOWED_KEYS = new Set([
  "expectedRevision",
  "fullName",
  "birthYear",
  "gender",
  "email",
  "qualification",
  "subject",
]);

export interface ValidatedProfilePatchFields {
  expectedRevision: number;
  fullName?: string;
  birthYear?: number;
  gender?: StudentGender;
  email?: string;
  emailNormalized?: string;
  qualification?: string;
  subject?: string;
}

export function validateProfilePatchInput(
  body: Record<string, unknown>,
  options: { isTeacher: boolean; now?: Date },
):
  | { ok: true; value: ValidatedProfilePatchFields }
  | {
      ok: false;
      code: "AVATAR_LOCKED" | "INVALID_STUDENT" | "INVALID_REQUEST";
      message: string;
      fieldErrors?: Record<string, string>;
    } {
  const keys = Object.keys(body);
  if (keys.some((key) => PATCH_AVATAR_LOCKED_KEYS.has(key))) {
    return {
      ok: false,
      code: "AVATAR_LOCKED",
      message:
        "Ảnh đại diện đã bị khóa sau khi tạo hồ sơ và không thể thay đổi.",
    };
  }

  const lockedFieldErrors: Record<string, string> = {};
  for (const key of keys) {
    if (PATCH_LOCKED_PROFILE_KEYS.has(key)) {
      lockedFieldErrors[key] = "Trường này bị khóa và không thể sửa trực tiếp.";
    } else if (!PATCH_ALLOWED_KEYS.has(key)) {
      return {
        ok: false,
        code: "INVALID_REQUEST",
        message: `Trường "${key}" không được phép gửi trong yêu cầu cập nhật.`,
      };
    }
  }
  if (Object.keys(lockedFieldErrors).length > 0) {
    return {
      ok: false,
      code: "INVALID_STUDENT",
      message: "Có trường khóa không thể chỉnh sửa.",
      fieldErrors: lockedFieldErrors,
    };
  }

  if (
    typeof body.expectedRevision !== "number" ||
    !Number.isInteger(body.expectedRevision) ||
    body.expectedRevision < 0
  ) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "expectedRevision phải là số nguyên không âm.",
    };
  }

  const fieldErrors: Record<string, string> = {};
  const result: ValidatedProfilePatchFields = {
    expectedRevision: body.expectedRevision,
  };
  let hasUpdate = false;

  if (Object.hasOwn(body, "fullName")) {
    hasUpdate = true;
    const nameRes = normalizeFullName(body.fullName);
    if (!nameRes.ok) fieldErrors.full_name = nameRes.error;
    else result.fullName = nameRes.value;
  }

  if (Object.hasOwn(body, "birthYear")) {
    hasUpdate = true;
    const yearRes = parseBirthYear(body.birthYear, options.now);
    if (!yearRes.ok) fieldErrors.birth_year = yearRes.error;
    else result.birthYear = yearRes.value;
  }

  if (Object.hasOwn(body, "gender")) {
    hasUpdate = true;
    const genderRes = normalizeGender(body.gender, {
      allowEmptyAsUnspecified: false,
    });
    if (!genderRes.ok) fieldErrors.gender = genderRes.error;
    else result.gender = genderRes.value;
  }

  if (Object.hasOwn(body, "email")) {
    hasUpdate = true;
    const emailRes = normalizeStudentEmail(body.email);
    if (!emailRes.ok) fieldErrors.email = emailRes.error;
    else {
      result.email = emailRes.email;
      result.emailNormalized = emailRes.normalized;
    }
  }

  if (Object.hasOwn(body, "qualification") || Object.hasOwn(body, "subject")) {
    if (!options.isTeacher) {
      if (Object.hasOwn(body, "qualification")) {
        fieldErrors.qualification = "Hồ sơ học sinh không có trường bằng cấp.";
      }
      if (Object.hasOwn(body, "subject")) {
        fieldErrors.subject = "Hồ sơ học sinh không có trường môn học.";
      }
    } else {
      hasUpdate = true;
      if (Object.hasOwn(body, "qualification")) {
        if (typeof body.qualification !== "string") {
          fieldErrors.qualification = "Bằng cấp phải là chuỗi ký tự.";
        } else {
          const check = validateTeacherDetails({
            qualification: body.qualification,
            subject: "Hợp lệ",
          });
          if (check.fieldErrors.qualification) {
            fieldErrors.qualification = check.fieldErrors.qualification;
          } else {
            result.qualification = check.value.qualification;
          }
        }
      }
      if (Object.hasOwn(body, "subject")) {
        if (typeof body.subject !== "string") {
          fieldErrors.subject = "Môn học phải là chuỗi ký tự.";
        } else {
          const check = validateTeacherDetails({
            qualification: "Hợp lệ",
            subject: body.subject,
          });
          if (check.fieldErrors.subject) {
            fieldErrors.subject = check.fieldErrors.subject;
          } else {
            result.subject = check.value.subject;
          }
        }
      }
    }
  }

  if (Object.keys(fieldErrors).length > 0) {
    return {
      ok: false,
      code: "INVALID_STUDENT",
      message: "Thông tin cập nhật hồ sơ không hợp lệ.",
      fieldErrors,
    };
  }

  if (!hasUpdate) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "Cần cung cấp ít nhất một trường hợp lệ để cập nhật.",
    };
  }

  return { ok: true, value: result };
}

export function normalizeArchiveOrRemovalReason(
  value: unknown,
  label = "Lý do",
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string" || value.includes("\0")) {
    return { ok: false, error: `${label} không hợp lệ.` };
  }
  const normalized = value.normalize("NFC").replace(/\s+/gu, " ").trim();
  const len = Array.from(normalized).length;
  if (len < 1 || len > 500 || /[\u0000-\u001f\u007f]/.test(normalized)) {
    return {
      ok: false,
      error: `${label} phải có từ 1 đến 500 ký tự hợp lệ.`,
    };
  }
  return { ok: true, value: normalized };
}
