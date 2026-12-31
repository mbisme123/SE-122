import { TESTGEN_LIMITS } from "../../contracts/test-generation.ts";

function whole(
  env: Record<string, string | undefined>,
  name: string,
  max: number,
): number | null {
  const raw = env[name]?.trim();
  if (!raw) return null;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) > max)
    throw new Error(`Invalid ${name}: a whole number up to ${max}`);
  return Number(raw);
}

/**
 * The daily setting can only lower the fixed ceiling. The total setting caps
 * every call kept in one database, across days; unset means no such cap.
 */
export function readTestGenerationLimits(
  env: Record<string, string | undefined> = process.env,
): { daily: number; total: number | null } {
  return {
    daily:
      whole(env, "DOAN2_TESTGEN_DAILY_CALLS", TESTGEN_LIMITS.callsPerDay) ??
      TESTGEN_LIMITS.callsPerDay,
    total: whole(env, "DOAN2_TESTGEN_TOTAL_CALLS", 999_999_999),
  };
}

/**
 * Called when the server starts. Next keeps listening after a failed start-up
 * hook and answers every request with 500, so the process is ended instead.
 */
export function requireTestGenerationLimits(): void {
  try {
    readTestGenerationLimits();
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
