import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  GradeImportConfirmResultDto,
  GradeImportPreviewDto,
  GradeScoreField,
  GradebookDto,
  SaveGradeResultDto,
  StudentTranscriptDto,
  SubjectCode,
  TeacherGradebooksOverviewDto,
  TeachingAssignmentDto,
  TeachingAssignmentsOverviewDto,
  Term,
  TermGradeSnapshotDto,
  VoidGradeResultDto,
} from "../../../contracts/grades.ts";

export interface GradeImportPreviewRowInput {
  rowNumber: number;
  studentCode: string;
  patchHundredths: Partial<Record<GradeScoreField, number>>;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface GradesStore {
  listTeachingAssignments(
    ctx: RequestContext,
    schoolYear: string,
  ): Promise<TeachingAssignmentsOverviewDto>;

  setTeachingAssignment(
    ctx: RequestContext,
    input: {
      schoolYear: string;
      classId: string;
      subject: SubjectCode;
      teacherId: string;
      expectedRevision?: number;
    },
  ): Promise<TeachingAssignmentDto>;

  listTeacherGradebooks(
    ctx: RequestContext,
    schoolYear: string,
  ): Promise<TeacherGradebooksOverviewDto>;

  getTeacherGradebook(
    ctx: RequestContext,
    input: {
      classId: string;
      term: Term;
    },
  ): Promise<GradebookDto>;

  saveGrade(
    ctx: RequestContext,
    input: {
      classId: string;
      term: Term;
      studentId: string;
      expectedRevision: number;
      patchHundredths: Partial<Record<GradeScoreField, number>>;
      payloadSha256: string;
      idempotencyKey: string;
    },
  ): Promise<SaveGradeResultDto>;

  voidGrade(
    ctx: RequestContext,
    input: {
      classId: string;
      term: Term;
      studentId: string;
      expectedRevision: number;
      field: GradeScoreField;
      reason: string;
      payloadSha256: string;
      idempotencyKey: string;
    },
  ): Promise<VoidGradeResultDto>;

  getLatestTermGradeSnapshot(
    ctx: RequestContext,
    input: {
      studentId: string;
      schoolYear: string;
      term: Term;
    },
  ): Promise<TermGradeSnapshotDto | null>;

  getOwnTranscript(
    ctx: RequestContext,
    input: {
      schoolYear: string;
      term: Term;
    },
  ): Promise<StudentTranscriptDto>;

  previewGradeImport(
    ctx: RequestContext,
    input: {
      classId: string;
      term: Term;
      filename: string;
      rows: GradeImportPreviewRowInput[];
    },
  ): Promise<GradeImportPreviewDto>;

  confirmGradeImport(
    ctx: RequestContext,
    input: {
      classId: string;
      term: Term;
      importId: string;
    },
  ): Promise<GradeImportConfirmResultDto>;
}
