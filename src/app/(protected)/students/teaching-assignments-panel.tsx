"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  SubjectCode,
  TeachingAssignmentDto,
  TeachingAssignmentsOverviewDto,
} from "../../../contracts/grades.ts";

type Props = {
  csrf: string;
};

export default function TeachingAssignmentsPanel({ csrf }: Props) {
  const [overview, setOverview] =
    useState<TeachingAssignmentsOverviewDto | null>(null);
  const [selectedTeachers, setSelectedTeachers] = useState<
    Partial<Record<SubjectCode, string>>
  >({});
  const [loading, setLoading] = useState(true);
  const [savingSubject, setSavingSubject] = useState<SubjectCode | null>(null);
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
      const nextSelected: Partial<Record<SubjectCode, string>> = {};
      for (const slot of data.slots) {
        nextSelected[slot.subjectCode] = slot.assignment?.teacherId ?? "";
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
    subject: SubjectCode,
    currentAssignment: TeachingAssignmentDto | null,
  ) {
    const teacherId = selectedTeachers[subject] ?? "";
    if (!teacherId) {
      setError("Vui lòng chọn hồ sơ giáo viên trước khi lưu phân công.");
      return;
    }
    setSavingSubject(subject);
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
          subject,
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
        `Đã lưu phân công môn ${saved.subjectLabel}: ${saved.teacherCode} — ${saved.teacherName} (áp dụng cho 6 lớp, học kỳ 1 & 2).`,
      );
      await loadAssignments();
    } catch {
      setError("Không thể kết nối khi lưu phân công.");
    } finally {
      setSavingSubject(null);
    }
  }

  if (loading && !overview) {
    return (
      <section className="panel" aria-label="Đang tải phân công bộ môn">
        <p>Đang tải cấu hình phân công bộ môn năm học 2026-2027…</p>
      </section>
    );
  }

  const unassignedCount =
    overview?.slots.filter((s) => s.assignment === null).length ?? 0;
  const unlinkedAssigned =
    overview?.slots.filter(
      (s) => s.assignment !== null && !s.assignment.teacherUserLinked,
    ) ?? [];
  const missingClasses = overview?.missingClassCodes ?? [];

  return (
    <section className="panel space-y-4" aria-labelledby="teaching-assignments-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="teaching-assignments-heading">
            Phân công bộ môn năm học {overview?.schoolYear ?? "2026-2027"}
          </h2>
          <p className="text-sm text-gray-700">
            Mỗi môn chọn một hồ sơ giáo viên hoạt động từ danh sách T23, áp dụng
            cho cả 6 lớp (10A1, 10A2, 11A1, 11A2, 12A1, 12A2) và cả học kỳ 1, 2.
          </p>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={loading || savingSubject !== null}
          onClick={() => void loadAssignments()}
        >
          Tải lại
        </button>
      </div>

      {missingClasses.length > 0 || unassignedCount > 0 || unlinkedAssigned.length > 0 ? (
        <div className="academic-stale-alert text-sm space-y-1" role="status">
          <p>
            <strong>Cần cấu hình trước khi mở nhập điểm đầy đủ:</strong>
          </p>
          {missingClasses.length > 0 ? (
            <p>Thiếu lớp chuẩn trong danh mục: {missingClasses.join(", ")}.</p>
          ) : null}
          {unassignedCount > 0 ? (
            <p>Còn {unassignedCount} môn chưa được phân công giáo viên phụ trách.</p>
          ) : null}
          {unlinkedAssigned.length > 0 ? (
            <p>
              Có giáo viên đã phân công nhưng chưa liên kết tài khoản đăng nhập:{" "}
              {unlinkedAssigned
                .map((s) => `${s.subjectLabel} (${s.assignment!.teacherCode})`)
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
              <th className="p-2">Môn</th>
              <th className="p-2">Phạm vi</th>
              <th className="p-2">Giáo viên đang phân công</th>
              <th className="p-2">Chọn hồ sơ giáo viên (theo mã)</th>
              <th className="p-2">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {(overview?.slots ?? []).map((slot) => {
              const current = slot.assignment;
              const selectedId = selectedTeachers[slot.subjectCode] ?? "";
              return (
                <tr
                  key={slot.subjectCode}
                  data-subject-row={slot.subjectCode}
                  className="border-b border-gray-200 align-top"
                >
                  <td className="p-2 font-semibold">{slot.subjectLabel}</td>
                  <td className="p-2 text-xs text-gray-700">
                    6 lớp ({slot.scopeClasses.join(", ")}) · HK1 &amp; HK2
                  </td>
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
                      aria-label={`Chọn giáo viên môn ${slot.subjectLabel}`}
                      value={selectedId}
                      disabled={savingSubject !== null}
                      onChange={(e) =>
                        setSelectedTeachers((prev) => ({
                          ...prev,
                          [slot.subjectCode]: e.target.value,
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
                      disabled={savingSubject !== null || !selectedId}
                      onClick={() =>
                        void handleSaveAssignment(slot.subjectCode, current)
                      }
                    >
                      {savingSubject === slot.subjectCode
                        ? "Đang lưu…"
                        : "Lưu phân công"}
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
