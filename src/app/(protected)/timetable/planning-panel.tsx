"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  GRADEBOOK_SCHOOL_YEAR,
  SUBJECT_CODES,
  SUBJECT_LABELS,
  type SubjectCode,
  type Term,
} from "../../../contracts/grades.ts";
import {
  GRADE_LEVELS,
  PERIOD_DURATION_MINUTES,
  TIMETABLE_DAY_LABELS,
  TIMETABLE_VALID_DAYS,
  type GradeLevel,
  type PeriodBell,
  type PlanGradeSlot,
  type PlanInput,
  type PlanLesson,
  type PlanQuota,
  type TimetableIssue,
  type TimetablePlanDto,
  type TimetableShift,
} from "../../../contracts/timetable.ts";
import {
  formatMinutesToTime,
  slotKey,
  summarizePlanProgress,
  validatePlan,
} from "../../../contracts/timetable-rules.ts";
import WeekGrid, { type StaffGridLessonCell } from "./week-grid.tsx";

type Props = {
  csrf: string;
  initialPlan: TimetablePlanDto;
};

type DraftState = {
  activeDays: number[];
  periods: PeriodBell[];
  gradeSlots: PlanGradeSlot[];
  quotas: PlanQuota[];
  lessons: PlanLesson[];
};

function draftFromPlan(plan: TimetablePlanDto): DraftState {
  return {
    activeDays: [...plan.activeDays].sort((a, b) => a - b),
    periods: plan.periods.map((p) => ({
      shift: p.shift,
      period: p.period,
      startMinutes: p.startMinutes,
      endMinutes: p.endMinutes,
    })),
    gradeSlots: plan.gradeSlots.map((gs) => ({ ...gs })),
    quotas: plan.quotas.map((q) => ({ ...q })),
    lessons: plan.lessons.map((l) => ({
      classId: l.classId,
      day: l.day,
      shift: l.shift,
      period: l.period,
      subjectCode: l.subjectCode,
      locked: l.locked,
    })),
  };
}

function parseTimeInputToMinutes(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export default function PlanningPanel({ csrf, initialPlan }: Props) {
  const [plan, setPlan] = useState<TimetablePlanDto | null>(initialPlan);
  const [draft, setDraft] = useState<DraftState>(() =>
    draftFromPlan(initialPlan),
  );
  const [dirty, setDirty] = useState(false);

  const [configGrade, setConfigGrade] = useState<GradeLevel>(10);
  const [viewMode, setViewMode] = useState<"class" | "teacher">("class");
  const [selectedClassId, setSelectedClassId] = useState<string>(
    initialPlan.classes[0]?.id ?? "",
  );
  const [selectedTeacherId, setSelectedTeacherId] = useState<string>("");
  const [selectedMobileDay, setSelectedMobileDay] = useState<number>(
    initialPlan.activeDays[0] ?? 2,
  );

  const [swapMode, setSwapMode] = useState(false);
  const [swapSource, setSwapSource] = useState<{
    day: number;
    shift: TimetableShift;
    period: number;
  } | null>(null);

  const [cloneSourceId, setCloneSourceId] = useState<string>("");

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [conflictNotice, setConflictNotice] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [serverIssues, setServerIssues] = useState<TimetableIssue[]>([]);

  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!dirty || sessionExpired) return;
    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [dirty, sessionExpired]);

  function applyLoadedPlan(nextPlan: TimetablePlanDto) {
    setPlan(nextPlan);
    setDraft(draftFromPlan(nextPlan));
    setDirty(false);
    setSwapMode(false);
    setSwapSource(null);
    setServerIssues([]);
    setConflictNotice("");
    if (
      !nextPlan.classes.some((c) => c.id === selectedClassId) &&
      nextPlan.classes[0]
    ) {
      setSelectedClassId(nextPlan.classes[0].id);
    }
    const cloneOptions = [
      ...(nextPlan.publishedVersion ? [nextPlan.publishedVersion] : []),
      ...nextPlan.archivedVersions,
    ];
    setCloneSourceId(cloneOptions[0]?.id ?? "");
  }

  async function loadTermPlan(term: Term) {
    if (
      busyAction ||
      (dirty &&
        !window.confirm(
          "Bỏ thay đổi chưa lưu để tải lịch? Chọn Hủy để quay lại lưu nháp.",
        ))
    )
      return;
    const seq = ++requestSeqRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setBusyAction("load");
    setError("");
    setMessage("");
    setConflictNotice("");

    try {
      const response = await fetch(
        `/api/timetables?schoolYear=${GRADEBOOK_SCHOOL_YEAR}&term=${term}`,
        { cache: "no-store", signal: controller.signal },
      );
      const payload = await response.json().catch(() => ({}));
      if (controller.signal.aborted || requestSeqRef.current !== seq) return;
      if (response.status === 401) {
        setPlan(null);
        setSessionExpired(true);
        setError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
        return;
      }
      if (!response.ok || payload.data?.term !== term) {
        setError(
          payload?.error?.message ?? "Không thể tải dữ liệu thời khóa biểu.",
        );
        return;
      }
      applyLoadedPlan(payload.data as TimetablePlanDto);
    } catch {
      if (!controller.signal.aborted && requestSeqRef.current === seq) {
        setError("Không thể kết nối để tải thời khóa biểu.");
      }
    } finally {
      if (requestSeqRef.current === seq) {
        abortControllerRef.current = null;
        setBusyAction(null);
      }
    }
  }

  function handleSelectTerm(nextTerm: Term) {
    if (nextTerm === plan?.term) return;
    void loadTermPlan(nextTerm);
  }

  async function saveDraftPayload(nextDraft: DraftState, successMsg: string) {
    if (!plan) return;
    setBusyAction("save");
    setError("");
    setMessage("");
    setConflictNotice("");
    setServerIssues([]);

    try {
      const response = await fetch("/api/timetables", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          schoolYear: plan.schoolYear,
          term: plan.term,
          expectedVersionId: plan.versionId,
          expectedRevision: plan.revision,
          activeDays: nextDraft.activeDays,
          periods: nextDraft.periods.map((p) => ({
            shift: p.shift,
            period: p.period,
            startMinutes: p.startMinutes,
            endMinutes: p.startMinutes + PERIOD_DURATION_MINUTES,
          })),
          gradeSlots: nextDraft.gradeSlots,
          quotas: nextDraft.quotas,
          lessons: nextDraft.lessons.map((l) => ({
            classId: l.classId,
            day: l.day,
            shift: l.shift,
            period: l.period,
            subjectCode: l.subjectCode,
            locked: Boolean(l.locked),
          })),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 401) {
        setPlan(null);
        setSessionExpired(true);
        setError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
        return;
      }
      if (!response.ok) {
        if (
          response.status === 409 &&
          payload?.error?.code === "REVISION_CONFLICT"
        ) {
          setConflictNotice(
            payload?.error?.message ??
              "Bản nháp vừa thay đổi ở phiên khác. Vui lòng tải lại.",
          );
          return;
        }
        const issues = (payload?.error?.details?.issues ??
          []) as TimetableIssue[];
        setServerIssues(issues);
        setError(payload?.error?.message ?? "Không thể lưu bản nháp.");
        return;
      }
      applyLoadedPlan(payload.data as TimetablePlanDto);
      setMessage(successMsg);
    } catch {
      setError("Không thể kết nối khi lưu bản nháp.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerate() {
    if (!plan) return;
    if (dirty) {
      setError("Vui lòng bấm Lưu nháp trước khi sinh lịch tự động.");
      return;
    }
    setBusyAction("generate");
    setError("");
    setMessage("");
    setConflictNotice("");
    setServerIssues([]);

    try {
      const response = await fetch("/api/timetables/generate", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          schoolYear: plan.schoolYear,
          term: plan.term,
          expectedVersionId: plan.versionId,
          expectedRevision: plan.revision,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 401) {
        setPlan(null);
        setSessionExpired(true);
        setError("Phiên đăng nhập đã hết hạn.");
        return;
      }
      if (!response.ok) {
        if (response.status === 409) {
          setConflictNotice(
            payload?.error?.message ?? "Dữ liệu thay đổi khi đang sinh lịch.",
          );
          return;
        }
        const issues = (payload?.error?.details?.issues ??
          []) as TimetableIssue[];
        setServerIssues(issues);
        setError(payload?.error?.message ?? "Không thể sinh lịch tự động.");
        return;
      }
      const next = payload.data as TimetablePlanDto;
      applyLoadedPlan(next);
      setMessage(
        `Đã sinh xong ${next.lessons.length} tiết vào bản nháp (v${next.revision}). Kiểm tra lại và bấm Công bố lịch.`,
      );
    } catch {
      setError("Không thể kết nối khi sinh lịch.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handlePublish() {
    if (!plan) return;
    if (dirty) {
      setError(
        "Bạn có thay đổi chưa lưu. Vui lòng bấm Lưu nháp trước khi công bố.",
      );
      return;
    }
    setBusyAction("publish");
    setError("");
    setMessage("");
    setConflictNotice("");
    setServerIssues([]);

    try {
      const response = await fetch("/api/timetables/publish", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          schoolYear: plan.schoolYear,
          term: plan.term,
          expectedVersionId: plan.versionId,
          expectedRevision: plan.revision,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 401) {
        setPlan(null);
        setSessionExpired(true);
        setError("Phiên đăng nhập đã hết hạn.");
        return;
      }
      if (!response.ok) {
        if (response.status === 409) {
          setConflictNotice(
            payload?.error?.message ??
              "Bản nháp đã thay đổi hoặc đã được công bố ở phiên khác.",
          );
          return;
        }
        const issues = (payload?.error?.details?.issues ??
          []) as TimetableIssue[];
        setServerIssues(issues);
        setError(
          payload?.error?.message ?? "Chưa đủ điều kiện để công bố lịch.",
        );
        return;
      }
      const next = payload.data as TimetablePlanDto;
      applyLoadedPlan(next);
      setMessage(
        `Đã công bố thời khóa biểu Học kỳ ${next.term} (phiên bản v${next.publishedVersion?.revision ?? "?"}).`,
      );
    } catch {
      setError("Không thể kết nối khi công bố lịch.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCloneVersion() {
    if (!plan || !cloneSourceId) return;
    if (
      !window.confirm(
        "Sao chép sẽ thay thế toàn bộ bản nháp hiện tại (" +
          draft.lessons.length +
          " tiết), kể cả thay đổi chưa lưu. Tiếp tục?",
      )
    )
      return;
    setBusyAction("clone");
    setError("");
    setMessage("");
    setConflictNotice("");
    setServerIssues([]);

    try {
      const response = await fetch("/api/timetables", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          schoolYear: plan.schoolYear,
          term: plan.term,
          cloneFromVersionId: cloneSourceId,
          expectedVersionId: plan.versionId,
          expectedRevision: plan.revision,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 401) {
        setPlan(null);
        setSessionExpired(true);
        return;
      }
      if (!response.ok) {
        if (response.status === 409) {
          setConflictNotice(
            payload?.error?.message ??
              "Bản nháp đã thay đổi. Vui lòng tải lại.",
          );
          return;
        }
        setError(payload?.error?.message ?? "Không thể sao chép phiên bản.");
        return;
      }
      applyLoadedPlan(payload.data as TimetablePlanDto);
      setMessage("Đã sao chép phiên bản đã chọn sang bản nháp hiện tại.");
    } catch {
      setError("Không thể kết nối khi sao chép phiên bản.");
    } finally {
      setBusyAction(null);
    }
  }

  const livePlanInput: PlanInput | null = useMemo(() => {
    if (!plan) return null;
    return {
      schoolYear: plan.schoolYear,
      term: plan.term,
      activeDays: draft.activeDays,
      periods: draft.periods,
      classes: plan.classes,
      gradeSlots: draft.gradeSlots,
      quotas: draft.quotas,
      assignments: plan.assignments,
      lessons: draft.lessons,
    };
  }, [plan, draft]);

  const liveDraftIssues = useMemo(
    () => (livePlanInput ? validatePlan(livePlanInput, "draft") : []),
    [livePlanInput],
  );
  const livePublishIssues = useMemo(
    () => (livePlanInput ? validatePlan(livePlanInput, "publish") : []),
    [livePlanInput],
  );
  const liveProgress = useMemo(
    () => (livePlanInput ? summarizePlanProgress(livePlanInput) : []),
    [livePlanInput],
  );

  const combinedIssues = useMemo(() => {
    const map = new Map<string, TimetableIssue>();
    for (const i of [
      ...serverIssues,
      ...liveDraftIssues,
      ...livePublishIssues,
    ]) {
      const k = `${i.code}:${i.classId ?? ""}:${i.subjectCode ?? ""}:${i.slot ? slotKey(i.slot) : ""}`;
      if (!map.has(k)) map.set(k, i);
    }
    return Array.from(map.values());
  }, [serverIssues, liveDraftIssues, livePublishIssues]);

  const assignmentByClassSubject = useMemo(() => {
    const m = new Map<string, TimetablePlanDto["assignments"][number]>();
    for (const a of plan?.assignments ?? []) {
      m.set(`${a.classId}:${a.subjectCode}`, a);
    }
    return m;
  }, [plan]);

  const teacherOptions = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>();
    for (const a of plan?.assignments ?? []) {
      if (!map.has(a.teacherId)) {
        map.set(a.teacherId, {
          id: a.teacherId,
          label: `${a.teacherName ?? a.teacherId}${a.teacherCode ? ` (${a.teacherCode})` : ""}`,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label, "vi"),
    );
  }, [plan]);

  const effectiveTeacherId =
    selectedTeacherId && teacherOptions.some((t) => t.id === selectedTeacherId)
      ? selectedTeacherId
      : (teacherOptions[0]?.id ?? "");

  if (sessionExpired || !plan) {
    return (
      <section className="panel" role="alert">
        <h2>
          {sessionExpired
            ? "Phiên đăng nhập đã hết hạn"
            : "Chưa thể tải thời khóa biểu"}
        </h2>
        <p>
          {error ||
            "Vui lòng đăng nhập lại để tiếp tục quản lý thời khóa biểu."}
        </p>
        <div className="academic-actions">
          <Link className="primary-button" href="/auth/login">
            Đăng nhập lại
          </Link>
        </div>
      </section>
    );
  }

  const selectedClass =
    plan.classes.find((c) => c.id === selectedClassId) ?? plan.classes[0];
  const selectedClassProgress = liveProgress.find(
    (p) => p.classId === selectedClass?.id,
  );

  const enabledSlotKeysForSelectedClass = new Set<string>();
  if (selectedClass) {
    for (const gs of draft.gradeSlots) {
      if (gs.gradeLevel === selectedClass.gradeLevel) {
        enabledSlotKeysForSelectedClass.add(slotKey(gs));
      }
    }
  }

  const classLessonsMap = new Map<string, StaffGridLessonCell>();
  if (selectedClass) {
    for (const l of draft.lessons) {
      if (l.classId !== selectedClass.id) continue;
      const asg = assignmentByClassSubject.get(`${l.classId}:${l.subjectCode}`);
      classLessonsMap.set(slotKey(l), {
        day: l.day,
        shift: l.shift,
        period: l.period,
        subjectCode: l.subjectCode,
        subjectLabel: SUBJECT_LABELS[l.subjectCode],
        teacherName: asg
          ? asg.teacherActive === false
            ? "Chờ phân công lại"
            : (asg.teacherName ?? asg.teacherId)
          : "Chưa phân công",
        teacherActive: asg ? asg.teacherActive !== false : false,
        locked: Boolean(l.locked),
      });
    }
  }

  const issuesBySlotKeyForSelectedClass = new Map<string, TimetableIssue[]>();
  if (selectedClass) {
    for (const issue of combinedIssues) {
      if (!issue.slot) continue;
      const matchesClass =
        issue.classId === selectedClass.id ||
        issue.conflictClassId === selectedClass.id;
      if (!matchesClass) continue;
      const k = slotKey(issue.slot);
      const arr = issuesBySlotKeyForSelectedClass.get(k);
      if (arr) arr.push(issue);
      else issuesBySlotKeyForSelectedClass.set(k, [issue]);
    }
  }

  const teacherLessonsMap = new Map<string, StaffGridLessonCell[]>();
  const classCodeById = new Map(plan.classes.map((c) => [c.id, c.classCode]));
  if (effectiveTeacherId) {
    for (const l of draft.lessons) {
      const asg = assignmentByClassSubject.get(`${l.classId}:${l.subjectCode}`);
      if (asg?.teacherId !== effectiveTeacherId) continue;
      const k = slotKey(l);
      const item: StaffGridLessonCell = {
        day: l.day,
        shift: l.shift,
        period: l.period,
        subjectCode: l.subjectCode,
        subjectLabel: SUBJECT_LABELS[l.subjectCode],
        teacherName: asg.teacherName ?? "",
        teacherActive: asg.teacherActive !== false,
        locked: Boolean(l.locked),
        classCode: classCodeById.get(l.classId) ?? "",
      };
      const arr = teacherLessonsMap.get(k);
      if (arr) arr.push(item);
      else teacherLessonsMap.set(k, [item]);
    }
  }

  // Config helpers
  function changeFrame(activeDays: number[], gradeSlots: PlanGradeSlot[]) {
    if (!plan) return;
    const enabled = new Set(
      gradeSlots.map((s) => s.gradeLevel + ":" + slotKey(s)),
    );
    const grades = new Map(plan.classes.map((c) => [c.id, c.gradeLevel]));
    const retained = (lesson: PlanLesson) =>
      enabled.has(grades.get(lesson.classId) + ":" + slotKey(lesson));
    const removed = draft.lessons.filter((l) => !retained(l));
    if (
      removed.some((l) => l.locked) ||
      plan.lessons.some((l) => l.locked && !retained(l))
    ) {
      setError(
        "Có tiết đang khóa trong khung này. Hãy mở khóa và lưu nháp trước khi tắt ô học.",
      );
      return;
    }
    if (
      removed.length &&
      !window.confirm(
        "Thay đổi khung sẽ bỏ " +
          removed.length +
          " tiết đã xếp khỏi bản nháp. Bạn có muốn tiếp tục?",
      )
    )
      return;

    setError("");
    setMessage("");
    setServerIssues([]);
    setSwapSource(null);
    setDraft({
      ...draft,
      activeDays,
      gradeSlots,
      lessons: draft.lessons.filter(retained),
    });
    setDirty(true);
  }

  function toggleActiveDay(day: number) {
    if (draft.activeDays.includes(day)) {
      changeFrame(
        draft.activeDays.filter((d) => d !== day),
        draft.gradeSlots.filter((s) => s.day !== day),
      );
    } else {
      changeFrame(
        [...draft.activeDays, day].sort((a, b) => a - b),
        draft.gradeSlots,
      );
    }
  }

  function updatePeriodBell(
    shift: TimetableShift,
    period: number,
    timeValue: string,
  ) {
    const mins = parseTimeInputToMinutes(timeValue);
    if (mins === null) return;
    setDraft((prev) => ({
      ...prev,
      periods: prev.periods.map((p) =>
        p.shift === shift && p.period === period
          ? {
              ...p,
              startMinutes: mins,
              endMinutes: mins + PERIOD_DURATION_MINUTES,
            }
          : p,
      ),
    }));
    setDirty(true);
  }

  function toggleGradeSlot(
    gradeLevel: GradeLevel,
    day: number,
    shift: TimetableShift,
    period: number,
  ) {
    const target = { gradeLevel, day, shift, period };
    const remaining = draft.gradeSlots.filter(
      (s) => s.gradeLevel !== gradeLevel || slotKey(s) !== slotKey(target),
    );
    changeFrame(
      draft.activeDays,
      remaining.length === draft.gradeSlots.length
        ? [...remaining, target]
        : remaining,
    );
  }

  function applyStandard30Slots(gradeLevel: GradeLevel) {
    const stdDays = [2, 3, 4, 5, 6];
    const generated: PlanGradeSlot[] = [];
    for (const day of stdDays) {
      for (const period of [1, 2, 3, 4]) {
        generated.push({ gradeLevel, day, shift: "AM", period });
      }
      for (const period of [1, 2]) {
        generated.push({ gradeLevel, day, shift: "PM", period });
      }
    }
    changeFrame(
      Array.from(new Set([...draft.activeDays, ...stdDays])).sort(
        (a, b) => a - b,
      ),
      [
        ...draft.gradeSlots.filter((gs) => gs.gradeLevel !== gradeLevel),
        ...generated,
      ],
    );
  }

  function updateQuota(
    gradeLevel: GradeLevel,
    subjectCode: SubjectCode,
    raw: string,
  ) {
    const parsed = raw === "" ? 0 : Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setDraft((prev) => {
      const others = prev.quotas.filter(
        (q) => !(q.gradeLevel === gradeLevel && q.subjectCode === subjectCode),
      );
      return {
        ...prev,
        quotas: [...others, { gradeLevel, subjectCode, weeklyPeriods: parsed }],
      };
    });
    setDirty(true);
  }

  function handleChangeLessonSubject(
    day: number,
    shift: TimetableShift,
    period: number,
    subjectCode: SubjectCode | "",
  ) {
    if (!selectedClass) return;
    setDraft((prev) => {
      const filtered = prev.lessons.filter(
        (l) =>
          !(
            l.classId === selectedClass.id &&
            l.day === day &&
            l.shift === shift &&
            l.period === period
          ),
      );
      if (subjectCode === "") {
        return { ...prev, lessons: filtered };
      }
      return {
        ...prev,
        lessons: [
          ...filtered,
          {
            classId: selectedClass.id,
            day,
            shift,
            period,
            subjectCode,
            locked: false,
          },
        ],
      };
    });
    setDirty(true);
  }

  function handleToggleLock(
    day: number,
    shift: TimetableShift,
    period: number,
  ) {
    if (!selectedClass) return;
    setDraft((prev) => ({
      ...prev,
      lessons: prev.lessons.map((l) =>
        l.classId === selectedClass.id &&
        l.day === day &&
        l.shift === shift &&
        l.period === period
          ? { ...l, locked: !l.locked }
          : l,
      ),
    }));
    setDirty(true);
  }

  function handlePickSwapCell(
    day: number,
    shift: TimetableShift,
    period: number,
  ) {
    if (!selectedClass) return;
    if (!swapSource) {
      setSwapSource({ day, shift, period });
      return;
    }
    if (
      swapSource.day === day &&
      swapSource.shift === shift &&
      swapSource.period === period
    ) {
      setSwapSource(null);
      return;
    }

    const srcKey = slotKey(swapSource);
    const dstKey = slotKey({ day, shift, period });
    const srcLesson = draft.lessons.find(
      (l) => l.classId === selectedClass.id && slotKey(l) === srcKey,
    );
    const dstLesson = draft.lessons.find(
      (l) => l.classId === selectedClass.id && slotKey(l) === dstKey,
    );

    const remaining = draft.lessons.filter(
      (l) =>
        !(
          l.classId === selectedClass.id &&
          (slotKey(l) === srcKey || slotKey(l) === dstKey)
        ),
    );
    const nextLessons = [...remaining];
    if (srcLesson) {
      nextLessons.push({
        ...srcLesson,
        day,
        shift,
        period,
      });
    }
    if (dstLesson) {
      nextLessons.push({
        ...dstLesson,
        day: swapSource.day,
        shift: swapSource.shift,
        period: swapSource.period,
      });
    }

    const nextDraft: DraftState = { ...draft, lessons: nextLessons };
    setDraft(nextDraft);
    setDirty(true);
    setSwapSource(null);
    setSwapMode(false);
    void saveDraftPayload(nextDraft, "Đã đổi 2 ô và lưu bản nháp.");
  }

  function focusIssueCell(issue: TimetableIssue) {
    setViewMode("class");
    if (issue.classId) {
      setSelectedClassId(issue.classId);
    }
    if (issue.slot) {
      setSelectedMobileDay(issue.slot.day);
      const targetKey = slotKey(issue.slot);
      window.setTimeout(() => {
        const el = document.querySelector<HTMLElement>(
          `[data-cell-key="${targetKey}"]`,
        );
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.focus();
        }
      }, 60);
    }
  }

  const gradeSlotCount = draft.gradeSlots.filter(
    (gs) => gs.gradeLevel === configGrade,
  ).length;
  const gradeQuotaTotal = SUBJECT_CODES.reduce(
    (sum, s) =>
      sum +
      (draft.quotas.find(
        (q) => q.gradeLevel === configGrade && q.subjectCode === s,
      )?.weeklyPeriods ?? 0),
    0,
  );
  const unassignedCount = Math.max(
    0,
    plan.classes.length * SUBJECT_CODES.length - plan.assignments.length,
  );
  const cloneOptions = [
    ...(plan.publishedVersion ? [plan.publishedVersion] : []),
    ...plan.archivedVersions,
  ];

  return (
    <div className="academic-workspace">
      {/* Controls & Status */}
      <section className="panel" aria-label="Điều khiển lập thời khóa biểu">
        <div className="transcript-controls">
          <div>
            <h2>
              Lập thời khóa biểu · Năm học {plan.schoolYear} · Học kỳ{" "}
              {plan.term}
            </h2>
            <p className="field-note">
              Bản nháp hiện tại: v{plan.revision}
              {dirty ? " (có thay đổi chưa lưu)" : ""} ·{" "}
              {plan.publishedVersion
                ? `Đã công bố: v${plan.publishedVersion.revision}`
                : "Chưa có bản công bố cho học kỳ này"}
            </p>
          </div>
          <div className="transcript-control-actions">
            <div
              className="transcript-term-group"
              role="group"
              aria-label="Chọn học kỳ"
            >
              {([1, 2] as const).map((term) => (
                <button
                  key={term}
                  type="button"
                  className={
                    plan.term === term ? "primary-button" : "secondary-button"
                  }
                  aria-pressed={plan.term === term}
                  disabled={busyAction !== null}
                  onClick={() => handleSelectTerm(term)}
                >
                  Học kỳ {term}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="secondary-button"
              disabled={busyAction !== null}
              onClick={() => void loadTermPlan(plan.term)}
            >
              Tải lại
            </button>
          </div>
        </div>

        {unassignedCount > 0 ? (
          <div className="academic-stale-alert text-sm" role="status">
            <p>
              Còn <strong>{unassignedCount}</strong> cặp lớp–môn chưa có phân
              công giáo viên.{" "}
              <Link className="source-link" href="/students">
                Mở Phân công bộ môn
              </Link>
            </p>
          </div>
        ) : null}

        {plan.warnings.map((w, idx) => (
          <div key={idx} className="academic-stale-alert text-sm" role="status">
            <p>{w}</p>
          </div>
        ))}

        {conflictNotice ? (
          <div className="ticket-conflict-box text-sm space-y-2" role="alert">
            <p>{conflictNotice}</p>
            <button
              type="button"
              className="secondary-button"
              onClick={() => void loadTermPlan(plan.term)}
            >
              Tải lại bản mới nhất
            </button>
          </div>
        ) : null}

        {error ? (
          <p className="ticket-error text-sm" role="alert">
            {error}
          </p>
        ) : null}

        {message ? (
          <p className="form-success text-sm" role="status">
            {message}
          </p>
        ) : null}
      </section>

      {/* Configuration: Days, Bells, Grade Slots & Quotas */}
      <section className="panel space-y-4" aria-labelledby="tt-config-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="tt-config-heading">
            1. Khung ngày học, giờ chuông và định mức
          </h2>
          {cloneOptions.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Chọn phiên bản để sao chép vào nháp"
                value={cloneSourceId}
                onChange={(e) => setCloneSourceId(e.target.value)}
                className="min-h-[38px] rounded border border-gray-300 bg-white px-2 py-1 text-sm"
              >
                {cloneOptions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.status === "published" ? "Đang công bố" : "Lưu trữ"} · v
                    {v.revision} (
                    {new Date(v.updatedAt).toLocaleDateString("vi-VN")})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="secondary-button"
                disabled={busyAction !== null || !cloneSourceId}
                onClick={() => void handleCloneVersion()}
              >
                Sao chép vào nháp
              </button>
            </div>
          ) : null}
        </div>

        {/* Active Days */}
        <div>
          <p className="text-sm font-semibold mb-1">Các thứ học trong tuần</p>
          <div className="flex flex-wrap gap-3">
            {TIMETABLE_VALID_DAYS.map((day) => {
              const checked = draft.activeDays.includes(day);
              return (
                <label
                  key={day}
                  className="inline-flex items-center gap-1.5 text-sm cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={busyAction !== null}
                    onChange={() => toggleActiveDay(day)}
                  />
                  <span>{TIMETABLE_DAY_LABELS[day]}</span>
                </label>
              );
            })}
          </div>
        </div>

        {/* Bell Schedule */}
        <div>
          <p className="text-sm font-semibold mb-1">
            Giờ chuông toàn trường (mỗi tiết {PERIOD_DURATION_MINUTES} phút)
          </p>
          <div className="timetable-bells-grid">
            {draft.periods.map((bell) => {
              const label = `${bell.shift === "AM" ? "S" : "C"}${bell.period}`;
              const startStr = formatMinutesToTime(bell.startMinutes);
              const endStr = formatMinutesToTime(
                bell.startMinutes + PERIOD_DURATION_MINUTES,
              );
              return (
                <label key={label} className="timetable-bell-item">
                  <span>
                    <strong>{label}</strong> ({endStr})
                  </span>
                  <input
                    type="time"
                    aria-label={`Giờ bắt đầu tiết ${label}`}
                    value={startStr}
                    disabled={busyAction !== null}
                    onChange={(e) =>
                      updatePeriodBell(bell.shift, bell.period, e.target.value)
                    }
                  />
                </label>
              );
            })}
          </div>
        </div>

        {/* Grade Slots & Quotas */}
        <div className="space-y-3 border-t border-gray-200 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              className="transcript-term-group"
              role="group"
              aria-label="Chọn khối cấu hình"
            >
              {GRADE_LEVELS.map((g) => (
                <button
                  key={g}
                  type="button"
                  className={
                    configGrade === g ? "primary-button" : "secondary-button"
                  }
                  aria-pressed={configGrade === g}
                  onClick={() => setConfigGrade(g)}
                >
                  Khối {g}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="secondary-button"
              disabled={busyAction !== null}
              onClick={() => applyStandard30Slots(configGrade)}
            >
              Bật 30 ô chuẩn Khối {configGrade} (T2–T6: S1–S4, C1–C2)
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="text-sm font-semibold mb-1">
                Ô học bật cho Khối {configGrade} ({gradeSlotCount} ô)
              </p>
              <div className="overflow-x-auto">
                <table className="timetable-slot-matrix">
                  <thead>
                    <tr>
                      <th>Tiết</th>
                      {draft.activeDays.map((d) => (
                        <th key={d}>{TIMETABLE_DAY_LABELS[d]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {draft.periods.map((p) => {
                      const lbl = `${p.shift === "AM" ? "S" : "C"}${p.period}`;
                      return (
                        <tr key={lbl}>
                          <th scope="row">{lbl}</th>
                          {draft.activeDays.map((d) => {
                            const active = draft.gradeSlots.some(
                              (gs) =>
                                gs.gradeLevel === configGrade &&
                                gs.day === d &&
                                gs.shift === p.shift &&
                                gs.period === p.period,
                            );
                            return (
                              <td key={`${d}:${lbl}`}>
                                <input
                                  type="checkbox"
                                  aria-label={`Khối ${configGrade} ${TIMETABLE_DAY_LABELS[d]} ${lbl}`}
                                  checked={active}
                                  disabled={busyAction !== null}
                                  onChange={() =>
                                    toggleGradeSlot(
                                      configGrade,
                                      d,
                                      p.shift,
                                      p.period,
                                    )
                                  }
                                />
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <p className="text-sm font-semibold mb-1">
                Định mức tuần Khối {configGrade} (Tổng:{" "}
                <strong
                  className={
                    gradeQuotaTotal === gradeSlotCount
                      ? "text-emerald-800"
                      : "text-red-700"
                  }
                >
                  {gradeQuotaTotal}/{gradeSlotCount} tiết
                </strong>
                )
              </p>
              <div className="timetable-quota-grid">
                {SUBJECT_CODES.map((code) => {
                  const val =
                    draft.quotas.find(
                      (q) =>
                        q.gradeLevel === configGrade && q.subjectCode === code,
                    )?.weeklyPeriods ?? 0;
                  return (
                    <label key={code} className="timetable-quota-item">
                      <span>{SUBJECT_LABELS[code]}</span>
                      <input
                        type="number"
                        min={0}
                        max={54}
                        aria-label={`Định mức ${SUBJECT_LABELS[code]} Khối ${configGrade}`}
                        value={val}
                        disabled={busyAction !== null}
                        onChange={(e) =>
                          updateQuota(configGrade, code, e.target.value)
                        }
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-2 border-t border-gray-200">
          <button
            type="button"
            className="primary-button"
            style={{ marginTop: 0 }}
            disabled={busyAction !== null}
            onClick={() =>
              void saveDraftPayload(draft, "Đã lưu bản nháp thời khóa biểu.")
            }
          >
            {busyAction === "save" ? "Đang lưu…" : "Lưu nháp"}
          </button>
          <button
            type="button"
            className="secondary-button"
            disabled={busyAction !== null}
            onClick={() => void handleGenerate()}
          >
            {busyAction === "generate"
              ? "Đang sinh lịch…"
              : "Sinh lịch tự động"}
          </button>
          <button
            type="button"
            className="primary-button"
            style={{ marginTop: 0 }}
            disabled={
              busyAction !== null || livePublishIssues.length > 0 || dirty
            }
            onClick={() => void handlePublish()}
          >
            {busyAction === "publish" ? "Đang công bố…" : "Công bố lịch"}
          </button>
        </div>
      </section>

      {/* Issues panel with clickable jump links */}
      {combinedIssues.length > 0 ? (
        <section
          className="panel space-y-2"
          aria-labelledby="tt-issues-heading"
        >
          <h2 id="tt-issues-heading">
            Kiểm tra quy tắc ({combinedIssues.length} vấn đề)
          </h2>
          <ul className="timetable-issues-list">
            {combinedIssues.slice(0, 20).map((issue, idx) => (
              <li key={idx}>
                <span className="timetable-issue-badge">{issue.code}</span>{" "}
                <span>{issue.message}</span>{" "}
                {issue.slot ? (
                  <button
                    type="button"
                    className="timetable-mini-btn"
                    onClick={() => focusIssueCell(issue)}
                  >
                    Đi tới ô
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
          {combinedIssues.length > 20 ? (
            <p className="field-note">
              Đang hiển thị 20/{combinedIssues.length} vấn đề đầu tiên.
            </p>
          ) : null}
        </section>
      ) : null}

      {/* Schedule Grid & Progress */}
      <section className="panel space-y-4" aria-labelledby="tt-grid-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="tt-grid-heading">2. Lưới thời khóa biểu bản nháp</h2>
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="transcript-term-group"
              role="group"
              aria-label="Chế độ xem"
            >
              <button
                type="button"
                className={
                  viewMode === "class" ? "primary-button" : "secondary-button"
                }
                aria-pressed={viewMode === "class"}
                onClick={() => setViewMode("class")}
              >
                Theo lớp
              </button>
              <button
                type="button"
                className={
                  viewMode === "teacher" ? "primary-button" : "secondary-button"
                }
                aria-pressed={viewMode === "teacher"}
                onClick={() => {
                  setSwapMode(false);
                  setSwapSource(null);
                  setViewMode("teacher");
                }}
              >
                Theo giáo viên
              </button>
            </div>

            {viewMode === "class" ? (
              <>
                <select
                  aria-label="Chọn lớp xem thời khóa biểu"
                  value={selectedClass?.id ?? ""}
                  onChange={(e) => {
                    setSelectedClassId(e.target.value);
                    setSwapSource(null);
                  }}
                  className="min-h-[38px] rounded border border-gray-300 bg-white px-2 py-1 text-sm"
                >
                  {plan.classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      Lớp {c.classCode} (Khối {c.gradeLevel})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={swapMode ? "primary-button" : "secondary-button"}
                  style={{ marginTop: 0 }}
                  aria-pressed={swapMode}
                  disabled={busyAction !== null}
                  onClick={() => {
                    setSwapMode((prev) => !prev);
                    setSwapSource(null);
                  }}
                >
                  {swapMode ? "Hủy đổi 2 ô" : "Đổi 2 ô"}
                </button>
              </>
            ) : (
              <select
                aria-label="Chọn giáo viên xem lịch dạy"
                value={effectiveTeacherId}
                onChange={(e) => setSelectedTeacherId(e.target.value)}
                className="min-h-[38px] rounded border border-gray-300 bg-white px-2 py-1 text-sm"
              >
                {teacherOptions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {swapMode ? (
          <p className="academic-banner text-sm" role="status">
            {swapSource
              ? `Đã chọn ô nguồn ${TIMETABLE_DAY_LABELS[swapSource.day]} ${swapSource.shift === "AM" ? "S" : "C"}${swapSource.period}. Hãy chọn ô đích để đổi và lưu trong một lần.`
              : "Đang bật chế độ đổi 2 ô: chọn ô thứ nhất, sau đó chọn ô thứ hai để hoán đổi nguyên tử."}
          </p>
        ) : null}

        {viewMode === "class" && selectedClassProgress ? (
          <div className="timetable-progress-bar">
            <span className="timetable-progress-chip">
              Đã xếp: {selectedClassProgress.scheduledSlots}/
              {selectedClassProgress.expectedSlots} tiết · Ô trống:{" "}
              {selectedClassProgress.emptySlots}
            </span>
            {selectedClassProgress.subjects.map((sub) => (
              <span
                key={sub.subjectCode}
                className={`timetable-progress-chip${
                  sub.scheduledPeriods === sub.expectedPeriods
                    ? " timetable-progress-chip--ok"
                    : " timetable-progress-chip--warn"
                }`}
              >
                {sub.subjectLabel} {sub.scheduledPeriods}/{sub.expectedPeriods}{" "}
                tiết
              </span>
            ))}
          </div>
        ) : null}

        {viewMode === "class" ? (
          <WeekGrid
            mode="staff-class"
            activeDays={draft.activeDays}
            periods={draft.periods.map((p) => ({
              shift: p.shift,
              period: p.period,
              startMinutes: p.startMinutes,
              endMinutes: p.startMinutes + PERIOD_DURATION_MINUTES,
            }))}
            enabledSlotKeys={enabledSlotKeysForSelectedClass}
            lessonsBySlotKey={classLessonsMap}
            issuesBySlotKey={issuesBySlotKeyForSelectedClass}
            swapMode={swapMode}
            swapSourceKey={swapSource ? slotKey(swapSource) : null}
            disabled={busyAction !== null}
            onChangeSubject={handleChangeLessonSubject}
            onToggleLock={handleToggleLock}
            onPickSwapCell={handlePickSwapCell}
            selectedMobileDay={selectedMobileDay}
            onSelectMobileDay={setSelectedMobileDay}
          />
        ) : (
          <WeekGrid
            mode="staff-teacher"
            activeDays={draft.activeDays}
            periods={draft.periods.map((p) => ({
              shift: p.shift,
              period: p.period,
              startMinutes: p.startMinutes,
              endMinutes: p.startMinutes + PERIOD_DURATION_MINUTES,
            }))}
            lessonsBySlotKey={teacherLessonsMap}
          />
        )}
      </section>

      {/* Audit history */}
      {plan.events.length > 0 ? (
        <section
          className="panel space-y-2"
          aria-labelledby="tt-events-heading"
        >
          <h2 id="tt-events-heading">Nhật ký thao tác</h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-gray-300">
                  <th className="p-1.5">Hành động</th>
                  <th className="p-1.5">Phiên bản</th>
                  <th className="p-1.5">Người thực hiện</th>
                  <th className="p-1.5">Thời gian</th>
                </tr>
              </thead>
              <tbody>
                {plan.events.map((ev) => (
                  <tr key={ev.id} className="border-b border-gray-200">
                    <td className="p-1.5 font-mono">{ev.action}</td>
                    <td className="p-1.5">
                      {ev.previousRevision !== null
                        ? `v${ev.previousRevision} → v${ev.newRevision}`
                        : `v${ev.newRevision}`}
                    </td>
                    <td className="p-1.5">{ev.actorName}</td>
                    <td className="p-1.5">
                      {new Date(ev.createdAt).toLocaleString("vi-VN")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
