"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  GRADEBOOK_SCHOOL_YEAR,
  GRADE_SCORE_FIELDS,
  GRADE_SCORE_FIELD_LABELS,
  type StudentTranscriptDto,
  type Term,
} from "../../../contracts/grades.ts";
import { formatTranscriptCell, formatTranscriptTotal } from "./transcript-view.ts";

type Props = {
  initialTranscript: StudentTranscriptDto | null;
  initialError?: string;
};

export default function TranscriptWorkspace({
  initialTranscript,
  initialError = "",
}: Props) {
  const [selectedTerm, setSelectedTerm] = useState<Term>(
    initialTranscript?.term ?? 1,
  );
  const [transcript, setTranscript] = useState<StudentTranscriptDto | null>(
    initialTranscript,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [statusNotice, setStatusNotice] = useState("");

  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  async function loadTranscript(term: Term) {
    const seq = ++requestSeqRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError("");
    setSessionExpired(false);
    setStatusNotice(`Đang tải bảng điểm Học kỳ ${term}…`);

    try {
      const response = await fetch(`/api/me/grades?term=${term}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        data?: StudentTranscriptDto;
        error?: { message?: string };
      };

      if (controller.signal.aborted || requestSeqRef.current !== seq) {
        return;
      }

      if (!response.ok) {
        setTranscript(null);
        if (response.status === 401) {
          setSessionExpired(true);
          setError(
            "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để xem bảng điểm.",
          );
          setStatusNotice("Phiên đăng nhập đã hết hạn.");
          return;
        }
        if (response.status === 403) {
          setError(
            payload?.error?.message ??
              "Tài khoản hiện tại không có quyền xem bảng điểm học sinh.",
          );
          setStatusNotice("Không có quyền xem bảng điểm.");
          return;
        }
        setError(
          payload?.error?.message ??
            "Chưa thể tải bảng điểm. Vui lòng thử lại.",
        );
        setStatusNotice("Tải bảng điểm thất bại.");
        return;
      }

      if (!payload.data) {
        setTranscript(null);
        setError("Phản hồi bảng điểm không hợp lệ. Vui lòng thử lại.");
        setStatusNotice("Tải bảng điểm thất bại.");
        return;
      }

      setTranscript(payload.data);
      setStatusNotice(`Đã cập nhật bảng điểm Học kỳ ${payload.data.term}.`);
    } catch {
      if (!controller.signal.aborted && requestSeqRef.current === seq) {
        setTranscript(null);
        setError("Không thể kết nối để tải bảng điểm. Vui lòng thử lại.");
        setStatusNotice("Lỗi kết nối khi tải bảng điểm.");
      }
    } finally {
      if (requestSeqRef.current === seq) {
        abortControllerRef.current = null;
        setLoading(false);
      }
    }
  }

  function handleSelectTerm(nextTerm: Term) {
    setSelectedTerm(nextTerm);
    void loadTranscript(nextTerm);
  }

  const schoolYear = transcript?.schoolYear ?? GRADEBOOK_SCHOOL_YEAR;
  const isWaitingForNewTerm =
    loading && (!transcript || transcript.term !== selectedTerm);

  return (
    <div className="academic-workspace">
      <section className="panel" aria-label="Điều khiển bảng điểm">
        <div className="transcript-controls">
          <div>
            <h2>Năm học {schoolYear}</h2>
            <p className="field-note">
              Bạn chỉ có thể xem điểm. Sau khi giáo viên nhập hoặc sửa điểm,
              bấm Tải lại để xem kết quả mới nhất.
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
                    selectedTerm === term
                      ? "primary-button"
                      : "secondary-button"
                  }
                  aria-pressed={selectedTerm === term}
                  onClick={() => handleSelectTerm(term)}
                >
                  Học kỳ {term}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="secondary-button"
              disabled={loading || sessionExpired}
              onClick={() => void loadTranscript(selectedTerm)}
            >
              {loading ? "Đang tải…" : "Tải lại"}
            </button>
          </div>
        </div>
        <div className="academic-status" role="status" aria-live="polite">
          {statusNotice}
        </div>
      </section>

      {sessionExpired ? (
        <section className="panel" role="alert">
          <h2>Phiên đăng nhập đã hết hạn</h2>
          <p>{error}</p>
          <div className="academic-actions">
            <Link className="primary-button" href="/auth/login">
              Đăng nhập lại
            </Link>
          </div>
        </section>
      ) : error ? (
        <section className="panel" role="alert">
          <h2>Chưa thể tải bảng điểm</h2>
          <p>{error}</p>
          <div className="academic-actions">
            <button
              type="button"
              className="primary-button"
              onClick={() => void loadTranscript(selectedTerm)}
            >
              Thử lại
            </button>
          </div>
        </section>
      ) : isWaitingForNewTerm ? (
        <section className="panel" role="status">
          <p>Đang tải bảng điểm Học kỳ {selectedTerm}…</p>
        </section>
      ) : transcript && !transcript.linked ? (
        <section className="panel">
          <h2>Tài khoản chưa liên kết hồ sơ học sinh</h2>
          <p>
            Tài khoản hiện tại chưa được liên kết với hồ sơ học sinh đang theo
            học trong hệ thống. Vui lòng liên hệ cán bộ quản lý học sinh để
            kiểm tra và liên kết hồ sơ.
          </p>
        </section>
      ) : transcript && transcript.linked && transcript.student ? (
        <>
          <section className="panel" aria-labelledby="transcript-summary-heading">
            <h2 id="transcript-summary-heading">
              Thông tin học sinh · Học kỳ {transcript.term}
            </h2>
            <dl className="academic-meta-grid">
              <div>
                <dt>Họ và tên</dt>
                <dd>{transcript.student.fullName}</dd>
              </div>
              <div>
                <dt>Mã học sinh</dt>
                <dd>{transcript.student.studentCode}</dd>
              </div>
              <div>
                <dt>Lớp</dt>
                <dd>{transcript.student.className}</dd>
              </div>
              <div>
                <dt>Năm học</dt>
                <dd>{transcript.schoolYear}</dd>
              </div>
              <div>
                <dt>Số môn hoàn tất</dt>
                <dd data-testid="completed-subject-count">
                  {transcript.completedSubjectCount}/{transcript.totalSubjectCount}
                </dd>
              </div>
              <div>
                <dt>Điểm tổng kết học kỳ</dt>
                <dd
                  className="transcript-total-value"
                  data-testid="term-total"
                >
                  {transcript.isComplete && transcript.termTotalFormatted !== null
                    ? transcript.termTotalFormatted
                    : "Chưa đủ điểm"}
                </dd>
              </div>
            </dl>
          </section>

          <section className="panel" aria-labelledby="transcript-table-heading">
            <h2 id="transcript-table-heading">
              Bảng điểm chi tiết · Học kỳ {transcript.term}
            </h2>

            {!transcript.hasGrades ? (
              <p className="academic-banner transcript-empty-note" role="note">
                Chưa có điểm nào được nhập cho Học kỳ {transcript.term}. Bạn có
                thể chuyển học kỳ hoặc bấm Tải lại sau khi giáo viên cập nhật.
              </p>
            ) : null}

            <table className="gradebook-table transcript-table">
              <thead>
                <tr>
                  <th>Môn học</th>
                  {GRADE_SCORE_FIELDS.map((field) => (
                    <th key={field}>{GRADE_SCORE_FIELD_LABELS[field]}</th>
                  ))}
                  <th>Tổng kết môn</th>
                </tr>
              </thead>
              <tbody>
                {transcript.subjects.map((row) => (
                  <tr
                    key={row.subjectCode}
                    data-subject-code={row.subjectCode}
                  >
                    <td data-label="Môn học" className="transcript-subject-name">
                      {row.subjectLabel}
                    </td>
                    {GRADE_SCORE_FIELDS.map((field) => {
                      const cell = row.cells[field];
                      const formatted = formatTranscriptCell(cell);
                      return (
                        <td
                          key={field}
                          data-label={GRADE_SCORE_FIELD_LABELS[field]}
                          data-cell-field={field}
                          data-cell-status={cell.status}
                        >
                          <span
                            className={`transcript-cell transcript-cell--${formatted.kind}`}
                          >
                            {formatted.label}
                          </span>
                        </td>
                      );
                    })}
                    <td
                      data-label="Tổng kết môn"
                      data-cell-total={row.subjectTotalFormatted ?? ""}
                    >
                      <span
                        className={
                          row.subjectTotalFormatted !== null
                            ? "transcript-total-value"
                            : "transcript-cell transcript-cell--empty"
                        }
                      >
                        {formatTranscriptTotal(row.subjectTotalFormatted)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <p className="field-note transcript-formula-note">
              Tổng kết môn tính theo hệ số Miệng (1) – 15 phút (1) – Giữa kỳ
              (3) – Cuối kỳ (5) khi đủ cả 4 cột. Điểm học kỳ tính khi đủ tổng
              kết cả 6 môn.
            </p>
          </section>
        </>
      ) : null}
    </div>
  );
}
