import type { RequestContext } from "../../../contracts/identity.ts";
import {
  ROSTER_IMPORT_TTL_MINUTES,
  ROSTER_MANAGED_SCHOOL_YEAR,
  type ClassRosterResponseDto,
  type ClassSummaryDto,
  type ClassesOverviewResponseDto,
  type EnrollSingleStudentResultDto,
  type RemoveStudentFromClassResultDto,
  type RosterImportConfirmResultDto,
  type RosterImportDto,
} from "../../../contracts/rosters.ts";
import { normalizeArchiveOrRemovalReason } from "../../../contracts/students.ts";
import { parseRosterStudentCodesCsv } from "../domain/csv.ts";
import { StudentManagementError } from "../domain/errors.ts";
import type { ClassRosterStore } from "../ports/store.ts";
import { assertManageStudentsPermission } from "./shared.ts";

export interface ClassRosterServiceDeps {
  store: ClassRosterStore;
}

export async function listClassesOverview(
  ctx: RequestContext,
  deps: ClassRosterServiceDeps,
  schoolYear: string = ROSTER_MANAGED_SCHOOL_YEAR,
): Promise<ClassesOverviewResponseDto> {
  assertManageStudentsPermission(ctx);
  return deps.store.listClassesOverview(ctx, schoolYear);
}

export async function getClassRoster(
  ctx: RequestContext,
  classId: string,
  deps: ClassRosterServiceDeps,
): Promise<ClassRosterResponseDto> {
  assertManageStudentsPermission(ctx);
  if (!classId.trim()) {
    throw new StudentManagementError("NOT_FOUND", "Không tìm thấy lớp học.");
  }
  return deps.store.getClassRoster(ctx, classId.trim());
}

export async function assignHomeroomTeacher(
  ctx: RequestContext,
  input: {
    classId: string;
    teacherId: string;
    expectedRevision?: number;
  },
  deps: ClassRosterServiceDeps,
): Promise<ClassSummaryDto> {
  assertManageStudentsPermission(ctx);
  if (!input.classId.trim()) {
    throw new StudentManagementError("NOT_FOUND", "Không tìm thấy lớp học.");
  }
  if (!input.teacherId.trim()) {
    throw new StudentManagementError(
      "INVALID_TEACHER",
      "Vui lòng chọn giáo viên chủ nhiệm.",
      { teacherId: "Vui lòng chọn giáo viên chủ nhiệm." },
    );
  }
  return deps.store.assignHomeroomTeacherTx(ctx, {
    classId: input.classId.trim(),
    teacherId: input.teacherId.trim(),
    expectedRevision: input.expectedRevision,
    now: ctx.now,
  });
}

export async function enrollSingleStudentInClass(
  ctx: RequestContext,
  input: {
    classId: string;
    studentId?: string;
    studentCode?: string;
    expectedStudentRevision?: number;
  },
  deps: ClassRosterServiceDeps,
): Promise<EnrollSingleStudentResultDto> {
  assertManageStudentsPermission(ctx);
  if (!input.classId.trim()) {
    throw new StudentManagementError("NOT_FOUND", "Không tìm thấy lớp học.");
  }
  return deps.store.enrollSingleStudentTx(ctx, {
    classId: input.classId.trim(),
    studentId: input.studentId?.trim() || undefined,
    studentCode: input.studentCode?.trim() || undefined,
    expectedStudentRevision: input.expectedStudentRevision,
    now: ctx.now,
  });
}

export async function previewClassRosterImport(
  ctx: RequestContext,
  input: {
    classId: string;
    filename: string;
    bytes: Uint8Array;
  },
  deps: ClassRosterServiceDeps,
): Promise<RosterImportDto> {
  assertManageStudentsPermission(ctx);
  if (!input.classId.trim()) {
    throw new StudentManagementError("NOT_FOUND", "Không tìm thấy lớp học.");
  }
  const rows = parseRosterStudentCodesCsv(input.bytes);
  const expiresAt = new Date(
    ctx.now.getTime() + ROSTER_IMPORT_TTL_MINUTES * 60 * 1000,
  );
  return deps.store.createRosterImportPreviewTx(ctx, {
    classId: input.classId.trim(),
    sourceFilename: input.filename.trim() || "roster.csv",
    rows,
    expiresAt,
    now: ctx.now,
  });
}

export async function confirmClassRosterImport(
  ctx: RequestContext,
  input: {
    classId: string;
    importId: string;
    confirmedTransferStudentCodes?: string[];
  },
  deps: ClassRosterServiceDeps,
): Promise<RosterImportConfirmResultDto> {
  assertManageStudentsPermission(ctx);
  if (!input.classId.trim() || !input.importId.trim()) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy dữ liệu nhập.",
    );
  }
  return deps.store.confirmRosterImportTx(ctx, {
    classId: input.classId.trim(),
    importId: input.importId.trim(),
    confirmedTransferStudentCodes: input.confirmedTransferStudentCodes,
    now: ctx.now,
  });
}

export async function removeStudentFromClass(
  ctx: RequestContext,
  input: {
    classId: string;
    studentId: string;
    expectedStudentRevision: number;
    reason: unknown;
  },
  deps: ClassRosterServiceDeps,
): Promise<RemoveStudentFromClassResultDto> {
  assertManageStudentsPermission(ctx);
  if (!input.classId.trim() || !input.studentId.trim()) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy lớp hoặc học sinh.",
    );
  }
  const checkedReason = normalizeArchiveOrRemovalReason(
    input.reason,
    "Lý do đưa ra khỏi lớp",
  );
  if (!checkedReason.ok) {
    throw new StudentManagementError("INVALID_STUDENT", checkedReason.error, {
      reason: checkedReason.error,
    });
  }
  return deps.store.removeStudentFromClassTx(ctx, {
    classId: input.classId.trim(),
    studentId: input.studentId.trim(),
    expectedStudentRevision: input.expectedStudentRevision,
    reason: checkedReason.value,
    now: ctx.now,
  });
}
