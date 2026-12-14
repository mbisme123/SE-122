"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  GRADE_SCORE_FIELDS,
  GRADE_SCORE_FIELD_LABELS,
  type GradeImportConfirmResultDto,
  type GradeImportPreviewDto,
  type GradeScoreField,
  type GradebookDto,
  type GradebookStudentRowDto,
  type SaveGradeResultDto,
  type TeacherGradebooksOverviewDto,
  type Term,
  type VoidGradeResultDto,
} from "../../../contracts/grades.ts";

type Props = {
  csrf: string;
  initialOverview: TeacherGradebooksOverviewDto;
  initialGradebook: GradebookDto | null;
};

type RowDraft = Record<GradeScoreField, string>;

function rowToDraft(row: GradebookStudentRowDto): RowDraft {
  return {
    oral:
      row.cells.oral.status === "scored" && row.cells.oral.score !== null
        ? String(row.cells.oral.score)
        : "",
    quiz15m:
      row.cells.quiz15m.status === "scored" && row.cells.quiz15m.score !== null
        ? String(row.cells.quiz15m.score)
        : "",
    midterm:
      row.cells.midterm.status === "scored" && row.cells.midterm.score !== null
        ? String(row.cells.midterm.score)
        : "",
    final:
      row.cells.final.status === "scored" && row.cells.final.score !== null
        ? String(row.cells.final.score)
        : "",
  };
}

function buildDraftMap(
  rows: GradebookStudentRowDto[],
): Record<string, RowDraft> {
  const map: Record<string, RowDraft> = {};
  for (const r of rows) {
    map[r.studentId] = rowToDraft(r);
  }
  return map;
}

function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `k-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export default function GradebookWorkspace({
  csrf,
  initialOverview,
  initialGradebook,
}: Props) {
  const [overview] = useState<TeacherGradebooksOverviewDto>(initialOverview);
  const [selectedClassId, setSelectedClassId] = useState<string>(
    initialGradebook?.classInfo.id ?? initialOverview.classes[0]?.id ?? "",
  );
  const [selectedTerm, setSelectedTerm] = useState<Term>(
    initialGradebook?.term ?? 1,
  );
  const [gradebook, setGradebook] = useState<GradebookDto | null>(
    initialGradebook,
  );
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>(() =>
    initialGradebook ? buildDraftMap(initialGradebook.students) : {},
  );

  const [loading, setLoading] = useState(false);
  const [savingStudentId, setSavingStudentId] = useState<string | null>(null);
  const [voidTarget, setVoidTarget] = useState<{
    row: GradebookStudentRowDto;
    field: GradeScoreField;
    reason: string;
  } | null>(null);
  const [voiding, setVoiding] = useState(false);

  const [csvPreview, setCsvPreview] = useState<GradeImportPreviewDto | null>(
    null,
  );
  const [csvBusy, setCsvBusy] = useState(false);
  const csvFileRef = useRef<HTMLInputElement | null>(null);

  const [conflictAlert, setConflictAlert] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const fetchAbort = useRef<AbortController | null>(null);

  const loadGradebook = useCallback(async (classId: string, term: Term) => {
    if (!classId) return;
    fetchAbort.current?.abort();
    const controller = new AbortController();
    fetchAbort.current = controller;
    setLoading(true);
    setError("");
    setConflictAlert("");
    try {
      const response = await fetch(
        `/api/gradebooks/${classId}/terms/${term}`,
        { cache: "no-store", signal: controller.signal },
      );
      const payload = await response.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể tải bảng điểm.");
        return;
      }
      const data = payload.data as GradebookDto;
      setGradebook(data);
      setDrafts(buildDraftMap(data.students));
      setVoidTarget(null);
    } catch {
      if (!controller.signal.aborted) {
        setError("Không thể kết nối để tải bảng điểm.");
      }
    } finally {
      if (fetchAbort.current === controller) {
        fetchAbort.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    return () => fetchAbort.current?.abort();
  }, []);

  async function handleSelectClass(nextClassId: string) {
    setSelectedClassId(nextClassId);
    setCsvPreview(null);
    setMessage("");
    await loadGradebook(nextClassId, selectedTerm);
  }

  async function handleSelectTerm(nextTerm: Term) {
    setSelectedTerm(nextTerm);
    setCsvPreview(null);
    setMessage("");
    await loadGradebook(selectedClassId, nextTerm);
  }

  function updateDraftCell(
    studentId: string,
    field: GradeScoreField,
    value: string,
  ) {
    setDrafts((prev) => ({
      ...prev,
      [studentId]: {
        ...(prev[studentId] ?? {
          oral: "",
          quiz15m: "",
          midterm: "",
          final: "",
        }),
        [field]: value,
      },
    }));
  }

  async function handleSaveRow(row: GradebookStudentRowDto) {
    if (!gradebook || savingStudentId) return;
    const draft = drafts[row.studentId] ?? rowToDraft(row);

    const scores: Partial<Record<GradeScoreField, number>> = {};
    for (const field of GRADE_SCORE_FIELDS) {
      const rawText = draft[field].trim();
      const wasScored = row.cells[field].status === "scored";
      if (rawText === "") {
        if (wasScored) {
          setError(
            `Cột ${GRADE_SCORE_FIELD_LABELS[field]} của ${row.studentCode} đã có điểm. Hãy dùng "Hủy điểm" và nhập lý do thay vì xóa trắng.`,
          );
          return;
        }
        continue;
      }
      if (!/^(?:10(?:\.0{1,2})?|[0-9](?:\.[0-9]{1,2})?)$/.test(rawText)) {
        setError(
          `Điểm ${GRADE_SCORE_FIELD_LABELS[field]} của ${row.studentCode} phải từ 0 đến 10, dùng dấu chấm và tối đa 2 chữ số thập phân.`,
        );
        return;
      }
      scores[field] = Number(rawText);
    }

    if (Object.keys(scores).length === 0) {
      setError("Vui lòng nhập ít nhất một cột điểm trước khi lưu.");
      return;
    }

    setSavingStudentId(row.studentId);
    setError("");
    setMessage("");
    setConflictAlert("");

    try {
      const response = await fetch(
        `/api/gradebooks/${gradebook.classInfo.id}/terms/${gradebook.term}/students/${row.studentId}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
            "idempotency-key": newIdempotencyKey(),
          },
          body: JSON.stringify({
            expectedRevision: row.revision,
            scores,
          }),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) {
          setConflictAlert(
            payload?.error?.message ??
              "Điểm hoặc phân công đã thay đổi từ phiên khác. Vui lòng tải lại bảng điểm.",
          );
          return;
        }
        setError(payload?.error?.message ?? "Không thể lưu điểm.");
        return;
      }
      const saved = payload.data as SaveGradeResultDto;
      setGradebook((prev) =>
        prev
          ? {
              ...prev,
              students: prev.students.map((s) =>
                s.studentId === saved.row.studentId ? saved.row : s,
              ),
            }
          : prev,
      );
      setDrafts((prev) => ({
        ...prev,
        [saved.row.studentId]: rowToDraft(saved.row),
      }));
      setMessage(
        saved.changed
          ? `Đã lưu điểm môn ${saved.subjectLabel} cho ${saved.row.studentCode} — ${saved.row.fullName}.`
          : `Điểm của ${saved.row.studentCode} không có thay đổi.`,
      );
    } catch {
      setError("Không thể kết nối khi lưu điểm.");
    } finally {
      setSavingStudentId(null);
    }
  }

  async function handleConfirmVoid() {
    if (!gradebook || !voidTarget || voiding) return;
    const reason = voidTarget.reason.trim();
    if (!reason) {
      setError("Vui lòng nhập lý do hủy hiệu lực điểm.");
      return;
    }
    setVoiding(true);
    setError("");
    setMessage("");
    setConflictAlert("");

    try {
      const response = await fetch(
        `/api/gradebooks/${gradebook.classInfo.id}/terms/${gradebook.term}/students/${voidTarget.row.studentId}/voids`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
            "idempotency-key": newIdempotencyKey(),
          },
          body: JSON.stringify({
            expectedRevision: voidTarget.row.revision,
            field: voidTarget.field,
            reason,
          }),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) {
          setConflictAlert(
            payload?.error?.message ??
              "Dữ liệu đã thay đổi trước khi hủy điểm. Vui lòng tải lại.",
          );
          return;
        }
        setError(payload?.error?.message ?? "Không thể hủy hiệu lực điểm.");
        return;
      }
      const voided = payload.data as VoidGradeResultDto;
      setGradebook((prev) =>
        prev
          ? {
              ...prev,
              students: prev.students.map((s) =>
                s.studentId === voided.row.studentId ? voided.row : s,
              ),
            }
          : prev,
      );
      setDrafts((prev) => ({
        ...prev,
        [voided.row.studentId]: rowToDraft(voided.row),
      }));
      setVoidTarget(null);
      setMessage(
        `Đã hủy điểm ${GRADE_SCORE_FIELD_LABELS[voided.voidedField]} của ${voided.row.studentCode} (Lý do: ${voided.reason}).`,
      );
    } catch {
      setError("Không thể kết nối khi hủy điểm.");
    } finally {
      setVoiding(false);
    }
  }

  function handleDownloadCsvTemplate() {
    if (!gradebook) return;
    const lines = ["student_code,oral,quiz_15m,midterm,final"];
    if (gradebook.students.length === 0) {
      lines.push("00101,,,,");
    } else {
      for (const st of gradebook.students) {
        lines.push(`${st.studentCode},,,,`);
      }
    }
    const blob = new Blob([`\uFEFF${lines.join("\n")}\n`], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `diem-${gradebook.assignment.subjectCode.toLowerCase()}-${gradebook.classInfo.classCode}-hk${gradebook.term}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function handleCsvPreviewSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!gradebook || csvBusy) return;
    const file = csvFileRef.current?.files?.[0];
    if (!file) {
      setError("Vui lòng chọn tệp CSV trước khi xem trước.");
      return;
    }

    setCsvBusy(true);
    setError("");
    setMessage("");
    setConflictAlert("");

    try {
      const formData = new FormData();
      formData.set("file", file);
      const response = await fetch(
        `/api/gradebooks/${gradebook.classInfo.id}/terms/${gradebook.term}/imports`,
        {
          method: "POST",
          headers: { "x-csrf-token": csrf },
          body: formData,
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(payload?.error?.message ?? "Không thể xem trước tệp CSV.");
        return;
      }
      setCsvPreview(payload.data as GradeImportPreviewDto);
    } catch {
      setError("Không thể kết nối khi tải tệp CSV.");
    } finally {
      setCsvBusy(false);
    }
  }

  async function handleConfirmCsvImport() {
    if (!gradebook || !csvPreview || csvBusy) return;
    setCsvBusy(true);
    setError("");
    setMessage("");
    setConflictAlert("");

    try {
      const response = await fetch(
        `/api/gradebooks/${gradebook.classInfo.id}/terms/${gradebook.term}/imports/${csvPreview.id}/confirmations`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrf,
          },
          body: JSON.stringify({}),
        },
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) {
          setConflictAlert(
            payload?.error?.message ??
              "Bản xem trước đã cũ hoặc hết hạn. Vui lòng tải lại bảng điểm và tệp CSV.",
          );
          return;
        }
        setError(payload?.error?.message ?? "Không thể xác nhận nhập CSV.");
        return;
      }
      const confirmed = payload.data as GradeImportConfirmResultDto;
      setCsvPreview(null);
      if (csvFileRef.current) {
        csvFileRef.current.value = "";
      }
      setMessage(
        `Đã ghi điểm từ CSV cho ${confirmed.subjectLabel} · ${confirmed.classCode} · Học kỳ ${confirmed.term}: cập nhật ${confirmed.updatedCount} học sinh, giữ nguyên ${confirmed.unchangedCount}.`,
      );
      await loadGradebook(gradebook.classInfo.id, gradebook.term);
    } catch {
      setError("Không thể kết nối khi xác nhận nhập CSV.");
    } finally {
      setCsvBusy(false);
    }
  }

  return (
    <div className="gradebook-workspace space-y-6">
      {/* Selector bar */}
      <section className="panel space-y-4" aria-label="Chọn lớp và học kỳ">
        <div className="grid gap-4 md:grid-cols-3 items-end">
          <div>
            <span className="block text-sm font-semibold mb-1">
              Môn được phân công
            </span>
            <p className="text-base font-semibold">
              {overview.assignment?.subjectLabel} ({overview.assignment?.subjectCode})
            </p>
          </div>

          <label className="block">
            <span className="block text-sm font-semibold mb-1">Chọn lớp</span>
            <select
              aria-label="Chọn lớp"
              value={selectedClassId}
              disabled={loading || csvBusy}
              onChange={(e) => void handleSelectClass(e.target.value)}
              className="w-full min-h-[44px] rounded border border-gray-300 bg-white px-3 py-2"
            >
              {overview.classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.classCode} (Khối {cls.gradeLevel})
                </option>
              ))}
            </select>
          </label>

          <div>
            <span className="block text-sm font-semibold mb-1">Học kỳ</span>
            <div className="flex flex-wrap gap-2">
              {([1, 2] as const).map((term) => (
                <button
                  key={term}
                  type="button"
                  className={
                    selectedTerm === term ? "primary-button" : "secondary-button"
                  }
                  style={{ marginTop: 0 }}
                  disabled={loading || csvBusy}
                  onClick={() => void handleSelectTerm(term)}
                >
                  Học kỳ {term}
                </button>
              ))}
            </div>
          </div>
        </div>

        {overview.missingClassCodes.length > 0 ? (
          <p className="academic-stale-alert text-sm" role="status">
            Cảnh báo cấu hình: thiếu lớp chuẩn trong danh mục (
            {overview.missingClassCodes.join(", ")}).
          </p>
        ) : null}
      </section>

      {conflictAlert ? (
        <div className="ticket-conflict-box text-sm space-y-2" role="alert">
          <p>{conflictAlert}</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => void loadGradebook(selectedClassId, selectedTerm)}
          >
            Tải lại bảng điểm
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

      {/* Inline Void Dialog */}
      {voidTarget ? (
        <section
          className="panel border-2 border-amber-600 bg-amber-50 space-y-3"
          aria-label="Hủy hiệu lực điểm"
        >
          <h2 className="text-base font-semibold">
            Hủy hiệu lực điểm của {voidTarget.row.fullName} (
            {voidTarget.row.studentCode})
          </h2>
          <p className="text-sm">
            Sau khi hủy, cột điểm trở về trạng thái thiếu dữ liệu và tổng kết
            môn cùng snapshot học kỳ được tính lại ngay.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block text-sm">
              <span className="block font-semibold mb-1">Cột điểm cần hủy</span>
              <select
                aria-label="Chọn cột điểm cần hủy"
                value={voidTarget.field}
                disabled={voiding}
                onChange={(e) =>
                  setVoidTarget((prev) =>
                    prev
                      ? { ...prev, field: e.target.value as GradeScoreField }
                      : null,
                  )
                }
                className="w-full min-h-[40px] rounded border border-gray-300 bg-white px-2"
              >
                {GRADE_SCORE_FIELDS.filter(
                  (f) => voidTarget.row.cells[f].status === "scored",
                ).map((f) => (
                  <option key={f} value={f}>
                    {GRADE_SCORE_FIELD_LABELS[f]} (hiện tại:{" "}
                    {voidTarget.row.cells[f].score})
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="block font-semibold mb-1">Lý do hủy điểm</span>
              <input
                type="text"
                maxLength={500}
                value={voidTarget.reason}
                disabled={voiding}
                onChange={(e) =>
                  setVoidTarget((prev) =>
                    prev ? { ...prev, reason: e.target.value } : null,
                  )
                }
                placeholder="Ví dụ: Nhập nhầm điểm bài kiểm tra"
                className="w-full min-h-[40px] rounded border border-gray-300 bg-white px-2"
              />
            </label>
          </div>
          <div className="action-group" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="primary-button"
              style={{ marginTop: 0 }}
              disabled={voiding}
              onClick={() => void handleConfirmVoid()}
            >
              {voiding ? "Đang hủy…" : "Xác nhận hủy điểm"}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={voiding}
              onClick={() => setVoidTarget(null)}
            >
              Đóng
            </button>
          </div>
        </section>
      ) : null}

      {/* Main Gradebook Table */}
      <section className="panel space-y-4" aria-labelledby="gradebook-table-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="gradebook-table-heading">
              Bảng điểm {gradebook?.assignment.subjectLabel} ·{" "}
              {gradebook?.classInfo.classCode} · Học kỳ {gradebook?.term}
            </h2>
            <p className="text-sm text-gray-700">
              Thang điểm 0–10, tối đa 2 chữ số thập phân (dùng dấu chấm). Ô
              trống là chưa nhập; điểm 0 vẫn được tính bình thường.
            </p>
          </div>
          <button
            type="button"
            className="secondary-button"
            disabled={loading}
            onClick={() => void loadGradebook(selectedClassId, selectedTerm)}
          >
            {loading ? "Đang tải…" : "Tải lại"}
          </button>
        </div>

        {!gradebook || gradebook.students.length === 0 ? (
          <p className="text-sm text-gray-600">
            Lớp hiện chưa có học sinh đang hoạt động nào để nhập điểm.
          </p>
        ) : (
          <table className="gradebook-table w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-gray-300">
                <th>Mã HS</th>
                <th>Họ và tên</th>
                <th>Miệng</th>
                <th>15 phút</th>
                <th>Giữa kỳ</th>
                <th>Cuối kỳ</th>
                <th>Tổng kết môn</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {gradebook.students.map((row) => {
                const draft = drafts[row.studentId] ?? rowToDraft(row);
                const scoredFields = GRADE_SCORE_FIELDS.filter(
                  (f) => row.cells[f].status === "scored",
                );
                return (
                  <tr
                    key={row.studentId}
                    data-student-code={row.studentCode}
                    className="border-b border-gray-200"
                  >
                    <td data-label="Mã HS" className="font-mono font-semibold">
                      {row.studentCode}
                    </td>
                    <td data-label="Họ và tên">{row.fullName}</td>
                    {GRADE_SCORE_FIELDS.map((field) => {
                      const cell = row.cells[field];
                      return (
                        <td
                          key={field}
                          data-label={GRADE_SCORE_FIELD_LABELS[field]}
                        >
                          <div className="space-y-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              data-field={field}
                              aria-label={`${GRADE_SCORE_FIELD_LABELS[field]} - ${row.studentCode}`}
                              value={draft[field]}
                              disabled={savingStudentId === row.studentId}
                              placeholder="Chưa nhập"
                              onChange={(e) =>
                                updateDraftCell(
                                  row.studentId,
                                  field,
                                  e.target.value,
                                )
                              }
                              className="gradebook-score-input"
                            />
                            <div className="text-xs text-gray-600">
                              {cell.status === "voided" ? (
                                <span className="text-amber-800 font-medium">
                                  Đã hủy
                                </span>
                              ) : cell.status === "empty" ? (
                                <span>Chưa nhập</span>
                              ) : (
                                <span>Đã lưu: {cell.score}</span>
                              )}
                            </div>
                          </div>
                        </td>
                      );
                    })}
                    <td data-label="Tổng kết môn">
                      {row.subjectTotalFormatted !== null ? (
                        <span className="font-semibold">
                          {row.subjectTotalFormatted}
                        </span>
                      ) : (
                        <span className="text-gray-600">Chưa đủ điểm</span>
                      )}
                      <div className="text-xs text-gray-500">v{row.revision}</div>
                    </td>
                    <td data-label="Thao tác">
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className="primary-button"
                          style={{ marginTop: 0 }}
                          disabled={savingStudentId === row.studentId}
                          onClick={() => void handleSaveRow(row)}
                        >
                          {savingStudentId === row.studentId
                            ? "Đang lưu…"
                            : "Lưu"}
                        </button>
                        {scoredFields.length > 0 ? (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={savingStudentId === row.studentId}
                            onClick={() => {
                              setError("");
                              setVoidTarget({
                                row,
                                field: scoredFields[0]!,
                                reason: "",
                              });
                            }}
                          >
                            Hủy điểm
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {/* CSV Import Panel */}
      <section className="panel space-y-4" aria-labelledby="csv-import-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="csv-import-heading">
              Nhập điểm từ CSV ({gradebook?.assignment.subjectLabel} ·{" "}
              {gradebook?.classInfo.classCode} · Học kỳ {gradebook?.term})
            </h2>
            <p className="text-sm text-gray-700">
              Mẫu UTF-8 gồm các cột{" "}
              <code>student_code,oral,quiz_15m,midterm,final</code> (tối đa 100
              dòng, 64 KiB). Ô trống giữ nguyên điểm hiện tại; ô <code>0</code>{" "}
              ghi điểm 0.
            </p>
          </div>
          <button
            type="button"
            className="secondary-button"
            disabled={!gradebook}
            onClick={handleDownloadCsvTemplate}
          >
            Tải CSV mẫu
          </button>
        </div>

        <form onSubmit={handleCsvPreviewSubmit} className="space-y-3">
          <label className="block text-sm">
            <span className="block font-semibold mb-1">Chọn tệp CSV điểm</span>
            <input
              ref={csvFileRef}
              name="file"
              type="file"
              accept=".csv,text/csv"
              disabled={csvBusy || !gradebook}
              className="block w-full text-sm"
            />
          </label>
          <button
            type="submit"
            className="primary-button"
            style={{ marginTop: 0 }}
            disabled={csvBusy || !gradebook}
          >
            {csvBusy ? "Đang xử lý…" : "Xem trước CSV"}
          </button>
        </form>

        {csvPreview ? (
          <div className="rounded border border-gray-300 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold">
                  Xem trước cho: {csvPreview.subjectLabel} ·{" "}
                  {csvPreview.classCode} · Học kỳ {csvPreview.term}
                </p>
                <p className="text-sm text-gray-700">
                  {csvPreview.summary.updateCount} dòng sẽ đổi ·{" "}
                  {csvPreview.summary.unchangedCount} dòng giữ nguyên ·{" "}
                  {csvPreview.summary.invalidCount} dòng lỗi
                </p>
              </div>
              <span className="text-xs text-gray-600">
                Tệp: {csvPreview.sourceFilename}
              </span>
            </div>

            {!csvPreview.canConfirm ? (
              <p className="ticket-error text-sm" role="alert">
                Bản nhập còn dòng lỗi nên chưa thể xác nhận. Vui lòng sửa tệp
                CSV và tải lên lại.
              </p>
            ) : null}

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-gray-300">
                    <th className="p-2">Dòng</th>
                    <th className="p-2">Mã HS</th>
                    <th className="p-2">Họ tên</th>
                    <th className="p-2">Trạng thái</th>
                    <th className="p-2">Tổng kết dự kiến</th>
                  </tr>
                </thead>
                <tbody>
                  {csvPreview.rows.map((r) => (
                    <tr
                      key={`${r.rowNumber}-${r.studentCode}`}
                      className="border-b border-gray-200"
                    >
                      <td className="p-2">{r.rowNumber}</td>
                      <td className="p-2 font-mono">{r.studentCode}</td>
                      <td className="p-2">{r.fullName ?? "—"}</td>
                      <td className="p-2">
                        {r.action === "update" ? (
                          <span className="text-emerald-800 font-medium">
                            Sẽ cập nhật
                          </span>
                        ) : r.action === "unchanged" ? (
                          <span className="text-gray-600">Giữ nguyên</span>
                        ) : (
                          <span className="text-red-700">
                            {r.errorMessage ?? r.errorCode}
                          </span>
                        )}
                      </td>
                      <td className="p-2">
                        {r.resultingSubjectTotal !== null
                          ? r.resultingSubjectTotal.toFixed(2)
                          : "Chưa đủ điểm"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <button
              type="button"
              className="primary-button"
              style={{ marginTop: 0 }}
              disabled={!csvPreview.canConfirm || csvBusy}
              onClick={() => void handleConfirmCsvImport()}
            >
              Xác nhận nhập CSV
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
