import { GRADEBOOK_SCHOOL_YEAR } from "../../../contracts/grades.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { TimetableViewDto } from "../../../contracts/timetable.ts";
import { TimetableError } from "../domain/errors.ts";
import { parseTimetableTerm } from "../domain/rules.ts";
import type { TimetableStore } from "../ports/store.ts";

export interface TimetableViewDeps {
  store: TimetableStore;
}

export async function getMyTimetable(
  ctx: RequestContext,
  termInput: unknown,
  deps: TimetableViewDeps,
): Promise<TimetableViewDto> {
  if (ctx.actor.role !== "student" && ctx.actor.role !== "teacher") {
    throw new TimetableError(
      "FORBIDDEN",
      "Chỉ tài khoản học sinh hoặc giáo viên mới có thời khóa biểu cá nhân.",
    );
  }
  const term = termInput === undefined ? 1 : parseTimetableTerm(termInput);
  return deps.store.getMyTimetable(ctx, {
    schoolYear: GRADEBOOK_SCHOOL_YEAR,
    term,
  });
}
