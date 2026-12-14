import type { RequestContext } from "../../../contracts/identity.ts";
import {
  normalizeArchiveOrRemovalReason,
  type ArchiveStudentProfileResultDto,
  type KeycloakDeactivationRetryResultDto,
  type KeycloakLockStatus,
  type StudentRecordDto,
} from "../../../contracts/students.ts";
import { StudentManagementError } from "../domain/errors.ts";
import { toStudentRecordDto } from "../domain/rules.ts";
import type { KeycloakProvisioner } from "../ports/keycloak.ts";
import type {
  StoredStudentRow,
  StudentManagementStore,
} from "../ports/store.ts";
import { assertManageStudentsPermission } from "./shared.ts";

export interface DeactivationServiceDeps {
  store: StudentManagementStore;
  keycloak: KeycloakProvisioner;
}

const DEACTIVATION_LOCK_STALE_MS = 2 * 60 * 1000;

function toDto(row: StoredStudentRow): StudentRecordDto {
  return toStudentRecordDto({
    ...row,
    createdAt: row.createdAt.toISOString(),
    avatarLockedAt: row.avatarLockedAt
      ? row.avatarLockedAt.toISOString()
      : null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
  });
}

function nextBackoffDate(now: Date, attemptCount: number): Date {
  const delayMs = Math.min(
    30 * 60_000,
    15_000 * Math.pow(2, Math.max(0, attemptCount - 1)),
  );
  return new Date(now.getTime() + delayMs);
}

export async function processKeycloakDeactivationJob(
  studentId: string,
  actorUserId: string | undefined,
  deps: DeactivationServiceDeps,
  now: Date = new Date(),
): Promise<KeycloakLockStatus> {
  const claimed = await deps.store.claimDeactivationJobTx({
    studentId,
    staleAfterMs: DEACTIVATION_LOCK_STALE_MS,
    now,
  });
  if (!claimed) {
    const fresh = await deps.store.findStudentById(studentId);
    return fresh?.keycloakLockStatus ?? "not_applicable";
  }
  const effectiveActorId = actorUserId ?? claimed.requestedBy;
  const { id: jobId, attemptCount } = claimed;
  async function finish(
    status: "locked" | "retry_required" | "failed",
    errorCode: string | null,
  ): Promise<KeycloakLockStatus> {
    const completedAt = new Date();
    const applied = await deps.store.markDeactivationJobOutcomeTx({
      jobId,
      attemptCount,
      studentId,
      actorUserId: effectiveActorId,
      status,
      errorCode,
      nextRetryAt:
        status === "retry_required"
          ? nextBackoffDate(completedAt, attemptCount)
          : null,
      now: completedAt,
    });
    if (applied) return status;
    return (
      (await deps.store.findStudentById(studentId))?.keycloakLockStatus ??
      "not_applicable"
    );
  }

  if (claimed.targetIssuer !== deps.keycloak.issuer) {
    return finish("failed", "ISSUER_MISMATCH");
  }

  try {
    const existing = await deps.keycloak.findUserById(claimed.keycloakSubject);
    if (!existing) {
      return finish("failed", "KEYCLOAK_USER_NOT_FOUND");
    }

    if (existing.enabled !== false) {
      const disableResult = await deps.keycloak.disableUser(
        claimed.keycloakSubject,
      );
      if (disableResult === "not_found") {
        return finish("failed", "KEYCLOAK_USER_NOT_FOUND");
      }
      const verified = await deps.keycloak.findUserById(
        claimed.keycloakSubject,
      );
      if (!verified || verified.enabled !== false) {
        throw new StudentManagementError("KEYCLOAK_UNAVAILABLE");
      }
    }

    const logout = await deps.keycloak.logoutUserSessions(
      claimed.keycloakSubject,
    );
    if (logout === "not_found")
      return finish("failed", "KEYCLOAK_USER_NOT_FOUND");
  } catch (err) {
    const errCode =
      err instanceof StudentManagementError ? err.code : "KEYCLOAK_UNAVAILABLE";
    return finish("retry_required", errCode);
  }
  return finish("locked", null);
}

export async function archiveStudentProfile(
  ctx: RequestContext,
  input: {
    studentId: string;
    expectedRevision: number;
    reason: unknown;
  },
  deps: {
    store: StudentManagementStore;
    expectedIssuer: string;
    getKeycloak(): KeycloakProvisioner | undefined;
  },
): Promise<ArchiveStudentProfileResultDto> {
  assertManageStudentsPermission(ctx);

  const checkedReason = normalizeArchiveOrRemovalReason(
    input.reason,
    "Lý do lưu trữ",
  );
  if (!checkedReason.ok) {
    throw new StudentManagementError("INVALID_STUDENT", checkedReason.error, {
      reason: checkedReason.error,
    });
  }

  const archived = await deps.store.archiveStudentProfileTx(ctx, {
    studentId: input.studentId,
    expectedRevision: input.expectedRevision,
    reason: checkedReason.value,
    expectedIssuer: deps.expectedIssuer,
    now: ctx.now,
  });

  if (
    archived.deactivationJob &&
    archived.deactivationJob.status === "pending"
  ) {
    const keycloak = deps.getKeycloak();
    if (keycloak) {
      await processKeycloakDeactivationJob(
        archived.student.id,
        ctx.actor.id,
        { store: deps.store, keycloak },
        new Date(),
      );
      const refreshed = await deps.store.findStudentById(archived.student.id);
      if (refreshed) {
        return {
          student: toDto(refreshed),
          keycloakLockStatus: refreshed.keycloakLockStatus,
          releasedClassCode: archived.releasedClassCode,
        };
      }
    }
  }

  return {
    student: toDto(archived.student),
    keycloakLockStatus: archived.student.keycloakLockStatus,
    releasedClassCode: archived.releasedClassCode,
  };
}

export async function retryKeycloakDeactivation(
  ctx: RequestContext,
  input: {
    studentId: string;
    jobId?: string;
  },
  deps: DeactivationServiceDeps,
): Promise<KeycloakDeactivationRetryResultDto> {
  assertManageStudentsPermission(ctx);

  const job = await deps.store.requeueDeactivationJobTx(ctx, {
    studentId: input.studentId,
    jobId: input.jobId,
    staleAfterMs: DEACTIVATION_LOCK_STALE_MS,
    now: ctx.now,
  });

  if (job.status === "pending") {
    await processKeycloakDeactivationJob(
      input.studentId,
      ctx.actor.id,
      deps,
      new Date(),
    );
  }

  const refreshed = await deps.store.findStudentById(input.studentId);
  if (!refreshed) {
    throw new StudentManagementError("NOT_FOUND", "Không tìm thấy hồ sơ.");
  }

  return {
    student: toDto(refreshed),
    keycloakLockStatus: refreshed.keycloakLockStatus,
  };
}

export async function processPendingKeycloakDeactivations(
  actorUserId: string | undefined,
  deps: DeactivationServiceDeps,
  limit = 25,
): Promise<{
  processed: number;
  locked: number;
  retryRequired: number;
  failed: number;
}> {
  const now = new Date();
  const studentIds = await deps.store.listDueDeactivationJobStudentIds(
    now,
    DEACTIVATION_LOCK_STALE_MS,
    limit,
  );
  let locked = 0;
  let retryRequired = 0;
  let failed = 0;

  for (const studentId of studentIds) {
    const status = await processKeycloakDeactivationJob(
      studentId,
      actorUserId,
      deps,
      new Date(),
    );
    if (status === "locked") locked += 1;
    else if (status === "retry_required") retryRequired += 1;
    else if (status === "failed") failed += 1;
  }

  return {
    processed: studentIds.length,
    locked,
    retryRequired,
    failed,
  };
}
