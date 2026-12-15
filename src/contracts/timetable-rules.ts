import {
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type SubjectCode,
} from "./grades.ts";
import {
  AM_PERIODS,
  GRADE_LEVELS,
  MAX_SAME_SUBJECT_PER_DAY,
  PERIOD_DURATION_MINUTES,
  PM_PERIODS,
  TIMETABLE_DAY_LABELS,
  TIMETABLE_VALID_DAYS,
  type GradeLevel,
  type PeriodBell,
  type PlanAssignment,
  type PlanClass,
  type PlanInput,
  type Slot,
  type TimetableClassProgressDto,
  type TimetableIssue,
  type TimetableShift,
} from "./timetable.ts";

const VALID_DAY_SET = new Set<number>(TIMETABLE_VALID_DAYS);
const VALID_GRADE_SET = new Set<number>(GRADE_LEVELS);
const VALID_SUBJECT_SET = new Set<string>(SUBJECT_CODES);

const EXPECTED_PERIOD_SLOTS: readonly { shift: TimetableShift; period: number }[] = [
  ...AM_PERIODS.map((period) => ({ shift: "AM" as const, period })),
  ...PM_PERIODS.map((period) => ({ shift: "PM" as const, period })),
];

export function formatMinutesToTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function isValidSlotPeriod(shift: unknown, period: unknown): boolean {
  if (typeof period !== "number" || !Number.isInteger(period)) return false;
  if (shift === "AM") return period >= 1 && period <= 5;
  if (shift === "PM") return period >= 1 && period <= 4;
  return false;
}

export function slotKey(slot: Slot): string {
  return `${slot.day}:${slot.shift}:${slot.period}`;
}

export function slotDisplayLabel(slot: Slot): string {
  const dayLabel = TIMETABLE_DAY_LABELS[slot.day] ?? `Thứ ${slot.day}`;
  const prefix = slot.shift === "AM" ? "S" : "C";
  return `${dayLabel} · ${prefix}${slot.period}`;
}

function validateActiveDays(
  activeDays: readonly number[],
  issues: TimetableIssue[],
): Set<number> {
  const daySet = new Set<number>();
  if (!Array.isArray(activeDays) || activeDays.length === 0) {
    issues.push({
      code: "INVALID_DAY",
      message: "Phải cấu hình ít nhất một ngày học trong tuần (Thứ 2 đến Thứ 7).",
    });
    return daySet;
  }
  for (const day of activeDays) {
    if (!Number.isInteger(day) || !VALID_DAY_SET.has(day)) {
      issues.push({
        code: "INVALID_DAY",
        message: `Thứ ${String(day)} không hợp lệ; chỉ chấp nhận Thứ 2 đến Thứ 7 (2–7).`,
      });
      continue;
    }
    if (daySet.has(day)) {
      issues.push({
        code: "INVALID_DAY",
        message: `Thứ ${day} bị lặp lại trong danh sách ngày học.`,
      });
      continue;
    }
    daySet.add(day);
  }
  return daySet;
}

function validatePeriodBells(
  periods: readonly PeriodBell[],
  issues: TimetableIssue[],
): void {
  const bySlot = new Map<string, PeriodBell>();
  for (const bell of periods) {
    if (!isValidSlotPeriod(bell.shift, bell.period)) {
      issues.push({
        code: "INVALID_PERIOD",
        message: `Tiết ${String(bell.shift)}${String(bell.period)} không hợp lệ (chỉ có S1–S5 và C1–C4).`,
      });
      continue;
    }
    const key = `${bell.shift}:${bell.period}`;
    if (bySlot.has(key)) {
      issues.push({
        code: "INVALID_PERIOD",
        message: `Giờ chuông của tiết ${bell.shift === "AM" ? "S" : "C"}${bell.period} bị khai báo lặp.`,
      });
      continue;
    }
    if (
      !Number.isInteger(bell.startMinutes) ||
      bell.startMinutes < 0 ||
      bell.startMinutes + PERIOD_DURATION_MINUTES > 24 * 60
    ) {
      issues.push({
        code: "INVALID_PERIOD_DURATION",
        message: `Giờ bắt đầu tiết ${bell.shift === "AM" ? "S" : "C"}${bell.period} không hợp lệ trong ngày.`,
      });
      continue;
    }
    if (
      bell.endMinutes !== undefined &&
      bell.endMinutes !== bell.startMinutes + PERIOD_DURATION_MINUTES
    ) {
      issues.push({
        code: "INVALID_PERIOD_DURATION",
        message: `Tiết ${bell.shift === "AM" ? "S" : "C"}${bell.period} phải có thời lượng đúng ${PERIOD_DURATION_MINUTES} phút.`,
        expected: bell.startMinutes + PERIOD_DURATION_MINUTES,
        actual: bell.endMinutes,
      });
    }
    bySlot.set(key, bell);
  }

  for (const expected of EXPECTED_PERIOD_SLOTS) {
    const key = `${expected.shift}:${expected.period}`;
    if (!bySlot.has(key)) {
      issues.push({
        code: "INVALID_PERIOD",
        message: `Thiếu cấu hình giờ chuông cho tiết ${expected.shift === "AM" ? "S" : "C"}${expected.period}.`,
      });
    }
  }

  if (bySlot.size === EXPECTED_PERIOD_SLOTS.length) {
    for (let i = 1; i < EXPECTED_PERIOD_SLOTS.length; i++) {
      const prevSpec = EXPECTED_PERIOD_SLOTS[i - 1]!;
      const currSpec = EXPECTED_PERIOD_SLOTS[i]!;
      const prev = bySlot.get(`${prevSpec.shift}:${prevSpec.period}`)!;
      const curr = bySlot.get(`${currSpec.shift}:${currSpec.period}`)!;
      const prevEnd = prev.startMinutes + PERIOD_DURATION_MINUTES;

      if (prevSpec.shift === "AM" && currSpec.shift === "PM") {
        if (curr.startMinutes <= prevEnd) {
          issues.push({
            code: "PERIOD_TIME_OVERLAP",
            message: `Giữa tiết S5 (kết thúc ${formatMinutesToTime(prevEnd)}) và tiết C1 (bắt đầu ${formatMinutesToTime(curr.startMinutes)}) phải có khoảng nghỉ.`,
          });
        }
      } else if (curr.startMinutes < prevEnd) {
        issues.push({
          code: "PERIOD_TIME_OVERLAP",
          message: `Tiết ${currSpec.shift === "AM" ? "S" : "C"}${currSpec.period} (${formatMinutesToTime(curr.startMinutes)}) bị chồng lấn hoặc sai thứ tự với tiết trước (kết thúc ${formatMinutesToTime(prevEnd)}).`,
        });
      }
    }
  }
}

export function validatePlan(
  input: PlanInput,
  mode: "draft" | "publish",
): TimetableIssue[] {
  const issues: TimetableIssue[] = [];

  const activeDaySet = validateActiveDays(input.activeDays, issues);
  validatePeriodBells(input.periods, issues);

  const classById = new Map<string, PlanClass>();
  for (const cls of input.classes) {
    if (!VALID_GRADE_SET.has(cls.gradeLevel)) {
      issues.push({
        code: "INVALID_CLASS",
        classId: cls.id,
        classCode: cls.classCode,
        message: `Khối ${String(cls.gradeLevel)} của lớp ${cls.classCode} không hợp lệ.`,
      });
      continue;
    }
    classById.set(cls.id, cls);
  }

  // Validate grade slots
  const gradeSlotSets = new Map<GradeLevel, Set<string>>();
  const gradeSlotLists = new Map<GradeLevel, Slot[]>();
  for (const g of GRADE_LEVELS) {
    gradeSlotSets.set(g, new Set());
    gradeSlotLists.set(g, []);
  }

  for (const gs of input.gradeSlots) {
    if (!VALID_GRADE_SET.has(gs.gradeLevel)) {
      issues.push({
        code: "INVALID_CLASS",
        message: `Khối ${String(gs.gradeLevel)} không hợp lệ trong khung giờ học.`,
      });
      continue;
    }
    if (!activeDaySet.has(gs.day)) {
      issues.push({
        code: "INVALID_DAY",
        gradeLevel: gs.gradeLevel,
        slot: { day: gs.day, shift: gs.shift, period: gs.period },
        message: `Ô học khối ${gs.gradeLevel} ở ${slotDisplayLabel(gs)} nằm ngoài các ngày học đang bật.`,
      });
      continue;
    }
    if (!isValidSlotPeriod(gs.shift, gs.period)) {
      issues.push({
        code: "INVALID_PERIOD",
        gradeLevel: gs.gradeLevel,
        slot: { day: gs.day, shift: gs.shift, period: gs.period },
        message: `Tiết học của khối ${gs.gradeLevel} không hợp lệ (${String(gs.shift)}${String(gs.period)}).`,
      });
      continue;
    }
    const gSet = gradeSlotSets.get(gs.gradeLevel)!;
    const key = slotKey(gs);
    if (gSet.has(key)) {
      issues.push({
        code: "DUPLICATE_GRADE_SLOT",
        gradeLevel: gs.gradeLevel,
        slot: { day: gs.day, shift: gs.shift, period: gs.period },
        message: `Khối ${gs.gradeLevel} bị lặp ô học ${slotDisplayLabel(gs)}.`,
      });
      continue;
    }
    gSet.add(key);
    gradeSlotLists
      .get(gs.gradeLevel)!
      .push({ day: gs.day, shift: gs.shift, period: gs.period });
  }

  // Validate quotas
  const quotaMap = new Map<string, number>();
  for (const q of input.quotas) {
    if (!VALID_GRADE_SET.has(q.gradeLevel)) {
      issues.push({
        code: "INVALID_CLASS",
        message: `Định mức có khối ${String(q.gradeLevel)} không hợp lệ.`,
      });
      continue;
    }
    if (!VALID_SUBJECT_SET.has(q.subjectCode)) {
      issues.push({
        code: "INVALID_SUBJECT",
        gradeLevel: q.gradeLevel,
        message: `Mã môn ${String(q.subjectCode)} không thuộc danh mục môn học.`,
      });
      continue;
    }
    if (!Number.isInteger(q.weeklyPeriods) || q.weeklyPeriods < 0) {
      issues.push({
        code: "WEEKLY_QUOTA_MISMATCH",
        gradeLevel: q.gradeLevel,
        subjectCode: q.subjectCode,
        message: `Định mức môn ${SUBJECT_LABELS[q.subjectCode]} của khối ${q.gradeLevel} phải là số nguyên không âm.`,
      });
      continue;
    }
    const qKey = `${q.gradeLevel}:${q.subjectCode}`;
    if (quotaMap.has(qKey)) {
      issues.push({
        code: "WEEKLY_QUOTA_MISMATCH",
        gradeLevel: q.gradeLevel,
        subjectCode: q.subjectCode,
        message: `Định mức môn ${SUBJECT_LABELS[q.subjectCode]} của khối ${q.gradeLevel} bị khai báo lặp.`,
      });
      continue;
    }
    quotaMap.set(qKey, q.weeklyPeriods);
  }

  // Validate assignments
  const assignmentMap = new Map<string, PlanAssignment>();
  for (const asg of input.assignments) {
    const cls = classById.get(asg.classId);
    if (!cls) {
      issues.push({
        code: "INVALID_CLASS",
        classId: asg.classId,
        message: `Phân công tham chiếu lớp không thuộc phạm vi quản lý (${asg.classId}).`,
      });
      continue;
    }
    if (!VALID_SUBJECT_SET.has(asg.subjectCode)) {
      issues.push({
        code: "INVALID_SUBJECT",
        classId: cls.id,
        classCode: cls.classCode,
        message: `Phân công cho lớp ${cls.classCode} có mã môn không hợp lệ.`,
      });
      continue;
    }
    const key = `${asg.classId}:${asg.subjectCode}`;
    if (assignmentMap.has(key)) {
      issues.push({
        code: "DUPLICATE_ASSIGNMENT",
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: asg.subjectCode,
        message: `Lớp ${cls.classCode} bị trùng phân công môn ${SUBJECT_LABELS[asg.subjectCode]}.`,
      });
      continue;
    }
    assignmentMap.set(key, asg);
  }

  // Validate lessons
  const classSlotOccupied = new Map<string, string>();
  const teacherSlotOccupied = new Map<
    string,
    { classId: string; classCode: string; subjectCode: SubjectCode }
  >();
  const dailySubjectCounts = new Map<
    string,
    { count: number; classId: string; classCode: string; day: number; subjectCode: SubjectCode; firstSlot: Slot }
  >();
  const weeklyClassSubjectCounts = new Map<string, number>();

  for (const lesson of input.lessons) {
    const cls = classById.get(lesson.classId);
    if (!cls) {
      issues.push({
        code: "INVALID_CLASS",
        classId: lesson.classId,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Tiết học tham chiếu lớp ngoài phạm vi (${lesson.classId}).`,
      });
      continue;
    }

    if (!VALID_SUBJECT_SET.has(lesson.subjectCode)) {
      issues.push({
        code: "INVALID_SUBJECT",
        classId: cls.id,
        classCode: cls.classCode,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Lớp ${cls.classCode} ở ${slotDisplayLabel(lesson)} có mã môn không hợp lệ.`,
      });
      continue;
    }

    if (!activeDaySet.has(lesson.day)) {
      issues.push({
        code: "INVALID_DAY",
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: lesson.subjectCode,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Lớp ${cls.classCode} xếp ${SUBJECT_LABELS[lesson.subjectCode]} vào ngày chưa mở (${slotDisplayLabel(lesson)}).`,
      });
      continue;
    }

    if (!isValidSlotPeriod(lesson.shift, lesson.period)) {
      issues.push({
        code: "INVALID_PERIOD",
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: lesson.subjectCode,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Lớp ${cls.classCode} có tiết không hợp lệ (${String(lesson.shift)}${String(lesson.period)}).`,
      });
      continue;
    }

    const sKey = slotKey(lesson);
    const gradeSlots = gradeSlotSets.get(cls.gradeLevel)!;
    if (!gradeSlots.has(sKey)) {
      issues.push({
        code: "GRADE_SLOT_MISMATCH",
        classId: cls.id,
        classCode: cls.classCode,
        gradeLevel: cls.gradeLevel,
        subjectCode: lesson.subjectCode,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Lớp ${cls.classCode} xếp ${SUBJECT_LABELS[lesson.subjectCode]} vào ${slotDisplayLabel(lesson)} nhưng khối ${cls.gradeLevel} không mở ô này.`,
      });
    }

    const classSlotKey = `${cls.id}:${sKey}`;
    if (classSlotOccupied.has(classSlotKey)) {
      issues.push({
        code: "DUPLICATE_CLASS_SLOT",
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: lesson.subjectCode,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Lớp ${cls.classCode} bị xếp trùng 2 môn ở ${slotDisplayLabel(lesson)}.`,
      });
      continue;
    }
    classSlotOccupied.set(classSlotKey, lesson.subjectCode);

    // Increment weekly & daily counters
    const csKey = `${cls.id}:${lesson.subjectCode}`;
    weeklyClassSubjectCounts.set(csKey, (weeklyClassSubjectCounts.get(csKey) ?? 0) + 1);

    const dailyKey = `${cls.id}:${lesson.day}:${lesson.subjectCode}`;
    const existingDaily = dailySubjectCounts.get(dailyKey);
    if (!existingDaily) {
      dailySubjectCounts.set(dailyKey, {
        count: 1,
        classId: cls.id,
        classCode: cls.classCode,
        day: lesson.day,
        subjectCode: lesson.subjectCode,
        firstSlot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
      });
    } else {
      existingDaily.count += 1;
      if (existingDaily.count === MAX_SAME_SUBJECT_PER_DAY + 1) {
        issues.push({
          code: "DAILY_LIMIT",
          classId: cls.id,
          classCode: cls.classCode,
          subjectCode: lesson.subjectCode,
          slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
          expected: MAX_SAME_SUBJECT_PER_DAY,
          actual: existingDaily.count,
          message: `Lớp ${cls.classCode} học môn ${SUBJECT_LABELS[lesson.subjectCode]} quá ${MAX_SAME_SUBJECT_PER_DAY} tiết trong ${TIMETABLE_DAY_LABELS[lesson.day] ?? `Thứ ${lesson.day}`}.`,
        });
      } else if (existingDaily.count > MAX_SAME_SUBJECT_PER_DAY + 1) {
        const prev = issues.find(
          (i) =>
            i.code === "DAILY_LIMIT" &&
            i.classId === cls.id &&
            i.subjectCode === lesson.subjectCode &&
            i.slot?.day === lesson.day,
        );
        if (prev) prev.actual = existingDaily.count;
      }
    }

    // Check teaching assignment and teacher conflicts
    const asg = assignmentMap.get(csKey);
    if (!asg) {
      issues.push({
        code: "MISSING_ASSIGNMENT",
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: lesson.subjectCode,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Chưa có phân công giáo viên cho lớp ${cls.classCode} môn ${SUBJECT_LABELS[lesson.subjectCode]}.`,
      });
      continue;
    }

    if (asg.teacherActive === false) {
      issues.push({
        code: "INACTIVE_TEACHER",
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: lesson.subjectCode,
        teacherId: asg.teacherId,
        teacherName: asg.teacherName,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Giáo viên ${asg.teacherName ?? asg.teacherId} phụ trách ${SUBJECT_LABELS[lesson.subjectCode]} lớp ${cls.classCode} đã ngừng hoạt động.`,
      });
    }

    if (
      (lesson.teacherId && lesson.teacherId !== asg.teacherId) ||
      (lesson.assignmentId && lesson.assignmentId !== asg.id)
    ) {
      issues.push({
        code: "TEACHER_MISMATCH",
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: lesson.subjectCode,
        teacherId: asg.teacherId,
        teacherName: asg.teacherName,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Ô ${slotDisplayLabel(lesson)} của lớp ${cls.classCode} không khớp phân công giáo viên hiện hành (${asg.teacherName ?? asg.teacherId}).`,
      });
    }

    const teacherSlotKey = `${asg.teacherId}:${sKey}`;
    const existingTeacherLesson = teacherSlotOccupied.get(teacherSlotKey);
    if (existingTeacherLesson) {
      issues.push({
        code: "TEACHER_CONFLICT",
        classId: cls.id,
        classCode: cls.classCode,
        conflictClassId: existingTeacherLesson.classId,
        conflictClassCode: existingTeacherLesson.classCode,
        subjectCode: lesson.subjectCode,
        teacherId: asg.teacherId,
        teacherName: asg.teacherName,
        slot: { day: lesson.day, shift: lesson.shift, period: lesson.period },
        message: `Giáo viên ${asg.teacherName ?? asg.teacherId} bị trùng giờ ở ${slotDisplayLabel(lesson)} giữa lớp ${existingTeacherLesson.classCode} và lớp ${cls.classCode}.`,
      });
    } else {
      teacherSlotOccupied.set(teacherSlotKey, {
        classId: cls.id,
        classCode: cls.classCode,
        subjectCode: lesson.subjectCode,
      });
    }
  }

  // Weekly quota checks
  for (const cls of classById.values()) {
    for (const subjectCode of SUBJECT_CODES) {
      const expected = quotaMap.get(`${cls.gradeLevel}:${subjectCode}`) ?? 0;
      const actual = weeklyClassSubjectCounts.get(`${cls.id}:${subjectCode}`) ?? 0;
      if (mode === "draft") {
        if (actual > expected) {
          issues.push({
            code: "WEEKLY_QUOTA_MISMATCH",
            classId: cls.id,
            classCode: cls.classCode,
            gradeLevel: cls.gradeLevel,
            subjectCode,
            expected,
            actual,
            message: `Lớp ${cls.classCode} đang xếp ${actual}/${expected} tiết môn ${SUBJECT_LABELS[subjectCode]} (vượt định mức tuần).`,
          });
        }
      } else if (actual !== expected) {
        issues.push({
          code: "WEEKLY_QUOTA_MISMATCH",
          classId: cls.id,
          classCode: cls.classCode,
          gradeLevel: cls.gradeLevel,
          subjectCode,
          expected,
          actual,
          message: `Lớp ${cls.classCode} có ${actual}/${expected} tiết môn ${SUBJECT_LABELS[subjectCode]} trong tuần.`,
        });
      }
    }
  }

  if (mode === "publish") {
    const activeGrades = new Set<GradeLevel>(
      Array.from(classById.values()).map((c) => c.gradeLevel),
    );

    for (const gradeLevel of activeGrades) {
      const slotsCount = gradeSlotSets.get(gradeLevel)!.size;
      const quotaTotal = SUBJECT_CODES.reduce(
        (sum, s) => sum + (quotaMap.get(`${gradeLevel}:${s}`) ?? 0),
        0,
      );
      if (slotsCount === 0 || quotaTotal !== slotsCount) {
        issues.push({
          code: "QUOTA_TOTAL_MISMATCH",
          gradeLevel,
          expected: slotsCount,
          actual: quotaTotal,
          message:
            slotsCount === 0
              ? `Khối ${gradeLevel} chưa bật ô học nào để công bố.`
              : `Khối ${gradeLevel} có tổng định mức ${quotaTotal} tiết nhưng đang mở ${slotsCount} ô học.`,
        });
      }
    }

    for (const cls of classById.values()) {
      for (const subjectCode of SUBJECT_CODES) {
        const expected = quotaMap.get(`${cls.gradeLevel}:${subjectCode}`) ?? 0;
        if (expected > 0) {
          const asg = assignmentMap.get(`${cls.id}:${subjectCode}`);
          if (!asg) {
            issues.push({
              code: "MISSING_ASSIGNMENT",
              classId: cls.id,
              classCode: cls.classCode,
              subjectCode,
              message: `Lớp ${cls.classCode} cần ${expected} tiết ${SUBJECT_LABELS[subjectCode]} nhưng chưa phân công giáo viên.`,
            });
          } else if (asg.teacherActive === false) {
            issues.push({
              code: "INACTIVE_TEACHER",
              classId: cls.id,
              classCode: cls.classCode,
              subjectCode,
              teacherId: asg.teacherId,
              teacherName: asg.teacherName,
              message: `Giáo viên ${asg.teacherName ?? asg.teacherId} phụ trách ${SUBJECT_LABELS[subjectCode]} lớp ${cls.classCode} đã ngừng hoạt động.`,
            });
          }
        }
      }

      const slots = gradeSlotLists.get(cls.gradeLevel)!;
      for (const slot of slots) {
        if (!classSlotOccupied.has(`${cls.id}:${slotKey(slot)}`)) {
          issues.push({
            code: "MISSING_LESSON",
            classId: cls.id,
            classCode: cls.classCode,
            gradeLevel: cls.gradeLevel,
            slot,
            expected: 1,
            actual: 0,
            message: `Lớp ${cls.classCode} còn trống ô ${slotDisplayLabel(slot)}.`,
          });
        }
      }
    }
  }

  return issues;
}

export function summarizePlanProgress(
  input: PlanInput,
): TimetableClassProgressDto[] {
  const quotaMap = new Map<string, number>();
  for (const q of input.quotas) {
    quotaMap.set(`${q.gradeLevel}:${q.subjectCode}`, q.weeklyPeriods);
  }
  const slotCounts = new Map<GradeLevel, number>();
  for (const g of GRADE_LEVELS) slotCounts.set(g, 0);
  const seenSlots = new Set<string>();
  for (const gs of input.gradeSlots) {
    const k = `${gs.gradeLevel}:${slotKey(gs)}`;
    if (!seenSlots.has(k)) {
      seenSlots.add(k);
      slotCounts.set(gs.gradeLevel, (slotCounts.get(gs.gradeLevel) ?? 0) + 1);
    }
  }

  const lessonCountsByClass = new Map<string, number>();
  const subjectCountsByClass = new Map<string, number>();
  const seenClassSlots = new Set<string>();

  for (const l of input.lessons) {
    const csk = `${l.classId}:${slotKey(l)}`;
    if (seenClassSlots.has(csk)) continue;
    seenClassSlots.add(csk);
    lessonCountsByClass.set(l.classId, (lessonCountsByClass.get(l.classId) ?? 0) + 1);
    const subKey = `${l.classId}:${l.subjectCode}`;
    subjectCountsByClass.set(subKey, (subjectCountsByClass.get(subKey) ?? 0) + 1);
  }

  return input.classes.map((cls) => {
    const expectedSlots = slotCounts.get(cls.gradeLevel) ?? 0;
    const scheduledSlots = lessonCountsByClass.get(cls.id) ?? 0;
    const emptySlots = Math.max(0, expectedSlots - scheduledSlots);
    return {
      classId: cls.id,
      classCode: cls.classCode,
      gradeLevel: cls.gradeLevel,
      scheduledSlots,
      expectedSlots,
      emptySlots,
      subjects: SUBJECT_CODES.map((subjectCode) => ({
        subjectCode,
        subjectLabel: SUBJECT_LABELS[subjectCode],
        scheduledPeriods:
          subjectCountsByClass.get(`${cls.id}:${subjectCode}`) ?? 0,
        expectedPeriods: quotaMap.get(`${cls.gradeLevel}:${subjectCode}`) ?? 0,
      })),
    };
  });
}
