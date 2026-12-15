import "server-only";
import type { RequestContext } from "../../contracts/identity.ts";
import type {
  TimetablePlanDto,
  TimetableViewDto,
} from "../../contracts/timetable.ts";
import { createPostgresTimetableStore } from "../../modules/timetable/infrastructure/postgres.ts";
import {
  cloneTimetableToDraft as cloneTimetableToDraftUseCase,
  generateTimetableDraft as generateTimetableDraftUseCase,
  getMyTimetable as getMyTimetableUseCase,
  getTimetablePlan as getTimetablePlanUseCase,
  publishTimetableDraft as publishTimetableDraftUseCase,
  saveTimetableDraft as saveTimetableDraftUseCase,
} from "../../modules/timetable/public.ts";
import { getPool } from "../db/pool.ts";

const defaultStore = createPostgresTimetableStore(() => getPool());

export function getTimetablePlan(
  ctx: RequestContext,
  input: { schoolYear?: unknown; term?: unknown },
): Promise<TimetablePlanDto> {
  return getTimetablePlanUseCase(ctx, input, { store: defaultStore });
}

export function saveTimetableDraft(
  ctx: RequestContext,
  input: {
    schoolYear?: unknown;
    term: unknown;
    expectedVersionId: unknown;
    expectedRevision: unknown;
    activeDays: unknown;
    periods: unknown;
    gradeSlots: unknown;
    quotas: unknown;
    lessons: unknown;
  },
): Promise<TimetablePlanDto> {
  return saveTimetableDraftUseCase(ctx, input, { store: defaultStore });
}

export function cloneTimetableToDraft(
  ctx: RequestContext,
  input: {
    schoolYear?: unknown;
    term: unknown;
    sourceVersionId: unknown;
    expectedVersionId: unknown;
    expectedRevision: unknown;
  },
): Promise<TimetablePlanDto> {
  return cloneTimetableToDraftUseCase(ctx, input, { store: defaultStore });
}

export function generateTimetableDraft(
  ctx: RequestContext,
  input: {
    schoolYear?: unknown;
    term: unknown;
    expectedVersionId: unknown;
    expectedRevision: unknown;
    maxNodes?: unknown;
  },
): Promise<TimetablePlanDto> {
  return generateTimetableDraftUseCase(ctx, input, { store: defaultStore });
}

export function publishTimetableDraft(
  ctx: RequestContext,
  input: {
    schoolYear?: unknown;
    term: unknown;
    expectedVersionId: unknown;
    expectedRevision: unknown;
  },
): Promise<TimetablePlanDto> {
  return publishTimetableDraftUseCase(ctx, input, { store: defaultStore });
}

export function getMyTimetable(
  ctx: RequestContext,
  term?: unknown,
): Promise<TimetableViewDto> {
  return getMyTimetableUseCase(ctx, term, { store: defaultStore });
}
