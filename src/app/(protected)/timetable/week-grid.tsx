"use client";

import { useState } from "react";
import { SUBJECT_CODES, SUBJECT_LABELS, type SubjectCode } from "../../../contracts/grades.ts";
import {
  TIMETABLE_DAY_LABELS,
  type TimetableIssue,
  type TimetableShift,
  type TimetableViewEntryDto,
  type TimetableViewPeriodDto,
} from "../../../contracts/timetable.ts";
import { formatMinutesToTime } from "../../../contracts/timetable-rules.ts";

export interface StaffGridLessonCell {
  day: number;
  shift: TimetableShift;
  period: number;
  subjectCode: SubjectCode;
  subjectLabel: string;
  teacherName: string;
  teacherActive: boolean;
  locked: boolean;
  classCode?: string;
}

type ViewerGridProps = {
  mode: "student" | "teacher";
  activeDays: readonly number[];
  periods: readonly TimetableViewPeriodDto[];
  entries: readonly TimetableViewEntryDto[];
};

type StaffClassGridProps = {
  mode: "staff-class";
  activeDays: readonly number[];
  periods: readonly {
    shift: TimetableShift;
    period: number;
    startMinutes: number;
    endMinutes: number;
  }[];
  enabledSlotKeys: ReadonlySet<string>;
  lessonsBySlotKey: ReadonlyMap<string, StaffGridLessonCell>;
  issuesBySlotKey: ReadonlyMap<string, TimetableIssue[]>;
  swapMode: boolean;
  swapSourceKey: string | null;
  disabled: boolean;
  onChangeSubject: (
    day: number,
    shift: TimetableShift,
    period: number,
    subjectCode: SubjectCode | "",
  ) => void;
  onToggleLock: (day: number, shift: TimetableShift, period: number) => void;
  onPickSwapCell: (day: number, shift: TimetableShift, period: number) => void;
  selectedMobileDay?: number;
  onSelectMobileDay?: (day: number) => void;
};

type StaffTeacherGridProps = {
  mode: "staff-teacher";
  activeDays: readonly number[];
  periods: readonly {
    shift: TimetableShift;
    period: number;
    startMinutes: number;
    endMinutes: number;
  }[];
  lessonsBySlotKey: ReadonlyMap<string, StaffGridLessonCell[]>;
};

export type WeekGridProps =
  | ViewerGridProps
  | StaffClassGridProps
  | StaffTeacherGridProps;

function periodLabel(shift: TimetableShift, period: number): string {
  return `${shift === "AM" ? "S" : "C"}${period}`;
}

function cellKey(day: number, shift: TimetableShift, period: number): string {
  return `${day}:${shift}:${period}`;
}

export default function WeekGrid(props: WeekGridProps) {
  const sortedDays = [...props.activeDays].sort((a, b) => a - b);
  const [internalMobileDay, setInternalMobileDay] = useState<number>(
    sortedDays[0] ?? 2,
  );

  const effectiveMobileDay =
    props.mode === "staff-class" &&
    props.selectedMobileDay !== undefined &&
    sortedDays.includes(props.selectedMobileDay)
      ? props.selectedMobileDay
      : sortedDays.includes(internalMobileDay)
        ? internalMobileDay
        : (sortedDays[0] ?? 2);

  function setMobileDay(day: number) {
    setInternalMobileDay(day);
    if (props.mode === "staff-class" && props.onSelectMobileDay) {
      props.onSelectMobileDay(day);
    }
  }

  const normalizedPeriods: TimetableViewPeriodDto[] =
    props.mode === "staff-class" || props.mode === "staff-teacher"
      ? props.periods.map((p) => ({
          shift: p.shift,
          period: p.period,
          label: periodLabel(p.shift, p.period),
          startTime: formatMinutesToTime(p.startMinutes),
          endTime: formatMinutesToTime(p.endMinutes),
        }))
      : props.periods.map((p) => ({ ...p }));

  const viewerMap = new Map<string, TimetableViewEntryDto[]>();
  if (props.mode === "student" || props.mode === "teacher") {
    for (const entry of props.entries) {
      const k = cellKey(entry.day, entry.shift, entry.period);
      const list = viewerMap.get(k);
      if (list) list.push(entry);
      else viewerMap.set(k, [entry]);
    }
  }

  function renderViewerCell(
    viewerProps: ViewerGridProps,
    day: number,
    shift: TimetableShift,
    period: number,
  ) {
    const key = cellKey(day, shift, period);
    const list = viewerMap.get(key) ?? [];
    if (list.length === 0) {
      return <span className="timetable-cell-empty">—</span>;
    }
    return (
      <div className="timetable-viewer-entries">
        {list.map((e, idx) => (
          <div key={`${key}-${idx}`} className="timetable-viewer-card">
            <div className="timetable-viewer-subject">
              {viewerProps.mode === "teacher" && e.classCode ? (
                <span className="timetable-class-badge">{e.classCode}</span>
              ) : null}
              <span>{e.subjectLabel}</span>
            </div>
            {viewerProps.mode === "student" ? (
              <div
                className={
                  e.teacherPendingReassignment
                    ? "timetable-pending-teacher"
                    : "timetable-teacher-name"
                }
              >
                {e.teacherPendingReassignment
                  ? "Chờ phân công lại"
                  : (e.teacherName ?? "—")}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    );
  }

  function renderStaffTeacherCell(
    teacherProps: StaffTeacherGridProps,
    day: number,
    shift: TimetableShift,
    period: number,
  ) {
    const key = cellKey(day, shift, period);
    const list = teacherProps.lessonsBySlotKey.get(key) ?? [];
    if (list.length === 0) {
      return <span className="timetable-cell-empty">—</span>;
    }
    const hasClash = list.length > 1;
    return (
      <div className="timetable-viewer-entries">
        {hasClash ? (
          <span className="timetable-issue-badge">
            Trùng tiết ({list.length} lớp)
          </span>
        ) : null}
        {list.map((item, idx) => (
          <div key={`${key}-${idx}`} className="timetable-viewer-card">
            <div className="timetable-viewer-subject">
              <span className="timetable-class-badge">{item.classCode ?? "—"}</span>
              <span>{item.subjectLabel}</span>
            </div>
            {!item.teacherActive ? (
              <div className="timetable-pending-teacher">Chờ phân công lại</div>
            ) : null}
          </div>
        ))}
      </div>
    );
  }

  function renderStaffClassCell(
    classProps: StaffClassGridProps,
    day: number,
    shift: TimetableShift,
    period: number,
  ) {
    const key = cellKey(day, shift, period);
    const enabled = classProps.enabledSlotKeys.has(key);
    const lesson = classProps.lessonsBySlotKey.get(key) ?? null;
    const cellIssues = classProps.issuesBySlotKey.get(key) ?? [];
    const isSwapSource = classProps.swapSourceKey === key;

    if (!enabled) {
      return (
        <div
          data-cell-key={key}
          tabIndex={0}
          className="timetable-cell-disabled"
          aria-label={`${TIMETABLE_DAY_LABELS[day] ?? `Thứ ${day}`} ${periodLabel(shift, period)} chưa mở cho khối`}
        >
          <span>Nghỉ (chưa mở ô)</span>
        </div>
      );
    }

    return (
      <div
        data-cell-key={key}
        tabIndex={0}
        className={`timetable-staff-cell${
          cellIssues.length > 0 ? " timetable-staff-cell--error" : ""
        }${lesson?.locked ? " timetable-staff-cell--locked" : ""}${
          isSwapSource ? " timetable-staff-cell--swap-source" : ""
        }`}
      >
        <select
          aria-label={`Môn học ${TIMETABLE_DAY_LABELS[day] ?? `Thứ ${day}`} ${periodLabel(shift, period)}`}
          value={lesson?.subjectCode ?? ""}
          disabled={
            classProps.disabled || (lesson?.locked ?? false) || classProps.swapMode
          }
          onChange={(e) =>
            classProps.onChangeSubject(
              day,
              shift,
              period,
              (e.target.value || "") as SubjectCode | "",
            )
          }
          className="timetable-cell-select"
        >
          <option value="">— Trống —</option>
          {SUBJECT_CODES.map((code) => (
            <option key={code} value={code}>
              {SUBJECT_LABELS[code]}
            </option>
          ))}
        </select>

        {lesson ? (
          <div
            className={
              lesson.teacherActive
                ? "timetable-teacher-name"
                : "timetable-pending-teacher"
            }
          >
            {lesson.teacherActive ? lesson.teacherName : "Chờ phân công lại"}
          </div>
        ) : null}

        <div className="timetable-cell-actions">
          {lesson ? (
            <button
              type="button"
              className="timetable-mini-btn"
              disabled={classProps.disabled || classProps.swapMode}
              aria-pressed={lesson.locked}
              onClick={() => classProps.onToggleLock(day, shift, period)}
            >
              {lesson.locked ? "Mở khóa" : "Khóa"}
            </button>
          ) : null}
          {classProps.swapMode ? (
            <button
              type="button"
              className={`timetable-mini-btn${
                isSwapSource ? " timetable-mini-btn--active" : ""
              }`}
              disabled={classProps.disabled || (lesson?.locked ?? false)}
              onClick={() => classProps.onPickSwapCell(day, shift, period)}
            >
              {isSwapSource
                ? "Đang chọn"
                : classProps.swapSourceKey
                  ? "Đổi vào đây"
                  : "Chọn ô"}
            </button>
          ) : null}
        </div>

        {cellIssues.length > 0 ? (
          <div className="timetable-cell-issue-text" role="note">
            <span className="timetable-issue-badge">Lỗi</span>{" "}
            {cellIssues[0]!.message}
          </div>
        ) : null}
      </div>
    );
  }

  function renderCellContent(
    day: number,
    shift: TimetableShift,
    period: number,
  ) {
    if (props.mode === "staff-teacher") {
      return renderStaffTeacherCell(props, day, shift, period);
    }
    if (props.mode === "staff-class") {
      return renderStaffClassCell(props, day, shift, period);
    }
    return renderViewerCell(props, day, shift, period);
  }

  if (sortedDays.length === 0) {
    return (
      <p className="field-note">
        Chưa có ngày học nào được bật trong cấu hình tuần.
      </p>
    );
  }

  return (
    <div className="timetable-grid-wrapper">
      {/* Mobile single-day selector */}
      <div className="timetable-mobile-only">
        <div
          className="timetable-day-tabs"
          role="group"
          aria-label="Chọn thứ trong tuần"
        >
          {sortedDays.map((day) => (
            <button
              key={day}
              type="button"
              className={
                effectiveMobileDay === day ? "primary-button" : "secondary-button"
              }
              aria-pressed={effectiveMobileDay === day}
              onClick={() => setMobileDay(day)}
            >
              {TIMETABLE_DAY_LABELS[day] ?? `Thứ ${day}`}
            </button>
          ))}
        </div>

        <div className="timetable-mobile-day-list">
          {normalizedPeriods.map((p) => (
            <div
              key={`${p.shift}:${p.period}`}
              className="timetable-mobile-period-row"
            >
              <div className="timetable-period-head">
                <strong>{p.label}</strong>
                <span>
                  {p.startTime}–{p.endTime}
                </span>
              </div>
              <div className="timetable-mobile-period-body">
                {renderCellContent(effectiveMobileDay, p.shift, p.period)}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Desktop full-week table */}
      <div className="timetable-desktop-only overflow-x-auto">
        <table className="timetable-table">
          <thead>
            <tr>
              <th>Ca / Tiết</th>
              {sortedDays.map((day) => (
                <th key={day}>{TIMETABLE_DAY_LABELS[day] ?? `Thứ ${day}`}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {normalizedPeriods.map((p) => (
              <tr
                key={`${p.shift}:${p.period}`}
                data-period-row={`${p.shift}:${p.period}`}
              >
                <th scope="row" className="timetable-period-th">
                  <div>
                    <strong>{p.label}</strong>{" "}
                    <span className="timetable-shift-tag">
                      {p.shift === "AM" ? "Sáng" : "Chiều"}
                    </span>
                  </div>
                  <div className="timetable-time-range">
                    {p.startTime}–{p.endTime}
                  </div>
                </th>
                {sortedDays.map((day) => (
                  <td key={`${day}:${p.shift}:${p.period}`}>
                    {renderCellContent(day, p.shift, p.period)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
