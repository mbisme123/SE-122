import { Pool } from "pg";
import { pruneExpiredUnconsumedConfirmations } from "../src/server/advisory-tickets.ts";

const connectionString = process.env.MIGRATION_DATABASE_URL;
if (!connectionString) throw new Error("MIGRATION_DATABASE_URL is required");
const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
try {
  const removed = await pruneExpiredUnconsumedConfirmations(pool, new Date());
  console.log(`Expired unconsumed ticket confirmations removed: ${removed}`);
} catch {
  console.error(
    "Confirmation cleanup failed; check the migration database connection",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
