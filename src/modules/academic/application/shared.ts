import type { RequestContext } from "../../../contracts/identity.ts";
import { AcademicError } from "../domain/errors.ts";
import { resolveAcademicReferenceAt } from "../domain/eligibility.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function assertStudentActor(ctx: RequestContext): string {
  if (
    !ctx ||
    !ctx.actor ||
    typeof ctx.actor.id !== "string" ||
    !UUID_RE.test(ctx.actor.id) ||
    ctx.actor.role !== "student" ||
    typeof ctx.sessionBindingHash !== "string" ||
    !ctx.sessionBindingHash.trim() ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new AcademicError("FORBIDDEN");
  }
  return ctx.actor.id;
}

export function resolveReferenceAtOrThrow(
  fallbackNow: Date,
  env: Record<string, string | undefined>,
): Date {
  try {
    return resolveAcademicReferenceAt(fallbackNow, env);
  } catch (cause) {
    throw new AcademicError("DEPENDENCY_UNAVAILABLE", undefined, { cause });
  }
}
