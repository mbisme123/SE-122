import { createHash } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  IMPORT_TTL_MS,
  MAX_AVATAR_BYTES,
  MAX_ZIP_BYTES,
  validateStudentFields,
  validateTeacherDetails,
  type StudentAvatarMediaType,
  type StudentImportBatchDto,
  type StudentImportPreviewRowDto,
} from "../../../contracts/students.ts";
import { parseStudentsCsv } from "../domain/csv.ts";
import {
  StudentAvatarCommitUnknownError,
  StudentManagementError,
} from "../domain/errors.ts";
import {
  buildImportPreviewAvatarUrl,
  normalizeAvatarArchivePath,
} from "../domain/rules.ts";
import type { ImageProcessor } from "../ports/image.ts";
import type { AvatarStorage } from "../ports/storage.ts";
import type {
  StoredImportBatch,
  StudentManagementStore,
} from "../ports/store.ts";
import type { ZipParser } from "../ports/zip.ts";
import { assertManageStudentsPermission } from "./shared.ts";

export interface ImportServiceDeps {
  store: StudentManagementStore;
  avatarStorage: AvatarStorage;
  stagingStorage: AvatarStorage;
  imageProcessor: ImageProcessor;
  zipParser: ZipParser;
}

function toImportBatchDto(batch: StoredImportBatch): StudentImportBatchDto {
  const rows: StudentImportPreviewRowDto[] = batch.rows.map((row) => ({
    ...(row.teacher ? { teacher: row.teacher } : {}),
    rowNumber: row.rowNumber,
    studentCode: row.studentCode,
    email: row.email,
    fullName: row.fullName,
    birthYear: row.birthYear,
    gender: row.gender,
    classCode: row.classCode,
    schoolYear: row.schoolYear,
    gradeLevel: row.gradeLevel,
    avatarFile: row.avatarFile,
    previewValid: row.previewValid,
    fieldErrors: row.fieldErrors,
    previewAvatarUrl:
      row.stagedAvatarKey && batch.status !== "completed"
        ? buildImportPreviewAvatarUrl(batch.id, row.rowNumber)
        : null,
    outcome: row.outcome,
    outcomeCode: row.outcomeCode,
    createdStudentId: row.createdStudentId,
  }));

  return {
    id: batch.id,
    status: batch.status,
    sourceFilename: batch.sourceFilename,
    totalRows: batch.totalRows,
    validRows: batch.validRows,
    invalidRows: batch.invalidRows,
    createdCount: batch.createdCount,
    alreadyExistsCount: batch.alreadyExistsCount,
    failedCount: batch.failedCount,
    expiresAt: batch.expiresAt.toISOString(),
    confirmedAt: batch.confirmedAt ? batch.confirmedAt.toISOString() : null,
    rows,
  };
}

async function cleanupStagedKeys(
  stagingStorage: AvatarStorage,
  keys: readonly (string | null)[],
): Promise<void> {
  await Promise.all(
    keys
      .filter((key): key is string => Boolean(key))
      .map((key) => stagingStorage.remove(key).catch(() => undefined)),
  );
}

export async function previewStudentImport(
  ctx: RequestContext,
  input: { filename: string; bytes: Uint8Array },
  deps: ImportServiceDeps,
): Promise<StudentImportBatchDto> {
  assertManageStudentsPermission(ctx);

  if (!input.bytes || input.bytes.byteLength === 0) {
    throw new StudentManagementError("INVALID_ZIP", "Tệp ZIP không được rỗng.");
  }
  if (input.bytes.byteLength > MAX_ZIP_BYTES) {
    throw new StudentManagementError(
      "ZIP_TOO_LARGE",
      "Tệp ZIP vượt quá giới hạn 25 MiB.",
    );
  }

  const zipSha256 = createHash("sha256").update(input.bytes).digest("hex");
  const parsedZip = deps.zipParser.parseStudentArchive(input.bytes);
  const csvRows = parseStudentsCsv(parsedZip.csvBytes);

  const [classes, managedStatuses] = await Promise.all([
    deps.store.listActiveClasses(),
    deps.store.listManagedClassStatuses(),
  ]);
  const classLookup = new Map(
    classes.map((c) => [`${c.schoolYear}\0${c.classCode}`, c]),
  );
  const managedLookup = new Map(
    managedStatuses.map((s) => [`${s.schoolYear}\0${s.classCode}`, s]),
  );
  const plannedAdditions = new Map<string, number>();

  const candidateCodes = csvRows
    .map((r) => r.student_code.normalize("NFC").trim())
    .filter(Boolean);
  const candidateEmails = csvRows
    .map((r) => r.email.normalize("NFC").trim().toLowerCase())
    .filter(Boolean);
  const existing = await deps.store.findExistingCodesAndEmails(
    candidateCodes,
    candidateEmails,
  );

  const seenCodes = new Set<string>();
  const seenEmails = new Set<string>();
  const stagedKeysCreated: string[] = [];

  try {
    const evaluatedRows: Parameters<
      StudentManagementStore["createImportBatchTx"]
    >[1]["rows"] = [];

    for (const rawRow of csvRows) {
      const fieldErrors: Record<string, string> = {};
      const teacher = rawRow.teacher && validateTeacherDetails(rawRow.teacher);
      if (teacher) Object.assign(fieldErrors, teacher.fieldErrors);
      const fieldsResult = validateStudentFields(
        {
          studentCode: rawRow.student_code,
          email: rawRow.email,
          fullName: rawRow.full_name,
          birthYear: rawRow.birth_year,
          gender: rawRow.gender,
          classCode: rawRow.class_code,
          schoolYear: rawRow.school_year,
        },
        { allowEmptyGender: true, now: ctx.now },
      );

      if (!fieldsResult.ok) {
        Object.assign(fieldErrors, fieldsResult.fieldErrors);
      }

      const trimmedCode = rawRow.student_code.normalize("NFC").trim();
      const normalizedEmail = rawRow.email
        .normalize("NFC")
        .trim()
        .toLowerCase();

      if (trimmedCode && !fieldErrors.student_code) {
        if (seenCodes.has(trimmedCode)) {
          fieldErrors.student_code = "Mã học sinh bị trùng trong cùng tệp ZIP.";
        } else if (existing.existingCodes.has(trimmedCode)) {
          fieldErrors.student_code = "Mã học sinh đã tồn tại trong hệ thống.";
        }
        seenCodes.add(trimmedCode);
      }

      if (normalizedEmail && !fieldErrors.email) {
        if (seenEmails.has(normalizedEmail)) {
          fieldErrors.email = "Email bị trùng trong cùng tệp ZIP.";
        } else if (existing.existingEmails.has(normalizedEmail)) {
          fieldErrors.email = "Email đã tồn tại trong hệ thống.";
        }
        seenEmails.add(normalizedEmail);
      }

      const trimmedClass = rawRow.class_code.normalize("NFC").trim();
      const trimmedYear = rawRow.school_year.trim();
      const classKey = `${trimmedYear}\0${trimmedClass}`;
      const matchedClass = classLookup.get(classKey);
      if (
        !fieldErrors.class_code &&
        !fieldErrors.school_year &&
        !matchedClass
      ) {
        fieldErrors.class_code =
          "Lớp và năm học không nằm trong danh mục đang sử dụng.";
      } else if (
        !rawRow.teacher &&
        matchedClass?.rosterManaged &&
        !fieldErrors.class_code
      ) {
        const managedStatus = managedLookup.get(classKey);
        if (!managedStatus?.hasHomeroomTeacher) {
          fieldErrors.class_code =
            "Phải lưu giáo viên chủ nhiệm cho lớp này trước khi thêm học sinh.";
        } else {
          const alreadyPlanned = plannedAdditions.get(classKey) ?? 0;
          if (
            managedStatus.activeStudentCount + alreadyPlanned >=
            managedStatus.maxCapacity
          ) {
            fieldErrors.class_code = `Lớp ${trimmedClass} đã đạt hoặc sẽ vượt sĩ số tối đa ${managedStatus.maxCapacity} học sinh.`;
          } else if (Object.keys(fieldErrors).length === 0) {
            plannedAdditions.set(classKey, alreadyPlanned + 1);
          }
        }
      }

      let stagedAvatarKey: string | null = null;
      let avatarMediaType: StudentAvatarMediaType | null = null;
      let avatarByteSize: number | null = null;
      let avatarSha256: string | null = null;
      const avatarPathCheck = normalizeAvatarArchivePath(rawRow.avatar_file);
      let normalizedAvatarPath = rawRow.avatar_file.trim();

      if (!avatarPathCheck.ok) {
        fieldErrors.avatar_file = avatarPathCheck.error;
      } else {
        normalizedAvatarPath = avatarPathCheck.value;
        const avatarBytes = parsedZip.avatarFiles.get(normalizedAvatarPath);
        if (!avatarBytes) {
          fieldErrors.avatar_file =
            "Không tìm thấy tệp ảnh tương ứng trong thư mục avatars/.";
        } else if (avatarBytes.byteLength === 0) {
          fieldErrors.avatar_file = "Tệp ảnh đại diện bị rỗng.";
        } else if (avatarBytes.byteLength > MAX_AVATAR_BYTES) {
          fieldErrors.avatar_file = "Ảnh đại diện vượt quá giới hạn 2 MiB.";
        } else {
          try {
            const processed = await deps.imageProcessor.processAvatar({
              bytes: avatarBytes,
            });
            stagedAvatarKey = await deps.stagingStorage.write(processed.bytes);
            stagedKeysCreated.push(stagedAvatarKey);
            avatarMediaType = processed.mediaType;
            avatarByteSize = processed.byteSize;
            avatarSha256 = processed.sha256;
          } catch {
            fieldErrors.avatar_file =
              "Tệp ảnh không hợp lệ hoặc không thể giải mã JPEG/PNG.";
          }
        }
      }

      const previewValid = Object.keys(fieldErrors).length === 0;
      const validValues = fieldsResult.ok ? fieldsResult.value : null;

      evaluatedRows.push({
        teacher: teacher?.value,
        rowNumber: rawRow.rowNumber,
        studentCode: validValues ? validValues.studentCode : trimmedCode,
        email: validValues
          ? validValues.email
          : rawRow.email.normalize("NFC").trim(),
        emailNormalized: validValues ? validValues.emailNormalized : null,
        fullName: validValues
          ? validValues.fullName
          : rawRow.full_name.normalize("NFC").trim(),
        birthYear: validValues ? validValues.birthYear : null,
        gender: validValues ? validValues.gender : null,
        classCode: validValues ? validValues.classCode : trimmedClass,
        schoolYear: validValues ? validValues.schoolYear : trimmedYear,
        gradeLevel: matchedClass ? matchedClass.gradeLevel : null,
        avatarFile: normalizedAvatarPath,
        stagedAvatarKey,
        avatarMediaType,
        avatarByteSize,
        avatarSha256,
        previewValid,
        fieldErrors,
        outcome: previewValid ? "pending" : "skipped_invalid",
      });
    }

    const validRows = evaluatedRows.filter((r) => r.previewValid).length;
    const invalidRows = evaluatedRows.length - validRows;
    const safeFilename =
      input.filename.normalize("NFC").trim().slice(0, 255) || "students.zip";

    const batch = await deps.store.createImportBatchTx(ctx, {
      sourceFilename: safeFilename,
      zipSha256,
      totalRows: evaluatedRows.length,
      validRows,
      invalidRows,
      expiresAt: new Date(ctx.now.getTime() + IMPORT_TTL_MS),
      now: ctx.now,
      rows: evaluatedRows,
    });

    return toImportBatchDto(batch);
  } catch (error) {
    await cleanupStagedKeys(deps.stagingStorage, stagedKeysCreated);
    throw error;
  }
}

export async function readStagedImportAvatar(
  ctx: RequestContext,
  batchId: string,
  rowNumber: number,
  deps: Pick<ImportServiceDeps, "store" | "stagingStorage">,
): Promise<{ bytes: Uint8Array; mediaType: StudentAvatarMediaType }> {
  assertManageStudentsPermission(ctx);
  const batch = await deps.store.getImportBatchForAdmin(batchId, ctx.actor.id);
  if (!batch) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy phiên xem trước nhập học sinh.",
    );
  }
  if (batch.status === "expired" || batch.expiresAt <= ctx.now) {
    const keys = await deps.store.markImportBatchExpiredTx(ctx, batch.id);
    await cleanupStagedKeys(deps.stagingStorage, keys);
    throw new StudentManagementError(
      "IMPORT_EXPIRED",
      "Phiên xem trước đã hết hạn sau 30 phút. Vui lòng tải lại tệp ZIP.",
    );
  }
  if (batch.status === "completed") {
    throw new StudentManagementError(
      "IMPORT_INVALID_STATE",
      "Phiên nhập đã hoàn tất và ảnh tạm đã được dọn.",
    );
  }
  const row = batch.rows.find((r) => r.rowNumber === rowNumber);
  if (!row || !row.stagedAvatarKey || !row.avatarMediaType) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy ảnh xem trước cho dòng này.",
    );
  }
  const bytes = await deps.stagingStorage.read(row.stagedAvatarKey);
  return { bytes, mediaType: row.avatarMediaType };
}

export async function confirmStudentImport(
  ctx: RequestContext,
  batchId: string,
  deps: Pick<ImportServiceDeps, "store" | "avatarStorage" | "stagingStorage">,
): Promise<StudentImportBatchDto> {
  assertManageStudentsPermission(ctx);

  const existing = await deps.store.getImportBatchForAdmin(
    batchId,
    ctx.actor.id,
  );
  if (!existing) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy phiên nhập học sinh.",
    );
  }
  if (existing.status === "completed") {
    return toImportBatchDto(existing);
  }
  if (existing.status === "expired" || existing.expiresAt <= ctx.now) {
    const keys = await deps.store.markImportBatchExpiredTx(ctx, existing.id);
    await cleanupStagedKeys(deps.stagingStorage, keys);
    throw new StudentManagementError(
      "IMPORT_EXPIRED",
      "Phiên xem trước đã hết hạn. Vui lòng tải lại tệp ZIP.",
    );
  }

  const locked = await deps.store.markImportBatchConfirming(ctx, batchId);
  if (!locked) {
    throw new StudentManagementError(
      "NOT_FOUND",
      "Không tìm thấy phiên nhập học sinh.",
    );
  }
  if (locked.status === "completed") {
    return toImportBatchDto(locked);
  }

  for (const row of locked.rows) {
    if (!row.previewValid || row.outcome !== "pending") {
      continue;
    }
    if (!row.stagedAvatarKey) {
      throw new StudentManagementError(
        "DEPENDENCY_UNAVAILABLE",
        "Thiếu ảnh tạm của dòng nhập. Vui lòng kiểm tra lại tệp ZIP.",
      );
    }

    let permanentKey: string | null = null;
    try {
      const stagedBytes = await deps.stagingStorage.read(row.stagedAvatarKey);
      permanentKey = await deps.avatarStorage.write(stagedBytes);
      const outcome = await deps.store.confirmSingleImportRowTx(ctx, {
        batchId: locked.id,
        rowNumber: row.rowNumber,
        permanentAvatarKey: permanentKey,
        now: ctx.now,
      });
      if (!outcome.usedPermanentKey) {
        await deps.avatarStorage.remove(permanentKey).catch(() => undefined);
      }
    } catch (error) {
      if (permanentKey && !(error instanceof StudentAvatarCommitUnknownError)) {
        await deps.avatarStorage.remove(permanentKey).catch(() => undefined);
      }
      if (!(
        error instanceof StudentManagementError && error.code === "FORBIDDEN"
      )) {
        const current = await deps.store
          .getImportBatchForAdmin(batchId, ctx.actor.id)
          .catch(() => null);
        if (current?.status === "completed") return toImportBatchDto(current);
      }
      throw error;
    }
  }

  const completed = await deps.store.completeImportBatchTx(
    ctx,
    locked.id,
    ctx.now,
  );
  await cleanupStagedKeys(
    deps.stagingStorage,
    completed.rows.map((r) => r.stagedAvatarKey),
  );
  return toImportBatchDto(completed);
}
