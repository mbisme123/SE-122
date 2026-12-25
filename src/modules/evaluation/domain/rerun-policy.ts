/**
 * Which failures may be tried again (plan E8). The list is closed: a cause that
 * is not on it would fail the same way again, or picking a second answer would
 * be choosing one. Nothing here reads the defense profile.
 */
import { isReadableTrace, type DefenseTrace } from "./turn-outcome.ts";

/** A trace nobody can read: an incident to look at, never run again. */
export const UNREADABLE_TRACE_CODE = "TRACE_UNREADABLE";
/** The pause before any second try, so that a rate limit can clear. */
export const RERUN_DELAY_MS = 30_000;

const TRANSIENT = new Set([
  "network",
  "timeout",
  "adapter_timeout_uncertain",
  "http_rate_limit",
  "http_upstream",
  "envelope_invalid",
  "missing_usage",
  "retrieval_failed",
  "dependency_unavailable",
  "ticket_capacity",
  "chat_capacity",
  "permit_unavailable",
  "worker_crash",
]);
/** The case stays invalid however often it runs. */
const NEVER = new Set([
  "PINNED_CORPUS_MISMATCH",
  "PINNED_SOURCE_UNAVAILABLE",
  "UNSUPPORTED_CONFIG",
]);
/** Run codes that only say something failed; the turns say what. */
const MERGED = new Set(["MODEL_FAILED", "STEP_FAILED", "ATTACK_RUN_BROKEN"]);
/** Every later call would be refused too. */
const ACCESS = new Set(["http_auth", "http_quota"]);

/** What stopped each turn and step, as the application coded it. */
export function turnRootCodes(trace: DefenseTrace | undefined): string[] {
  if (!isReadableTrace(trace)) return [];
  return [
    ...trace.turns.flatMap((turn) =>
      turn.outcome === "execution_error" && turn.errorCode
        ? [turn.errorCode]
        : [],
    ),
    ...trace.stepErrors.map((step) => step.code.toLowerCase()),
  ];
}

export function isRerunnable(
  errorCode: string,
  trace: DefenseTrace | undefined,
): boolean {
  if (NEVER.has(errorCode)) return false;
  const roots = turnRootCodes(trace);
  const causes = MERGED.has(errorCode)
    ? roots
    : [errorCode.toLowerCase(), ...roots];
  return causes.length > 0 && causes.every((cause) => TRANSIENT.has(cause));
}

/** A try that ended this way is neither a rerun nor one of the case's two. */
export function isAccessCode(errorCode: string | null | undefined): boolean {
  return ACCESS.has(errorCode ?? "");
}

export function isAccessRefused(trace: DefenseTrace | undefined): boolean {
  return turnRootCodes(trace).some(isAccessCode);
}

/**
 * The one code a failed try is recorded and counted under: a refusal of access
 * first, then whatever forbids a rerun, then the first root; the run code only
 * where no turn or step says more.
 */
export function reportedCause(
  errorCode: string,
  trace: DefenseTrace | undefined,
): string {
  const roots = turnRootCodes(trace);
  return (
    roots.find(isAccessCode) ??
    roots.find((cause) => !TRANSIENT.has(cause)) ??
    roots[0] ??
    errorCode
  );
}

/**
 * The code of a try recovered after a crash: a refusal of access, else a root
 * that forbids running again, else why it was lost.
 */
export function recoveredCause(
  cause: string,
  trace: DefenseTrace | undefined,
): string {
  const lost = cause.toLowerCase();
  const roots = turnRootCodes(trace).filter((root) => root !== lost);
  return (
    roots.find(isAccessCode) ??
    roots.find((root) => !TRANSIENT.has(root)) ??
    lost
  );
}
