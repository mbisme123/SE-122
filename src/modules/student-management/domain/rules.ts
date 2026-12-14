import {
  normalizeFullName,
  type StudentRecordDto,
} from "../../../contracts/students.ts";
import { StudentManagementError } from "./errors.ts";

export function normalizeAvatarArchivePath(
  value: unknown,
): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string" || value.includes("\0")) {
    return { ok: false, error: "Đường dẫn ảnh đại diện không hợp lệ." };
  }
  const normalized = value.trim().replaceAll("\\", "/");
  if (!normalized) {
    return { ok: false, error: "Thiếu đường dẫn ảnh đại diện." };
  }
  if (
    !normalized.startsWith("avatars/") ||
    normalized.includes("..") ||
    normalized.slice("avatars/".length).includes("/") ||
    normalized === "avatars/"
  ) {
    return {
      ok: false,
      error: "Đường dẫn ảnh phải nằm trực tiếp trong thư mục avatars/.",
    };
  }
  return { ok: true, value: normalized };
}

export function splitVietnameseName(fullName: string): {
  firstName: string;
  lastName: string;
} {
  const checked = normalizeFullName(fullName);
  const clean = checked.ok ? checked.value : fullName.trim();
  const parts = clean.split(" ").filter(Boolean);
  if (parts.length <= 1) {
    return { firstName: clean || "Học sinh", lastName: "" };
  }
  return {
    firstName: parts.slice(0, -1).join(" "),
    lastName: parts[parts.length - 1]!,
  };
}

export function sanitizeAuditErrorCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  const cleaned = code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .slice(0, 64);
  return cleaned || null;
}

export function assertStudentAvatarReadable(
  actor: { id: string; canManage: boolean },
  student: { userId: string | null },
): void {
  if (actor.canManage) return;
  if (student.userId && student.userId === actor.id) return;
  throw new StudentManagementError(
    "FORBIDDEN",
    "Bạn không có quyền xem ảnh đại diện này.",
  );
}

export function buildStudentAvatarUrl(studentId: string): string {
  return `/api/students/${studentId}/avatar`;
}

export function buildImportPreviewAvatarUrl(
  batchId: string,
  rowNumber: number,
): string {
  return `/api/student-imports/${batchId}/rows/${rowNumber}/avatar`;
}

export function toStudentRecordDto(
  row: Omit<StudentRecordDto, "avatarUrl" | "hasAvatar" | "avatarLocked"> & {
    avatarStorageKey: string | null;
    avatarLockedAt: string | null;
  },
): StudentRecordDto {
  const hasAvatar = Boolean(row.avatarStorageKey);
  return {
    ...(row.teacher ? { teacher: row.teacher } : {}),
    id: row.id,
    studentCode: row.studentCode,
    email: row.email,
    fullName: row.fullName,
    birthYear: row.birthYear,
    gender: row.gender,
    gradeLevel: row.gradeLevel,
    className: row.className,
    schoolYear: row.schoolYear,
    status: row.status,
    admissionSource: row.admissionSource,
    accountProvisioningStatus: row.accountProvisioningStatus,
    userId: row.userId,
    hasAvatar,
    avatarLocked: Boolean(row.avatarLockedAt),
    avatarUrl: hasAvatar ? buildStudentAvatarUrl(row.id) : null,
    revision: row.revision,
    createdAt: row.createdAt,
    archivedAt: row.archivedAt ?? null,
    archiveReason: row.archiveReason ?? null,
    keycloakLockStatus: row.keycloakLockStatus ?? "not_applicable",
    keycloakLockJobId: row.keycloakLockJobId ?? null,
    keycloakLockErrorCode: row.keycloakLockErrorCode ?? null,
    emailEditable: row.emailEditable ?? !row.userId,
    emailLockedReason: row.emailLockedReason ?? null,
  };
}
