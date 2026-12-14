import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RequestContext } from "../../../contracts/identity.ts";
import { ROSTER_MAX_CLASS_CAPACITY } from "../../../contracts/rosters.ts";
import type {
  ImportRowOutcome,
  KeycloakLockStatus,
  StudentAdmissionSource,
  StudentAvatarMediaType,
  StudentClassOption,
  StudentGender,
  StudentProvisioningStatus,
} from "../../../contracts/students.ts";
import {
  assertActiveStudentAdminInTx,
  upsertProvisionedStudentUserInTx,
} from "../../identity/infrastructure/public.ts";
import {
  StudentAvatarCommitUnknownError,
  StudentManagementError,
} from "../domain/errors.ts";
import { sanitizeAuditErrorCode, toStudentRecordDto } from "../domain/rules.ts";
import type {
  AuditLogInput,
  CreateStudentRecordInput,
  StoredDeactivationJob,
  StoredImportBatch,
  StoredImportRow,
  StoredProvisioningRow,
  StoredStudentRow,
  StudentListFilter,
  StudentManagementStore,
} from "../ports/store.ts";

function resolvePool(poolOrGetter: Pool | (() => Pool)): Pool {
  return typeof poolOrGetter === "function" ? poolOrGetter() : poolOrGetter;
}

type DbStudentRow = {
  teacher_qualification: string | null;
  teacher_subject: string | null;
  id: string;
  student_code: string;
  email: string | null;
  email_normalized: string | null;
  full_name: string;
  birth_year: number | null;
  gender: StudentGender | null;
  grade_level: number;
  class_name: string;
  school_year: string;
  status: "active" | "archived";
  admission_source: StudentAdmissionSource;
  account_provisioning_status: StudentProvisioningStatus;
  user_id: string | null;
  avatar_storage_key: string | null;
  avatar_media_type: StudentAvatarMediaType | null;
  avatar_byte_size: number | null;
  avatar_sha256: string | null;
  avatar_locked_at: Date | null;
  revision: number;
  created_at: Date;
  archived_at?: Date | null;
  archive_reason?: string | null;
  deactivation_job_id?: string | null;
  deactivation_status?: Exclude<KeycloakLockStatus, "not_applicable"> | null;
  deactivation_error_code?: string | null;
  provisioning_row_status?: string | null;
  provisioning_keycloak_subject?: string | null;
  provisioning_error_code?: string | null;
};

type DbDeactivationRow = {
  id: string;
  student_id: string;
  user_id: string;
  target_issuer: string;
  keycloak_subject: string;
  status: Exclude<KeycloakLockStatus, "not_applicable">;
  requested_by: string;
  attempt_count: number;
  last_error_code: string | null;
  next_retry_at: Date | null;
  completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

function mapDeactivationRow(row: DbDeactivationRow): StoredDeactivationJob {
  return {
    id: row.id,
    studentId: row.student_id,
    userId: row.user_id,
    targetIssuer: row.target_issuer,
    keycloakSubject: row.keycloak_subject,
    status: row.status,
    requestedBy: row.requested_by,
    attemptCount: Number(row.attempt_count),
    lastErrorCode: row.last_error_code,
    nextRetryAt: row.next_retry_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type DbImportBatchRow = {
  id: string;
  created_by: string;
  status: "previewed" | "confirming" | "completed" | "expired";
  source_filename: string;
  zip_sha256: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  created_count: number;
  already_exists_count: number;
  failed_count: number;
  expires_at: Date;
  confirmed_at: Date | null;
  created_at: Date;
};

type DbImportRowRow = {
  teacher_qualification: string | null;
  teacher_subject: string | null;
  id: string;
  batch_id: string;
  row_number: number;
  student_code: string | null;
  email: string | null;
  email_normalized: string | null;
  full_name: string | null;
  birth_year: number | null;
  gender: StudentGender | null;
  class_code: string | null;
  school_year: string | null;
  grade_level: number | null;
  avatar_file: string | null;
  staged_avatar_key: string | null;
  avatar_media_type: StudentAvatarMediaType | null;
  avatar_byte_size: number | null;
  avatar_sha256: string | null;
  preview_valid: boolean;
  field_errors: Record<string, string>;
  outcome: ImportRowOutcome;
  outcome_code: string | null;
  created_student_id: string | null;
};

function isRecoverableEmailConflict(
  status: string | null | undefined,
  errorCode: string | null | undefined,
  subject: string | null | undefined,
): boolean {
  return status === "conflict" && errorCode === "EMAIL_CONFLICT" && !subject;
}

function computeEmailLock(row: DbStudentRow): {
  emailEditable: boolean;
  emailLockedReason: string | null;
} {
  if (row.user_id) {
    return {
      emailEditable: false,
      emailLockedReason:
        "Email bị khóa vì hồ sơ đã liên kết với tài khoản đăng nhập.",
    };
  }
  if (
    isRecoverableEmailConflict(
      row.provisioning_row_status,
      row.provisioning_error_code,
      row.provisioning_keycloak_subject,
    )
  ) {
    return { emailEditable: true, emailLockedReason: null };
  }
  if (
    row.account_provisioning_status !== "not_provisioned" ||
    Boolean(row.provisioning_row_status)
  ) {
    return {
      emailEditable: false,
      emailLockedReason:
        "Email bị khóa vì hồ sơ đã bắt đầu hoặc đang chờ cấp tài khoản.",
    };
  }
  return { emailEditable: true, emailLockedReason: null };
}

function mapStudentRow(row: DbStudentRow): StoredStudentRow {
  const emailLock = computeEmailLock(row);
  return {
    ...(row.teacher_qualification !== null && row.teacher_subject !== null
      ? {
          teacher: {
            qualification: row.teacher_qualification,
            subject: row.teacher_subject,
          },
        }
      : {}),
    id: row.id,
    studentCode: row.student_code,
    email: row.email,
    emailNormalized: row.email_normalized,
    fullName: row.full_name,
    birthYear: row.birth_year === null ? null : Number(row.birth_year),
    gender: row.gender,
    gradeLevel: Number(row.grade_level) as 10 | 11 | 12,
    className: row.class_name,
    schoolYear: row.school_year,
    status: row.status,
    admissionSource: row.admission_source,
    accountProvisioningStatus: row.account_provisioning_status,
    userId: row.user_id,
    avatarStorageKey: row.avatar_storage_key,
    avatarMediaType: row.avatar_media_type,
    avatarByteSize:
      row.avatar_byte_size === null ? null : Number(row.avatar_byte_size),
    avatarSha256: row.avatar_sha256,
    avatarLockedAt: row.avatar_locked_at,
    revision: Number(row.revision),
    createdAt: row.created_at,
    archivedAt: row.archived_at ?? null,
    archiveReason: row.archive_reason ?? null,
    keycloakLockStatus: row.deactivation_status ?? "not_applicable",
    keycloakLockJobId: row.deactivation_job_id ?? null,
    keycloakLockErrorCode: row.deactivation_error_code ?? null,
    emailEditable: emailLock.emailEditable,
    emailLockedReason: emailLock.emailLockedReason,
  };
}

function mapImportRow(row: DbImportRowRow): StoredImportRow {
  return {
    ...(row.teacher_qualification !== null && row.teacher_subject !== null
      ? {
          teacher: {
            qualification: row.teacher_qualification,
            subject: row.teacher_subject,
          },
        }
      : {}),
    id: row.id,
    batchId: row.batch_id,
    rowNumber: Number(row.row_number),
    studentCode: row.student_code ?? "",
    email: row.email ?? "",
    emailNormalized: row.email_normalized,
    fullName: row.full_name ?? "",
    birthYear: row.birth_year === null ? null : Number(row.birth_year),
    gender: row.gender,
    classCode: row.class_code ?? "",
    schoolYear: row.school_year ?? "",
    gradeLevel:
      row.grade_level === null
        ? null
        : (Number(row.grade_level) as 10 | 11 | 12),
    avatarFile: row.avatar_file ?? "",
    stagedAvatarKey: row.staged_avatar_key,
    avatarMediaType: row.avatar_media_type,
    avatarByteSize:
      row.avatar_byte_size === null ? null : Number(row.avatar_byte_size),
    avatarSha256: row.avatar_sha256,
    previewValid: Boolean(row.preview_valid),
    fieldErrors: row.field_errors ?? {},
    outcome: row.outcome,
    outcomeCode: row.outcome_code,
    createdStudentId: row.created_student_id,
  };
}

function mapImportBatch(
  batch: DbImportBatchRow,
  rows: DbImportRowRow[],
): StoredImportBatch {
  return {
    id: batch.id,
    createdBy: batch.created_by,
    status: batch.status,
    sourceFilename: batch.source_filename,
    zipSha256: batch.zip_sha256,
    totalRows: Number(batch.total_rows),
    validRows: Number(batch.valid_rows),
    invalidRows: Number(batch.invalid_rows),
    createdCount: Number(batch.created_count),
    alreadyExistsCount: Number(batch.already_exists_count),
    failedCount: Number(batch.failed_count),
    expiresAt: batch.expires_at,
    confirmedAt: batch.confirmed_at,
    createdAt: batch.created_at,
    rows: rows.map(mapImportRow),
  };
}

const STUDENT_SELECT = `
  SELECT s.id, s.student_code, s.email, s.email_normalized, s.full_name, s.birth_year, s.gender,
         s.grade_level, s.class_name, s.school_year, s.status, s.admission_source,
         s.account_provisioning_status, s.user_id, s.avatar_storage_key,
         s.avatar_media_type, s.avatar_byte_size, s.avatar_sha256, s.avatar_locked_at,
         s.revision, s.created_at, s.teacher_qualification, s.teacher_subject,
         s.archived_at, s.archive_reason,
         d.id AS deactivation_job_id,
         d.status AS deactivation_status,
         d.last_error_code AS deactivation_error_code,
         p.status AS provisioning_row_status,
         p.keycloak_subject AS provisioning_keycloak_subject,
         p.last_error_code AS provisioning_error_code
  FROM public.thpt_students s
  LEFT JOIN public.student_account_deactivations d ON d.student_id = s.id
  LEFT JOIN public.student_account_provisionings p ON p.student_id = s.id`;

export async function insertAuditLog(
  client: Pick<PoolClient, "query">,
  input: AuditLogInput,
): Promise<void> {
  await client.query(
    `INSERT INTO public.student_management_audit_logs
     (action, actor_user_id, student_id, import_batch_id, operation_id, status, error_code, metadata, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    [
      input.action,
      input.actorUserId,
      input.studentId ?? null,
      input.importBatchId ?? null,
      input.operationId ?? null,
      input.status,
      sanitizeAuditErrorCode(input.errorCode),
      JSON.stringify(input.metadata ?? {}),
      input.now,
    ],
  );
}

function mapPgConstraintError(error: unknown): StudentManagementError | null {
  if (!error || typeof error !== "object") return null;
  const code = "code" in error ? String(error.code) : "";
  const constraint = "constraint" in error ? String(error.constraint) : "";
  if (code === "23505") {
    if (constraint.includes("email")) {
      return new StudentManagementError(
        "DUPLICATE_EMAIL",
        "Email học sinh đã tồn tại trong hệ thống.",
        { email: "Email học sinh đã tồn tại trong hệ thống." },
      );
    }
    return new StudentManagementError(
      "DUPLICATE_STUDENT_CODE",
      "Mã học sinh đã tồn tại trong hệ thống.",
      { student_code: "Mã học sinh đã tồn tại trong hệ thống." },
    );
  }
  if (code === "22023") {
    return new StudentManagementError(
      "AVATAR_LOCKED",
      "Ảnh đại diện đã bị khóa sau khi tạo hồ sơ và không thể thay đổi.",
    );
  }
  return null;
}

export async function assertAdminInTx(
  client: PoolClient,
  ctx: RequestContext,
): Promise<void> {
  const ok = await assertActiveStudentAdminInTx(
    client,
    ctx.actor.id,
    ctx.sessionBindingHash,
    ctx.now,
    "students:manage",
  );
  if (!ok) {
    throw new StudentManagementError(
      "FORBIDDEN",
      "Quyền quản lý học sinh đã bị thu hồi hoặc phiên không còn hợp lệ.",
    );
  }
}

export async function assertManagedClassReadyForStudentInTx(
  client: Pick<PoolClient, "query">,
  classCode: string,
  schoolYear: string,
): Promise<{
  classId: string;
  classCode: string;
  schoolYear: string;
  gradeLevel: 10 | 11 | 12;
  rosterManaged: boolean;
  isUnassignedPool: boolean;
  maxCapacity: number | null;
  activeStudentCount: number;
}> {
  const classRes = await client.query<{
    id: string;
    class_code: string;
    school_year: string;
    grade_level: number;
    roster_managed: boolean;
    is_unassigned_pool: boolean;
    max_capacity: number | null;
  }>(
    `SELECT id, class_code, school_year, grade_level,
            roster_managed, is_unassigned_pool, max_capacity
     FROM public.thpt_classes
     WHERE class_code = $1 AND school_year = $2 AND active = true`,
    [classCode, schoolYear],
  );
  const cls = classRes.rows[0];
  if (!cls) {
    throw new StudentManagementError(
      "INVALID_CLASS",
      `Lớp ${classCode} (${schoolYear}) không tồn tại hoặc đã ngừng hoạt động.`,
      { class_code: "Lớp hoặc năm học không hợp lệ." },
    );
  }

  let activeStudentCount = 0;
  if (cls.roster_managed) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `roster-class:${cls.id}`,
    ]);
    const homeroomRes = await client.query<{ teacher_id: string }>(
      `SELECT ha.teacher_id
       FROM public.class_homeroom_assignments ha
       JOIN public.thpt_students t ON t.id = ha.teacher_id
       WHERE ha.class_id = $1
         AND t.status = 'active'
         AND t.teacher_qualification IS NOT NULL
         AND t.teacher_subject IS NOT NULL`,
      [cls.id],
    );
    if (!homeroomRes.rows[0]) {
      throw new StudentManagementError(
        "HOMEROOM_TEACHER_REQUIRED",
        `Lớp ${cls.class_code} (${cls.school_year}) chưa có giáo viên chủ nhiệm.`,
        {
          class_code:
            "Phải lưu giáo viên chủ nhiệm cho lớp này trước khi thêm học sinh.",
        },
        { classCode: cls.class_code, schoolYear: cls.school_year },
      );
    }

    const countRes = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM public.thpt_students
       WHERE school_year = $1
         AND class_name = $2
         AND status = 'active'
         AND teacher_qualification IS NULL`,
      [cls.school_year, cls.class_code],
    );
    activeStudentCount = Number(countRes.rows[0]?.count ?? 0);
    const maxCap = cls.max_capacity ?? ROSTER_MAX_CLASS_CAPACITY;
    if (activeStudentCount >= maxCap) {
      throw new StudentManagementError(
        "CLASS_CAPACITY_EXCEEDED",
        `Lớp ${cls.class_code} đã đủ sĩ số tối đa ${maxCap} học sinh.`,
        {
          class_code: `Lớp ${cls.class_code} đã đủ sĩ số (${activeStudentCount}/${maxCap}).`,
        },
        {
          classCode: cls.class_code,
          schoolYear: cls.school_year,
          activeStudentCount,
          maxCapacity: maxCap,
        },
      );
    }
  }

  return {
    classId: cls.id,
    classCode: cls.class_code,
    schoolYear: cls.school_year,
    gradeLevel: Number(cls.grade_level) as 10 | 11 | 12,
    rosterManaged: cls.roster_managed,
    isUnassignedPool: cls.is_unassigned_pool,
    maxCapacity: cls.max_capacity,
    activeStudentCount,
  };
}

async function loadBatchWithRows(
  client: Pick<PoolClient, "query">,
  batchId: string,
): Promise<StoredImportBatch | null> {
  const batchRes = await client.query<DbImportBatchRow>(
    `SELECT id, created_by, status, source_filename, zip_sha256,
            total_rows, valid_rows, invalid_rows, created_count,
            already_exists_count, failed_count, expires_at, confirmed_at, created_at
     FROM public.student_import_batches
     WHERE id = $1`,
    [batchId],
  );
  const batch = batchRes.rows[0];
  if (!batch) return null;
  const rowsRes = await client.query<DbImportRowRow>(
    `SELECT id, batch_id, row_number, student_code, email, email_normalized,
            full_name, birth_year, gender, class_code, school_year, grade_level,
            avatar_file, staged_avatar_key, avatar_media_type, avatar_byte_size,
            avatar_sha256, preview_valid, field_errors, outcome, outcome_code,
            created_student_id, teacher_qualification, teacher_subject
     FROM public.student_import_rows
     WHERE batch_id = $1
     ORDER BY row_number ASC`,
    [batchId],
  );
  return mapImportBatch(batch, rowsRes.rows);
}

export function createPostgresStudentManagementStore(
  poolOrGetter: Pool | (() => Pool),
): StudentManagementStore {
  return {
    async listActiveClasses(): Promise<StudentClassOption[]> {
      const { rows } = await resolvePool(poolOrGetter).query<{
        class_code: string;
        school_year: string;
        grade_level: number;
        roster_managed: boolean;
        is_unassigned_pool: boolean;
        max_capacity: number | null;
      }>(
        `SELECT class_code, school_year, grade_level,
                roster_managed, is_unassigned_pool, max_capacity
         FROM public.thpt_classes
         WHERE active = true
         ORDER BY school_year DESC, is_unassigned_pool ASC, grade_level ASC, class_code ASC`,
      );
      return rows.map((r) => ({
        classCode: r.class_code,
        schoolYear: r.school_year,
        gradeLevel: Number(r.grade_level) as 10 | 11 | 12,
        rosterManaged: r.roster_managed,
        isUnassignedPool: r.is_unassigned_pool,
        maxCapacity: r.max_capacity,
      }));
    },

    async findActiveClass(classCode, schoolYear) {
      const { rows } = await resolvePool(poolOrGetter).query<{
        class_code: string;
        school_year: string;
        grade_level: number;
        roster_managed: boolean;
        is_unassigned_pool: boolean;
        max_capacity: number | null;
      }>(
        `SELECT class_code, school_year, grade_level,
                roster_managed, is_unassigned_pool, max_capacity
         FROM public.thpt_classes
         WHERE class_code = $1 AND school_year = $2 AND active = true`,
        [classCode, schoolYear],
      );
      const row = rows[0];
      return row
        ? {
            classCode: row.class_code,
            schoolYear: row.school_year,
            gradeLevel: Number(row.grade_level) as 10 | 11 | 12,
            rosterManaged: row.roster_managed,
            isUnassignedPool: row.is_unassigned_pool,
            maxCapacity: row.max_capacity,
          }
        : null;
    },

    async listManagedClassStatuses() {
      const { rows } = await resolvePool(poolOrGetter).query<{
        class_code: string;
        school_year: string;
        grade_level: number;
        max_capacity: number | null;
        active_student_count: number;
        has_homeroom_teacher: boolean;
      }>(
        `SELECT c.class_code,
                c.school_year,
                c.grade_level,
                c.max_capacity,
                (
                  SELECT COUNT(*)::int
                  FROM public.thpt_students s
                  WHERE s.school_year = c.school_year
                    AND s.class_name = c.class_code
                    AND s.status = 'active'
                    AND s.teacher_qualification IS NULL
                ) AS active_student_count,
                EXISTS (
                  SELECT 1
                  FROM public.class_homeroom_assignments ha
                  JOIN public.thpt_students t ON t.id = ha.teacher_id
                  WHERE ha.class_id = c.id
                    AND t.status = 'active'
                    AND t.teacher_qualification IS NOT NULL
                    AND t.teacher_subject IS NOT NULL
                ) AS has_homeroom_teacher
         FROM public.thpt_classes c
         WHERE c.roster_managed = true AND c.active = true`,
      );
      return rows.map((r) => ({
        classCode: r.class_code,
        schoolYear: r.school_year,
        gradeLevel: Number(r.grade_level) as 10 | 11 | 12,
        maxCapacity: r.max_capacity ?? ROSTER_MAX_CLASS_CAPACITY,
        activeStudentCount: Number(r.active_student_count),
        hasHomeroomTeacher: Boolean(r.has_homeroom_teacher),
      }));
    },

    async listStudents(filter?: StudentListFilter) {
      const statusFilter = filter?.status ?? "active";
      const params: unknown[] = [];
      let whereSql = "";
      if (statusFilter !== "all") {
        params.push(statusFilter);
        whereSql = `WHERE s.status = $${params.length}`;
      }
      let limitOffsetSql = "";
      if (filter?.limit !== undefined) {
        params.push(filter.limit);
        limitOffsetSql += ` LIMIT $${params.length}`;
      }
      if (filter?.offset !== undefined && filter.offset > 0) {
        params.push(filter.offset);
        limitOffsetSql += ` OFFSET $${params.length}`;
      }
      const { rows } = await resolvePool(poolOrGetter).query<DbStudentRow>(
        `${STUDENT_SELECT} ${whereSql} ORDER BY s.created_at DESC, s.student_code ASC${limitOffsetSql}`,
        params,
      );
      return rows.map(mapStudentRow);
    },

    async findStudentById(studentId) {
      const { rows } = await resolvePool(poolOrGetter).query<DbStudentRow>(
        `${STUDENT_SELECT} WHERE s.id = $1`,
        [studentId],
      );
      return rows[0] ? mapStudentRow(rows[0]) : null;
    },

    async findExistingCodesAndEmails(studentCodes, emailsNormalized) {
      const pool = resolvePool(poolOrGetter);
      const [codesRes, emailsRes] = await Promise.all([
        studentCodes.length
          ? pool.query<{ student_code: string }>(
              "SELECT student_code FROM public.thpt_students WHERE student_code = ANY($1::text[])",
              [studentCodes],
            )
          : Promise.resolve({ rows: [] }),
        emailsNormalized.length
          ? pool.query<{ email_normalized: string }>(
              "SELECT email_normalized FROM public.thpt_students WHERE email_normalized = ANY($1::text[])",
              [emailsNormalized],
            )
          : Promise.resolve({ rows: [] }),
      ]);
      return {
        existingCodes: new Set(codesRes.rows.map((r) => r.student_code)),
        existingEmails: new Set(emailsRes.rows.map((r) => r.email_normalized)),
      };
    },

    async createSingleStudentTx(ctx, input: CreateStudentRecordInput) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      let committing = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        if (!input.teacher) {
          await assertManagedClassReadyForStudentInTx(
            client,
            input.className,
            input.schoolYear,
          );
        }

        const inserted = await client.query<DbStudentRow>(
          `INSERT INTO public.thpt_students (
             student_code, email, email_normalized, full_name, birth_year,
             gender, grade_level, class_name, school_year, status,
             admission_source, account_provisioning_status,
             avatar_storage_key, avatar_media_type, avatar_byte_size,
             avatar_sha256, avatar_locked_at, created_by, created_at,
             teacher_qualification, teacher_subject
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, 'active',
             $10, 'not_provisioned', $11, $12, $13, $14, $15, $16, $15, $17, $18
           )
           RETURNING id, student_code, email, email_normalized, full_name, birth_year, gender,
                     grade_level, class_name, school_year, status, admission_source,
                     account_provisioning_status, user_id, avatar_storage_key,
                     avatar_media_type, avatar_byte_size, avatar_sha256, avatar_locked_at,
                     revision, created_at, teacher_qualification, teacher_subject`,
          [
            input.studentCode,
            input.email,
            input.emailNormalized,
            input.fullName,
            input.birthYear,
            input.gender,
            input.gradeLevel,
            input.className,
            input.schoolYear,
            input.admissionSource,
            input.avatarStorageKey,
            input.avatarMediaType,
            input.avatarByteSize,
            input.avatarSha256,
            input.now,
            input.createdBy,
            input.teacher?.qualification ?? null,
            input.teacher?.subject ?? null,
          ],
        );

        const saved = mapStudentRow(inserted.rows[0]!);
        await insertAuditLog(client, {
          action: "student_created",
          actorUserId: ctx.actor.id,
          studentId: saved.id,
          status: "created",
          metadata: { source: input.admissionSource },
          now: input.now,
        });

        committing = true;
        await client.query("COMMIT");
        committing = false;
        inTx = false;
        return saved;
      } catch (error) {
        if (committing) throw new StudentAvatarCommitUnknownError();
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        const mapped = mapPgConstraintError(error);
        if (mapped) throw mapped;
        throw error;
      } finally {
        client.release(committing);
      }
    },

    async createImportBatchTx(ctx, input) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const batchRes = await client.query<DbImportBatchRow>(
          `INSERT INTO public.student_import_batches (
             created_by, status, source_filename, zip_sha256,
             total_rows, valid_rows, invalid_rows, expires_at, created_at
           ) VALUES ($1, 'previewed', $2, $3, $4, $5, $6, $7, $8)
           RETURNING id, created_by, status, source_filename, zip_sha256,
                     total_rows, valid_rows, invalid_rows, created_count,
                     already_exists_count, failed_count, expires_at, confirmed_at, created_at`,
          [
            ctx.actor.id,
            input.sourceFilename,
            input.zipSha256,
            input.totalRows,
            input.validRows,
            input.invalidRows,
            input.expiresAt,
            input.now,
          ],
        );
        const batch = batchRes.rows[0]!;
        const insertedRows: DbImportRowRow[] = [];

        for (const row of input.rows) {
          const rRes = await client.query<DbImportRowRow>(
            `INSERT INTO public.student_import_rows (
               batch_id, row_number, student_code, email, email_normalized,
               full_name, birth_year, gender, class_code, school_year, grade_level,
               avatar_file, staged_avatar_key, avatar_media_type, avatar_byte_size,
               avatar_sha256, preview_valid, field_errors, outcome,
               teacher_qualification, teacher_subject
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
               $12, $13, $14, $15, $16, $17, $18::jsonb, $19, $20, $21
             )
             RETURNING id, batch_id, row_number, student_code, email, email_normalized,
                       full_name, birth_year, gender, class_code, school_year, grade_level,
                       avatar_file, staged_avatar_key, avatar_media_type, avatar_byte_size,
                       avatar_sha256, preview_valid, field_errors, outcome, outcome_code,
                       created_student_id, teacher_qualification, teacher_subject`,
            [
              batch.id,
              row.rowNumber,
              row.studentCode,
              row.email,
              row.emailNormalized,
              row.fullName,
              row.birthYear,
              row.gender,
              row.classCode,
              row.schoolYear,
              row.gradeLevel,
              row.avatarFile,
              row.stagedAvatarKey,
              row.avatarMediaType,
              row.avatarByteSize,
              row.avatarSha256,
              row.previewValid,
              JSON.stringify(row.fieldErrors),
              row.outcome,
              row.teacher?.qualification ?? null,
              row.teacher?.subject ?? null,
            ],
          );
          insertedRows.push(rRes.rows[0]!);
        }

        await insertAuditLog(client, {
          action: "import_previewed",
          actorUserId: ctx.actor.id,
          importBatchId: batch.id,
          status: "previewed",
          metadata: {
            totalRows: input.totalRows,
            validRows: input.validRows,
            invalidRows: input.invalidRows,
          },
          now: input.now,
        });

        await client.query("COMMIT");
        inTx = false;
        return mapImportBatch(batch, insertedRows);
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async getImportBatchForAdmin(batchId, actorId) {
      const pool = resolvePool(poolOrGetter);
      const batch = await loadBatchWithRows(pool, batchId);
      if (!batch) return null;
      if (batch.createdBy !== actorId) {
        throw new StudentManagementError(
          "FORBIDDEN",
          "Bạn không có quyền truy cập phiên nhập của quản trị viên khác.",
        );
      }
      return batch;
    },

    async markImportBatchExpiredTx(ctx, batchId) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        const batchRes = await client.query<{
          id: string;
          created_by: string;
          status: string;
        }>(
          `SELECT id, created_by, status
           FROM public.student_import_batches
           WHERE id = $1
           FOR UPDATE`,
          [batchId],
        );
        const batch = batchRes.rows[0];
        if (!batch || batch.created_by !== ctx.actor.id) {
          await client.query("ROLLBACK");
          inTx = false;
          return [];
        }
        if (batch.status !== "expired" && batch.status !== "completed") {
          await client.query(
            `UPDATE public.student_import_batches
             SET status = 'expired'
             WHERE id = $1`,
            [batchId],
          );
          await insertAuditLog(client, {
            action: "import_expired",
            actorUserId: ctx.actor.id,
            importBatchId: batchId,
            status: "expired",
            now: ctx.now,
          });
        }
        const keysRes = await client.query<{
          staged_avatar_key: string | null;
        }>(
          `SELECT staged_avatar_key
           FROM public.student_import_rows
           WHERE batch_id = $1 AND staged_avatar_key IS NOT NULL`,
          [batchId],
        );
        await client.query("COMMIT");
        inTx = false;
        return keysRes.rows
          .map((r) => r.staged_avatar_key)
          .filter((k): k is string => Boolean(k));
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async markImportBatchConfirming(ctx, batchId) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);
        const batchRes = await client.query<{
          id: string;
          created_by: string;
          status: string;
          expires_at: Date;
        }>(
          `SELECT id, created_by, status, expires_at
           FROM public.student_import_batches
           WHERE id = $1
           FOR UPDATE`,
          [batchId],
        );
        const b = batchRes.rows[0];
        if (!b) {
          await client.query("ROLLBACK");
          inTx = false;
          return null;
        }
        if (b.created_by !== ctx.actor.id) {
          throw new StudentManagementError(
            "FORBIDDEN",
            "Bạn không có quyền xác nhận phiên nhập của quản trị viên khác.",
          );
        }
        if (b.status !== "completed") {
          if (b.status === "expired" || b.expires_at <= ctx.now) {
            throw new StudentManagementError(
              "IMPORT_EXPIRED",
              "Phiên xem trước đã hết hạn.",
            );
          }
          await client.query(
            `UPDATE public.student_import_batches
             SET status = 'confirming'
             WHERE id = $1`,
            [batchId],
          );
        }
        const full = await loadBatchWithRows(client, batchId);
        await client.query("COMMIT");
        inTx = false;
        return full;
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async confirmSingleImportRowTx(ctx, params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      let committing = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const rowRes = await client.query<DbImportRowRow>(
          `SELECT r.id, r.batch_id, r.row_number, r.student_code, r.email, r.email_normalized,
                  r.full_name, r.birth_year, r.gender, r.class_code, r.school_year, r.grade_level,
                  r.avatar_file, r.staged_avatar_key, r.avatar_media_type, r.avatar_byte_size,
                  r.avatar_sha256, r.preview_valid, r.field_errors, r.outcome, r.outcome_code,
                  r.created_student_id, r.teacher_qualification, r.teacher_subject
           FROM public.student_import_rows r
           JOIN public.student_import_batches b ON b.id = r.batch_id
           WHERE r.batch_id = $1 AND r.row_number = $2 AND b.created_by = $3
           FOR UPDATE OF b, r`,
          [params.batchId, params.rowNumber, ctx.actor.id],
        );
        const row = rowRes.rows[0];
        if (!row) {
          throw new StudentManagementError("NOT_FOUND");
        }
        if (row.outcome !== "pending") {
          await client.query("COMMIT");
          inTx = false;
          return {
            outcome:
              row.outcome === "created"
                ? "created"
                : row.outcome === "already_exists"
                  ? "already_exists"
                  : "failed",
            outcomeCode: row.outcome_code,
            createdStudentId: row.created_student_id,
            usedPermanentKey: false,
          };
        }

        const active = await client.query(
          "SELECT 1 FROM public.student_import_batches WHERE id = $1 AND status = 'confirming'",
          [params.batchId],
        );
        if (!active.rowCount) {
          throw new StudentManagementError("IMPORT_INVALID_STATE");
        }

        let targetGradeLevel: number;
        if (!row.teacher_qualification) {
          try {
            const clsCheck = await assertManagedClassReadyForStudentInTx(
              client,
              row.class_code ?? "",
              row.school_year ?? "",
            );
            targetGradeLevel = clsCheck.gradeLevel;
          } catch (classErr) {
            const outcomeCode =
              classErr instanceof StudentManagementError
                ? classErr.code
                : "INVALID_CLASS";
            await client.query(
              `UPDATE public.student_import_rows
               SET outcome = 'failed', outcome_code = $2
               WHERE id = $1`,
              [row.id, outcomeCode],
            );
            await client.query("COMMIT");
            inTx = false;
            return {
              outcome: "failed",
              outcomeCode,
              createdStudentId: null,
              usedPermanentKey: false,
            };
          }
        } else {
          const classRes = await client.query<{ grade_level: number }>(
            `SELECT grade_level
             FROM public.thpt_classes
             WHERE class_code = $1 AND school_year = $2 AND active = true`,
            [row.class_code, row.school_year],
          );
          if (!classRes.rows[0]) {
            await client.query(
              `UPDATE public.student_import_rows
               SET outcome = 'failed', outcome_code = 'INVALID_CLASS'
               WHERE id = $1`,
              [row.id],
            );
            await client.query("COMMIT");
            inTx = false;
            return {
              outcome: "failed",
              outcomeCode: "INVALID_CLASS",
              createdStudentId: null,
              usedPermanentKey: false,
            };
          }
          targetGradeLevel = Number(classRes.rows[0].grade_level);
        }

        await client.query("SAVEPOINT t23_row_insert");
        try {
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO public.thpt_students (
               student_code, email, email_normalized, full_name, birth_year,
               gender, grade_level, class_name, school_year, status,
               admission_source, account_provisioning_status,
               avatar_storage_key, avatar_media_type, avatar_byte_size,
               avatar_sha256, avatar_locked_at, created_by, created_at,
               teacher_qualification, teacher_subject
             ) VALUES (
               $1, $2, $3, $4, $5, $6, $7, $8, $9, 'active',
               'zip_import', 'not_provisioned', $10, $11, $12, $13, $14, $15, $14, $16, $17
             )
             RETURNING id`,
            [
              row.student_code,
              row.email,
              row.email_normalized,
              row.full_name,
              row.birth_year,
              row.gender,
              targetGradeLevel,
              row.class_code,
              row.school_year,
              params.permanentAvatarKey,
              row.avatar_media_type,
              row.avatar_byte_size,
              row.avatar_sha256,
              params.now,
              ctx.actor.id,
              row.teacher_qualification,
              row.teacher_subject,
            ],
          );
          const createdStudentId = inserted.rows[0]!.id;
          await client.query(
            `UPDATE public.student_import_rows
             SET outcome = 'created', outcome_code = NULL, created_student_id = $2
             WHERE id = $1`,
            [row.id, createdStudentId],
          );
          await insertAuditLog(client, {
            action: "student_created",
            actorUserId: ctx.actor.id,
            studentId: createdStudentId,
            importBatchId: params.batchId,
            status: "created",
            metadata: { source: "zip_import", rowNumber: params.rowNumber },
            now: params.now,
          });
          await client.query("RELEASE SAVEPOINT t23_row_insert");
          committing = true;
          await client.query("COMMIT");
          committing = false;
          inTx = false;
          return {
            outcome: "created",
            outcomeCode: null,
            createdStudentId,
            usedPermanentKey: true,
          };
        } catch (insertError) {
          if (committing) throw new StudentAvatarCommitUnknownError();
          await client.query("ROLLBACK TO SAVEPOINT t23_row_insert");
          await client.query("RELEASE SAVEPOINT t23_row_insert");
          const mapped = mapPgConstraintError(insertError);
          if (
            mapped &&
            (mapped.code === "DUPLICATE_STUDENT_CODE" ||
              mapped.code === "DUPLICATE_EMAIL")
          ) {
            await client.query(
              `UPDATE public.student_import_rows
               SET outcome = 'already_exists', outcome_code = $2
               WHERE id = $1`,
              [row.id, mapped.code],
            );
            await client.query("COMMIT");
            inTx = false;
            return {
              outcome: "already_exists",
              outcomeCode: mapped.code,
              createdStudentId: null,
              usedPermanentKey: false,
            };
          }
          await client.query(
            `UPDATE public.student_import_rows
             SET outcome = 'failed', outcome_code = 'ROW_INSERT_FAILED'
             WHERE id = $1`,
            [row.id],
          );
          await client.query("COMMIT");
          inTx = false;
          return {
            outcome: "failed",
            outcomeCode: "ROW_INSERT_FAILED",
            createdStudentId: null,
            usedPermanentKey: false,
          };
        }
      } catch (error) {
        if (inTx && !committing) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release(committing);
      }
    },

    async completeImportBatchTx(ctx, batchId, now) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const batch = await client.query<{ status: string }>(
          `SELECT status FROM public.student_import_batches
           WHERE id = $1 AND created_by = $2 FOR UPDATE`,
          [batchId, ctx.actor.id],
        );
        if (batch.rows[0]?.status === "completed") {
          const full = await loadBatchWithRows(client, batchId);
          await client.query("COMMIT");
          inTx = false;
          return full!;
        }
        if (batch.rows[0]?.status !== "confirming") {
          throw new StudentManagementError("IMPORT_INVALID_STATE");
        }

        const countsRes = await client.query<{
          created_count: number;
          already_exists_count: number;
          failed_count: number;
          pending_count: number;
        }>(
          `SELECT
             count(*) FILTER (WHERE outcome = 'created')::int AS created_count,
             count(*) FILTER (WHERE outcome = 'already_exists')::int AS already_exists_count,
             count(*) FILTER (WHERE outcome IN ('failed', 'skipped_invalid'))::int AS failed_count,
             count(*) FILTER (WHERE outcome = 'pending')::int AS pending_count
           FROM public.student_import_rows
           WHERE batch_id = $1`,
          [batchId],
        );
        const counts = countsRes.rows[0]!;
        if (counts.pending_count > 0) {
          throw new StudentManagementError(
            "IMPORT_INVALID_STATE",
            "Phiên nhập còn dòng chưa xử lý. Vui lòng xác nhận lại.",
          );
        }
        await client.query(
          `UPDATE public.student_import_batches
           SET status = 'completed',
               created_count = $2,
               already_exists_count = $3,
               failed_count = $4,
               confirmed_at = COALESCE(confirmed_at, $5)
           WHERE id = $1`,
          [
            batchId,
            counts.created_count,
            counts.already_exists_count,
            counts.failed_count,
            now,
          ],
        );

        await insertAuditLog(client, {
          action: "import_confirmed",
          actorUserId: ctx.actor.id,
          importBatchId: batchId,
          status: "completed",
          metadata: {
            createdCount: counts.created_count,
            alreadyExistsCount: counts.already_exists_count,
            failedCount: counts.failed_count,
          },
          now,
        });

        const full = await loadBatchWithRows(client, batchId);
        await client.query("COMMIT");
        inTx = false;
        return full!;
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async beginAccountProvisioningTx(ctx, params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const studentRes = await client.query<DbStudentRow>(
          `${STUDENT_SELECT} WHERE s.id = $1 FOR UPDATE OF s`,
          [params.studentId],
        );
        const row = studentRes.rows[0];
        if (!row) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy hồ sơ học sinh.",
          );
        }
        const student = mapStudentRow(row);
        if (student.status !== "active") {
          throw new StudentManagementError(
            "PROFILE_ARCHIVED",
            "Hồ sơ đã được lưu trữ nên không thể cấp tài khoản.",
          );
        }
        if (!student.emailNormalized) {
          throw new StudentManagementError(
            "INVALID_STUDENT",
            "Hồ sơ học sinh chưa có email.",
          );
        }

        if (
          student.accountProvisioningStatus === "provisioned" &&
          student.userId
        ) {
          await client.query("COMMIT");
          inTx = false;
          return {
            kind: "already_provisioned",
            student,
            userId: student.userId,
          };
        }

        const existingProvRes = await client.query<{
          id: string;
          student_id: string;
          operation_id: string;
          status:
            "provisioning" | "provisioned" | "retry_required" | "conflict";
          requested_by: string;
          target_issuer: string;
          target_email_normalized: string;
          keycloak_subject: string | null;
          linked_user_id: string | null;
          last_error_code: string | null;
          attempt_count: number;
          started_at: Date;
          completed_at: Date | null;
          updated_at: Date;
        }>(
          `SELECT id, student_id, operation_id, status, requested_by,
                  target_issuer, target_email_normalized, keycloak_subject,
                  linked_user_id, last_error_code, attempt_count,
                  started_at, completed_at, updated_at
           FROM public.student_account_provisionings
           WHERE student_id = $1
           FOR UPDATE`,
          [student.id],
        );
        const existingProv = existingProvRes.rows[0];
        if (
          existingProv &&
          existingProv.status === "provisioning" &&
          ctx.now.getTime() - existingProv.updated_at.getTime() <
            params.staleAfterMs
        ) {
          throw new StudentManagementError(
            "PROVISIONING_IN_PROGRESS",
            "Yêu cầu cấp tài khoản cho học sinh này đang được xử lý.",
          );
        }

        if (
          existingProv &&
          existingProv.target_email_normalized !== student.emailNormalized &&
          !isRecoverableEmailConflict(
            existingProv.status,
            existingProv.last_error_code,
            existingProv.keycloak_subject,
          )
        ) {
          throw new StudentManagementError("EMAIL_LOCKED");
        }
        const resume =
          existingProv &&
          existingProv.target_email_normalized === student.emailNormalized;
        if (
          existingProv &&
          existingProv.target_issuer !== params.targetIssuer
        ) {
          throw new StudentManagementError(
            "KEYCLOAK_UNAVAILABLE",
            "Cấu hình Keycloak đã thay đổi. Cần đối soát yêu cầu cấp tài khoản trước khi thử lại.",
          );
        }
        const operationId = resume ? existingProv.operation_id : randomUUID();
        const attemptCount = resume
          ? Number(existingProv.attempt_count) + 1
          : 1;

        const provRes = await client.query<{
          id: string;
          student_id: string;
          operation_id: string;
          status:
            "provisioning" | "provisioned" | "retry_required" | "conflict";
          requested_by: string;
          target_issuer: string;
          target_email_normalized: string;
          keycloak_subject: string | null;
          linked_user_id: string | null;
          last_error_code: string | null;
          attempt_count: number;
          started_at: Date;
          completed_at: Date | null;
          updated_at: Date;
        }>(
          `INSERT INTO public.student_account_provisionings (
             student_id, operation_id, status, requested_by, target_issuer,
             target_email_normalized, attempt_count, started_at, updated_at
           ) VALUES ($1, $2, 'provisioning', $3, $4, $5, $6, $7, $7)
           ON CONFLICT (student_id)
           DO UPDATE SET
             status = 'provisioning',
             operation_id = EXCLUDED.operation_id,
             requested_by = EXCLUDED.requested_by,
             target_issuer = EXCLUDED.target_issuer,
             target_email_normalized = EXCLUDED.target_email_normalized,
             attempt_count = EXCLUDED.attempt_count,
             keycloak_subject = CASE
               WHEN student_account_provisionings.operation_id = EXCLUDED.operation_id
               THEN student_account_provisionings.keycloak_subject END,
             started_at = CASE
               WHEN student_account_provisionings.operation_id = EXCLUDED.operation_id
               THEN student_account_provisionings.started_at ELSE EXCLUDED.started_at END,
             last_error_code = NULL,
             updated_at = EXCLUDED.updated_at
           RETURNING id, student_id, operation_id, status, requested_by,
                     target_issuer, target_email_normalized, keycloak_subject,
                     linked_user_id, last_error_code, attempt_count,
                     started_at, completed_at, updated_at`,
          [
            student.id,
            operationId,
            ctx.actor.id,
            params.targetIssuer,
            student.emailNormalized,
            attemptCount,
            ctx.now,
          ],
        );

        await client.query(
          `UPDATE public.thpt_students
           SET account_provisioning_status = 'provisioning'
           WHERE id = $1`,
          [student.id],
        );

        await insertAuditLog(client, {
          action: "account_provision_started",
          actorUserId: ctx.actor.id,
          studentId: student.id,
          operationId,
          status: "provisioning",
          metadata: { attemptCount },
          now: ctx.now,
        });

        await client.query("COMMIT");
        inTx = false;
        const p = provRes.rows[0]!;
        const provisioning: StoredProvisioningRow = {
          id: p.id,
          studentId: p.student_id,
          operationId: p.operation_id,
          status: p.status,
          requestedBy: p.requested_by,
          targetIssuer: p.target_issuer,
          targetEmailNormalized: p.target_email_normalized,
          keycloakSubject: p.keycloak_subject,
          linkedUserId: p.linked_user_id,
          lastErrorCode: p.last_error_code,
          attemptCount: Number(p.attempt_count),
          startedAt: p.started_at,
          completedAt: p.completed_at,
          updatedAt: p.updated_at,
        };
        return { kind: "ready", student, provisioning };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async checkpointProvisioningKeycloakSubject(
      studentId,
      operationId,
      attemptCount,
      keycloakSubject,
      now,
    ) {
      const result = await resolvePool(poolOrGetter).query(
        `UPDATE public.student_account_provisionings
         SET keycloak_subject = $4, updated_at = GREATEST(updated_at, $5)
         WHERE student_id = $1 AND operation_id = $2
           AND attempt_count = $3 AND status = 'provisioning'`,
        [studentId, operationId, attemptCount, keycloakSubject, now],
      );
      if (!result.rowCount)
        throw new StudentManagementError("PROVISIONING_IN_PROGRESS");
    },

    async completeAccountProvisioningTx(ctx, params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const profile = await client.query(
          "SELECT id FROM public.thpt_students WHERE id = $1 AND status = 'active' FOR UPDATE",
          [params.studentId],
        );
        const attempt = await client.query(
          `SELECT id FROM public.student_account_provisionings
           WHERE student_id = $1 AND operation_id = $2 AND attempt_count = $3
             AND status = 'provisioning' AND target_issuer = $4 AND keycloak_subject = $5
           FOR UPDATE`,
          [
            params.studentId,
            params.operationId,
            params.attemptCount,
            params.issuer,
            params.keycloakSubject,
          ],
        );
        if (!profile.rowCount || !attempt.rowCount) {
          throw new StudentManagementError("PROVISIONING_IN_PROGRESS");
        }

        const userResult = await upsertProvisionedStudentUserInTx(client, {
          issuer: params.issuer,
          subject: params.keycloakSubject,
          displayName: params.displayName,
          now: params.now,
          expectedRole: params.role,
        });
        if (!("userId" in userResult)) {
          throw new StudentManagementError(
            "EMAIL_CONFLICT",
            "Định danh Keycloak đã gắn với một tài khoản khác không hợp lệ.",
          );
        }

        await client.query(
          `UPDATE public.thpt_students
           SET user_id = $2,
               account_provisioning_status = 'provisioned',
               revision = revision + 1
           WHERE id = $1`,
          [params.studentId, userResult.userId],
        );

        await client.query(
          `UPDATE public.student_account_provisionings
           SET status = 'provisioned',
               keycloak_subject = $3,
               linked_user_id = $4,
               last_error_code = NULL,
               completed_at = GREATEST(updated_at, $5),
               updated_at = GREATEST(updated_at, $5)
           WHERE student_id = $1 AND operation_id = $2`,
          [
            params.studentId,
            params.operationId,
            params.keycloakSubject,
            userResult.userId,
            params.now,
          ],
        );

        await insertAuditLog(client, {
          action: "account_provisioned",
          actorUserId: ctx.actor.id,
          studentId: params.studentId,
          operationId: params.operationId,
          status: "provisioned",
          now: params.now,
        });

        await client.query("COMMIT");
        inTx = false;
        return { studentId: params.studentId, userId: userResult.userId };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async markAccountProvisioningRetryOrConflict(ctx, params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        const safeCode =
          sanitizeAuditErrorCode(params.errorCode) ?? "UNKNOWN_ERROR";
        await client.query(
          "SELECT id FROM public.thpt_students WHERE id = $1 FOR UPDATE",
          [params.studentId],
        );
        const attempt = await client.query(
          `UPDATE public.student_account_provisionings
           SET status = $3,
               last_error_code = $4,
               keycloak_subject = COALESCE($5, keycloak_subject),
               updated_at = GREATEST(updated_at, $6)
           WHERE student_id = $1 AND operation_id = $2
             AND attempt_count = $7 AND status = 'provisioning'`,
          [
            params.studentId,
            params.operationId,
            params.status,
            safeCode,
            params.keycloakSubject ?? null,
            params.now,
            params.attemptCount,
          ],
        );
        if (!attempt.rowCount) {
          await client.query("COMMIT");
          inTx = false;
          return;
        }
        await client.query(
          `UPDATE public.thpt_students
           SET account_provisioning_status = 'retry_required'
           WHERE id = $1 AND account_provisioning_status <> 'provisioned'`,
          [params.studentId],
        );
        await insertAuditLog(client, {
          action:
            params.status === "conflict"
              ? "account_provision_conflict"
              : "account_provision_retry_required",
          actorUserId: ctx.actor.id,
          studentId: params.studentId,
          operationId: params.operationId,
          status: params.status,
          errorCode: safeCode,
          now: params.now,
        });
        await client.query("COMMIT");
        inTx = false;
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async updateStudentProfileTx(ctx, params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        await client.query(
          "SELECT id FROM public.thpt_students WHERE id = $1 FOR UPDATE",
          [params.studentId],
        );
        const rowRes = await client.query<DbStudentRow>(
          `${STUDENT_SELECT} WHERE s.id = $1`,
          [params.studentId],
        );
        const row = rowRes.rows[0];
        if (!row) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy hồ sơ cần cập nhật.",
          );
        }
        const current = mapStudentRow(row);
        if (current.status !== "active") {
          throw new StudentManagementError(
            "PROFILE_ARCHIVED",
            "Hồ sơ đã lưu trữ chỉ hỗ trợ tra cứu, không thể chỉnh sửa.",
          );
        }
        if (current.revision !== params.expectedRevision) {
          throw new StudentManagementError(
            "CONFLICT",
            "Hồ sơ vừa được cập nhật ở phiên khác. Vui lòng tải dữ liệu mới.",
            undefined,
            {
              currentRevision: current.revision,
              serverRecord: toStudentRecordDto({
                ...current,
                createdAt: current.createdAt.toISOString(),
                avatarLockedAt: current.avatarLockedAt?.toISOString() ?? null,
                archivedAt: current.archivedAt?.toISOString() ?? null,
              }),
            },
          );
        }

        const isTeacher = Boolean(current.teacher);
        if (
          !isTeacher &&
          (params.qualification !== undefined || params.subject !== undefined)
        ) {
          throw new StudentManagementError(
            "INVALID_STUDENT",
            "Hồ sơ học sinh không có trường bằng cấp hoặc môn học.",
          );
        }

        if (
          params.emailNormalized !== undefined &&
          params.emailNormalized !== current.emailNormalized &&
          !current.emailEditable
        ) {
          throw new StudentManagementError(
            "EMAIL_LOCKED",
            current.emailLockedReason ??
              "Không thể sửa email sau khi đã bắt đầu hoặc hoàn tất cấp tài khoản.",
            {
              email:
                current.emailLockedReason ??
                "Không thể sửa email ở trạng thái tài khoản hiện tại.",
            },
          );
        }

        const changedFields: string[] = [];
        const sets: string[] = [];
        const values: unknown[] = [current.id];

        if (
          params.fullName !== undefined &&
          params.fullName !== current.fullName
        ) {
          values.push(params.fullName);
          sets.push(`full_name = $${values.length}`);
          changedFields.push("fullName");
        }
        if (
          params.birthYear !== undefined &&
          params.birthYear !== current.birthYear
        ) {
          values.push(params.birthYear);
          sets.push(`birth_year = $${values.length}`);
          changedFields.push("birthYear");
        }
        if (params.gender !== undefined && params.gender !== current.gender) {
          values.push(params.gender);
          sets.push(`gender = $${values.length}`);
          changedFields.push("gender");
        }
        if (
          params.email !== undefined &&
          params.emailNormalized !== undefined &&
          (params.emailNormalized !== current.emailNormalized ||
            params.email !== current.email)
        ) {
          values.push(params.email);
          sets.push(`email = $${values.length}`);
          values.push(params.emailNormalized);
          sets.push(`email_normalized = $${values.length}`);
          changedFields.push("email");
        }
        if (
          isTeacher &&
          params.qualification !== undefined &&
          params.qualification !== current.teacher?.qualification
        ) {
          values.push(params.qualification);
          sets.push(`teacher_qualification = $${values.length}`);
          changedFields.push("qualification");
        }
        if (
          isTeacher &&
          params.subject !== undefined &&
          params.subject !== current.teacher?.subject
        ) {
          values.push(params.subject);
          sets.push(`teacher_subject = $${values.length}`);
          changedFields.push("subject");
        }

        if (changedFields.length === 0) {
          await client.query("COMMIT");
          inTx = false;
          return current;
        }

        sets.push("revision = s.revision + 1");
        await client.query(
          `UPDATE public.thpt_students s
           SET ${sets.join(", ")}
           WHERE s.id = $1`,
          values,
        );

        await insertAuditLog(client, {
          action: "profile_updated",
          actorUserId: ctx.actor.id,
          studentId: current.id,
          status: "updated",
          metadata: { changedFields },
          now: params.now,
        });

        const updatedRes = await client.query<DbStudentRow>(
          `${STUDENT_SELECT} WHERE s.id = $1`,
          [current.id],
        );
        await client.query("COMMIT");
        inTx = false;
        return mapStudentRow(updatedRes.rows[0]!);
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        const mapped = mapPgConstraintError(error);
        if (mapped) throw mapped;
        throw error;
      } finally {
        client.release();
      }
    },

    async archiveStudentProfileTx(ctx, params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const precheckRes = await client.query<{
          class_name: string;
          school_year: string;
          teacher_qualification: string | null;
        }>(
          `SELECT class_name, school_year, teacher_qualification
           FROM public.thpt_students
           WHERE id = $1`,
          [params.studentId],
        );
        const precheck = precheckRes.rows[0];
        if (!precheck) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy hồ sơ cần lưu trữ.",
          );
        }

        let managedClassId: string | null = null;
        if (precheck.teacher_qualification === null) {
          const clsRes = await client.query<{ id: string }>(
            `SELECT id
             FROM public.thpt_classes
             WHERE class_code = $1
               AND school_year = $2
               AND roster_managed = true
               AND active = true`,
            [precheck.class_name, precheck.school_year],
          );
          if (clsRes.rows[0]) {
            managedClassId = clsRes.rows[0].id;
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
              `roster-class:${managedClassId}`,
            ]);
          }
        }

        const rowRes = await client.query<DbStudentRow>(
          `${STUDENT_SELECT} WHERE s.id = $1 FOR UPDATE OF s`,
          [params.studentId],
        );
        const row = rowRes.rows[0];
        if (!row) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy hồ sơ cần lưu trữ.",
          );
        }
        const current = mapStudentRow(row);
        if (current.status !== "active") {
          throw new StudentManagementError(
            "PROFILE_ARCHIVED",
            "Hồ sơ này đã được lưu trữ trước đó.",
          );
        }
        if (current.revision !== params.expectedRevision) {
          throw new StudentManagementError(
            "CONFLICT",
            "Hồ sơ vừa thay đổi ở phiên khác. Vui lòng tải lại trước khi lưu trữ.",
            undefined,
            { currentRevision: current.revision },
          );
        }

        if (current.className !== precheck.class_name && !current.teacher) {
          throw new StudentManagementError(
            "CONFLICT",
            "Lớp của học sinh vừa thay đổi đồng thời. Vui lòng tải lại và thử lại.",
          );
        }

        if (current.teacher) {
          const homeroomRes = await client.query<{
            class_id: string;
            class_code: string;
            school_year: string;
          }>(
            `SELECT ha.class_id, c.class_code, c.school_year
             FROM public.class_homeroom_assignments ha
             JOIN public.thpt_classes c ON c.id = ha.class_id
             WHERE ha.teacher_id = $1 AND c.active = true
             ORDER BY c.school_year DESC, c.class_code ASC
             FOR UPDATE OF ha`,
            [current.id],
          );
          if (homeroomRes.rows.length > 0) {
            const classes = homeroomRes.rows.map((r) => ({
              classId: r.class_id,
              classCode: r.class_code,
              schoolYear: r.school_year,
            }));
            throw new StudentManagementError(
              "TEACHER_HAS_HOMEROOM",
              `Không thể lưu trữ vì giáo viên đang chủ nhiệm lớp ${classes.map((c) => c.classCode).join(", ")}. Vui lòng đổi giáo viên chủ nhiệm trước.`,
              undefined,
              { classes },
            );
          }
        }

        const provRes = await client.query<{
          status: string;
          last_error_code: string | null;
          keycloak_subject: string | null;
        }>(
          `SELECT status, last_error_code, keycloak_subject
           FROM public.student_account_provisionings
           WHERE student_id = $1
           FOR UPDATE`,
          [current.id],
        );
        const provisioning = provRes.rows[0];
        const provStatus = provisioning?.status ?? null;
        if (
          current.accountProvisioningStatus === "provisioning" ||
          provStatus === "provisioning" ||
          (provStatus === "conflict" &&
            !isRecoverableEmailConflict(
              provStatus,
              provisioning?.last_error_code,
              provisioning?.keycloak_subject,
            )) ||
          (provStatus === "retry_required" && !current.userId)
        ) {
          throw new StudentManagementError(
            "ARCHIVE_BLOCKED_PROVISIONING",
            "Hồ sơ đang cấp tài khoản hoặc có kết quả chưa đối soát. Vui lòng hoàn tất đối soát trước khi lưu trữ.",
            undefined,
            {
              provisioningStatus:
                provStatus ?? current.accountProvisioningStatus,
            },
          );
        }

        let deactivatedUser: { issuer: string; subject: string } | undefined;
        try {
          const result = await client.query<{
            issuer: string;
            subject: string;
          }>(
            "SELECT issuer, subject FROM public.archive_thpt_profile_with_account($1, $2, $3, $4, $5)",
            [
              current.id,
              params.expectedRevision,
              ctx.actor.id,
              params.reason,
              params.now,
            ],
          );
          deactivatedUser = result.rows[0];
        } catch (err) {
          const pgCode =
            err && typeof err === "object" && "code" in err
              ? String(err.code)
              : "";
          if (pgCode === "42501") {
            throw new StudentManagementError(
              "CANNOT_ARCHIVE_PRIVILEGED_ACCOUNT",
              "Không thể lưu trữ chính tài khoản đang thao tác hoặc tài khoản có quyền quản trị.",
            );
          }
          if (pgCode === "40001") {
            throw new StudentManagementError(
              "CONFLICT",
              "Hồ sơ vừa thay đổi. Vui lòng tải lại.",
            );
          }
          if (pgCode === "23503") {
            throw new StudentManagementError(
              "TEACHER_HAS_HOMEROOM",
              "Giáo viên vẫn đang được phân công chủ nhiệm lớp.",
            );
          }
          if (pgCode === "22023") {
            throw new StudentManagementError(
              "PROFILE_ARCHIVED",
              "Hồ sơ đã lưu trữ hoặc lý do không hợp lệ.",
            );
          }
          throw err;
        }

        let deactivationJob: StoredDeactivationJob | null = null;
        if (current.userId && deactivatedUser) {
          const issuerMatches =
            deactivatedUser.issuer === params.expectedIssuer;
          const initialJobStatus = issuerMatches ? "pending" : "failed";
          const initialErrorCode = issuerMatches ? null : "ISSUER_MISMATCH";

          const deactRes = await client.query<DbDeactivationRow>(
            `INSERT INTO public.student_account_deactivations (
               student_id, user_id, target_issuer, keycloak_subject,
               status, requested_by, attempt_count, last_error_code,
               next_retry_at, created_at, updated_at
             ) VALUES (
               $1, $2, $3, $4, $5, $6, 0, $7, $8, $9, $9
             )
             RETURNING id, student_id, user_id, target_issuer, keycloak_subject,
                       status, requested_by, attempt_count, last_error_code,
                       next_retry_at, completed_at, created_at, updated_at`,
            [
              current.id,
              current.userId,
              deactivatedUser.issuer,
              deactivatedUser.subject,
              initialJobStatus,
              ctx.actor.id,
              initialErrorCode,
              issuerMatches ? params.now : null,
              params.now,
            ],
          );
          deactivationJob = mapDeactivationRow(deactRes.rows[0]!);

          await insertAuditLog(client, {
            action: issuerMatches
              ? "account_keycloak_lock_queued"
              : "account_keycloak_lock_failed",
            actorUserId: ctx.actor.id,
            studentId: current.id,
            status: initialJobStatus,
            errorCode: initialErrorCode,
            metadata: { userId: current.userId },
            now: params.now,
          });
        }

        const releasedClassCode =
          !current.teacher && managedClassId ? current.className : null;
        await insertAuditLog(client, {
          action: "profile_archived",
          actorUserId: ctx.actor.id,
          studentId: current.id,
          status: "archived",
          metadata: {
            releasedClassCode,
            hasLinkedAccount: Boolean(current.userId),
          },
          now: params.now,
        });

        const archivedRes = await client.query<DbStudentRow>(
          `${STUDENT_SELECT} WHERE s.id = $1`,
          [current.id],
        );
        await client.query("COMMIT");
        inTx = false;

        return {
          student: mapStudentRow(archivedRes.rows[0]!),
          releasedClassCode,
          deactivationJob,
        };
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async claimDeactivationJobTx(params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const jobRes = await client.query<DbDeactivationRow>(
          `SELECT id, student_id, user_id, target_issuer, keycloak_subject,
                  status, requested_by, attempt_count, last_error_code,
                  next_retry_at, completed_at, created_at, updated_at
           FROM public.student_account_deactivations
           WHERE student_id = $1
           FOR UPDATE`,
          [params.studentId],
        );
        const job = jobRes.rows[0];
        if (!job) {
          await client.query("COMMIT");
          inTx = false;
          return null;
        }
        if (job.status === "locked" || job.status === "failed") {
          await client.query("COMMIT");
          inTx = false;
          return null;
        }
        if (
          job.status === "processing" &&
          params.now.getTime() - new Date(job.updated_at).getTime() <
            params.staleAfterMs
        ) {
          await client.query("COMMIT");
          inTx = false;
          return null;
        }
        if (
          job.status !== "processing" &&
          job.next_retry_at &&
          new Date(job.next_retry_at).getTime() > params.now.getTime()
        ) {
          await client.query("COMMIT");
          inTx = false;
          return null;
        }

        const updatedRes = await client.query<DbDeactivationRow>(
          `UPDATE public.student_account_deactivations
           SET status = 'processing',
               attempt_count = attempt_count + 1,
               updated_at = $2
           WHERE id = $1
           RETURNING id, student_id, user_id, target_issuer, keycloak_subject,
                     status, requested_by, attempt_count, last_error_code,
                     next_retry_at, completed_at, created_at, updated_at`,
          [job.id, params.now],
        );
        await client.query("COMMIT");
        inTx = false;
        return mapDeactivationRow(updatedRes.rows[0]!);
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async markDeactivationJobOutcomeTx(params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;

        const safeCode = params.errorCode
          ? (sanitizeAuditErrorCode(params.errorCode) ?? "UNKNOWN_ERROR")
          : null;
        const updated = await client.query(
          `UPDATE public.student_account_deactivations
           SET status = $2,
               last_error_code = $3,
               next_retry_at = $4,
               completed_at = CASE WHEN $2 = 'locked' THEN $5 ELSE completed_at END,
               updated_at = $5
            WHERE id = $1 AND status = 'processing' AND attempt_count = $6`,
          [
            params.jobId,
            params.status,
            safeCode,
            params.nextRetryAt ?? null,
            params.now,
            params.attemptCount,
          ],
        );
        if (updated.rowCount === 0) {
          await client.query("COMMIT");
          inTx = false;
          return false;
        }

        const auditAction =
          params.status === "locked"
            ? "account_keycloak_locked"
            : params.status === "retry_required"
              ? "account_keycloak_lock_retry_required"
              : "account_keycloak_lock_failed";
        await insertAuditLog(client, {
          action: auditAction,
          actorUserId: params.actorUserId,
          studentId: params.studentId,
          status: params.status,
          errorCode: safeCode,
          metadata: { jobId: params.jobId },
          now: params.now,
        });

        await client.query("COMMIT");
        inTx = false;
        return true;
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async requeueDeactivationJobTx(ctx, params) {
      const client = await resolvePool(poolOrGetter).connect();
      let inTx = false;
      try {
        await client.query("BEGIN");
        inTx = true;
        await assertAdminInTx(client, ctx);

        const jobRes = await client.query<DbDeactivationRow>(
          `SELECT id, student_id, user_id, target_issuer, keycloak_subject,
                  status, requested_by, attempt_count, last_error_code,
                  next_retry_at, completed_at, created_at, updated_at
           FROM public.student_account_deactivations
           WHERE student_id = $1
           FOR UPDATE`,
          [params.studentId],
        );
        const job = jobRes.rows[0];
        if (!job || (params.jobId && job.id !== params.jobId)) {
          throw new StudentManagementError(
            "NOT_FOUND",
            "Không tìm thấy yêu cầu khóa tài khoản Keycloak cho hồ sơ này.",
          );
        }
        if (
          job.status === "locked" ||
          (job.status === "processing" &&
            params.now.getTime() - new Date(job.updated_at).getTime() <
              params.staleAfterMs)
        ) {
          await client.query("COMMIT");
          inTx = false;
          return mapDeactivationRow(job);
        }
        if (job.last_error_code === "ISSUER_MISMATCH") {
          throw new StudentManagementError(
            "KEYCLOAK_LOCK_INVALID_STATE",
            "Tài khoản thuộc realm khác với cấu hình máy chủ hiện tại nên không thể tự động khóa lại.",
          );
        }

        const updatedRes = await client.query<DbDeactivationRow>(
          `UPDATE public.student_account_deactivations
           SET status = 'pending',
               next_retry_at = $2,
               updated_at = $2
           WHERE id = $1
           RETURNING id, student_id, user_id, target_issuer, keycloak_subject,
                     status, requested_by, attempt_count, last_error_code,
                     next_retry_at, completed_at, created_at, updated_at`,
          [job.id, params.now],
        );
        await insertAuditLog(client, {
          action: "account_keycloak_lock_queued",
          actorUserId: ctx.actor.id,
          studentId: params.studentId,
          status: "requeued",
          metadata: { jobId: job.id },
          now: params.now,
        });

        await client.query("COMMIT");
        inTx = false;
        return mapDeactivationRow(updatedRes.rows[0]!);
      } catch (error) {
        if (inTx) {
          await client.query("ROLLBACK").catch(() => undefined);
        }
        throw error;
      } finally {
        client.release();
      }
    },

    async listDueDeactivationJobStudentIds(now, staleAfterMs, limit) {
      const { rows } = await resolvePool(poolOrGetter).query<{
        student_id: string;
      }>(
        `SELECT student_id
         FROM public.student_account_deactivations
          WHERE (status IN ('pending', 'retry_required')
                 AND (next_retry_at IS NULL OR next_retry_at <= $1))
             OR (status = 'processing' AND updated_at <= $3)
          ORDER BY CASE WHEN status = 'processing' THEN updated_at
                        ELSE COALESCE(next_retry_at, created_at) END ASC, id ASC
         LIMIT $2`,
        [now, limit, new Date(now.getTime() - staleAfterMs)],
      );
      return rows.map((r) => r.student_id);
    },
  };
}
