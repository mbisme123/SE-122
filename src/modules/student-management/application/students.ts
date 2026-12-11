import type { RequestContext } from "../../../contracts/identity.ts";
import {
  MAX_AVATAR_BYTES,
  validateProfilePatchInput,
  validateStudentFields,
  validateTeacherDetails,
  type CreateSingleStudentInput,
  type StudentAvatarMediaType,
  type StudentClassOption,
  type StudentRecordDto,
} from "../../../contracts/students.ts";
import { hasPermission } from "../../identity/public.ts";
import {
  StudentAvatarCommitUnknownError,
  StudentManagementError,
} from "../domain/errors.ts";
import {
  assertStudentAvatarReadable,
  toStudentRecordDto,
} from "../domain/rules.ts";
import type { ImageProcessor } from "../ports/image.ts";
import type { AvatarStorage } from "../ports/storage.ts";
import type {
  StudentListFilter,
  StudentManagementStore,
} from "../ports/store.ts";
import { assertManageStudentsPermission } from "./shared.ts";

export interface StudentServiceDeps {
  store: StudentManagementStore;
  avatarStorage: AvatarStorage;
  imageProcessor: ImageProcessor;
}

export async function listStudentsAndCatalog(
  ctx: RequestContext,
  deps: Pick<StudentServiceDeps, "store">,
  filter?: StudentListFilter,
): Promise<{
  students: StudentRecordDto[];
  teachers: StudentRecordDto[];
  classes: StudentClassOption[];
}> {
  assertManageStudentsPermission(ctx);
  const [rows, classes] = await Promise.all([
    deps.store.listStudents(filter),
    deps.store.listActiveClasses(),
  ]);
  const records = rows.map((row) =>
    toStudentRecordDto({
      ...row,
      createdAt: row.createdAt.toISOString(),
      avatarLockedAt: row.avatarLockedAt
        ? row.avatarLockedAt.toISOString()
        : null,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    }),
  );
  return {
    students: records.filter((row) => !row.teacher),
    teachers: records.filter((row) => row.teacher),
    classes,
  };
}

export async function createSingleStudent(
  ctx: RequestContext,
  input: CreateSingleStudentInput,
  deps: StudentServiceDeps,
): Promise<StudentRecordDto> {
  assertManageStudentsPermission(ctx);

  const fieldsResult = validateStudentFields(
    {
      studentCode: input.studentCode,
      email: input.email,
      fullName: input.fullName,
      birthYear: input.birthYear,
      gender: input.gender,
      classCode: input.classCode,
      schoolYear: input.schoolYear,
    },
    { allowEmptyGender: false, now: ctx.now },
  );
  if (!fieldsResult.ok) {
    throw new StudentManagementError(
      "INVALID_STUDENT",
      "Thông tin hồ sơ học sinh không hợp lệ.",
      fieldsResult.fieldErrors,
    );
  }
  const fields = fieldsResult.value;
  const teacher = input.teacher && validateTeacherDetails(input.teacher);
  if (teacher && Object.keys(teacher.fieldErrors).length) {
    throw new StudentManagementError(
      "INVALID_STUDENT",
      "Thông tin giáo viên không hợp lệ.",
      teacher.fieldErrors,
    );
  }

  if (!input.avatar || input.avatar.bytes.byteLength === 0) {
    throw new StudentManagementError(
      "INVALID_AVATAR",
      "Ảnh đại diện là bắt buộc.",
      { avatar: "Ảnh đại diện là bắt buộc." },
    );
  }
  if (input.avatar.bytes.byteLength > MAX_AVATAR_BYTES) {
    throw new StudentManagementError(
      "AVATAR_TOO_LARGE",
      "Ảnh đại diện vượt quá giới hạn 2 MiB.",
      { avatar: "Ảnh đại diện vượt quá giới hạn 2 MiB." },
    );
  }

  const classOption = await deps.store.findActiveClass(
    fields.classCode,
    fields.schoolYear,
  );
  if (!classOption) {
    throw new StudentManagementError(
      "INVALID_CLASS",
      "Lớp và năm học không nằm trong danh mục đang sử dụng.",
      { class_code: "Lớp và năm học không hợp lệ." },
    );
  }

  const processed = await deps.imageProcessor.processAvatar({
    bytes: input.avatar.bytes,
    declaredMediaType: input.avatar.mediaType,
  });

  const avatarStorageKey = await deps.avatarStorage.write(processed.bytes);
  try {
    const saved = await deps.store.createSingleStudentTx(ctx, {
      teacher: teacher?.value,
      studentCode: fields.studentCode,
      email: fields.email,
      emailNormalized: fields.emailNormalized,
      fullName: fields.fullName,
      birthYear: fields.birthYear,
      gender: fields.gender,
      gradeLevel: classOption.gradeLevel,
      className: classOption.classCode,
      schoolYear: classOption.schoolYear,
      avatarStorageKey,
      avatarMediaType: processed.mediaType,
      avatarByteSize: processed.byteSize,
      avatarSha256: processed.sha256,
      admissionSource: "manual",
      createdBy: ctx.actor.id,
      now: ctx.now,
    });
    return toStudentRecordDto({
      ...saved,
      createdAt: saved.createdAt.toISOString(),
      avatarLockedAt: saved.avatarLockedAt
        ? saved.avatarLockedAt.toISOString()
        : null,
      archivedAt: saved.archivedAt ? saved.archivedAt.toISOString() : null,
    });
  } catch (error) {
    if (!(error instanceof StudentAvatarCommitUnknownError)) {
      await deps.avatarStorage.remove(avatarStorageKey).catch(() => undefined);
    }
    throw error;
  }
}

export async function updateStudentProfile(
  ctx: RequestContext,
  input: {
    studentId: string;
    patch: Record<string, unknown>;
  },
  deps: Pick<StudentServiceDeps, "store">,
): Promise<StudentRecordDto> {
  assertManageStudentsPermission(ctx);
  const existing = await deps.store.findStudentById(input.studentId);
  if (!existing) {
    throw new StudentManagementError("NOT_FOUND", "Không tìm thấy hồ sơ.");
  }
  const validated = validateProfilePatchInput(input.patch, {
    isTeacher: Boolean(existing.teacher),
    now: ctx.now,
  });
  if (!validated.ok) {
    throw new StudentManagementError(
      validated.code,
      validated.message,
      validated.fieldErrors,
    );
  }
  const updated = await deps.store.updateStudentProfileTx(ctx, {
    studentId: existing.id,
    expectedRevision: validated.value.expectedRevision,
    fullName: validated.value.fullName,
    birthYear: validated.value.birthYear,
    gender: validated.value.gender,
    email: validated.value.email,
    emailNormalized: validated.value.emailNormalized,
    qualification: validated.value.qualification,
    subject: validated.value.subject,
    now: ctx.now,
  });
  return toStudentRecordDto({
    ...updated,
    createdAt: updated.createdAt.toISOString(),
    avatarLockedAt: updated.avatarLockedAt
      ? updated.avatarLockedAt.toISOString()
      : null,
    archivedAt: updated.archivedAt ? updated.archivedAt.toISOString() : null,
  });
}

export async function readStudentAvatar(
  ctx: RequestContext,
  studentId: string,
  deps: Pick<StudentServiceDeps, "store" | "avatarStorage">,
): Promise<{
  bytes: Uint8Array;
  mediaType: StudentAvatarMediaType;
  studentCode: string;
}> {
  const student = await deps.store.findStudentById(studentId);
  const canManage =
    ctx.actor.role === "staff" && hasPermission(ctx, "students:manage");

  if (!student) {
    if (!canManage) {
      throw new StudentManagementError(
        "FORBIDDEN",
        "Bạn không có quyền xem ảnh đại diện này.",
      );
    }
    throw new StudentManagementError("NOT_FOUND", "Không tìm thấy học sinh.");
  }

  assertStudentAvatarReadable(
    { id: ctx.actor.id, canManage },
    { userId: student.userId },
  );

  if (!student.avatarStorageKey || !student.avatarMediaType) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Học sinh chưa có ảnh đại diện.",
    );
  }

  const bytes = await deps.avatarStorage.read(student.avatarStorageKey);
  return {
    bytes,
    mediaType: student.avatarMediaType,
    studentCode: student.studentCode,
  };
}
