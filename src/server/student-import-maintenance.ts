import { readStudentStorageConfig } from "../modules/student-management/infrastructure/config.ts";
import { createPrivateAvatarStorage } from "../modules/student-management/infrastructure/file-storage.ts";
import { pruneStudentImportAvatars } from "../modules/student-management/infrastructure/import-cleanup.ts";
import { getPool } from "./db/pool.ts";

let started = false;

export function startStudentImportMaintenance(): void {
  if (
    started ||
    !process.env.DATABASE_URL ||
    !(
      process.env.STUDENT_IMPORT_STAGING_ROOT ||
      process.env.DOCUMENT_STORAGE_ROOT
    )
  )
    return;
  started = true;
  async function sweep() {
    try {
      const { importStagingRoot } = readStudentStorageConfig();
      await pruneStudentImportAvatars(
        getPool(),
        createPrivateAvatarStorage(importStagingRoot),
        new Date(),
      );
    } catch {
      console.error("Student import staging cleanup failed");
    } finally {
      setTimeout(sweep, 60_000).unref();
    }
  }
  setTimeout(sweep, 60_000).unref();
}
