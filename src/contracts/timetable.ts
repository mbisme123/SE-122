import type { SubjectCode, Term } from "./grades.ts";

export const TIMETABLE_VALID_DAYS = [2, 3, 4, 5, 6, 7] as const;
export type TimetableDay = (typeof TIMETABLE_VALID_DAYS)[number];

export const TIMETABLE_DAY_LABELS: Record<number, string> = {
  2: "Thứ 2",
  3: "Thứ 3",
  4: "Thứ 4",
  5: "Thứ 5",
  6: "Thứ 6",
  7: "Thứ 7",
};

export const DEFAULT_ACTIVE_DAYS = [2, 3, 4, 5, 6] as const;

export type TimetableShift = "AM" | "PM";

export const AM_PERIODS = [1, 2, 3, 4, 5] as const;
export const PM_PERIODS = [1, 2, 3, 4] as const;

export const PERIOD_DURATION_MINUTES = 45 as const;
export const MAX_SAME_SUBJECT_PER_DAY = 2 as const;

export const GRADE_LEVELS = [10, 11, 12] as const;
export type GradeLevel = (typeof GRADE_LEVELS)[number];

export interface Slot {
  day: number;
  shift: TimetableShift;
  period: number;
}

export interface PeriodBell {
  shift: TimetableShift;
  period: number;
  startMinutes: number;
  endMinutes?: number;
}

export const DEFAULT_PERIOD_BELLS: readonly PeriodBell[] = [
  { shift: "AM", period: 1, startMinutes: 7 * 60 },
  { shift: "AM", period: 2, startMinutes: 7 * 60 + 50 },
  { shift: "AM", period: 3, startMinutes: 8 * 60 + 50 },
  { shift: "AM", period: 4, startMinutes: 9 * 60 + 40 },
  { shift: "AM", period: 5, startMinutes: 10 * 60 + 30 },
  { shift: "PM", period: 1, startMinutes: 13 * 60 + 30 },
  { shift: "PM", period: 2, startMinutes: 14 * 60 + 20 },
  { shift: "PM", period: 3, startMinutes: 15 * 60 + 20 },
  { shift: "PM", period: 4, startMinutes: 16 * 60 + 10 },
] as const;

export interface Lesson extends Slot {
  classId: string;
  subjectCode: SubjectCode;
}

export interface PlanLesson extends Lesson {
  locked?: boolean;
  teacherId?: string | null;
  assignmentId?: string | null;
  assignmentRevision?: number | null;
}

export interface PlanClass {
  id: string;
  classCode: string;
  gradeLevel: GradeLevel;
}

export interface PlanGradeSlot extends Slot {
  gradeLevel: GradeLevel;
}

export interface PlanQuota {
  gradeLevel: GradeLevel;
  subjectCode: SubjectCode;
  weeklyPeriods: number;
}

export interface PlanAssignment {
  id: string;
  classId: string;
  subjectCode: SubjectCode;
  teacherId: string;
  teacherCode?: string;
  teacherName?: string;
  teacherActive?: boolean;
  revision: number;
}

export interface PlanInput {
  schoolYear: string;
  term: Term;
  activeDays: readonly number[];
  periods: readonly PeriodBell[];
  classes: readonly PlanClass[];
  gradeSlots: readonly PlanGradeSlot[];
  quotas: readonly PlanQuota[];
  assignments: readonly PlanAssignment[];
  lessons: readonly PlanLesson[];
}

export type TimetableIssueCode =
  | "INVALID_DAY"
  | "INVALID_PERIOD"
  | "INVALID_PERIOD_DURATION"
  | "PERIOD_TIME_OVERLAP"
  | "INVALID_CLASS"
  | "INVALID_SUBJECT"
  | "MISSING_ASSIGNMENT"
  | "DUPLICATE_ASSIGNMENT"
  | "INACTIVE_TEACHER"
  | "TEACHER_MISMATCH"
  | "DAILY_LIMIT"
  | "GRADE_SLOT_MISMATCH"
  | "DUPLICATE_GRADE_SLOT"
  | "DUPLICATE_CLASS_SLOT"
  | "TEACHER_CONFLICT"
  | "WEEKLY_QUOTA_MISMATCH"
  | "QUOTA_TOTAL_MISMATCH"
  | "MISSING_LESSON"
  | "SUBJECT_DAILY_CAPACITY_EXCEEDED"
  | "TEACHER_CAPACITY_EXCEEDED"
  | "SOLVER_INFEASIBLE"
  | "SOLVER_LIMIT";

export interface TimetableIssue {
  code: TimetableIssueCode;
  message: string;
  classId?: string;
  classCode?: string;
  conflictClassId?: string;
  conflictClassCode?: string;
  gradeLevel?: GradeLevel;
  subjectCode?: SubjectCode;
  teacherId?: string;
  teacherName?: string;
  slot?: Slot;
  expected?: number;
  actual?: number;
  relatedClassCodes?: string[];
}

export type TimetableErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_REQUEST"
  | "REVISION_CONFLICT"
  | "LOCKED_SLOT_CONFLICT"
  | "VALIDATION_FAILED"
  | "SOLVER_INFEASIBLE"
  | "SOLVER_LIMIT"
  | "DEPENDENCY_UNAVAILABLE";

export type TimetableVersionStatus = "draft" | "published" | "archived";

export interface TimetableSubjectProgressDto {
  subjectCode: SubjectCode;
  subjectLabel: string;
  scheduledPeriods: number;
  expectedPeriods: number;
}

export interface TimetableClassProgressDto {
  classId: string;
  classCode: string;
  gradeLevel: GradeLevel;
  scheduledSlots: number;
  expectedSlots: number;
  emptySlots: number;
  subjects: TimetableSubjectProgressDto[];
}

export interface TimetableEventDto {
  id: string;
  action: string;
  previousRevision: number | null;
  newRevision: number;
  actorName: string;
  details: Record<string, unknown> | null;
  createdAt: string;
}

export interface TimetableVersionSummaryDto {
  id: string;
  schoolYear: string;
  term: Term;
  revision: number;
  status: TimetableVersionStatus;
  staleAssignments: boolean;
  publishedAt: string | null;
  updatedAt: string;
}

export interface TimetablePlanDto {
  versionId: string;
  schoolYear: string;
  term: Term;
  revision: number;
  status: TimetableVersionStatus;
  staleAssignments: boolean;
  activeDays: number[];
  periods: Array<{
    shift: TimetableShift;
    period: number;
    startMinutes: number;
    endMinutes: number;
  }>;
  classes: PlanClass[];
  gradeSlots: PlanGradeSlot[];
  quotas: PlanQuota[];
  assignments: PlanAssignment[];
  lessons: Array<{
    classId: string;
    day: number;
    shift: TimetableShift;
    period: number;
    subjectCode: SubjectCode;
    subjectLabel: string;
    assignmentId: string;
    assignmentRevision: number;
    teacherId: string;
    teacherCode: string;
    teacherName: string;
    teacherActive: boolean;
    locked: boolean;
  }>;
  progress: TimetableClassProgressDto[];
  draftIssues: TimetableIssue[];
  publishIssues: TimetableIssue[];
  warnings: string[];
  publishedVersion: TimetableVersionSummaryDto | null;
  archivedVersions: TimetableVersionSummaryDto[];
  events: TimetableEventDto[];
}

export type TimetableViewStatus =
  | "published"
  | "unpublished"
  | "unlinked"
  | "unassigned_class"
  | "no_assignments";

export interface TimetableViewPeriodDto {
  shift: TimetableShift;
  period: number;
  label: string;
  startTime: string;
  endTime: string;
}

export interface TimetableViewEntryDto {
  day: number;
  dayLabel: string;
  shift: TimetableShift;
  period: number;
  startTime: string;
  endTime: string;
  subjectCode: SubjectCode;
  subjectLabel: string;
  teacherName: string | null;
  teacherPendingReassignment?: boolean;
  classCode: string | null;
}

export interface TimetableViewDto {
  role: "student" | "teacher";
  schoolYear: string;
  term: Term;
  status: TimetableViewStatus;
  classCode: string | null;
  gradeLevel: GradeLevel | null;
  personName: string | null;
  personCode: string | null;
  activeDays: number[];
  periods: TimetableViewPeriodDto[];
  entries: TimetableViewEntryDto[];
  publishedAt: string | null;
  message: string;
}
