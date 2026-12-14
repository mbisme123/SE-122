import type { RequestContext } from "../../../contracts/identity.ts";
import {
  MAX_ZIP_ROWS,
  type BatchProvisionAccountItemDto,
  type BatchProvisionAccountsResultDto,
  type ProvisionAccountResultDto,
} from "../../../contracts/students.ts";
import { StudentManagementError } from "../domain/errors.ts";
import { splitVietnameseName } from "../domain/rules.ts";
import type {
  KeycloakProvisioner,
  KeycloakUserRecord,
} from "../ports/keycloak.ts";
import type { StudentManagementStore } from "../ports/store.ts";
import { assertManageStudentsPermission } from "./shared.ts";

export interface ProvisioningServiceDeps {
  store: StudentManagementStore;
  keycloak: KeycloakProvisioner;
  temporaryPassword?: string;
}

const DEFAULT_LAB_TEMP_PASSWORD = "123456";
const PROVISIONING_LOCK_STALE_MS = 2 * 60 * 1000;

function matchesOurOperation(
  record: KeycloakUserRecord,
  studentId: string,
  operationId: string,
): boolean {
  const sid = record.attributes.doan2_t23_student_id ?? [];
  const oid = record.attributes.doan2_t23_operation_id ?? [];
  return sid.includes(studentId) && oid.includes(operationId);
}

export async function provisionStudentAccount(
  ctx: RequestContext,
  studentId: string,
  deps: ProvisioningServiceDeps,
): Promise<ProvisionAccountResultDto> {
  assertManageStudentsPermission(ctx);

  const begin = await deps.store.beginAccountProvisioningTx(ctx, {
    studentId,
    targetIssuer: deps.keycloak.issuer,
    staleAfterMs: PROVISIONING_LOCK_STALE_MS,
  });

  if (begin.kind === "already_provisioned") {
    return {
      studentId: begin.student.id,
      status: "provisioned",
      alreadyProvisioned: true,
      userId: begin.userId,
    };
  }

  const { student, provisioning } = begin;
  const emailNormalized = student.emailNormalized;
  if (!emailNormalized) {
    throw new StudentManagementError(
      "INVALID_STUDENT",
      "Hồ sơ học sinh chưa có email để cấp tài khoản.",
    );
  }

  const { firstName, lastName } = splitVietnameseName(student.fullName);
  const temporaryPassword = deps.temporaryPassword ?? DEFAULT_LAB_TEMP_PASSWORD;
  const role = student.teacher ? "teacher" : "student";

  let keycloakSubject = provisioning.keycloakSubject;
  try {
    if (keycloakSubject) {
      const byId = await deps.keycloak.findUserById(keycloakSubject);
      if (
        !byId ||
        !matchesOurOperation(byId, student.id, provisioning.operationId)
      ) {
        keycloakSubject = null;
      }
    }

    if (!keycloakSubject) {
      const existingByEmail =
        await deps.keycloak.findUserByEmailOrUsername(emailNormalized);
      if (existingByEmail) {
        if (
          matchesOurOperation(
            existingByEmail,
            student.id,
            provisioning.operationId,
          )
        ) {
          keycloakSubject = existingByEmail.id;
        } else {
          await deps.store.markAccountProvisioningRetryOrConflict(ctx, {
            studentId: student.id,
            operationId: provisioning.operationId,
            attemptCount: provisioning.attemptCount,
            status: "conflict",
            errorCode: "EMAIL_CONFLICT",
            now: ctx.now,
          });
          throw new StudentManagementError(
            "EMAIL_CONFLICT",
            "Email này đã tồn tại trên Keycloak. Hãy kiểm tra tài khoản trùng hoặc sửa email nếu hồ sơ cho phép.",
          );
        }
      }
    }

    if (!keycloakSubject) {
      try {
        const created = await deps.keycloak.createStudentUser({
          emailNormalized,
          firstName,
          lastName,
          temporaryPassword,
          studentId: student.id,
          operationId: provisioning.operationId,
          role,
        });
        keycloakSubject = created.subject;
      } catch (createError) {
        if (
          createError instanceof StudentManagementError &&
          createError.code === "EMAIL_CONFLICT"
        ) {
          const raced =
            await deps.keycloak.findUserByEmailOrUsername(emailNormalized);
          if (
            raced &&
            matchesOurOperation(raced, student.id, provisioning.operationId)
          ) {
            keycloakSubject = raced.id;
          } else {
            await deps.store.markAccountProvisioningRetryOrConflict(ctx, {
              studentId: student.id,
              operationId: provisioning.operationId,
              attemptCount: provisioning.attemptCount,
              status: "conflict",
              errorCode: "EMAIL_CONFLICT",
              now: ctx.now,
            });
            throw new StudentManagementError(
              "EMAIL_CONFLICT",
              "Email này đã tồn tại trên Keycloak. Hãy kiểm tra tài khoản trùng hoặc sửa email nếu hồ sơ cho phép.",
            );
          }
        } else {
          throw createError;
        }
      }
    }

    await deps.store.checkpointProvisioningKeycloakSubject(
      student.id,
      provisioning.operationId,
      provisioning.attemptCount,
      keycloakSubject,
      new Date(),
    );

    await deps.keycloak.ensureAdmissionRoleAssigned(keycloakSubject, role);
  } catch (error) {
    if (
      error instanceof StudentManagementError &&
      (error.code === "EMAIL_CONFLICT" ||
        error.code === "PROVISIONING_IN_PROGRESS")
    ) {
      throw error;
    }
    const errorCode =
      error instanceof StudentManagementError
        ? error.code
        : "KEYCLOAK_UNAVAILABLE";
    await deps.store
      .markAccountProvisioningRetryOrConflict(ctx, {
        studentId: student.id,
        operationId: provisioning.operationId,
        attemptCount: provisioning.attemptCount,
        status: "retry_required",
        errorCode,
        keycloakSubject,
        now: ctx.now,
      })
      .catch(() => undefined);
    throw new StudentManagementError(
      "KEYCLOAK_UNAVAILABLE",
      "Không thể hoàn tất cấp tài khoản trên Keycloak. Vui lòng thử lại sau.",
    );
  }

  try {
    const completed = await deps.store.completeAccountProvisioningTx(ctx, {
      studentId: student.id,
      operationId: provisioning.operationId,
      attemptCount: provisioning.attemptCount,
      issuer: deps.keycloak.issuer,
      keycloakSubject,
      displayName: student.fullName,
      role,
      now: ctx.now,
    });
    return {
      studentId: completed.studentId,
      status: "provisioned",
      alreadyProvisioned: false,
      userId: completed.userId,
    };
  } catch (error) {
    if (
      error instanceof StudentManagementError &&
      (error.code === "FORBIDDEN" ||
        error.code === "EMAIL_CONFLICT" ||
        error.code === "PROVISIONING_IN_PROGRESS")
    ) {
      throw error;
    }
    await deps.store
      .markAccountProvisioningRetryOrConflict(ctx, {
        studentId: student.id,
        operationId: provisioning.operationId,
        attemptCount: provisioning.attemptCount,
        status: "retry_required",
        errorCode: "DB_LINK_FAILED",
        keycloakSubject,
        now: ctx.now,
      })
      .catch(() => undefined);
    throw new StudentManagementError(
      "DEPENDENCY_UNAVAILABLE",
      "Đã tạo tài khoản định danh nhưng chưa lưu được liên kết cơ sở dữ liệu. Hãy nhấn thử lại để đối soát.",
    );
  }
}

export async function provisionStudentAccountsBatch(
  ctx: RequestContext,
  studentIds: readonly string[],
  deps: ProvisioningServiceDeps,
): Promise<BatchProvisionAccountsResultDto> {
  assertManageStudentsPermission(ctx);

  const uniqueIds = Array.from(new Set(studentIds));
  if (uniqueIds.length === 0 || uniqueIds.length > MAX_ZIP_ROWS) {
    throw new StudentManagementError(
      "INVALID_STUDENT",
      `Danh sách cấp tài khoản phải có từ 1 đến ${MAX_ZIP_ROWS} học sinh.`,
    );
  }

  const results: BatchProvisionAccountItemDto[] = [];
  let provisionedCount = 0;
  let alreadyProvisionedCount = 0;
  let conflictCount = 0;
  let retryRequiredCount = 0;
  let failedCount = 0;

  for (const studentId of uniqueIds) {
    try {
      const res = await provisionStudentAccount(ctx, studentId, deps);
      if (res.alreadyProvisioned) {
        alreadyProvisionedCount += 1;
        results.push({
          studentId,
          outcome: "already_provisioned",
          code: null,
          userId: res.userId,
        });
      } else {
        provisionedCount += 1;
        results.push({
          studentId,
          outcome: "provisioned",
          code: null,
          userId: res.userId,
        });
      }
    } catch (error) {
      if (error instanceof StudentManagementError) {
        if (error.code === "FORBIDDEN") {
          throw error;
        }
        if (error.code === "NOT_FOUND") {
          failedCount += 1;
          results.push({
            studentId,
            outcome: "not_found",
            code: error.code,
            userId: null,
          });
          continue;
        }
        if (error.code === "EMAIL_CONFLICT") {
          conflictCount += 1;
          results.push({
            studentId,
            outcome: "conflict",
            code: error.code,
            userId: null,
          });
          continue;
        }
        retryRequiredCount += 1;
        results.push({
          studentId,
          outcome: "retry_required",
          code: error.code,
          userId: null,
        });
        continue;
      }
      retryRequiredCount += 1;
      results.push({
        studentId,
        outcome: "retry_required",
        code: "KEYCLOAK_UNAVAILABLE",
        userId: null,
      });
    }
  }

  return {
    total: uniqueIds.length,
    provisionedCount,
    alreadyProvisionedCount,
    conflictCount,
    retryRequiredCount,
    failedCount,
    results,
  };
}
