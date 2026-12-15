import assert from "node:assert/strict";
import test from "node:test";
import {
  GRADEBOOK_CLASS_CODES,
  GRADEBOOK_SCHOOL_YEAR,
  SUBJECT_CODES,
  type SubjectCode,
} from "../../src/contracts/grades.ts";
import {
  DEFAULT_PERIOD_BELLS,
  GRADE_LEVELS,
  type PlanAssignment,
  type PlanClass,
  type PlanGradeSlot,
  type PlanInput,
  type PlanQuota,
} from "../../src/contracts/timetable.ts";
import { validatePlan } from "../../src/modules/timetable/domain/rules.ts";
import { generate } from "../../src/modules/timetable/domain/solver.ts";

function makeAcceptance180Fixture(separate10A2MathTeacher = false): PlanInput {
  const classes: PlanClass[] = GRADEBOOK_CLASS_CODES.map((code, idx) => ({
    id: `cls-${code}`,
    classCode: code,
    gradeLevel: (idx < 2 ? 10 : idx < 4 ? 11 : 12) as 10 | 11 | 12,
  }));

  const activeDays = [2, 3, 4, 5, 6];
  const gradeSlots: PlanGradeSlot[] = [];
  for (const gradeLevel of GRADE_LEVELS) {
    for (const day of activeDays) {
      for (const period of [1, 2, 3, 4]) {
        gradeSlots.push({ gradeLevel, day, shift: "AM", period });
      }
      for (const period of [1, 2]) {
        gradeSlots.push({ gradeLevel, day, shift: "PM", period });
      }
    }
  }

  const quotas: PlanQuota[] = [];
  for (const gradeLevel of GRADE_LEVELS) {
    for (const subjectCode of SUBJECT_CODES) {
      quotas.push({ gradeLevel, subjectCode, weeklyPeriods: 5 });
    }
  }

  const assignments: PlanAssignment[] = [];
  for (const cls of classes) {
    for (const subjectCode of SUBJECT_CODES) {
      const teacherId =
        separate10A2MathTeacher &&
        cls.classCode === "10A2" &&
        subjectCode === "MATH"
          ? "teacher-MATH-10A2"
          : `teacher-${subjectCode}`;
      assignments.push({
        id: `asg-${cls.classCode}-${subjectCode}`,
        classId: cls.id,
        subjectCode,
        teacherId,
        teacherName: teacherId,
        teacherActive: true,
        revision: 1,
      });
    }
  }

  return {
    schoolYear: GRADEBOOK_SCHOOL_YEAR,
    term: 1,
    activeDays,
    periods: DEFAULT_PERIOD_BELLS,
    classes,
    gradeSlots,
    quotas,
    assignments,
    lessons: [],
  };
}

test("T26 Step 4: solves 180-lesson acceptance dataset cleanly with zero publish issues", () => {
  const input = makeAcceptance180Fixture(false);
  const result = generate(input, 50_000);
  assert.equal(result.status, "solved");
  if (result.status !== "solved") return;
  assert.equal(result.lessons.length, 180);
  assert.deepEqual(
    validatePlan({ ...input, lessons: result.lessons }, "publish"),
    [],
  );
});

test("T26 Step 4: solves 180-lesson dataset with separate Math teacher for 10A2 and preserves locked lessons", () => {
  const base = makeAcceptance180Fixture(true);
  const lockedInput: PlanInput = {
    ...base,
    lessons: [
      {
        classId: "cls-10A1",
        day: 2,
        shift: "AM",
        period: 1,
        subjectCode: "MATH",
        locked: true,
      },
      {
        classId: "cls-10A2",
        day: 2,
        shift: "AM",
        period: 2,
        subjectCode: "MATH",
        locked: true,
      },
    ],
  };

  const result = generate(lockedInput, 50_000);
  assert.equal(result.status, "solved");
  if (result.status !== "solved") return;
  assert.equal(result.lessons.length, 180);

  assert.ok(
    result.lessons.some(
      (l) =>
        l.classId === "cls-10A1" &&
        l.day === 2 &&
        l.shift === "AM" &&
        l.period === 1 &&
        l.subjectCode === "MATH",
    ),
  );
  assert.ok(
    result.lessons.some(
      (l) =>
        l.classId === "cls-10A2" &&
        l.day === 2 &&
        l.shift === "AM" &&
        l.period === 2 &&
        l.subjectCode === "MATH",
    ),
  );
  assert.deepEqual(
    validatePlan({ ...lockedInput, lessons: result.lessons }, "publish"),
    [],
  );

  // When all 5 non-Math teachers teach 30/30 slots, locking BOTH 10A1 and 10A2 to Math at the exact same slot
  // leaves only 4 classes for 5 full-time teachers -> solver proves infeasible;
  // adding a 2nd Physics teacher frees a slot at S1 Mon so simultaneous Math solves cleanly!
  const withSecondPhysics: PlanInput = {
    ...lockedInput,
    assignments: lockedInput.assignments.map((a) =>
      a.classId === "cls-10A2" && a.subjectCode === "PHYSICS"
        ? {
            ...a,
            teacherId: "teacher-PHYSICS-10A2",
            teacherName: "teacher-PHYSICS-10A2",
          }
        : a,
    ),
    lessons: [
      {
        classId: "cls-10A1",
        day: 2,
        shift: "AM",
        period: 1,
        subjectCode: "MATH",
        locked: true,
      },
      {
        classId: "cls-10A2",
        day: 2,
        shift: "AM",
        period: 1,
        subjectCode: "MATH",
        locked: true,
      },
    ],
  };
  const simultaneousRes = generate(withSecondPhysics, 50_000);
  assert.equal(simultaneousRes.status, "solved");
  if (simultaneousRes.status === "solved") {
    assert.deepEqual(
      validatePlan(
        { ...withSecondPhysics, lessons: simultaneousRes.lessons },
        "publish",
      ),
      [],
    );
  }
});

test("T26 Step 4: detects infeasible locked teacher conflict, 11 periods in 5 days, and cross-grade teacher slot shortage", () => {
  const base = makeAcceptance180Fixture(false);

  // 1. Two locked cells with same teacher (Cô An / teacher-MATH) at same slot -> infeasible
  const lockedConflict: PlanInput = {
    ...base,
    lessons: [
      {
        classId: "cls-10A1",
        day: 2,
        shift: "AM",
        period: 1,
        subjectCode: "MATH",
        locked: true,
      },
      {
        classId: "cls-11A1",
        day: 2,
        shift: "AM",
        period: 1,
        subjectCode: "MATH",
        locked: true,
      },
    ],
  };
  const r1 = generate(lockedConflict, 50_000);
  assert.equal(r1.status, "infeasible");
  if (r1.status !== "infeasible") return;
  assert.ok(r1.issues.some((i) => i.code === "TEACHER_CONFLICT"));

  // 2. 11 periods in 5 days (daily max 2 -> max 10/week) -> infeasible
  const elevenPeriods: PlanInput = {
    ...base,
    quotas: base.quotas.map((q) => {
      if (q.gradeLevel !== 10) return q;
      if (q.subjectCode === "MATH") return { ...q, weeklyPeriods: 11 };
      if (q.subjectCode === "PHYSICS") return { ...q, weeklyPeriods: 4 };
      if (q.subjectCode === "CHEMISTRY") return { ...q, weeklyPeriods: 4 };
      if (q.subjectCode === "LITERATURE") return { ...q, weeklyPeriods: 4 };
      if (q.subjectCode === "ENGLISH") return { ...q, weeklyPeriods: 4 };
      if (q.subjectCode === "BIOLOGY") return { ...q, weeklyPeriods: 3 };
      return q;
    }),
  };
  const r2 = generate(elevenPeriods, 50_000);
  assert.equal(r2.status, "infeasible");
  if (r2.status !== "infeasible") return;
  assert.ok(
    r2.issues.some((i) => i.code === "SUBJECT_DAILY_CAPACITY_EXCEEDED"),
  );

  // 3. Cross-grade teacher overload: Cô An teaches 6 periods in 10A1 + 6 in 11A1 = 12 periods,
  // while 10A1 and 11A1 together only have 10 distinct slots!
  const classes: PlanClass[] = [
    { id: "cls-10A1", classCode: "10A1", gradeLevel: 10 },
    { id: "cls-11A1", classCode: "11A1", gradeLevel: 11 },
  ];
  const slots: PlanGradeSlot[] = [];
  for (const gradeLevel of [10, 11] as const) {
    for (const day of [2, 3, 4, 5, 6]) {
      slots.push({ gradeLevel, day, shift: "AM", period: 1 });
      slots.push({ gradeLevel, day, shift: "AM", period: 2 });
    }
  }
  const smallQuotas: PlanQuota[] = [];
  for (const gradeLevel of [10, 11] as const) {
    for (const subjectCode of SUBJECT_CODES) {
      smallQuotas.push({
        gradeLevel,
        subjectCode,
        weeklyPeriods:
          subjectCode === "MATH" ? 6 : subjectCode === "PHYSICS" ? 4 : 0,
      });
    }
  }
  const smallAssignments: PlanAssignment[] = [];
  for (const cls of classes) {
    for (const subjectCode of ["MATH", "PHYSICS"] as SubjectCode[]) {
      smallAssignments.push({
        id: `asg-${cls.id}-${subjectCode}`,
        classId: cls.id,
        subjectCode,
        teacherId:
          subjectCode === "MATH" ? "teacher-co-an" : `teacher-phys-${cls.id}`,
        teacherName:
          subjectCode === "MATH" ? "Cô An" : `GV Lý ${cls.classCode}`,
        teacherActive: true,
        revision: 1,
      });
    }
  }
  const overloadedTeacher: PlanInput = {
    schoolYear: GRADEBOOK_SCHOOL_YEAR,
    term: 1,
    activeDays: [2, 3, 4, 5, 6],
    periods: DEFAULT_PERIOD_BELLS,
    classes,
    gradeSlots: slots,
    quotas: smallQuotas,
    assignments: smallAssignments,
    lessons: [],
  };
  const r3 = generate(overloadedTeacher, 50_000);
  assert.equal(r3.status, "infeasible");
  if (r3.status !== "infeasible") return;
  const capIssue = r3.issues.find(
    (i) => i.code === "TEACHER_CAPACITY_EXCEEDED",
  );
  assert.ok(capIssue);
  assert.equal(capIssue.expected, 10);
  assert.equal(capIssue.actual, 12);
  assert.deepEqual(capIssue.relatedClassCodes?.slice().sort(), [
    "10A1",
    "11A1",
  ]);
});

test("T26 Step 4: maxNodes = 0 returns limit without failing as infeasible", () => {
  const input = makeAcceptance180Fixture(false);
  const result = generate(input, 0);
  assert.equal(result.status, "limit");
  if (result.status !== "limit") return;
  assert.ok(result.issues.some((i) => i.code === "SOLVER_LIMIT"));
});

test("T26: 12 teachers cover 36 assignments and 180 lessons without conflicts", () => {
  const base = makeAcceptance180Fixture();
  const assignments = base.assignments.map((a) => {
    const teacherId = a.subjectCode + "-" + a.classId.slice(-1);
    return { ...a, teacherId, teacherName: teacherId };
  });
  assert.equal(assignments.length, 36);
  assert.equal(new Set(assignments.map((a) => a.teacherId)).size, 12);
  const input = { ...base, assignments };
  const result = generate(input, 50_000);
  assert.equal(result.status, "solved");
  if (result.status !== "solved") return;
  assert.equal(result.lessons.length, 180);
  assert.deepEqual(
    validatePlan({ ...input, lessons: result.lessons }, "publish"),
    [],
  );
});
