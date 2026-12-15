export const GRADEBOOK_SCHOOL_YEAR = "2026-2027" as const;

export const GRADEBOOK_CLASS_CODES = [
  "10A1",
  "10A2",
  "11A1",
  "11A2",
  "12A1",
  "12A2",
] as const;

export const SUBJECT_CODES = [
  "MATH",
  "PHYSICS",
  "CHEMISTRY",
  "LITERATURE",
  "ENGLISH",
  "BIOLOGY",
] as const;

export type SubjectCode = (typeof SUBJECT_CODES)[number];

export const SUBJECT_LABELS: Record<SubjectCode, string> = {
  MATH: "Toán",
  PHYSICS: "Lý",
  CHEMISTRY: "Hóa",
  LITERATURE: "Văn",
  ENGLISH: "Anh",
  BIOLOGY: "Sinh",
};

export type Term = 1 | 2;

export const GRADE_SCORE_FIELDS = [
  "oral",
  "quiz15m",
  "midterm",
  "final",
] as const;

export type GradeScoreField = (typeof GRADE_SCORE_FIELDS)[number];

export const GRADE_SCORE_FIELD_LABELS: Record<GradeScoreField, string> = {
  oral: "Miệng",
  quiz15m: "15 phút",
  midterm: "Giữa kỳ",
  final: "Cuối kỳ",
};

export type GradeCellStatus = "empty" | "scored" | "voided";

export type GradeScores = {
  oral: number | null;
  quiz15m: number | null;
  midterm: number | null;
  final: number | null;
};

export type GradeScorePatch = Partial<Record<GradeScoreField, number>>;

export type GradeCellDto = {
  status: GradeCellStatus;
  score: number | null;
};

export const GRADE_FORMULA_VERSION = "thpt-v1" as const;

export const GRADE_CSV_HEADERS = [
  "student_code",
  "oral",
  "quiz_15m",
  "midterm",
  "final",
] as const;

export const GRADE_CSV_MAX_BYTES = 64 * 1024;
export const GRADE_CSV_MAX_ROWS = 100 as const;
export const GRADE_IMPORT_TTL_MINUTES = 30 as const;

export const GRADE_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export type GradesErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_REQUEST"
  | "INVALID_TERM"
  | "INVALID_SCORE"
  | "SUBJECT_OVERRIDE_FORBIDDEN"
  | "INVALID_TEACHER"
  | "TEACHER_ALREADY_ASSIGNED"
  | "REVISION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "GRADE_FIELD_NOT_SCORED"
  | "INVALID_CSV"
  | "CSV_TOO_LARGE"
  | "IMPORT_EXPIRED"
  | "IMPORT_HAS_INVALID_ROWS"
  | "STALE_IMPORT_PREVIEW"
  | "CONFLICT"
  | "TIMETABLE_CONFLICT"
  | "DEPENDENCY_UNAVAILABLE";

export interface TeachingAssignmentDto {
  id: string;
  schoolYear: string;
  classId: string;
  classCode: string;
  gradeLevel: 10 | 11 | 12;
  subjectCode: SubjectCode;
  subjectLabel: string;
  teacherId: string;
  teacherCode: string;
  teacherName: string;
  teacherDeclaredSubject: string;
  teacherQualification: string;
  teacherUserLinked: boolean;
  revision: number;
  assignedAt: string;
}

export interface TeachingAssignmentClassDto {
  id: string;
  classCode: string;
  gradeLevel: 10 | 11 | 12;
}

export interface TeachingAssignmentSlotDto {
  classId: string;
  classCode: string;
  gradeLevel: 10 | 11 | 12;
  subjectCode: SubjectCode;
  subjectLabel: string;
  scopeTerms: readonly Term[];
  assignment: TeachingAssignmentDto | null;
}

export interface TeachingAssignmentTeacherOptionDto {
  id: string;
  teacherCode: string;
  fullName: string;
  email: string;
  declaredSubject: string;
  qualification: string;
  userLinked: boolean;
  assignedSubjectCode: SubjectCode | null;
  assignedSubjectLabel: string | null;
  assignedClassCodes: string[];
}

export interface TeachingAssignmentLogDto {
  id: string;
  schoolYear: string;
  classId: string | null;
  classCode: string | null;
  subjectCode: SubjectCode;
  subjectLabel: string;
  previousTeacherId: string | null;
  previousTeacherCode: string | null;
  previousTeacherName: string | null;
  newTeacherId: string;
  newTeacherCode: string;
  newTeacherName: string;
  revision: number;
  actorName: string;
  createdAt: string;
}

export interface TeachingAssignmentsOverviewDto {
  schoolYear: string;
  scopeClasses: readonly string[];
  classes: TeachingAssignmentClassDto[];
  missingClassCodes: string[];
  slots: TeachingAssignmentSlotDto[];
  teachers: TeachingAssignmentTeacherOptionDto[];
  logs: TeachingAssignmentLogDto[];
}

export interface TeacherGradebookClassDto {
  id: string;
  classCode: string;
  gradeLevel: 10 | 11 | 12;
  schoolYear: string;
  activeStudentCount: number;
}

export interface TeacherGradebooksOverviewDto {
  schoolYear: string;
  assigned: boolean;
  teacher: {
    id: string;
    teacherCode: string;
    fullName: string;
    declaredSubject: string;
  } | null;
  assignment: TeachingAssignmentDto | null;
  assignments: TeachingAssignmentDto[];
  classes: TeacherGradebookClassDto[];
  terms: readonly Term[];
  missingClassCodes: string[];
}

export interface GradebookStudentRowDto {
  studentId: string;
  studentCode: string;
  fullName: string;
  revision: number;
  cells: Record<GradeScoreField, GradeCellDto>;
  subjectTotal: number | null;
  subjectTotalFormatted: string | null;
  updatedAt: string | null;
}

export interface GradebookDto {
  schoolYear: string;
  classInfo: TeacherGradebookClassDto;
  term: Term;
  assignment: TeachingAssignmentDto;
  students: GradebookStudentRowDto[];
}

export interface TermGradeSnapshotSubjectStateDto {
  subjectCode: SubjectCode;
  subjectLabel: string;
  subjectTotal: number | null;
  subjectTotalThousandths: number | null;
  revision: number;
}

export interface TermGradeSnapshotDto {
  id: string;
  studentId: string;
  schoolYear: string;
  term: Term;
  revision: number;
  formulaVersion: string;
  completedSubjectCount: number;
  isComplete: boolean;
  termTotal: number | null;
  termTotalFormatted: string | null;
  checksum: string;
  subjects: Record<SubjectCode, TermGradeSnapshotSubjectStateDto>;
  createdAt: string;
}

export interface SaveGradeResultDto {
  classId: string;
  term: Term;
  subjectCode: SubjectCode;
  subjectLabel: string;
  changed: boolean;
  row: GradebookStudentRowDto;
  snapshotRevision: number | null;
}

export interface VoidGradeResultDto {
  classId: string;
  term: Term;
  subjectCode: SubjectCode;
  subjectLabel: string;
  voidedField: GradeScoreField;
  reason: string;
  row: GradebookStudentRowDto;
  snapshotRevision: number;
}

export type GradeImportPreviewRowAction = "update" | "unchanged" | "invalid";

export interface GradeImportPreviewRowDto {
  rowNumber: number;
  studentCode: string;
  resolvedStudentId: string | null;
  fullName: string | null;
  action: GradeImportPreviewRowAction;
  incomingScores: Partial<Record<GradeScoreField, number | null>>;
  resultingScores: GradeScores | null;
  resultingSubjectTotal: number | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface GradeImportPreviewDto {
  id: string;
  classId: string;
  classCode: string;
  schoolYear: string;
  term: Term;
  subjectCode: SubjectCode;
  subjectLabel: string;
  assignmentRevision: number;
  status: "preview" | "confirmed" | "expired";
  sourceFilename: string;
  expiresAt: string;
  confirmedAt: string | null;
  canConfirm: boolean;
  summary: {
    totalRows: number;
    updateCount: number;
    unchangedCount: number;
    invalidCount: number;
  };
  rows: GradeImportPreviewRowDto[];
}

export interface GradeImportConfirmResultDto {
  importId: string;
  classId: string;
  classCode: string;
  schoolYear: string;
  term: Term;
  subjectCode: SubjectCode;
  subjectLabel: string;
  confirmedAt: string;
  updatedCount: number;
  unchangedCount: number;
  updatedRows: GradebookStudentRowDto[];
}

export interface StudentTranscriptStudentDto {
  studentCode: string;
  fullName: string;
  gradeLevel: 10 | 11 | 12;
  className: string;
  schoolYear: string;
}

export interface StudentTranscriptSubjectRowDto {
  subjectCode: SubjectCode;
  subjectLabel: string;
  cells: Record<GradeScoreField, GradeCellDto>;
  subjectTotal: number | null;
  subjectTotalFormatted: string | null;
}

export interface StudentTranscriptDto {
  schoolYear: string;
  term: Term;
  linked: boolean;
  hasGrades: boolean;
  student: StudentTranscriptStudentDto | null;
  subjects: StudentTranscriptSubjectRowDto[];
  completedSubjectCount: number;
  totalSubjectCount: number;
  isComplete: boolean;
  termTotal: number | null;
  termTotalFormatted: string | null;
  updatedAt: string | null;
}
