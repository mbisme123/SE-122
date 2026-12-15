import assert from "node:assert/strict";
import test from "node:test";
import {
  GRADEBOOK_SCHOOL_YEAR,
  SUBJECT_CODES,
  type SubjectCode,
} from "../../src/contracts/grades.ts";
import {
  DEFAULT_PERIOD_BELLS,
  type PeriodBell,
  type PlanAssignment,
  type PlanClass,
  type PlanGradeSlot,
  type PlanInput,
  type PlanLesson,
  type PlanQuota,
  type TimetableShift,
} from "../../src/contracts/timetable.ts";
import {
  formatMinutesToTime,
  parseTimetableViewQueryParams,
  summarizePlanProgress,
  validatePlan,
} from "../../src/modules/timetable/domain/rules.ts";

function slotRef(code: string): { shift: TimetableShift; period: number } {
  const shift: TimetableShift = code.startsWith("S") ? "AM" : "PM";
  const period = Number(code.slice(1));
  return { shift, period };
}

function makeMiniTwoClassFixture(): PlanInput {
  const classes: PlanClass[] = [
    { id: "cls-10a1", classCode: "10A1", gradeLevel: 10 },
    { id: "cls-10a2", classCode: "10A2", gradeLevel: 10 },
  ];
  const gradeSlots: PlanGradeSlot[] = [
    { gradeLevel: 10, day: 2, shift: "AM", period: 1 },
    { gradeLevel: 10, day: 2, shift: "AM", period: 2 },
    { gradeLevel: 10, day: 2, shift: "AM", period: 3 },
    { gradeLevel: 10, day: 2, shift: "AM", period: 4 },
  ];
  const cleanQuotas: PlanQuota[] = SUBJECT_CODES.map((subjectCode) => ({
    gradeLevel: 10,
    subjectCode,
    weeklyPeriods:
      subjectCode === "MATH"
        ? 2
        : subjectCode === "LITERATURE" || subjectCode === "ENGLISH"
          ? 1
          : 0,
  }));

  const assignments: PlanAssignment[] = [
    {
      id: "asg-10a1-math",
      classId: "cls-10a1",
      subjectCode: "MATH",
      teacherId: "t-an",
      teacherName: "Cô An",
      teacherActive: true,
      revision: 1,
    },
    {
      id: "asg-10a2-math",
      classId: "cls-10a2",
      subjectCode: "MATH",
      teacherId: "t-binh",
      teacherName: "Thầy Bình",
      teacherActive: true,
      revision: 1,
    },
    {
      id: "asg-10a1-lit",
      classId: "cls-10a1",
      subjectCode: "LITERATURE",
      teacherId: "t-lan",
      teacherName: "Cô Lan",
      teacherActive: true,
      revision: 1,
    },
    {
      id: "asg-10a2-lit",
      classId: "cls-10a2",
      subjectCode: "LITERATURE",
      teacherId: "t-lan",
      teacherName: "Cô Lan",
      teacherActive: true,
      revision: 1,
    },
    {
      id: "asg-10a1-eng",
      classId: "cls-10a1",
      subjectCode: "ENGLISH",
      teacherId: "t-nam",
      teacherName: "Thầy Nam",
      teacherActive: true,
      revision: 1,
    },
    {
      id: "asg-10a2-eng",
      classId: "cls-10a2",
      subjectCode: "ENGLISH",
      teacherId: "t-nam",
      teacherName: "Thầy Nam",
      teacherActive: true,
      revision: 1,
    },
  ];

  const lessons: PlanLesson[] = [
    { classId: "cls-10a1", day: 2, shift: "AM", period: 1, subjectCode: "MATH" },
    { classId: "cls-10a1", day: 2, shift: "AM", period: 2, subjectCode: "MATH" },
    { classId: "cls-10a1", day: 2, shift: "AM", period: 3, subjectCode: "LITERATURE" },
    { classId: "cls-10a1", day: 2, shift: "AM", period: 4, subjectCode: "ENGLISH" },
    { classId: "cls-10a2", day: 2, shift: "AM", period: 1, subjectCode: "LITERATURE" },
    { classId: "cls-10a2", day: 2, shift: "AM", period: 2, subjectCode: "ENGLISH" },
    { classId: "cls-10a2", day: 2, shift: "AM", period: 3, subjectCode: "MATH" },
    { classId: "cls-10a2", day: 2, shift: "AM", period: 4, subjectCode: "MATH" },
  ];

  return {
    schoolYear: GRADEBOOK_SCHOOL_YEAR,
    term: 1,
    activeDays: [2],
    periods: DEFAULT_PERIOD_BELLS,
    classes,
    gradeSlots,
    quotas: cleanQuotas,
    assignments,
    lessons,
  };
}

function codes(plan: PlanInput, mode: "draft" | "publish" = "publish") {
  return validatePlan(plan, mode).map((i) => i.code);
}

function mathFixture(...slotCodes: string[]): PlanInput {
  const base = makeMiniTwoClassFixture();
  // Enable all 9 periods on day 2 for grade 10 so we can place S1..S5, C1..C4
  const gradeSlots: PlanGradeSlot[] = [];
  for (let p = 1; p <= 5; p++) {
    gradeSlots.push({ gradeLevel: 10, day: 2, shift: "AM", period: p });
  }
  for (let p = 1; p <= 4; p++) {
    gradeSlots.push({ gradeLevel: 10, day: 2, shift: "PM", period: p });
  }
  const quotas: PlanQuota[] = SUBJECT_CODES.map((subjectCode) => ({
    gradeLevel: 10,
    subjectCode,
    weeklyPeriods: subjectCode === "MATH" ? slotCodes.length : 0,
  }));
  const lessons: PlanLesson[] = slotCodes.map((sc) => ({
    classId: "cls-10a1",
    day: 2,
    ...slotRef(sc),
    subjectCode: "MATH",
  }));
  return {
    ...base,
    classes: [base.classes[0]!],
    assignments: base.assignments.filter((a) => a.classId === "cls-10a1"),
    gradeSlots,
    quotas,
    lessons,
  };
}

function moveOnly10A2(fromCode: string, toCode: string): PlanInput {
  const base = makeMiniTwoClassFixture();
  const from = slotRef(fromCode);
  const to = slotRef(toCode);
  return {
    ...base,
    lessons: base.lessons.map((l) =>
      l.classId === "cls-10a2" && l.shift === from.shift && l.period === from.period
        ? { ...l, shift: to.shift, period: to.period }
        : l,
    ),
  };
}

function replaceMathWithEnglish(): PlanInput {
  const base = makeMiniTwoClassFixture();
  const lessons = [...base.lessons];
  const idx = lessons.findIndex(
    (l) => l.classId === "cls-10a1" && l.subjectCode === "MATH" && l.period === 2,
  );
  lessons[idx] = { ...lessons[idx]!, subjectCode: "ENGLISH" };
  return { ...base, lessons };
}

test("T26 step 1: daily limit across AM+PM, grade slot mismatch, and weekly quota mismatch", () => {
  assert.deepEqual(codes(mathFixture("S1", "S2"), "draft"), []);
  assert.deepEqual(codes(mathFixture("S5", "C1"), "draft"), []);
  assert.ok(codes(mathFixture("S1", "S3", "C1"), "draft").includes("DAILY_LIMIT"));
  assert.ok(codes(moveOnly10A2("S4", "C1"), "publish").includes("GRADE_SLOT_MISMATCH"));
  assert.ok(codes(replaceMathWithEnglish(), "publish").includes("WEEKLY_QUOTA_MISMATCH"));
});

test("T26 step 1: valid mini 2-class fixture passes publish validation with zero issues", () => {
  const base = makeMiniTwoClassFixture();
  assert.deepEqual(validatePlan(base, "publish"), []);
});

test("T26 step 1: rejects S6, C5, period 0, unconfigured day, bell overlap, missing midday break, and non-45m duration", () => {
  const base = makeMiniTwoClassFixture();

  const badS6: PlanInput = {
    ...base,
    lessons: [
      ...base.lessons,
      { classId: "cls-10a1", day: 2, shift: "AM", period: 6, subjectCode: "PHYSICS" },
    ],
  };
  assert.ok(codes(badS6, "draft").includes("INVALID_PERIOD"));

  const badC5: PlanInput = {
    ...base,
    lessons: [
      ...base.lessons,
      { classId: "cls-10a1", day: 2, shift: "PM", period: 5, subjectCode: "PHYSICS" },
    ],
  };
  assert.ok(codes(badC5, "draft").includes("INVALID_PERIOD"));

  const badP0: PlanInput = {
    ...base,
    lessons: [
      ...base.lessons,
      { classId: "cls-10a1", day: 2, shift: "AM", period: 0, subjectCode: "PHYSICS" },
    ],
  };
  assert.ok(codes(badP0, "draft").includes("INVALID_PERIOD"));

  const badDay: PlanInput = {
    ...base,
    lessons: [
      ...base.lessons,
      { classId: "cls-10a1", day: 4, shift: "AM", period: 1, subjectCode: "PHYSICS" },
    ],
  };
  assert.ok(codes(badDay, "draft").includes("INVALID_DAY"));

  const overlappingBells: PeriodBell[] = DEFAULT_PERIOD_BELLS.map((b) =>
    b.shift === "AM" && b.period === 2 ? { ...b, startMinutes: 7 * 60 + 40 } : b,
  );
  assert.ok(
    codes({ ...base, periods: overlappingBells }, "draft").includes(
      "PERIOD_TIME_OVERLAP",
    ),
  );

  // S5 ends at 10:30 + 45 = 11:15; C1 starting at 11:15 has no break between shifts
  const noBreakBells: PeriodBell[] = DEFAULT_PERIOD_BELLS.map((b) =>
    b.shift === "PM" && b.period === 1 ? { ...b, startMinutes: 11 * 60 + 15 } : b,
  );
  assert.ok(
    codes({ ...base, periods: noBreakBells }, "draft").includes(
      "PERIOD_TIME_OVERLAP",
    ),
  );

  const wrongDurationBells: PeriodBell[] = DEFAULT_PERIOD_BELLS.map((b) =>
    b.shift === "AM" && b.period === 1 ? { ...b, endMinutes: b.startMinutes + 50 } : b,
  );
  assert.ok(
    codes({ ...base, periods: wrongDurationBells }, "draft").includes(
      "INVALID_PERIOD_DURATION",
    ),
  );
});

test("T26 step 1: rejects teacher conflict across classes/grades, ad-hoc teacher mismatch, missing/duplicate assignment, inactive teacher, invalid class/subject", () => {
  const base = makeMiniTwoClassFixture();

  // Conflict: put 10A2 Literature (Cô Lan) at S3 where 10A1 already has Literature (Cô Lan)
  const conflictLessons = base.lessons.map((l) => {
    if (l.classId === "cls-10a2" && l.period === 1) return { ...l, subjectCode: "ENGLISH" as SubjectCode };
    if (l.classId === "cls-10a2" && l.period === 2) return { ...l, subjectCode: "MATH" as SubjectCode };
    if (l.classId === "cls-10a2" && l.period === 3) return { ...l, subjectCode: "LITERATURE" as SubjectCode };
    return l;
  });
  const conflictIssues = validatePlan({ ...base, lessons: conflictLessons }, "draft");
  const tc = conflictIssues.find((i) => i.code === "TEACHER_CONFLICT");
  assert.ok(tc);
  assert.equal(tc.teacherId, "t-lan");

  // Cross-grade teacher conflict
  const crossGrade: PlanInput = {
    ...base,
    classes: [
      ...base.classes,
      { id: "cls-11a1", classCode: "11A1", gradeLevel: 11 },
    ],
    gradeSlots: [
      ...base.gradeSlots,
      { gradeLevel: 11, day: 2, shift: "AM", period: 3 },
    ],
    quotas: [
      ...base.quotas,
      ...SUBJECT_CODES.map((subjectCode) => ({
        gradeLevel: 11 as const,
        subjectCode,
        weeklyPeriods: subjectCode === "LITERATURE" ? 1 : 0,
      })),
    ],
    assignments: [
      ...base.assignments,
      {
        id: "asg-11a1-lit",
        classId: "cls-11a1",
        subjectCode: "LITERATURE",
        teacherId: "t-lan",
        teacherName: "Cô Lan",
        teacherActive: true,
        revision: 1,
      },
    ],
    lessons: [
      ...base.lessons,
      { classId: "cls-11a1", day: 2, shift: "AM", period: 3, subjectCode: "LITERATURE" },
    ],
  };
  assert.ok(codes(crossGrade, "draft").includes("TEACHER_CONFLICT"));

  // Ad-hoc teacher override rejected in both draft and publish
  const adhoc: PlanInput = {
    ...base,
    lessons: base.lessons.map((l, idx) =>
      idx === 0 ? { ...l, teacherId: "t-other" } : l,
    ),
  };
  assert.ok(codes(adhoc, "draft").includes("TEACHER_MISMATCH"));
  assert.ok(codes(adhoc, "publish").includes("TEACHER_MISMATCH"));

  // Missing assignment & inactive teacher
  const missingAsg: PlanInput = {
    ...base,
    assignments: base.assignments.filter((a) => a.id !== "asg-10a1-math"),
  };
  assert.ok(codes(missingAsg, "draft").includes("MISSING_ASSIGNMENT"));

  const inactiveTeacher: PlanInput = {
    ...base,
    assignments: base.assignments.map((a) =>
      a.id === "asg-10a1-math" ? { ...a, teacherActive: false } : a,
    ),
  };
  assert.ok(codes(inactiveTeacher, "draft").includes("INACTIVE_TEACHER"));

  // Duplicate assignment
  const dupAsg: PlanInput = {
    ...base,
    assignments: [...base.assignments, base.assignments[0]!],
  };
  assert.ok(codes(dupAsg, "draft").includes("DUPLICATE_ASSIGNMENT"));

  // Out-of-scope class & subject
  const badClass: PlanInput = {
    ...base,
    lessons: [
      ...base.lessons,
      { classId: "cls-unknown", day: 2, shift: "AM", period: 1, subjectCode: "MATH" },
    ],
  };
  assert.ok(codes(badClass, "draft").includes("INVALID_CLASS"));

  const badSubject: PlanInput = {
    ...base,
    lessons: [
      ...base.lessons,
      {
        classId: "cls-10a1",
        day: 2,
        shift: "AM",
        period: 1,
        subjectCode: "HISTORY" as SubjectCode,
      },
    ],
  };
  assert.ok(codes(badSubject, "draft").includes("INVALID_SUBJECT"));
});

test("T26 step 1: draft allows missing slots & reports missing progress, while publish enforces completeness and equal quota totals", () => {
  const base = makeMiniTwoClassFixture();
  const partialDraft: PlanInput = {
    ...base,
    lessons: base.lessons.slice(0, 6), // missing 2 lessons in 10A2
  };
  assert.deepEqual(validatePlan(partialDraft, "draft"), []);
  const progress = summarizePlanProgress(partialDraft);
  const p10a2 = progress.find((p) => p.classId === "cls-10a2")!;
  assert.equal(p10a2.emptySlots, 2);
  assert.equal(p10a2.scheduledSlots, 2);
  assert.equal(p10a2.expectedSlots, 4);

  const pubIssues = codes(partialDraft, "publish");
  assert.ok(pubIssues.includes("MISSING_LESSON"));
  assert.ok(pubIssues.includes("WEEKLY_QUOTA_MISMATCH"));

  // Over-quota is rejected even in draft
  const overQuotaDraft: PlanInput = {
    ...base,
    quotas: base.quotas.map((q) =>
      q.subjectCode === "MATH" ? { ...q, weeklyPeriods: 1 } : q,
    ),
  };
  assert.ok(codes(overQuotaDraft, "draft").includes("WEEKLY_QUOTA_MISMATCH"));

  // Total quota != grade slots rejected in publish
  const badTotal: PlanInput = {
    ...base,
    quotas: base.quotas.map((q) =>
      q.subjectCode === "PHYSICS" ? { ...q, weeklyPeriods: 1 } : q,
    ),
  };
  assert.ok(codes(badTotal, "publish").includes("QUOTA_TOTAL_MISMATCH"));
});

test("T26 step 1: time formatting and timetable view query params parser", () => {
  assert.equal(formatMinutesToTime(7 * 60), "07:00");
  assert.equal(formatMinutesToTime(13 * 60 + 30), "13:30");

  assert.equal(parseTimetableViewQueryParams(new URLSearchParams()), 1);
  assert.equal(parseTimetableViewQueryParams(new URLSearchParams("term=2")), 2);
  assert.throws(() =>
    parseTimetableViewQueryParams(new URLSearchParams("term=1&studentId=abc")),
  );
  assert.throws(() =>
    parseTimetableViewQueryParams(new URLSearchParams("term=3")),
  );
});
