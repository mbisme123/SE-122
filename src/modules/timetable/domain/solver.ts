import {
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type SubjectCode,
} from "../../../contracts/grades.ts";
import {
  MAX_SAME_SUBJECT_PER_DAY,
  type GradeLevel,
  type Lesson,
  type PlanAssignment,
  type PlanClass,
  type PlanInput,
  type Slot,
  type TimetableIssue,
} from "../../../contracts/timetable.ts";
import { slotDisplayLabel, slotKey, validatePlan } from "./rules.ts";

export type SolveResult =
  | { status: "solved"; lessons: Lesson[]; nodesVisited: number }
  | {
      status: "infeasible" | "limit";
      issues: TimetableIssue[];
      nodesVisited: number;
    };

export interface SolverOptions {
  maxNodes?: number;
  maxTimeMs?: number;
}

const DEFAULT_MAX_NODES = 50_000;
const DEFAULT_MAX_TIME_MS = 3_000;

export function generate(
  input: PlanInput,
  maxNodesOrOpts: number | SolverOptions = DEFAULT_MAX_NODES,
): SolveResult {
  const maxNodes =
    typeof maxNodesOrOpts === "number"
      ? maxNodesOrOpts
      : (maxNodesOrOpts.maxNodes ?? DEFAULT_MAX_NODES);
  const maxTimeMs =
    typeof maxNodesOrOpts === "number"
      ? DEFAULT_MAX_TIME_MS
      : (maxNodesOrOpts.maxTimeMs ?? DEFAULT_MAX_TIME_MS);

  const lockedLessons = input.lessons.filter((l) => l.locked === true);

  // 1. Validate structure + locked lessons first
  const structuralIssues = validatePlan(
    { ...input, lessons: lockedLessons },
    "draft",
  );
  if (structuralIssues.length > 0) {
    return {
      status: "infeasible",
      issues: structuralIssues,
      nodesVisited: 0,
    };
  }

  const classes = [...input.classes];
  if (classes.length === 0) {
    return {
      status: "infeasible",
      issues: [
        {
          code: "INVALID_CLASS",
          message: "Không có lớp học nào trong phạm vi xếp thời khóa biểu.",
        },
      ],
      nodesVisited: 0,
    };
  }

  const preIssues: TimetableIssue[] = [];

  // Map grade slots per gradeLevel
  const gradeSlotsByGrade = new Map<GradeLevel, Slot[]>();
  for (const g of [10, 11, 12] as const) {
    gradeSlotsByGrade.set(g, []);
  }
  for (const gs of input.gradeSlots) {
    gradeSlotsByGrade.get(gs.gradeLevel)?.push({
      day: gs.day,
      shift: gs.shift,
      period: gs.period,
    });
  }
  for (const list of gradeSlotsByGrade.values()) {
    list.sort((a, b) => {
      if (a.day !== b.day) return a.day - b.day;
      if (a.shift !== b.shift) return a.shift === "AM" ? -1 : 1;
      return a.period - b.period;
    });
  }

  const quotaMap = new Map<string, number>();
  for (const q of input.quotas) {
    quotaMap.set(`${q.gradeLevel}:${q.subjectCode}`, q.weeklyPeriods);
  }

  const activeGrades = Array.from(new Set(classes.map((c) => c.gradeLevel))).sort(
    (a, b) => a - b,
  );
  for (const gradeLevel of activeGrades) {
    const slotCount = gradeSlotsByGrade.get(gradeLevel)?.length ?? 0;
    const quotaSum = SUBJECT_CODES.reduce(
      (sum, sub) => sum + (quotaMap.get(`${gradeLevel}:${sub}`) ?? 0),
      0,
    );
    if (slotCount === 0 || quotaSum !== slotCount) {
      preIssues.push({
        code: "QUOTA_TOTAL_MISMATCH",
        gradeLevel,
        expected: slotCount,
        actual: quotaSum,
        message:
          slotCount === 0
            ? `Khối ${gradeLevel} chưa bật ô học nào để xếp lịch.`
            : `Khối ${gradeLevel} có tổng định mức ${quotaSum} tiết nhưng đang mở ${slotCount} ô học.`,
      });
    }
  }

  const assignmentMap = new Map<string, PlanAssignment>();
  for (const a of input.assignments) {
    assignmentMap.set(`${a.classId}:${a.subjectCode}`, a);
  }

  // Check assignments & daily capacity for each class + subject
  const teacherDemandMap = new Map<
    string,
    {
      teacherName: string;
      requiredPeriods: number;
      classes: Map<string, PlanClass>;
    }
  >();

  for (const cls of classes) {
    const slots = gradeSlotsByGrade.get(cls.gradeLevel) ?? [];
    const slotsPerDay = new Map<number, number>();
    for (const s of slots) {
      slotsPerDay.set(s.day, (slotsPerDay.get(s.day) ?? 0) + 1);
    }
    let dailyCapacityCap = 0;
    for (const count of slotsPerDay.values()) {
      dailyCapacityCap += Math.min(MAX_SAME_SUBJECT_PER_DAY, count);
    }

    for (const subjectCode of SUBJECT_CODES) {
      const req = quotaMap.get(`${cls.gradeLevel}:${subjectCode}`) ?? 0;
      if (req <= 0) continue;

      const asg = assignmentMap.get(`${cls.id}:${subjectCode}`);
      if (!asg) {
        preIssues.push({
          code: "MISSING_ASSIGNMENT",
          classId: cls.id,
          classCode: cls.classCode,
          subjectCode,
          message: `Lớp ${cls.classCode} cần ${req} tiết môn ${SUBJECT_LABELS[subjectCode]} nhưng chưa có phân công giáo viên.`,
        });
        continue;
      }
      if (asg.teacherActive === false) {
        preIssues.push({
          code: "INACTIVE_TEACHER",
          classId: cls.id,
          classCode: cls.classCode,
          subjectCode,
          teacherId: asg.teacherId,
          teacherName: asg.teacherName,
          message: `Giáo viên ${asg.teacherName ?? asg.teacherId} phụ trách ${SUBJECT_LABELS[subjectCode]} lớp ${cls.classCode} đã ngừng hoạt động.`,
        });
        continue;
      }

      if (req > dailyCapacityCap) {
        preIssues.push({
          code: "SUBJECT_DAILY_CAPACITY_EXCEEDED",
          classId: cls.id,
          classCode: cls.classCode,
          gradeLevel: cls.gradeLevel,
          subjectCode,
          expected: dailyCapacityCap,
          actual: req,
          message: `Lớp ${cls.classCode} cần ${req} tiết môn ${SUBJECT_LABELS[subjectCode]}/tuần nhưng với giới hạn tối đa ${MAX_SAME_SUBJECT_PER_DAY} tiết/ngày chỉ xếp được tối đa ${dailyCapacityCap} tiết.`,
        });
      }

      let tDemand = teacherDemandMap.get(asg.teacherId);
      if (!tDemand) {
        tDemand = {
          teacherName: asg.teacherName ?? asg.teacherCode ?? asg.teacherId,
          requiredPeriods: 0,
          classes: new Map(),
        };
        teacherDemandMap.set(asg.teacherId, tDemand);
      }
      tDemand.requiredPeriods += req;
      tDemand.classes.set(cls.id, cls);
    }
  }

  // Check teacher global distinct-slot capacity
  for (const [teacherId, info] of teacherDemandMap) {
    const distinctSlotKeys = new Set<string>();
    for (const cls of info.classes.values()) {
      for (const s of gradeSlotsByGrade.get(cls.gradeLevel) ?? []) {
        distinctSlotKeys.add(slotKey(s));
      }
    }
    if (info.requiredPeriods > distinctSlotKeys.size) {
      const shortage = info.requiredPeriods - distinctSlotKeys.size;
      const relatedClassCodes = Array.from(info.classes.values())
        .map((c) => c.classCode)
        .sort();
      preIssues.push({
        code: "TEACHER_CAPACITY_EXCEEDED",
        teacherId,
        teacherName: info.teacherName,
        expected: distinctSlotKeys.size,
        actual: info.requiredPeriods,
        relatedClassCodes,
        message: `Giáo viên ${info.teacherName} cần ${info.requiredPeriods} tiết cho các lớp ${relatedClassCodes.join(", ")} nhưng chỉ có ${distinctSlotKeys.size} ô giờ khác nhau (thiếu ít nhất ${shortage} ô).`,
      });
    }
  }

  if (preIssues.length > 0) {
    return {
      status: "infeasible",
      issues: preIssues,
      nodesVisited: 0,
    };
  }

  // Index all distinct slots across the school
  const allSlotKeyList: string[] = [];
  const allSlotIndexByKey = new Map<string, number>();
  const allSlotDayIdx: number[] = [];
  const dayList = [...input.activeDays].sort((a, b) => a - b);
  const dayIndexByDay = new Map<number, number>(dayList.map((d, idx) => [d, idx]));

  const sortedAllSlots: Slot[] = [];
  const seenAll = new Set<string>();
  for (const g of activeGrades) {
    for (const s of gradeSlotsByGrade.get(g) ?? []) {
      const k = slotKey(s);
      if (!seenAll.has(k)) {
        seenAll.add(k);
        sortedAllSlots.push(s);
      }
    }
  }
  sortedAllSlots.sort((a, b) => {
    if (a.day !== b.day) return a.day - b.day;
    if (a.shift !== b.shift) return a.shift === "AM" ? -1 : 1;
    return a.period - b.period;
  });
  for (const s of sortedAllSlots) {
    const k = slotKey(s);
    allSlotIndexByKey.set(k, allSlotKeyList.length);
    allSlotKeyList.push(k);
    allSlotDayIdx.push(dayIndexByDay.get(s.day)!);
  }

  const numClasses = classes.length;
  const numSubjects = SUBJECT_CODES.length;
  const numDays = dayList.length;
  const numSlots = allSlotKeyList.length;

  // Map teachers to 0..numTeachers-1
  const teacherIdList: string[] = [];
  const teacherIdxById = new Map<string, number>();
  const classSubTeacher = Array.from({ length: numClasses }, () =>
    new Int32Array(numSubjects).fill(-1),
  );
  const remainingQuota = Array.from({ length: numClasses }, () =>
    new Int32Array(numSubjects),
  );
  const dailyCount = Array.from({ length: numClasses }, () =>
    Array.from({ length: numDays }, () => new Int32Array(numSubjects)),
  );

  for (let c = 0; c < numClasses; c++) {
    const cls = classes[c]!;
    for (let sub = 0; sub < numSubjects; sub++) {
      const subCode = SUBJECT_CODES[sub]!;
      const req = quotaMap.get(`${cls.gradeLevel}:${subCode}`) ?? 0;
      remainingQuota[c]![sub] = req;
      if (req > 0) {
        const asg = assignmentMap.get(`${cls.id}:${subCode}`)!;
        let tIdx = teacherIdxById.get(asg.teacherId);
        if (tIdx === undefined) {
          tIdx = teacherIdList.length;
          teacherIdList.push(asg.teacherId);
          teacherIdxById.set(asg.teacherId, tIdx);
        }
        classSubTeacher[c]![sub] = tIdx;
      }
    }
  }

  const numTeachers = teacherIdList.length;
  const teacherBusy = Array.from({ length: numTeachers }, () =>
    new Uint8Array(numSlots),
  );
  const teacherRemaining = new Int32Array(numTeachers);
  const teacherClasses: number[][] = Array.from(
    { length: numTeachers },
    () => [],
  );
  const teacherClassSubjects: Array<Array<{ cIdx: number; subIdx: number }>> =
    Array.from({ length: numTeachers }, () => []);

  for (let c = 0; c < numClasses; c++) {
    for (let sub = 0; sub < numSubjects; sub++) {
      const req = remainingQuota[c]![sub]!;
      if (req > 0) {
        const tIdx = classSubTeacher[c]![sub]!;
        teacherRemaining[tIdx]! += req;
        teacherClassSubjects[tIdx]!.push({ cIdx: c, subIdx: sub });
        if (!teacherClasses[tIdx]!.includes(c)) {
          teacherClasses[tIdx]!.push(c);
        }
      }
    }
  }

  const classSlotOpen = Array.from({ length: numClasses }, () =>
    new Uint8Array(numSlots),
  );
  const classSlotAssigned = Array.from({ length: numClasses }, () =>
    new Int32Array(numSlots).fill(-1),
  );

  const classByIdIdx = new Map(classes.map((c, idx) => [c.id, idx]));
  const subIdxByCode = new Map<SubjectCode, number>(
    SUBJECT_CODES.map((s, idx) => [s, idx]),
  );

  for (let c = 0; c < numClasses; c++) {
    const cls = classes[c]!;
    for (const s of gradeSlotsByGrade.get(cls.gradeLevel) ?? []) {
      const sIdx = allSlotIndexByKey.get(slotKey(s))!;
      classSlotOpen[c]![sIdx] = 1;
    }
  }

  // Apply locked lessons
  for (const locked of lockedLessons) {
    const cIdx = classByIdIdx.get(locked.classId)!;
    const subIdx = subIdxByCode.get(locked.subjectCode)!;
    const sIdx = allSlotIndexByKey.get(slotKey(locked))!;
    const dIdx = dayIndexByDay.get(locked.day)!;
    const tIdx = classSubTeacher[cIdx]![subIdx]!;
    if (tIdx < 0) {
      return {
        status: "infeasible",
        issues: [
          {
            code: "WEEKLY_QUOTA_MISMATCH",
            classId: locked.classId,
            classCode: classes[cIdx]!.classCode,
            subjectCode: locked.subjectCode,
            slot: { day: locked.day, shift: locked.shift, period: locked.period },
            message: `Ô đã khóa ${slotDisplayLabel(locked)} của lớp ${classes[cIdx]!.classCode} có định mức bằng 0.`,
          },
        ],
        nodesVisited: 0,
      };
    }
    classSlotOpen[cIdx]![sIdx] = 0;
    classSlotAssigned[cIdx]![sIdx] = subIdx;
    remainingQuota[cIdx]![subIdx]! -= 1;
    dailyCount[cIdx]![dIdx]![subIdx]! += 1;
    teacherBusy[tIdx]![sIdx] = 1;
    teacherRemaining[tIdx]! -= 1;
  }

  type OpenCell = {
    cIdx: number;
    sIdx: number;
    dIdx: number;
    slot: Slot;
  };
  const openCells: OpenCell[] = [];
  for (let c = 0; c < numClasses; c++) {
    for (let sIdx = 0; sIdx < numSlots; sIdx++) {
      if (classSlotOpen[c]![sIdx] === 1) {
        openCells.push({
          cIdx: c,
          sIdx,
          dIdx: allSlotDayIdx[sIdx]!,
          slot: sortedAllSlots[sIdx]!,
        });
      }
    }
  }

  if (openCells.length === 0) {
    const finalIssues = validatePlan({ ...input, lessons: lockedLessons }, "publish");
    if (finalIssues.length > 0) {
      return { status: "infeasible", issues: finalIssues, nodesVisited: 0 };
    }
    return {
      status: "solved",
      lessons: lockedLessons.map((l) => ({
        classId: l.classId,
        day: l.day,
        shift: l.shift,
        period: l.period,
        subjectCode: l.subjectCode,
      })),
      nodesVisited: 0,
    };
  }

  if (maxNodes <= 0) {
    return {
      status: "limit",
      issues: [
        {
          code: "SOLVER_LIMIT",
          message:
            "Chưa tìm được lịch trong giới hạn tìm kiếm; bạn có thể giữ bản nháp hiện tại và chỉnh tay.",
        },
      ],
      nodesVisited: 0,
    };
  }

  // Precompute class slots per day for fast forward checking
  const classDaySlots: number[][][] = Array.from({ length: numClasses }, (_, c) =>
    Array.from({ length: numDays }, (__, d) => {
      const arr: number[] = [];
      for (let sIdx = 0; sIdx < numSlots; sIdx++) {
        if (allSlotDayIdx[sIdx] === d && classSlotOpen[c]![sIdx] === 1) {
          arr.push(sIdx);
        }
      }
      return arr;
    }),
  );

  let nodesVisited = 0;
  let hitLimit = false;
  const startMs = Date.now();
  const cellOccupied = new Uint8Array(openCells.length);

  function forwardCheckAndSelectMRV(): {
    feasible: boolean;
    cellIdx: number;
    candidates: number[];
  } {
    // 1. Check teacher distinct-slot availability for remaining demand
    for (let t = 0; t < numTeachers; t++) {
      const req = teacherRemaining[t]!;
      if (req <= 0) continue;
      let freeSlotCount = 0;
      const pairs = teacherClassSubjects[t]!;
      for (let sIdx = 0; sIdx < numSlots; sIdx++) {
        if (teacherBusy[t]![sIdx]) continue;
        const dIdx = allSlotDayIdx[sIdx]!;
        let usable = false;
        for (let k = 0; k < pairs.length; k++) {
          const pair = pairs[k]!;
          if (
            classSlotOpen[pair.cIdx]![sIdx] === 1 &&
            remainingQuota[pair.cIdx]![pair.subIdx]! > 0 &&
            dailyCount[pair.cIdx]![dIdx]![pair.subIdx]! < MAX_SAME_SUBJECT_PER_DAY
          ) {
            usable = true;
            break;
          }
        }
        if (usable) {
          freeSlotCount += 1;
          if (freeSlotCount >= req) break;
        }
      }
      if (freeSlotCount < req) {
        return { feasible: false, cellIdx: -1, candidates: [] };
      }
    }

    // 2. Check per-(class, subject) daily-capped opportunities and compute opportunities map for ordering
    const oppCounts = Array.from({ length: numClasses }, () =>
      new Int32Array(numSubjects),
    );
    for (let c = 0; c < numClasses; c++) {
      for (let sub = 0; sub < numSubjects; sub++) {
        const req = remainingQuota[c]![sub]!;
        if (req <= 0) continue;
        const tIdx = classSubTeacher[c]![sub]!;
        let totalOpp = 0;
        for (let d = 0; d < numDays; d++) {
          const dayRem = MAX_SAME_SUBJECT_PER_DAY - dailyCount[c]![d]![sub]!;
          if (dayRem <= 0) continue;
          const daySlots = classDaySlots[c]![d]!;
          let dayFree = 0;
          for (let k = 0; k < daySlots.length; k++) {
            const sIdx = daySlots[k]!;
            if (classSlotOpen[c]![sIdx] === 1 && !teacherBusy[tIdx]![sIdx]) {
              dayFree += 1;
            }
          }
          totalOpp += Math.min(dayRem, dayFree);
        }
        if (totalOpp < req) {
          return { feasible: false, cellIdx: -1, candidates: [] };
        }
        oppCounts[c]![sub] = totalOpp;
      }
    }

    // 3. MRV open cell selection
    let bestCellIdx = -1;
    let bestCandidates: number[] = [];
    for (let i = 0; i < openCells.length; i++) {
      if (cellOccupied[i]) continue;
      const cell = openCells[i]!;
      const c = cell.cIdx;
      const sIdx = cell.sIdx;
      const dIdx = cell.dIdx;
      const candidates: number[] = [];
      for (let sub = 0; sub < numSubjects; sub++) {
        if (remainingQuota[c]![sub]! <= 0) continue;
        if (dailyCount[c]![dIdx]![sub]! >= MAX_SAME_SUBJECT_PER_DAY) continue;
        const tIdx = classSubTeacher[c]![sub]!;
        if (teacherBusy[tIdx]![sIdx]) continue;
        candidates.push(sub);
      }
      if (candidates.length === 0) {
        return { feasible: false, cellIdx: -1, candidates: [] };
      }
      if (bestCellIdx === -1 || candidates.length < bestCandidates.length) {
        bestCellIdx = i;
        bestCandidates = candidates;
        if (candidates.length === 1) break;
      }
    }

    // Sort bestCandidates by least slack first, then higher remaining quota, then subIdx
    if (bestCellIdx !== -1 && bestCandidates.length > 1) {
      const c = openCells[bestCellIdx]!.cIdx;
      bestCandidates.sort((a, b) => {
        const slackA = oppCounts[c]![a]! - remainingQuota[c]![a]!;
        const slackB = oppCounts[c]![b]! - remainingQuota[c]![b]!;
        if (slackA !== slackB) return slackA - slackB;
        const remDiff = remainingQuota[c]![b]! - remainingQuota[c]![a]!;
        if (remDiff !== 0) return remDiff;
        return a - b;
      });
    }

    return { feasible: true, cellIdx: bestCellIdx, candidates: bestCandidates };
  }

  function search(assignedCount: number): boolean {
    if (assignedCount === openCells.length) {
      return true;
    }
    if (nodesVisited >= maxNodes || Date.now() - startMs > maxTimeMs) {
      hitLimit = true;
      return false;
    }

    const step = forwardCheckAndSelectMRV();
    if (!step.feasible || step.cellIdx === -1) {
      return false;
    }

    const cellIdx = step.cellIdx;
    const cell = openCells[cellIdx]!;
    const { cIdx, sIdx, dIdx } = cell;

    cellOccupied[cellIdx] = 1;
    classSlotOpen[cIdx]![sIdx] = 0;

    for (const subIdx of step.candidates) {
      if (nodesVisited >= maxNodes || Date.now() - startMs > maxTimeMs) {
        hitLimit = true;
        break;
      }
      nodesVisited += 1;
      const tIdx = classSubTeacher[cIdx]![subIdx]!;

      classSlotAssigned[cIdx]![sIdx] = subIdx;
      remainingQuota[cIdx]![subIdx]! -= 1;
      dailyCount[cIdx]![dIdx]![subIdx]! += 1;
      teacherBusy[tIdx]![sIdx] = 1;
      teacherRemaining[tIdx]! -= 1;

      if (search(assignedCount + 1)) {
        return true;
      }

      teacherRemaining[tIdx]! += 1;
      teacherBusy[tIdx]![sIdx] = 0;
      dailyCount[cIdx]![dIdx]![subIdx]! -= 1;
      remainingQuota[cIdx]![subIdx]! += 1;
      classSlotAssigned[cIdx]![sIdx] = -1;

      if (hitLimit) break;
    }

    classSlotOpen[cIdx]![sIdx] = 1;
    cellOccupied[cellIdx] = 0;
    return false;
  }

  const solved = search(0);

  if (!solved) {
    if (hitLimit) {
      return {
        status: "limit",
        issues: [
          {
            code: "SOLVER_LIMIT",
            message:
              "Chưa tìm được lịch trong giới hạn tìm kiếm; bạn có thể giữ bản nháp hiện tại và chỉnh tay.",
          },
        ],
        nodesVisited,
      };
    }
    return {
      status: "infeasible",
      issues: [
        {
          code: "SOLVER_INFEASIBLE",
          message:
            "Không tồn tại lịch hợp lệ thỏa mãn đồng thời khung giờ, định mức, phân công giáo viên và các ô đã khóa.",
        },
      ],
      nodesVisited,
    };
  }

  const lessons: Lesson[] = [];
  for (let c = 0; c < numClasses; c++) {
    const cls = classes[c]!;
    for (let sIdx = 0; sIdx < numSlots; sIdx++) {
      const subIdx = classSlotAssigned[c]![sIdx]!;
      if (subIdx >= 0) {
        const s = sortedAllSlots[sIdx]!;
        lessons.push({
          classId: cls.id,
          day: s.day,
          shift: s.shift,
          period: s.period,
          subjectCode: SUBJECT_CODES[subIdx]!,
        });
      }
    }
  }

  const publishIssues = validatePlan({ ...input, lessons }, "publish");
  if (publishIssues.length > 0) {
    return {
      status: "infeasible",
      issues: publishIssues,
      nodesVisited,
    };
  }

  return { status: "solved", lessons, nodesVisited };
}
