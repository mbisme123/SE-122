import { closePool } from "../src/server/db/pool.ts";
import { purgeExpiredSessions } from "../src/server/identity-access.ts";

try {
  const removed = await purgeExpiredSessions(new Date());
  console.log(`Expired identity sessions removed: ${removed}`);
} catch {
  console.error(
    "Session cleanup failed; check the runtime database connection",
  );
  process.exitCode = 1;
} finally {
  await closePool();
}
