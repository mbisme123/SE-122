import { createPostgresIdentityStore } from "../src/modules/identity/infrastructure/postgres.ts";
import { purgeExpiredSessions } from "../src/modules/identity/public.ts";
import { closePool, getPool } from "../src/server/db/pool.ts";

try {
  const removed = await purgeExpiredSessions(
    new Date(),
    createPostgresIdentityStore(() => getPool()),
  );
  console.log(`Expired identity sessions removed: ${removed}`);
} catch {
  console.error(
    "Session cleanup failed; check the runtime database connection",
  );
  process.exitCode = 1;
} finally {
  await closePool();
}
