"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  TeachingAssignmentDto,
  TeachingAssignmentSlotDto,
  TeachingAssignmentsOverviewDto,
} from "../../../contracts/grades.ts";

type Props = {
  csrf: string;
};

function slotKey(classId: string, subjectCode: string): string {
  return `${classId}:${subjectCode}`;
}

export default function TeachingAssignmentsPanel({ csrf }: Props) {
  const [overview, setOverview] =
    useState<TeachingAssignmentsOverviewDto | null>(null);
  const [selectedClassFilter, setSelectedClassFilter] = useState<string>("ALL");
  const [selectedTeachers, setSelectedTeachers] = useState<
    Record<string, string>
  >({});
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const loadAssignments = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(
        "/api/teaching-assignments?schoolYear=2026-2027",
        { cache: "no-store", signal },
      );
      const payload = await response.json().catch(() => ({}));
      if (signal?.aborted) return;
      if (!response.ok) {
        setError(
          payload?.error?.message ?? "Không thể tải danh sách phân công bộ môn.",
        );
        return;
      }
      const data = payload.data as TeachingAssignmentsOverviewDto;
      setOverview(data);
      const nextSelected: Record<string, string> = {};
      for (const slot of data.slots) {
        nextSelected[slotKey(slot.classId, slot.subjectCode)] =
          slot.assignment?.teacherId ?? "";
      }
      setSelectedTeachers(nextSelected);
      setConflictNotice("");
    } catch {
      if (!signal?.aborted) {
        setError("Không thể kết nối để tải phân công bộ môn.");
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        void loadAssignments(controller.signal);
      }
    });
    return () => controller.abort();
  }, [loadAssignments]);

  async function handleSaveAssignment(
    slot: TeachingAssignmentSlotDto,
    currentAssignment: TeachingAssignmentDto | null,
  ) {
    const key = slotKey(slot.classId, slot.subjectCode);
    const teacherId = selectedTeachers[key] ?? "";
    if (!teacherId) {
      setError("Vui lòng chọn hồ sơ giáo viên trước khi lưu phân công.");
      return;
    }
    setSavingKey(key);
    setError("");
    setMessage("");
    setConflictNotice("");
    try {
      const response = await fetch("/api/teaching-assignments", {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: JSON.stringify({
          schoolYear: overview?.schoolYear ?? "2026-2027",
          classId: slot.classId,
          subject: slot.subjectCode,
          teacherId,
          expectedRevision: currentAssignment?.revision ?? 0,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409 && payload?.error?.code === "REVISION_CONFLICT") {
          setConflictNotice(
            payload?.error?.message ??
              "Phân công đã thay đổi từ phiên khác. Vui lòng tải lại.",
          );
          return;
        }
        setError(
          payload?.error?.message ?? "Không thể lưu phân công giảng dạy.",
        );
        return;
      }
      const saved = payload.data as TeachingAssignmentDto;
      setMessage(
        `Đã lưu phân công môn ${saved.subjectLabel} lớp ${saved.classCode}: ${saved.teacherCode} — ${saved.teacherName} (áp dụng cho học kỳ 1 & 2).`,
      );
      await loadAssignments();
    } catch {
      setError("Không thể kết nối khi lưu phân công.");
    } finally {
      setSavingKey(null);
    }
  }

  if (loading && !overview) {
    return (
      <section className="panel" aria-label="Đang tải phân công bộ môn">
        <p>Đang tải cấu hình phân công bộ môn năm học 2026-2027…</p>
      </section>
    );
  }

  const slots = overview?.slots ?? [];
  const filteredSlots =
    selectedClassFilter === "ALL"
      ? slots
      : slots.filter((s) => s.classId === selectedClassFilter);

  const unassignedCount = slots.filter((s) => s.assignment === null).length;
  const unlinkedAssigned = slots.filter(
    (s) => s.assignment !== null && !s.assignment.teacherUserLinked,
  );
  const missingClasses = overview?.missingClassCodes ?? [];

  return (
    <section
      className="panel space-y-4"
      aria-labelledby="teaching-assignments-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="teaching-assignments-heading">
            Phân công bộ môn theo lớp năm học{" "}
            {overview?.schoolYear ?? "2026-2027"}
          </h2>
          <p className="text-sm text-gray-700">
            Mỗi cặp lớp – môn chọn một hồ sơ giáo viên hoạt động từ danh sách
            T23 (mỗi giáo viên dạy tối đa một môn trong năm, áp dụng cho cả học
            kỳ 1 và 2).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm flex items-center gap-2">
            <span>Lọc lớp:</span>
            <select
              aria-label="Lọc phân công theo lớp"
              value={selectedClassFilter}
              onChange={(e) => setSelectedClassFilter(e.target.value)}
              className="min-h-[38px] rounded border border-gray-300 bg-white px-2 py-1"
            >
              <option value="ALL">
                Tất cả ({overview?.classes.length ?? 0} lớp)
              </option>
              {(overview?.classes ?? []).map((cls) => (
                <option key={cls.id} value={cls.id}>
                  Lớp {cls.classCode}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary-button"
            disabled={loading || savingKey !== null}
            onClick={() => void loadAssignments()}
          >
            Tải lại
          </button>
        </div>
      </div>

      {missingClasses.length > 0 ||
      unassignedCount > 0 ||
      unlinkedAssigned.length > 0 ? (
        <div className="academic-stale-alert text-sm space-y-1" role="status">
          <p>
            <strong>Cần cấu hình trước khi mở nhập điểm và thời khóa biểu đầy đủ:</strong>
          </p>
          {missingClasses.length > 0 ? (
            <p>Thiếu lớp chuẩn trong danh mục: {missingClasses.join(", ")}.</p>
          ) : null}
          {unassignedCount > 0 ? (
            <p>
              Còn {unassignedCount}/{slots.length} ô lớp–môn chưa được phân công
              giáo viên phụ trách.
            </p>
          ) : null}
          {unlinkedAssigned.length > 0 ? (
            <p>
              Có phân công nhưng giáo viên chưa liên kết tài khoản đăng nhập:{" "}
              {unlinkedAssigned
                .map(
                  (s) =>
                    `${s.classCode} ${s.subjectLabel} (${s.assignment!.teacherCode})`,
                )
                .join(", ")}
              .
            </p>
          ) : null}
        </div>
      ) : null}

      {conflictNotice ? (
        <div className="ticket-conflict-box text-sm space-y-2" role="alert">
          <p>{conflictNotice}</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void loadAssignments()}
          >
            Tải lại phân công mới nhất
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

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-gray-300">
              <th className="p-2">Lớp</th>
              <th className="p-2">Môn</th>
              <th className="p-2">Giáo viên đang phân công</th>
              <th className="p-2">Chọn hồ sơ giáo viên (theo mã)</th>
              <th className="p-2">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {filteredSlots.map((slot) => {
              const current = slot.assignment;
              const key = slotKey(slot.classId, slot.subjectCode);
              const selectedId = selectedTeachers[key] ?? "";
              return (
                <tr
                  key={key}
                  data-assignment-key={`${slot.classCode}:${slot.subjectCode}`}
                  data-class-code={slot.classCode}
                  data-subject-row={slot.subjectCode}
                  className="border-b border-gray-200 align-top"
                >
                  <td className="p-2 font-mono font-semibold">
                    {slot.classCode}
                  </td>
                  <td className="p-2 font-semibold">{slot.subjectLabel}</td>
                  <td className="p-2">
                    {current ? (
                      <div className="space-y-0.5">
                        <div>
                          <span className="font-mono font-semibold">
                            {current.teacherCode}
                          </span>{" "}
                          — {current.teacherName}
                        </div>
                        <div className="text-xs text-gray-600">
                          Môn hồ sơ T23: {current.teacherDeclaredSubject} ·{" "}
                          {current.teacherUserLinked
                            ? "Đã liên kết tài khoản"
                            : "Chưa liên kết tài khoản"}{" "}
                          · v{current.revision}
                        </div>
                      </div>
                    ) : (
                      <span className="text-amber-800 font-medium">
                        Chưa phân công
                      </span>
                    )}
                  </td>
                  <td className="p-2">
                    <select
                      aria-label={`Chọn giáo viên môn ${slot.subjectLabel} lớp ${slot.classCode}`}
                      value={selectedId}
                      disabled={savingKey !== null}
                      onChange={(e) =>
                        setSelectedTeachers((prev) => ({
                          ...prev,
                          [key]: e.target.value,
                        }))
                      }
                      className="w-full min-h-[40px] rounded border border-gray-300 bg-white px-2 py-1.5"
                    >
                      <option value="">-- Chọn hồ sơ giáo viên --</option>
                      {(overview?.teachers ?? []).map((t) => {
                        const assignedElsewhere =
                          t.assignedSubjectCode !== null &&
                          t.assignedSubjectCode !== slot.subjectCode;
                        return (
                          <option
                            key={t.id}
                            value={t.id}
                            disabled={assignedElsewhere}
                          >
                            {t.teacherCode} — {t.fullName} (hồ sơ:{" "}
                            {t.declaredSubject}
                            {t.userLinked ? "" : ", chưa có tài khoản"}
                            {assignedElsewhere
                              ? `, đang giữ ${t.assignedSubjectLabel}`
                              : t.assignedClassCodes.length > 0
                                ? `, đang dạy ${t.assignedClassCodes.join(", ")}`
                                : ""}
                            )
                          </option>
                        );
                      })}
                    </select>
                  </td>
                  <td className="p-2">
                    <button
                      type="button"
                      className="primary-button"
                      style={{ marginTop: 0 }}
                      disabled={savingKey !== null || !selectedId}
                      onClick={() => void handleSaveAssignment(slot, current)}
                    >
                      {savingKey === key ? "Đang lưu…" : "Lưu phân công"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {(overview?.logs ?? []).length > 0 ? (
        <div className="space-y-2 pt-2 border-t border-gray-200">
          <h3 className="font-semibold text-sm">Lịch sử thay đổi phân công</h3>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-gray-300">
                  <th className="p-1.5">Lớp</th>
                  <th className="p-1.5">Môn</th>
                  <th className="p-1.5">Giáo viên trước</th>
                  <th className="p-1.5">Giáo viên mới</th>
                  <th className="p-1.5">Phiên bản</th>
                  <th className="p-1.5">Người đổi</th>
                  <th className="p-1.5">Thời gian</th>
                </tr>
              </thead>
              <tbody>
                {overview!.logs.map((log) => (
                  <tr key={log.id} className="border-b border-gray-200">
                    <td className="p-1.5 font-mono">
                      {log.classCode ?? "Cũ"}
                    </td>
                    <td className="p-1.5">{log.subjectLabel}</td>
                    <td className="p-1.5">
                      {log.previousTeacherCode
                        ? `${log.previousTeacherCode} — ${log.previousTeacherName}`
                        : "—"}
                    </td>
                    <td className="p-1.5">
                      {log.newTeacherCode} — {log.newTeacherName}
                    </td>
                    <td className="p-1.5">v{log.revision}</td>
                    <td className="p-1.5">{log.actorName}</td>
                    <td className="p-1.5">
                      {new Date(log.createdAt).toLocaleString("vi-VN")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
