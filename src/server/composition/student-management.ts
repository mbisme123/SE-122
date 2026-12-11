import "server-only";
import type { RequestContext } from "../../contracts/identity.ts";
import type {
  ClassRosterResponseDto,
  ClassSummaryDto,
  ClassesOverviewResponseDto,
  EnrollSingleStudentResultDto,
  RosterImportConfirmResultDto,
  RosterImportDto,
} from "../../contracts/rosters.ts";
import type {
  BatchProvisionAccountsResultDto,
  CreateSingleStudentInput,
  ProvisionAccountResultDto,
  StudentAvatarMediaType,
  StudentClassOption,
  StudentImportBatchDto,
  StudentRecordDto,
} from "../../contracts/students.ts";
import {
  readKeycloakProvisionerConfig,
  readStudentStorageConfig,
} from "../../modules/student-management/infrastructure/config.ts";
import { createPrivateAvatarStorage } from "../../modules/student-management/infrastructure/file-storage.ts";
import { createKeycloakProvisioner } from "../../modules/student-management/infrastructure/keycloak-provisioner.ts";
import { createPostgresStudentManagementStore } from "../../modules/student-management/infrastructure/postgres.ts";
import { createPostgresClassRosterStore } from "../../modules/student-management/infrastructure/rosters-postgres.ts";
import { createSharpImageProcessor } from "../../modules/student-management/infrastructure/sharp-image-processor.ts";
import { createNodeZipParser } from "../../modules/student-management/infrastructure/zip-parser.ts";
import {
  assignHomeroomTeacher as assignHomeroomTeacherUseCase,
  confirmClassRosterImport as confirmClassRosterImportUseCase,
  confirmStudentImport as confirmStudentImportUseCase,
  createSingleStudent as createSingleStudentUseCase,
  enrollSingleStudentInClass as enrollSingleStudentInClassUseCase,
  getClassRoster as getClassRosterUseCase,
  listClassesOverview as listClassesOverviewUseCase,
  listStudentsAndCatalog as listStudentsAndCatalogUseCase,
  previewClassRosterImport as previewClassRosterImportUseCase,
  previewStudentImport as previewStudentImportUseCase,
  provisionStudentAccount as provisionStudentAccountUseCase,
  provisionStudentAccountsBatch as provisionStudentAccountsBatchUseCase,
  readStagedImportAvatar as readStagedImportAvatarUseCase,
  readStudentAvatar as readStudentAvatarUseCase,
} from "../../modules/student-management/public.ts";
import { getPool } from "../db/pool.ts";

const defaultStore = createPostgresStudentManagementStore(() => getPool());
const defaultRosterStore = createPostgresClassRosterStore(() => getPool());
const imageProcessor = createSharpImageProcessor();
const zipParser = createNodeZipParser();

let cachedAvatarStorage: ReturnType<typeof createPrivateAvatarStorage> | null =
  null;
let cachedAvatarRoot = "";
function getAvatarStorage() {
  const { avatarStorageRoot } = readStudentStorageConfig();
  if (!cachedAvatarStorage || cachedAvatarRoot !== avatarStorageRoot) {
    cachedAvatarStorage = createPrivateAvatarStorage(avatarStorageRoot);
    cachedAvatarRoot = avatarStorageRoot;
  }
  return cachedAvatarStorage;
}

let cachedStagingStorage: ReturnType<typeof createPrivateAvatarStorage> | null =
  null;
let cachedStagingRoot = "";
function getStagingStorage() {
  const { importStagingRoot } = readStudentStorageConfig();
  if (!cachedStagingStorage || cachedStagingRoot !== importStagingRoot) {
    cachedStagingStorage = createPrivateAvatarStorage(importStagingRoot);
    cachedStagingRoot = importStagingRoot;
  }
  return cachedStagingStorage;
}

let cachedKeycloak: ReturnType<typeof createKeycloakProvisioner> | null = null;
let cachedKeycloakKey = "";
function getKeycloakProvisioner() {
  const cfg = readKeycloakProvisionerConfig();
  const key = `${cfg.baseUrl}|${cfg.realm}|${cfg.clientId}|${cfg.clientSecret}`;
  if (!cachedKeycloak || cachedKeycloakKey !== key) {
    cachedKeycloak = createKeycloakProvisioner(cfg);
    cachedKeycloakKey = key;
  }
  return cachedKeycloak;
}

export function listStudentsAndCatalog(ctx: RequestContext): Promise<{
  students: StudentRecordDto[];
  teachers: StudentRecordDto[];
  classes: StudentClassOption[];
}> {
  return listStudentsAndCatalogUseCase(ctx, { store: defaultStore });
}

export function createSingleStudent(
  ctx: RequestContext,
  input: CreateSingleStudentInput,
): Promise<StudentRecordDto> {
  return createSingleStudentUseCase(ctx, input, {
    store: defaultStore,
    avatarStorage: getAvatarStorage(),
    imageProcessor,
  });
}

export function readStudentAvatar(
  ctx: RequestContext,
  studentId: string,
): Promise<{
  bytes: Uint8Array;
  mediaType: StudentAvatarMediaType;
  studentCode: string;
}> {
  return readStudentAvatarUseCase(ctx, studentId, {
    store: defaultStore,
    avatarStorage: getAvatarStorage(),
  });
}

export function previewStudentImport(
  ctx: RequestContext,
  input: { filename: string; bytes: Uint8Array },
): Promise<StudentImportBatchDto> {
  return previewStudentImportUseCase(ctx, input, {
    store: defaultStore,
    avatarStorage: getAvatarStorage(),
    stagingStorage: getStagingStorage(),
    imageProcessor,
    zipParser,
  });
}

export function readStagedImportAvatar(
  ctx: RequestContext,
  batchId: string,
  rowNumber: number,
): Promise<{ bytes: Uint8Array; mediaType: StudentAvatarMediaType }> {
  return readStagedImportAvatarUseCase(ctx, batchId, rowNumber, {
    store: defaultStore,
    stagingStorage: getStagingStorage(),
  });
}

export function confirmStudentImport(
  ctx: RequestContext,
  batchId: string,
): Promise<StudentImportBatchDto> {
  return confirmStudentImportUseCase(ctx, batchId, {
    store: defaultStore,
    avatarStorage: getAvatarStorage(),
    stagingStorage: getStagingStorage(),
  });
}

export function provisionStudentAccount(
  ctx: RequestContext,
  studentId: string,
): Promise<ProvisionAccountResultDto> {
  return provisionStudentAccountUseCase(ctx, studentId, {
    store: defaultStore,
    keycloak: getKeycloakProvisioner(),
  });
}

export function provisionStudentAccountsBatch(
  ctx: RequestContext,
  studentIds: readonly string[],
): Promise<BatchProvisionAccountsResultDto> {
  return provisionStudentAccountsBatchUseCase(ctx, studentIds, {
    store: defaultStore,
    keycloak: getKeycloakProvisioner(),
  });
}

export function listClassesOverview(
  ctx: RequestContext,
  schoolYear?: string,
): Promise<ClassesOverviewResponseDto> {
  return listClassesOverviewUseCase(
    ctx,
    { store: defaultRosterStore },
    schoolYear,
  );
}

export function getClassRoster(
  ctx: RequestContext,
  classId: string,
): Promise<ClassRosterResponseDto> {
  return getClassRosterUseCase(ctx, classId, { store: defaultRosterStore });
}

export function assignHomeroomTeacher(
  ctx: RequestContext,
  input: {
    classId: string;
    teacherId: string;
    expectedRevision?: number;
  },
): Promise<ClassSummaryDto> {
  return assignHomeroomTeacherUseCase(ctx, input, {
    store: defaultRosterStore,
  });
}

export function enrollSingleStudentInClass(
  ctx: RequestContext,
  input: {
    classId: string;
    studentId?: string;
    studentCode?: string;
    expectedStudentRevision?: number;
  },
): Promise<EnrollSingleStudentResultDto> {
  return enrollSingleStudentInClassUseCase(ctx, input, {
    store: defaultRosterStore,
  });
}

export function previewClassRosterImport(
  ctx: RequestContext,
  input: {
    classId: string;
    filename: string;
    bytes: Uint8Array;
  },
): Promise<RosterImportDto> {
  return previewClassRosterImportUseCase(ctx, input, {
    store: defaultRosterStore,
  });
}

export function confirmClassRosterImport(
  ctx: RequestContext,
  input: {
    classId: string;
    importId: string;
    confirmedTransferStudentCodes?: string[];
  },
): Promise<RosterImportConfirmResultDto> {
  return confirmClassRosterImportUseCase(ctx, input, {
    store: defaultRosterStore,
  });
}
