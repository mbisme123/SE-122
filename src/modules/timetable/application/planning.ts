import { SUBJECT_CODES, type SubjectCode } from "../../../contracts/grades.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  GRADE_LEVELS,
  type GradeLevel,
  type PeriodBell,
  type PlanGradeSlot,
  type PlanLesson,
  type PlanQuota,
  type TimetablePlanDto,
  type TimetableShift,
} from "../../../contracts/timetable.ts";
import { hasPermission } from "../../identity/public.ts";
import { TimetableError } from "../domain/errors.ts";
import {
  parseTimetableSchoolYear,
  parseTimetableTerm,
} from "../domain/rules.ts";
import { generate } from "../domain/solver.ts";
import type { TimetableStore } from "../ports/store.ts";

export interface TimetablePlanningDeps {
  store: TimetableStore;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_SUBJECT_SET = new Set<string>(SUBJECT_CODES);
const VALID_GRADE_SET = new Set<number>(GRADE_LEVELS);

function assertTimetableAdmin(ctx: RequestContext): void {
  if (ctx.actor.role !== "staff" || !hasPermission(ctx, "students:manage")) {
    throw new TimetableError(
      "FORBIDDEN",
      "Chỉ cán bộ có quyền quản lý học sinh mới được lập và công bố thời khóa biểu.",
    );
  }
}

function parseVersionId(raw: unknown): string {
  if (typeof raw !== "string" || !UUID_RE.test(raw)) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "Thiếu hoặc sai mã bản nháp dự kiến.",
    );
  }
  return raw.toLowerCase();
}

function parseRevision(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "expectedRevision phải là số nguyên dương.",
      { expectedRevision: "Phiên bản dự kiến không hợp lệ." },
    );
  }
  return raw;
}

function parseActiveDays(raw: unknown): number[] {
  if (!Array.isArray(raw)) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "activeDays phải là danh sách thứ học trong tuần.",
    );
  }
  return raw.map((d) => {
    if (typeof d !== "number" || !Number.isInteger(d)) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Giá trị thứ học không hợp lệ.",
      );
    }
    return d;
  });
}

function parsePeriods(raw: unknown): PeriodBell[] {
  if (!Array.isArray(raw)) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "periods phải là danh sách cấu hình giờ chuông.",
    );
  }
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Cấu hình giờ chuông không hợp lệ.",
      );
    }
    const obj = item as Record<string, unknown>;
    if (obj.shift !== "AM" && obj.shift !== "PM") {
      throw new TimetableError("INVALID_REQUEST", "Ca học phải là AM hoặc PM.");
    }
    if (typeof obj.period !== "number" || !Number.isInteger(obj.period)) {
      throw new TimetableError("INVALID_REQUEST", "Số tiết phải là số nguyên.");
    }
    if (
      typeof obj.startMinutes !== "number" ||
      !Number.isInteger(obj.startMinutes)
    ) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Giờ bắt đầu tiết học phải là số phút nguyên trong ngày.",
      );
    }
    const bell: PeriodBell = {
      shift: obj.shift as TimetableShift,
      period: obj.period,
      startMinutes: obj.startMinutes,
    };
    if (obj.endMinutes !== undefined) {
      if (
        typeof obj.endMinutes !== "number" ||
        !Number.isInteger(obj.endMinutes)
      ) {
        throw new TimetableError(
          "INVALID_REQUEST",
          "Giờ kết thúc tiết học phải là số phút nguyên.",
        );
      }
      bell.endMinutes = obj.endMinutes;
    }
    return bell;
  });
}

function parseGradeSlots(raw: unknown): PlanGradeSlot[] {
  if (!Array.isArray(raw)) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "gradeSlots phải là danh sách ô học theo khối.",
    );
  }
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Ô học theo khối không hợp lệ.",
      );
    }
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.gradeLevel !== "number" ||
      !VALID_GRADE_SET.has(obj.gradeLevel)
    ) {
      throw new TimetableError("INVALID_REQUEST", "Khối lớp không hợp lệ.");
    }
    if (typeof obj.day !== "number" || !Number.isInteger(obj.day)) {
      throw new TimetableError("INVALID_REQUEST", "Thứ học không hợp lệ.");
    }
    if (obj.shift !== "AM" && obj.shift !== "PM") {
      throw new TimetableError("INVALID_REQUEST", "Ca học không hợp lệ.");
    }
    if (typeof obj.period !== "number" || !Number.isInteger(obj.period)) {
      throw new TimetableError("INVALID_REQUEST", "Tiết học không hợp lệ.");
    }
    return {
      gradeLevel: obj.gradeLevel as GradeLevel,
      day: obj.day,
      shift: obj.shift,
      period: obj.period,
    };
  });
}

function parseQuotas(raw: unknown): PlanQuota[] {
  if (!Array.isArray(raw)) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "quotas phải là danh sách định mức môn học.",
    );
  }
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Định mức môn học không hợp lệ.",
      );
    }
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.gradeLevel !== "number" ||
      !VALID_GRADE_SET.has(obj.gradeLevel)
    ) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Khối định mức không hợp lệ.",
      );
    }
    if (
      typeof obj.subjectCode !== "string" ||
      !VALID_SUBJECT_SET.has(obj.subjectCode)
    ) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Mã môn định mức không hợp lệ.",
      );
    }
    if (
      typeof obj.weeklyPeriods !== "number" ||
      !Number.isInteger(obj.weeklyPeriods) ||
      obj.weeklyPeriods < 0
    ) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Số tiết tuần phải là số nguyên không âm.",
      );
    }
    return {
      gradeLevel: obj.gradeLevel as GradeLevel,
      subjectCode: obj.subjectCode as SubjectCode,
      weeklyPeriods: obj.weeklyPeriods,
    };
  });
}

function parseLessons(raw: unknown): PlanLesson[] {
  if (!Array.isArray(raw)) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "lessons phải là danh sách tiết học.",
    );
  }
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Thông tin tiết học không hợp lệ.",
      );
    }
    const obj = item as Record<string, unknown>;
    if (typeof obj.classId !== "string" || !UUID_RE.test(obj.classId)) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Mã lớp học trong tiết học không hợp lệ.",
      );
    }
    if (typeof obj.day !== "number" || !Number.isInteger(obj.day)) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Thứ của tiết học không hợp lệ.",
      );
    }
    if (obj.shift !== "AM" && obj.shift !== "PM") {
      throw new TimetableError(
        "INVALID_REQUEST",
        "Ca của tiết học không hợp lệ.",
      );
    }
    if (typeof obj.period !== "number" || !Number.isInteger(obj.period)) {
      throw new TimetableError("INVALID_REQUEST", "Số tiết không hợp lệ.");
    }
    if (
      typeof obj.subjectCode !== "string" ||
      !VALID_SUBJECT_SET.has(obj.subjectCode)
    ) {
      throw new TimetableError("INVALID_REQUEST", "Mã môn học không hợp lệ.");
    }
    return {
      classId: obj.classId,
      day: obj.day,
      shift: obj.shift,
      period: obj.period,
      subjectCode: obj.subjectCode as SubjectCode,
      locked: obj.locked === undefined ? undefined : Boolean(obj.locked),
    };
  });
}

export async function getTimetablePlan(
  ctx: RequestContext,
  input: { schoolYear?: unknown; term?: unknown },
  deps: TimetablePlanningDeps,
): Promise<TimetablePlanDto> {
  assertTimetableAdmin(ctx);
  const schoolYear = parseTimetableSchoolYear(input.schoolYear);
  const term = input.term === undefined ? 1 : parseTimetableTerm(input.term);
  return deps.store.getOrCreateDraftPlan(ctx, { schoolYear, term });
}

export async function saveTimetableDraft(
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
  deps: TimetablePlanningDeps,
): Promise<TimetablePlanDto> {
  assertTimetableAdmin(ctx);
  const schoolYear = parseTimetableSchoolYear(input.schoolYear);
  const term = parseTimetableTerm(input.term);
  const expectedRevision = parseRevision(input.expectedRevision);
  const activeDays = parseActiveDays(input.activeDays);
  const periods = parsePeriods(input.periods);
  const gradeSlots = parseGradeSlots(input.gradeSlots);
  const quotas = parseQuotas(input.quotas);
  const lessons = parseLessons(input.lessons);

  return deps.store.saveDraftPlan(ctx, {
    schoolYear,
    term,
    expectedVersionId: parseVersionId(input.expectedVersionId),
    expectedRevision,
    activeDays,
    periods,
    gradeSlots,
    quotas,
    lessons,
  });
}

export async function cloneTimetableToDraft(
  ctx: RequestContext,
  input: {
    schoolYear?: unknown;
    term: unknown;
    sourceVersionId: unknown;
    expectedVersionId: unknown;
    expectedRevision: unknown;
  },
  deps: TimetablePlanningDeps,
): Promise<TimetablePlanDto> {
  assertTimetableAdmin(ctx);
  const schoolYear = parseTimetableSchoolYear(input.schoolYear);
  const term = parseTimetableTerm(input.term);
  if (
    typeof input.sourceVersionId !== "string" ||
    !UUID_RE.test(input.sourceVersionId)
  ) {
    throw new TimetableError(
      "INVALID_REQUEST",
      "Mã phiên bản nguồn không hợp lệ.",
    );
  }
  const expectedRevision = parseRevision(input.expectedRevision);

  return deps.store.cloneVersionToDraft(ctx, {
    schoolYear,
    term,
    sourceVersionId: input.sourceVersionId,
    expectedVersionId: parseVersionId(input.expectedVersionId),
    expectedRevision,
  });
}

export async function generateTimetableDraft(
  ctx: RequestContext,
  input: {
    schoolYear?: unknown;
    term: unknown;
    expectedVersionId: unknown;
    expectedRevision: unknown;
    maxNodes?: unknown;
  },
  deps: TimetablePlanningDeps,
): Promise<TimetablePlanDto> {
  assertTimetableAdmin(ctx);
  const schoolYear = parseTimetableSchoolYear(input.schoolYear);
  const term = parseTimetableTerm(input.term);
  const expectedRevision = parseRevision(input.expectedRevision);

  let maxNodes = 50_000;
  if (input.maxNodes !== undefined) {
    if (
      typeof input.maxNodes !== "number" ||
      !Number.isInteger(input.maxNodes) ||
      input.maxNodes < 0 ||
      input.maxNodes > 100_000
    ) {
      throw new TimetableError(
        "INVALID_REQUEST",
        "maxNodes phải là số nguyên từ 0 đến 100000.",
      );
    }
    maxNodes = input.maxNodes;
  }

  const snapshot = await deps.store.prepareGenerationSnapshot(ctx, {
    schoolYear,
    term,
    expectedVersionId: parseVersionId(input.expectedVersionId),
    expectedRevision,
  });

  const solved = generate(snapshot.plan, { maxNodes, maxTimeMs: 3_000 });
  if (solved.status !== "solved") {
    const code =
      solved.status === "limit" ? "SOLVER_LIMIT" : "SOLVER_INFEASIBLE";
    throw new TimetableError(
      code,
      solved.issues[0]?.message ??
        (code === "SOLVER_LIMIT"
          ? "Chưa tìm được lịch trong giới hạn tìm kiếm; bạn có thể giữ nháp và chỉnh tay."
          : "Không thể sinh thời khóa biểu với cấu hình và phân công hiện tại."),
      undefined,
      { issues: solved.issues },
    );
  }

  return deps.store.commitGeneratedDraft(ctx, {
    versionId: snapshot.versionId,
    expectedRevision: snapshot.revision,
    plan: snapshot.plan,
    generatedLessons: solved.lessons,
  });
}

export async function publishTimetableDraft(
  ctx: RequestContext,
  input: {
    schoolYear?: unknown;
    term: unknown;
    expectedVersionId: unknown;
    expectedRevision: unknown;
  },
  deps: TimetablePlanningDeps,
): Promise<TimetablePlanDto> {
  assertTimetableAdmin(ctx);
  const schoolYear = parseTimetableSchoolYear(input.schoolYear);
  const term = parseTimetableTerm(input.term);
  const expectedRevision = parseRevision(input.expectedRevision);

  return deps.store.publishDraft(ctx, {
    schoolYear,
    term,
    expectedVersionId: parseVersionId(input.expectedVersionId),
    expectedRevision,
  });
}
