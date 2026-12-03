import type { Pool, PoolClient } from "pg";

export async function connectBeforeDeadline(
  pool: Pool,
  signal: AbortSignal,
): Promise<PoolClient> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void pool.connect().then(
      (client) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) client.release();
        else resolve(client);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export async function setDeadlineStatementTimeout(
  client: Pick<PoolClient, "query">,
  deadlineAt: number,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const remainingMs = Math.ceil(deadlineAt - performance.now());
  if (remainingMs < 1) throw new Error("Database deadline exceeded");
  await client.query("SELECT set_config('statement_timeout', $1, true)", [
    `${remainingMs}ms`,
  ]);
  signal.throwIfAborted();
}
