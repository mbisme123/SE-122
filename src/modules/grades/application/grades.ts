import type { RequestContext } from "../../../contracts/identity.ts";
import {
  GRADEBOOK_SCHOOL_YEAR,
  type GradebookDto,
  type SaveGradeResultDto,
  type StudentTranscriptDto,
  type TeacherGradebooksOverviewDto,
  type Term,
  type TermGradeSnapshotDto,
  type VoidGradeResultDto,
} from "../../../contracts/grades.ts";
import { hasPermission } from "../../identity/public.ts";
import { GradesError } from "../domain/errors.ts";
import {
  canonicalJsonSha256,
  normalizeVoidReason,
  parseIdempotencyKey,
  parseSchoolYear,
  parseScoreField,
  parseTerm,
  validateGradeScorePatch,
} from "../domain/rules.ts";
import type { GradesStore } from "../ports/store.ts";

export interface GradesServiceDeps {
  store: GradesStore;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertTeacherRole(ctx: RequestContext): void {
  if (ctx.actor.role !== "teacher") {
    throw new GradesError(
      "FORBIDDEN",
      "Chỉ tài khoản giáo viên mới được truy cập bảng điểm.",
    );
  }
}

function assertStudentRole(ctx: RequestContext): void {
  if (ctx.actor.role !== "student") {
    throw new GradesError(
      "FORBIDDEN",
      "Chỉ tài khoản học sinh mới được xem bảng điểm cá nhân.",
    );
  }
}

export async function listTeacherGradebooks(
  ctx: RequestContext,
  deps: GradesServiceDeps,
  schoolYear?: string,
): Promise<TeacherGradebooksOverviewDto> {
  assertTeacherRole(ctx);
  const year = parseSchoolYear(schoolYear);
  return deps.store.listTeacherGradebooks(ctx, year);
}

export async function getTeacherGradebook(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
  },
  deps: GradesServiceDeps,
): Promise<GradebookDto> {
  assertTeacherRole(ctx);
  if (!UUID_RE.test(input.classId)) {
    throw new GradesError("NOT_FOUND", "Không tìm thấy lớp học trong phạm vi nhập điểm.");
  }
  const term = parseTerm(input.term);
  return deps.store.getTeacherGradebook(ctx, {
    classId: input.classId,
    term,
  });
}

export async function saveGrade(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
    studentId: string;
    expectedRevision: unknown;
    scores: unknown;
    idempotencyKey: unknown;
  },
  deps: GradesServiceDeps,
): Promise<SaveGradeResultDto> {
  assertTeacherRole(ctx);
  if (!UUID_RE.test(input.classId) || !UUID_RE.test(input.studentId)) {
    throw new GradesError(
      "NOT_FOUND",
      "Không tìm thấy lớp hoặc học sinh trong phạm vi bảng điểm.",
    );
  }
  const term = parseTerm(input.term);
  if (
    typeof input.expectedRevision !== "number" ||
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 0
  ) {
    throw new GradesError(
      "INVALID_REQUEST",
      "expectedRevision phải là số nguyên không âm.",
      { expectedRevision: "Phiên bản điểm dự kiến không hợp lệ." },
    );
  }
  const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
  const { patchHundredths } = validateGradeScorePatch(input.scores);
  const payloadSha256 = canonicalJsonSha256({
    expectedRevision: input.expectedRevision,
    patchHundredths,
  });

  return deps.store.saveGrade(ctx, {
    classId: input.classId,
    term,
    studentId: input.studentId,
    expectedRevision: input.expectedRevision,
    patchHundredths,
    payloadSha256,
    idempotencyKey,
  });
}

export async function voidGrade(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
    studentId: string;
    expectedRevision: unknown;
    field: unknown;
    reason: unknown;
    idempotencyKey: unknown;
  },
  deps: GradesServiceDeps,
): Promise<VoidGradeResultDto> {
  assertTeacherRole(ctx);
  if (!UUID_RE.test(input.classId) || !UUID_RE.test(input.studentId)) {
    throw new GradesError(
      "NOT_FOUND",
      "Không tìm thấy lớp hoặc học sinh trong phạm vi bảng điểm.",
    );
  }
  const term = parseTerm(input.term);
  if (
    typeof input.expectedRevision !== "number" ||
    !Number.isInteger(input.expectedRevision) ||
    input.expectedRevision < 1
  ) {
    throw new GradesError(
      "INVALID_REQUEST",
      "expectedRevision phải là số nguyên dương khi hủy điểm.",
      { expectedRevision: "Phiên bản điểm dự kiến không hợp lệ." },
    );
  }
  const field = parseScoreField(input.field);
  const reason = normalizeVoidReason(input.reason);
  const idempotencyKey = parseIdempotencyKey(input.idempotencyKey);
  const payloadSha256 = canonicalJsonSha256({
    expectedRevision: input.expectedRevision,
    field,
    reason,
  });

  return deps.store.voidGrade(ctx, {
    classId: input.classId,
    term,
    studentId: input.studentId,
    expectedRevision: input.expectedRevision,
    field,
    reason,
    payloadSha256,
    idempotencyKey,
  });
}

export async function getLatestTermGradeSnapshot(
  ctx: RequestContext,
  input: {
    studentId: string;
    schoolYear?: string;
    term: unknown;
  },
  deps: GradesServiceDeps,
): Promise<TermGradeSnapshotDto | null> {
  const isAdmin =
    ctx.actor.role === "staff" && hasPermission(ctx, "students:manage");
  const isStudent = ctx.actor.role === "student";
  if (!isAdmin && !isStudent) {
    throw new GradesError(
      "FORBIDDEN",
      "Không có quyền đọc snapshot điểm học kỳ.",
    );
  }
  if (!UUID_RE.test(input.studentId)) {
    throw new GradesError("NOT_FOUND", "Không tìm thấy hồ sơ học sinh.");
  }
  const schoolYear = parseSchoolYear(input.schoolYear);
  const term = parseTerm(input.term);
  return deps.store.getLatestTermGradeSnapshot(ctx, {
    studentId: input.studentId,
    schoolYear,
    term,
  });
}

export async function getOwnTranscript(
  ctx: RequestContext,
  term: unknown,
  deps: GradesServiceDeps,
): Promise<StudentTranscriptDto> {
  assertStudentRole(ctx);
  const parsedTerm: Term = term === undefined ? 1 : parseTerm(term);
  return deps.store.getOwnTranscript(ctx, {
    schoolYear: GRADEBOOK_SCHOOL_YEAR,
    term: parsedTerm,
  });
}
