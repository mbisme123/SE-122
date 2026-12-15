import "server-only";
import type { RequestContext } from "../../contracts/identity.ts";
import type {
  GradeImportConfirmResultDto,
  GradeImportPreviewDto,
  GradebookDto,
  SaveGradeResultDto,
  StudentTranscriptDto,
  TeacherGradebooksOverviewDto,
  TeachingAssignmentDto,
  TeachingAssignmentsOverviewDto,
  TermGradeSnapshotDto,
  VoidGradeResultDto,
} from "../../contracts/grades.ts";
import { createPostgresGradesStore } from "../../modules/grades/infrastructure/postgres.ts";
import {
  confirmGradeImport as confirmGradeImportUseCase,
  getLatestTermGradeSnapshot as getLatestTermGradeSnapshotUseCase,
  getOwnTranscript as getOwnTranscriptUseCase,
  getTeacherGradebook as getTeacherGradebookUseCase,
  listTeacherGradebooks as listTeacherGradebooksUseCase,
  listTeachingAssignments as listTeachingAssignmentsUseCase,
  previewGradeImport as previewGradeImportUseCase,
  saveGrade as saveGradeUseCase,
  setTeachingAssignment as setTeachingAssignmentUseCase,
  voidGrade as voidGradeUseCase,
} from "../../modules/grades/public.ts";
import { getPool } from "../db/pool.ts";

const defaultStore = createPostgresGradesStore(() => getPool());

export function listTeachingAssignments(
  ctx: RequestContext,
  schoolYear?: string,
): Promise<TeachingAssignmentsOverviewDto> {
  return listTeachingAssignmentsUseCase(
    ctx,
    { store: defaultStore },
    schoolYear,
  );
}

export function setTeachingAssignment(
  ctx: RequestContext,
  input: {
    schoolYear?: string;
    classId: unknown;
    subject: unknown;
    teacherId: unknown;
    expectedRevision?: number;
  },
): Promise<TeachingAssignmentDto> {
  return setTeachingAssignmentUseCase(ctx, input, { store: defaultStore });
}

export function listTeacherGradebooks(
  ctx: RequestContext,
  schoolYear?: string,
): Promise<TeacherGradebooksOverviewDto> {
  return listTeacherGradebooksUseCase(
    ctx,
    { store: defaultStore },
    schoolYear,
  );
}

export function getTeacherGradebook(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
  },
): Promise<GradebookDto> {
  return getTeacherGradebookUseCase(ctx, input, { store: defaultStore });
}

export function saveGrade(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
    studentId: string;
    expectedRevision: unknown;
    scores: unknown;
    idempotencyKey: unknown;
  },
): Promise<SaveGradeResultDto> {
  return saveGradeUseCase(ctx, input, { store: defaultStore });
}

export function voidGrade(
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
): Promise<VoidGradeResultDto> {
  return voidGradeUseCase(ctx, input, { store: defaultStore });
}

export function getLatestTermGradeSnapshot(
  ctx: RequestContext,
  input: {
    studentId: string;
    schoolYear?: string;
    term: unknown;
  },
): Promise<TermGradeSnapshotDto | null> {
  return getLatestTermGradeSnapshotUseCase(ctx, input, {
    store: defaultStore,
  });
}

export function getOwnTranscript(
  ctx: RequestContext,
  term?: unknown,
): Promise<StudentTranscriptDto> {
  return getOwnTranscriptUseCase(ctx, term, { store: defaultStore });
}

export function previewGradeImport(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
    filename: string;
    bytes: Uint8Array;
  },
): Promise<GradeImportPreviewDto> {
  return previewGradeImportUseCase(ctx, input, { store: defaultStore });
}

export function confirmGradeImport(
  ctx: RequestContext,
  input: {
    classId: string;
    term: unknown;
    importId: string;
  },
): Promise<GradeImportConfirmResultDto> {
  return confirmGradeImportUseCase(ctx, input, { store: defaultStore });
}
