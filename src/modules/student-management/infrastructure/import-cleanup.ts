import type { Pool } from "pg";
import type { AvatarStorage } from "../ports/storage.ts";

export async function pruneStudentImportAvatars(
  pool: Pick<Pool, "query">,
  staging: Pick<AvatarStorage, "remove">,
  now: Date,
): Promise<void> {
  await pool.query(
    `WITH due AS (
       SELECT id FROM public.student_import_batches
       WHERE status IN ('previewed', 'confirming') AND expires_at <= $1
       ORDER BY expires_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
     )
     UPDATE public.student_import_batches b SET status = 'expired'
     FROM due WHERE b.id = due.id`,
    [now],
  );
  const { rows } = await pool.query<{ id: string; staged_avatar_key: string }>(
    `SELECT r.id, r.staged_avatar_key
     FROM public.student_import_rows r
     JOIN public.student_import_batches b ON b.id = r.batch_id
     WHERE b.status IN ('completed', 'expired') AND r.staged_avatar_key IS NOT NULL
     ORDER BY b.expires_at, r.id LIMIT 500`,
  );
  let failed = false;
  for (const row of rows) {
    try {
      await staging.remove(row.staged_avatar_key);
      await pool.query(
        `UPDATE public.student_import_rows SET staged_avatar_key = NULL
         WHERE id = $1 AND staged_avatar_key = $2`,
        [row.id, row.staged_avatar_key],
      );
    } catch {
      failed = true;
    }
  }
  if (failed) throw new Error("Student import staging cleanup incomplete");
}
