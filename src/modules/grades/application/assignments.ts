import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  TeachingAssignmentDto,
  TeachingAssignmentsOverviewDto,
} from "../../../contracts/grades.ts";
import { hasPermission } from "../../identity/public.ts";
import { GradesError } from "../domain/errors.ts";
import { parseSchoolYear, parseSubjectCode } from "../domain/rules.ts";
import type { GradesStore } from "../ports/store.ts";

export interface TeachingAssignmentServiceDeps {
  store: GradesStore;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertStudentAdmin(ctx: RequestContext): void {
  if (ctx.actor.role !== "staff" || !hasPermission(ctx, "students:manage")) {
    throw new GradesError(
      "FORBIDDEN",
      "Chỉ cán bộ có quyền quản lý học sinh mới được thao tác phân công giảng dạy.",
    );
  }
}

export async function listTeachingAssignments(
  ctx: RequestContext,
  deps: TeachingAssignmentServiceDeps,
  schoolYear?: string,
): Promise<TeachingAssignmentsOverviewDto> {
  assertStudentAdmin(ctx);
  const year = parseSchoolYear(schoolYear);
  return deps.store.listTeachingAssignments(ctx, year);
}

export async function setTeachingAssignment(
  ctx: RequestContext,
  input: {
    schoolYear?: string;
    classId: unknown;
    subject: unknown;
    teacherId: unknown;
    expectedRevision?: number;
  },
  deps: TeachingAssignmentServiceDeps,
): Promise<TeachingAssignmentDto> {
  assertStudentAdmin(ctx);
  const schoolYear = parseSchoolYear(input.schoolYear);
  if (typeof input.classId !== "string" || !UUID_RE.test(input.classId)) {
    throw new GradesError(
      "INVALID_REQUEST",
      "Mã lớp học không hợp lệ.",
      { classId: "Vui lòng chọn lớp học hợp lệ." },
    );
  }
  const subject = parseSubjectCode(input.subject);

  if (typeof input.teacherId !== "string" || !UUID_RE.test(input.teacherId)) {
    throw new GradesError(
      "INVALID_TEACHER",
      "Mã hồ sơ giáo viên không hợp lệ.",
      { teacherId: "Vui lòng chọn hồ sơ giáo viên hợp lệ." },
    );
  }

  if (
    input.expectedRevision !== undefined &&
    (!Number.isInteger(input.expectedRevision) || input.expectedRevision < 0)
  ) {
    throw new GradesError(
      "INVALID_REQUEST",
      "expectedRevision phải là số nguyên không âm.",
      { expectedRevision: "Phiên bản phân công dự kiến không hợp lệ." },
    );
  }

  return deps.store.setTeachingAssignment(ctx, {
    schoolYear,
    classId: input.classId,
    subject,
    teacherId: input.teacherId,
    expectedRevision: input.expectedRevision,
  });
}
