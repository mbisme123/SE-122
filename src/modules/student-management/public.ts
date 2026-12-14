export { StudentManagementError } from "./domain/errors.ts";
export {
  EXPECTED_STUDENT_CSV_HEADERS,
  parseRosterStudentCodesCsv,
  parseStudentsCsv,
  parseUtf8CsvTable,
  type ParseUtf8CsvTableResult,
  type ParsedRosterCsvRow,
  type ParsedStudentCsvRow,
} from "./domain/csv.ts";
export {
  assertStudentAvatarReadable,
  buildImportPreviewAvatarUrl,
  buildStudentAvatarUrl,
  normalizeAvatarArchivePath,
  sanitizeAuditErrorCode,
  splitVietnameseName,
  toStudentRecordDto,
} from "./domain/rules.ts";

export type { ImageProcessor, ProcessedAvatarImage } from "./ports/image.ts";
export type {
  CreateProvisionedStudentUserInput,
  KeycloakProvisioner,
  KeycloakUserRecord,
} from "./ports/keycloak.ts";
export type { AvatarStorage } from "./ports/storage.ts";
export type {
  AuditAction,
  AuditLogInput,
  ClassRosterStore,
  CreateStudentRecordInput,
  StoredDeactivationJob,
  StoredImportBatch,
  StoredImportRow,
  StoredProvisioningRow,
  StoredStudentRow,
  StudentListFilter,
  StudentManagementStore,
} from "./ports/store.ts";
export type { ParsedZipArchive, ZipParser } from "./ports/zip.ts";

export {
  createSingleStudent,
  listStudentsAndCatalog,
  readStudentAvatar,
  updateStudentProfile,
  type StudentServiceDeps,
} from "./application/students.ts";
export {
  archiveStudentProfile,
  processKeycloakDeactivationJob,
  processPendingKeycloakDeactivations,
  retryKeycloakDeactivation,
  type DeactivationServiceDeps,
} from "./application/deactivations.ts";
export {
  confirmStudentImport,
  previewStudentImport,
  readStagedImportAvatar,
  type ImportServiceDeps,
} from "./application/imports.ts";
export {
  provisionStudentAccount,
  provisionStudentAccountsBatch,
  type ProvisioningServiceDeps,
} from "./application/provisioning.ts";
export {
  assignHomeroomTeacher,
  confirmClassRosterImport,
  enrollSingleStudentInClass,
  getClassRoster,
  listClassesOverview,
  previewClassRosterImport,
  removeStudentFromClass,
  type ClassRosterServiceDeps,
} from "./application/rosters.ts";
