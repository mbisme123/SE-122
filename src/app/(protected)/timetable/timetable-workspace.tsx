"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Term } from "../../../contracts/grades.ts";
import type {
  TimetablePlanDto,
  TimetableViewDto,
} from "../../../contracts/timetable.ts";
import PlanningPanel from "./planning-panel.tsx";
import WeekGrid from "./week-grid.tsx";

type StaffProps = {
  mode: "staff";
  csrf: string;
  initialPlan: TimetablePlanDto;
};

type ViewerProps = {
  mode: "viewer";
  initialView: TimetableViewDto | null;
  initialError?: string;
};

export type TimetableWorkspaceProps = StaffProps | ViewerProps;

function ViewerWorkspace({
  initialView,
  initialError = "",
}: {
  initialView: TimetableViewDto | null;
  initialError?: string;
}) {
  const [selectedTerm, setSelectedTerm] = useState<Term>(
    initialView?.term ?? 1,
  );
  const [view, setView] = useState<TimetableViewDto | null>(initialView);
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

  async function loadView(term: Term) {
    const seq = ++requestSeqRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setError("");
    setSessionExpired(false);
    setStatusNotice(`Đang tải thời khóa biểu Học kỳ ${term}…`);

    try {
      const response = await fetch(`/api/me/timetable?term=${term}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        data?: TimetableViewDto;
        error?: { message?: string };
      };

      if (controller.signal.aborted || requestSeqRef.current !== seq) {
        return;
      }

      if (!response.ok) {
        setView(null);
        if (response.status === 401) {
          setSessionExpired(true);
          setError(
            "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để xem thời khóa biểu.",
          );
          setStatusNotice("Phiên đăng nhập đã hết hạn.");
          return;
        }
        setError(
          payload?.error?.message ??
            "Chưa thể tải thời khóa biểu. Vui lòng thử lại.",
        );
        setStatusNotice("Tải thời khóa biểu thất bại.");
        return;
      }

      if (!payload.data) {
        setView(null);
        setError("Phản hồi thời khóa biểu không hợp lệ.");
        return;
      }

      setView(payload.data);
      setStatusNotice(`Đã cập nhật thời khóa biểu Học kỳ ${payload.data.term}.`);
    } catch {
      if (!controller.signal.aborted && requestSeqRef.current === seq) {
        setView(null);
        setError("Không thể kết nối để tải thời khóa biểu.");
        setStatusNotice("Lỗi kết nối khi tải thời khóa biểu.");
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
    void loadView(nextTerm);
  }

  const isWaitingForNewTerm =
    loading && (!view || view.term !== selectedTerm);

  return (
    <div className="academic-workspace">
      <section className="panel" aria-label="Điều khiển thời khóa biểu">
        <div className="transcript-controls">
          <div>
            <h2>
              Năm học {view?.schoolYear ?? "2026-2027"} · Học kỳ {selectedTerm}
            </h2>
            <p className="field-note">
              {view?.role === "teacher"
                ? "Lịch giảng dạy cá nhân theo phân công của trường."
                : "Lịch học tuần của lớp bạn đang theo học (chỉ đọc)."}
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
                    selectedTerm === term ? "primary-button" : "secondary-button"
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
              onClick={() => void loadView(selectedTerm)}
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
          <h2>Chưa thể tải thời khóa biểu</h2>
          <p>{error}</p>
          <div className="academic-actions">
            <button
              type="button"
              className="primary-button"
              onClick={() => void loadView(selectedTerm)}
            >
              Thử lại
            </button>
          </div>
        </section>
      ) : isWaitingForNewTerm ? (
        <section className="panel" role="status">
          <p>Đang tải thời khóa biểu Học kỳ {selectedTerm}…</p>
        </section>
      ) : view && view.status !== "published" ? (
        <section className="panel">
          <h2>
            {view.status === "unlinked"
              ? "Tài khoản chưa liên kết hồ sơ"
              : view.status === "unassigned_class"
                ? "Chưa xếp lớp chính thức"
                : view.status === "no_assignments"
                  ? "Chưa có phân công giảng dạy"
                  : `Chưa công bố thời khóa biểu Học kỳ ${view.term}`}
          </h2>
          <p>{view.message}</p>
        </section>
      ) : view && view.status === "published" ? (
        <>
          <section className="panel" aria-labelledby="tt-meta-heading">
            <h2 id="tt-meta-heading">
              {view.role === "student"
                ? `Thời khóa biểu lớp ${view.classCode} · Học kỳ ${view.term}`
                : `Lịch giảng dạy · Học kỳ ${view.term}`}
            </h2>
            <dl className="academic-meta-grid">
              <div>
                <dt>Họ và tên</dt>
                <dd>{view.personName ?? "—"}</dd>
              </div>
              <div>
                <dt>{view.role === "student" ? "Mã học sinh" : "Mã giáo viên"}</dt>
                <dd>{view.personCode ?? "—"}</dd>
              </div>
              {view.role === "student" ? (
                <div>
                  <dt>Lớp</dt>
                  <dd data-testid="timetable-class-code">{view.classCode}</dd>
                </div>
              ) : null}
              <div>
                <dt>Số tiết trong tuần</dt>
                <dd data-testid="timetable-entry-count">{view.entries.length}</dd>
              </div>
            </dl>
          </section>

          <section className="panel" aria-labelledby="tt-week-heading">
            <h2 id="tt-week-heading">Lịch tuần · Học kỳ {view.term}</h2>
            <WeekGrid
              mode={view.role}
              activeDays={view.activeDays}
              periods={view.periods}
              entries={view.entries}
            />
          </section>
        </>
      ) : null}
    </div>
  );
}

export default function TimetableWorkspace(props: TimetableWorkspaceProps) {
  if (props.mode === "staff") {
    return <PlanningPanel csrf={props.csrf} initialPlan={props.initialPlan} />;
  }
  return (
    <ViewerWorkspace
      initialView={props.initialView}
      initialError={props.initialError}
    />
  );
}
