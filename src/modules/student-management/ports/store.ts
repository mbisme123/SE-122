import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  ImportRowOutcome,
  StudentAdmissionSource,
  StudentAvatarMediaType,
  StudentClassOption,
  StudentGender,
  StudentProvisioningStatus,
  TeacherDetails,
} from "../../../contracts/students.ts";

export interface StoredStudentRow {
  teacher?: TeacherDetails;
  id: string;
  studentCode: string;
  email: string | null;
  emailNormalized: string | null;
  fullName: string;
  birthYear: number | null;
  gender: StudentGender | null;
  gradeLevel: 10 | 11 | 12;
  className: string;
  schoolYear: string;
  status: "active" | "archived";
  admissionSource: StudentAdmissionSource;
  accountProvisioningStatus: StudentProvisioningStatus;
  userId: string | null;
  avatarStorageKey: string | null;
  avatarMediaType: StudentAvatarMediaType | null;
  avatarByteSize: number | null;
  avatarSha256: string | null;
  avatarLockedAt: Date | null;
  revision: number;
  createdAt: Date;
}

export interface StoredImportRow {
  teacher?: TeacherDetails;
  id: string;
  batchId: string;
  rowNumber: number;
  studentCode: string;
  email: string;
  emailNormalized: string | null;
  fullName: string;
  birthYear: number | null;
  gender: StudentGender | null;
  classCode: string;
  schoolYear: string;
  gradeLevel: 10 | 11 | 12 | null;
  avatarFile: string;
  stagedAvatarKey: string | null;
  avatarMediaType: StudentAvatarMediaType | null;
  avatarByteSize: number | null;
  avatarSha256: string | null;
  previewValid: boolean;
  fieldErrors: Record<string, string>;
  outcome: ImportRowOutcome;
  outcomeCode: string | null;
  createdStudentId: string | null;
}

export interface StoredImportBatch {
  id: string;
  createdBy: string;
  status: "previewed" | "confirming" | "completed" | "expired";
  sourceFilename: string;
  zipSha256: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  createdCount: number;
  alreadyExistsCount: number;
  failedCount: number;
  expiresAt: Date;
  confirmedAt: Date | null;
  createdAt: Date;
  rows: StoredImportRow[];
}

export interface StoredProvisioningRow {
  id: string;
  studentId: string;
  operationId: string;
  status: "provisioning" | "provisioned" | "retry_required" | "conflict";
  requestedBy: string;
  targetIssuer: string;
  targetEmailNormalized: string;
  keycloakSubject: string | null;
  linkedUserId: string | null;
  lastErrorCode: string | null;
  attemptCount: number;
  startedAt: Date;
  completedAt: Date | null;
  updatedAt: Date;
}

export type AuditAction =
  | "student_created"
  | "import_previewed"
  | "import_confirmed"
  | "import_expired"
  | "account_provision_started"
  | "account_provisioned"
  | "account_provision_retry_required"
  | "account_provision_conflict";

export interface AuditLogInput {
  action: AuditAction;
  actorUserId: string;
  studentId?: string | null;
  importBatchId?: string | null;
  operationId?: string | null;
  status: string;
  errorCode?: string | null;
  metadata?: Record<string, unknown>;
  now: Date;
}

export interface CreateStudentRecordInput {
  teacher?: TeacherDetails;
  studentCode: string;
  email: string;
  emailNormalized: string;
  fullName: string;
  birthYear: number;
  gender: StudentGender;
  gradeLevel: 10 | 11 | 12;
  className: string;
  schoolYear: string;
  avatarStorageKey: string;
  avatarMediaType: StudentAvatarMediaType;
  avatarByteSize: number;
  avatarSha256: string;
  admissionSource: "manual" | "zip_import";
  createdBy: string;
  now: Date;
}

export interface StudentManagementStore {
  listActiveClasses(): Promise<StudentClassOption[]>;
  findActiveClass(
    classCode: string,
    schoolYear: string,
  ): Promise<StudentClassOption | null>;
  listStudents(): Promise<StoredStudentRow[]>;
  findStudentById(studentId: string): Promise<StoredStudentRow | null>;
  findExistingCodesAndEmails(
    studentCodes: readonly string[],
    emailsNormalized: readonly string[],
  ): Promise<{
    existingCodes: ReadonlySet<string>;
    existingEmails: ReadonlySet<string>;
  }>;

  createSingleStudentTx(
    ctx: RequestContext,
    input: CreateStudentRecordInput,
  ): Promise<StoredStudentRow>;

  createImportBatchTx(
    ctx: RequestContext,
    input: {
      sourceFilename: string;
      zipSha256: string;
      totalRows: number;
      validRows: number;
      invalidRows: number;
      expiresAt: Date;
      now: Date;
      rows: Array<{
        teacher?: TeacherDetails;
        rowNumber: number;
        studentCode: string;
        email: string;
        emailNormalized: string | null;
        fullName: string;
        birthYear: number | null;
        gender: StudentGender | null;
        classCode: string;
        schoolYear: string;
        gradeLevel: 10 | 11 | 12 | null;
        avatarFile: string;
        stagedAvatarKey: string | null;
        avatarMediaType: StudentAvatarMediaType | null;
        avatarByteSize: number | null;
        avatarSha256: string | null;
        previewValid: boolean;
        fieldErrors: Record<string, string>;
        outcome: ImportRowOutcome;
      }>;
    },
  ): Promise<StoredImportBatch>;

  getImportBatchForAdmin(
    batchId: string,
    actorId: string,
  ): Promise<StoredImportBatch | null>;

  markImportBatchExpiredTx(
    ctx: RequestContext,
    batchId: string,
  ): Promise<string[]>;

  markImportBatchConfirming(
    ctx: RequestContext,
    batchId: string,
  ): Promise<StoredImportBatch | null>;

  confirmSingleImportRowTx(
    ctx: RequestContext,
    params: {
      batchId: string;
      rowNumber: number;
      permanentAvatarKey: string;
      now: Date;
    },
  ): Promise<{
    outcome: "created" | "already_exists" | "failed";
    outcomeCode: string | null;
    createdStudentId: string | null;
    usedPermanentKey: boolean;
  }>;

  completeImportBatchTx(
    ctx: RequestContext,
    batchId: string,
    now: Date,
  ): Promise<StoredImportBatch>;

  beginAccountProvisioningTx(
    ctx: RequestContext,
    params: {
      studentId: string;
      targetIssuer: string;
      staleAfterMs: number;
    },
  ): Promise<
    | {
        kind: "already_provisioned";
        student: StoredStudentRow;
        userId: string;
      }
    | {
        kind: "ready";
        student: StoredStudentRow;
        provisioning: StoredProvisioningRow;
      }
  >;

  checkpointProvisioningKeycloakSubject(
    studentId: string,
    operationId: string,
    keycloakSubject: string,
    now: Date,
  ): Promise<void>;

  completeAccountProvisioningTx(
    ctx: RequestContext,
    params: {
      studentId: string;
      operationId: string;
      issuer: string;
      keycloakSubject: string;
      displayName: string;
      role?: "student" | "teacher";
      now: Date;
    },
  ): Promise<{ studentId: string; userId: string }>;

  markAccountProvisioningRetryOrConflict(
    ctx: RequestContext,
    params: {
      studentId: string;
      operationId: string;
      status: "retry_required" | "conflict";
      errorCode: string;
      keycloakSubject?: string | null;
      now: Date;
    },
  ): Promise<void>;
}
