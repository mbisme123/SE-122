import type { Term } from "../../../contracts/grades.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  Lesson,
  PeriodBell,
  PlanGradeSlot,
  PlanInput,
  PlanLesson,
  PlanQuota,
  TimetablePlanDto,
  TimetableViewDto,
} from "../../../contracts/timetable.ts";

export interface SaveTimetableDraftPayload {
  schoolYear: string;
  term: Term;
  expectedVersionId: string;
  expectedRevision: number;
  activeDays: readonly number[];
  periods: readonly PeriodBell[];
  gradeSlots: readonly PlanGradeSlot[];
  quotas: readonly PlanQuota[];
  lessons: readonly PlanLesson[];
}

export interface TimetableStore {
  loadPlan(versionId: string): Promise<PlanInput>;

  saveDraft(
    ctx: RequestContext,
    versionId: string,
    input: PlanInput,
    expectedRevision: number,
  ): Promise<number>;

  getOrCreateDraftPlan(
    ctx: RequestContext,
    input: {
      schoolYear: string;
      term: Term;
    },
  ): Promise<TimetablePlanDto>;

  saveDraftPlan(
    ctx: RequestContext,
    input: SaveTimetableDraftPayload,
  ): Promise<TimetablePlanDto>;

  prepareGenerationSnapshot(
    ctx: RequestContext,
    input: {
      schoolYear: string;
      term: Term;
      expectedVersionId: string;
      expectedRevision: number;
    },
  ): Promise<{
    versionId: string;
    revision: number;
    plan: PlanInput;
  }>;

  commitGeneratedDraft(
    ctx: RequestContext,
    input: {
      versionId: string;
      expectedRevision: number;
      plan: PlanInput;
      generatedLessons: readonly Lesson[];
    },
  ): Promise<TimetablePlanDto>;

  publishDraft(
    ctx: RequestContext,
    input: {
      schoolYear: string;
      term: Term;
      expectedVersionId: string;
      expectedRevision: number;
    },
  ): Promise<TimetablePlanDto>;

  cloneVersionToDraft(
    ctx: RequestContext,
    input: {
      schoolYear: string;
      term: Term;
      sourceVersionId: string;
      expectedVersionId: string;
      expectedRevision: number;
    },
  ): Promise<TimetablePlanDto>;

  getMyTimetable(
    ctx: RequestContext,
    input: {
      schoolYear: string;
      term: Term;
    },
  ): Promise<TimetableViewDto>;
}
