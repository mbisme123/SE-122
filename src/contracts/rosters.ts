export const ROSTER_MANAGED_SCHOOL_YEAR = "2026-2027" as const;
export const ROSTER_MAX_CLASS_CAPACITY = 20 as const;
export const ROSTER_CSV_MAX_BYTES = 64 * 1024;
export const ROSTER_CSV_MAX_ROWS = 100 as const;
export const ROSTER_IMPORT_TTL_MINUTES = 30 as const;

export interface TeacherSummaryDto {
  id: string;
  teacherCode: string;
  fullName: string;
  email: string;
  subject: string;
  qualification: string;
  assignedClassId: string | null;
  assignedClassCode: string | null;
}

export interface HomeroomAssignmentDto {
  teacherId: string;
  teacherCode: string;
  fullName: string;
  email: string;
  subject: string;
  qualification: string;
  revision: number;
  assignedAt: string;
}

export interface ClassSummaryDto {
  id: string;
  classCode: string;
  schoolYear: string;
  gradeLevel: 10 | 11 | 12;
  maxCapacity: number;
  activeStudentCount: number;
  homeroomTeacher: HomeroomAssignmentDto | null;
  enrollmentEnabled: boolean;
}

export interface OutOfScopeClassPopulationDto {
  classCode: string;
  schoolYear: string;
  gradeLevel: 10 | 11 | 12;
  activeStudentCount: number;
  isUnassignedPool: boolean;
}

export interface ClassesOverviewResponseDto {
  schoolYear: string;
  classes: ClassSummaryDto[];
  teachers: TeacherSummaryDto[];
  outOfScopeClasses: OutOfScopeClassPopulationDto[];
}

export interface RosterStudentDto {
  id: string;
  studentCode: string;
  fullName: string;
  email: string;
  birthYear: number | null;
  gender: string | null;
  classCode: string;
  schoolYear: string;
  gradeLevel: 10 | 11 | 12;
  accountProvisioningStatus: string;
  revision: number;
}

export interface StudentTransferLogDto {
  id: string;
  studentId: string;
  studentCode: string;
  fullName: string;
  schoolYear: string;
  fromClassCode: string;
  toClassCode: string;
  source: "single" | "csv_import" | "removal";
  reason?: string | null;
  actorName: string;
  createdAt: string;
}

export interface ClassRosterResponseDto {
  classInfo: ClassSummaryDto;
  students: RosterStudentDto[];
  eligibleStudents: RosterStudentDto[];
  transferLogs: StudentTransferLogDto[];
}

export interface EnrollSingleStudentResultDto {
  student: RosterStudentDto;
  classInfo: ClassSummaryDto;
  transferredFromClassCode: string | null;
  transferLog: StudentTransferLogDto | null;
}

export interface RemoveStudentFromClassResultDto {
  student: RosterStudentDto;
  classInfo: ClassSummaryDto;
  unassignedPoolClassCode: string;
  transferLog: StudentTransferLogDto;
}

export type RosterImportPreviewAction =
  "enroll" | "already_in_class" | "transfer" | "invalid";

export type RosterImportRowOutcome =
  | "pending"
  | "enrolled"
  | "transferred"
  | "already_in_class"
  | "skipped"
  | "failed";

export interface RosterImportPreviewRowDto {
  rowNumber: number;
  studentCode: string;
  resolvedStudentId: string | null;
  fullName: string | null;
  currentClassCode: string | null;
  action: RosterImportPreviewAction;
  fromClassCode: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  outcome: RosterImportRowOutcome;
  outcomeCode: string | null;
}

export interface RosterImportSummaryDto {
  totalRows: number;
  readyEnrollCount: number;
  transferCount: number;
  alreadyInClassCount: number;
  invalidCount: number;
  availableSlots: number;
  willExceedCapacity: boolean;
}

export interface RosterImportDto {
  id: string;
  classId: string;
  classCode: string;
  schoolYear: string;
  status: "preview" | "confirmed" | "expired";
  sourceFilename: string;
  expiresAt: string;
  confirmedAt: string | null;
  summary: RosterImportSummaryDto;
  rows: RosterImportPreviewRowDto[];
}

export interface RosterImportConfirmResultDto {
  importBatch: RosterImportDto;
  classInfo: ClassSummaryDto;
  enrolledCount: number;
  transferredCount: number;
  alreadyInClassCount: number;
  skippedCount: number;
  transferLogs: StudentTransferLogDto[];
}
