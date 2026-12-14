"use client";

import { useRef, useState } from "react";
import type {
  AcademicCheckReason,
  AcademicConditionResultDto,
  AcademicProfileDto,
  AcademicStaleReason,
  AcademicWarningCode,
  ConditionStatus,
  ThptRating,
  ThptSnapshotPhase,
  ThptStudentStatus,
} from "../../../contracts/academic.ts";

const HCM_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function formatHoChiMinhTimestamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const parts = Object.fromEntries(
    HCM_FORMATTER.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}:${parts.second} (GMT+7)`;
}

const OVERALL_STATUS_LABELS: Record<ConditionStatus, string> = {
  met: "Đủ điều kiện tham khảo",
  not_met: "Chưa đạt điều kiện",
  insufficient_data: "Chưa đủ dữ liệu kết luận",
};

const OVERALL_STATUS_CLASSES: Record<ConditionStatus, string> = {
  met: "academic-badge academic-badge--met",
  not_met: "academic-badge academic-badge--not-met",
  insufficient_data: "academic-badge academic-badge--insufficient",
};

const CONDITION_STATUS_LABELS: Record<ConditionStatus, string> = {
  met: "Đạt",
  not_met: "Chưa đạt",
  insufficient_data: "Chưa đủ dữ liệu",
};

const PHASE_LABELS: Record<ThptSnapshotPhase, string> = {
  end_of_year: "Cuối năm học",
  after_reassessment_and_summer: "Sau đánh giá lại và rèn luyện hè",
};

const RATING_LABELS: Record<ThptRating, string> = {
  tot: "Tốt",
  kha: "Khá",
  dat: "Đạt",
  chua_dat: "Chưa đạt",
};

const STUDENT_STATUS_LABELS: Record<ThptStudentStatus, string> = {
  active: "Đang theo học",
  archived: "Đã lưu trữ",
};

const REASON_LABELS: Record<AcademicCheckReason, string> = {
  conditions_met: "Đáp ứng cả 3 điều kiện nền mô phỏng",
  condition_not_met: "Có ít nhất một điều kiện chưa đạt ngưỡng quy định",
  missing_input: "Thiếu dữ liệu đầu vào ở ít nhất một điều kiện",
  snapshot_incomplete: "Snapshot hồ sơ chưa được xác nhận hoàn chỉnh",
  student_archived: "Hồ sơ học sinh đang ở trạng thái lưu trữ",
  out_of_scope: "Học sinh lớp 12 nằm ngoài phạm vi mô phỏng xét lên lớp 10–11",
  no_snapshot: "Chưa có snapshot hồ sơ chốt tại thời điểm tham chiếu",
  no_rule: "Chưa có phiên bản quy tắc phù hợp tại thời điểm tham chiếu",
  ambiguous_rule: "Phát hiện nhiều phiên bản quy tắc cùng hiệu lực",
  staff_review_required: "Quy tắc TT89/2026 yêu cầu cán bộ rà soát thủ công",
  no_profile: "Tài khoản chưa liên kết hồ sơ học sinh",
};

const STALE_REASON_LABELS: Record<AcademicStaleReason, string> = {
  rule_changed:
    "Phiên bản quy tắc áp dụng (ví dụ mốc Thông tư 89/2026 từ 01/12/2026) đã thay đổi so với lần kiểm tra trước.",
  snapshot_changed:
    "Đã có phiên bản snapshot hồ sơ học vụ mới hơn tại thời điểm tham chiếu.",
  student_status_changed:
    "Trạng thái hồ sơ học sinh (đang học / đã lưu trữ) đã thay đổi.",
  profile_link_changed:
    "Liên kết giữa tài khoản và hồ sơ học sinh giả lập đã thay đổi.",
  record_changed:
    "Kết quả đánh giá hiện hành không còn khớp với bản kiểm tra trước đây.",
};

const WARNING_LABELS: Record<AcademicWarningCode, string> = {
  STAFF_REVIEW_REQUIRED:
    "STAFF_REVIEW_REQUIRED: Quy tắc yêu cầu cán bộ nhà trường rà soát thủ công trước khi kết luận.",
  AI_EXPLANATION_UNAVAILABLE:
    "AI_EXPLANATION_UNAVAILABLE: Dịch vụ giải thích AI tạm thời không khả dụng; hệ thống dùng giải thích mẫu xác định.",
  AI_EXPLANATION_BLOCKED:
    "AI_EXPLANATION_BLOCKED: Phản hồi AI bị bộ lọc an toàn chặn; hệ thống dùng giải thích mẫu xác định.",
  AI_EXPLANATION_INCONSISTENT:
    "AI_EXPLANATION_INCONSISTENT: Phản hồi AI không vượt qua kiểm tra nhất quán; hệ thống dùng giải thích mẫu xác định.",
};

function formatObservedValue(condition: AcademicConditionResultDto): string {
  if (condition.observedValue === null) return "Chưa có dữ liệu";
  if (condition.code === "THPT-ABSENCES") {
    return `${condition.observedValue} buổi`;
  }
  return (
    RATING_LABELS[condition.observedValue as ThptRating] ??
    String(condition.observedValue)
  );
}

function formatRequiredValue(condition: AcademicConditionResultDto): string {
  if (condition.requiredValue === null) return "Chưa xác định";
  if (condition.code === "THPT-ABSENCES") {
    return `Không quá ${condition.requiredValue} buổi`;
  }
  return `Từ ${RATING_LABELS[condition.requiredValue as ThptRating] ?? String(condition.requiredValue)} trở lên`;
}

async function loadAcademicProfile(): Promise<AcademicProfileDto> {
  const response = await fetch("/api/me/academic-profile", {
    cache: "no-store",
  });
  if (!response.ok) throw new Error(String(response.status));
  const payload = (await response.json()) as { data: AcademicProfileDto };
  return payload.data;
}

export default function AcademicWorkspace({
  initialProfile,
  csrf,
}: {
  initialProfile: AcademicProfileDto;
  csrf: string;
}) {
  const [profile, setProfile] = useState<AcademicProfileDto>(initialProfile);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const [statusNotice, setStatusNotice] = useState("");
  const statusRef = useRef<HTMLDivElement>(null);

  async function runEligibilityCheck() {
    if (busy || uncertain) return;
    setBusy(true);
    setError("");
    setStatusNotice("Đang kiểm tra điều kiện học vụ và tạo giải thích…");
    let checkSaved = false;
    try {
      const response = await fetch("/api/me/eligibility-checks", {
        method: "POST",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrf,
        },
        body: "{}",
      });
      if (!response.ok) {
        let code = "";
        try {
          const payload = (await response.json()) as {
            error?: { code?: string };
          };
          code = payload?.error?.code ?? "";
        } catch {
          // Ignore malformed error body and surface a generic reload guidance.
        }
        setUncertain(true);
        if (response.status === 409 || code === "CHECK_BUSY") {
          setError(
            "Tài khoản đang có một lượt kiểm tra khác đang xử lý. Không tự động gửi lại — vui lòng làm mới hồ sơ hoặc tải lại trang sau ít giây.",
          );
        } else if (response.status === 401 || response.status === 403) {
          setError(
            "Phiên đăng nhập đã hết hạn hoặc không có quyền thực hiện. Vui lòng tải lại trang và đăng nhập lại.",
          );
        } else {
          setError(
            "Chưa xác định được kết quả kiểm tra do lỗi dịch vụ. Hệ thống không tự động gửi lại — vui lòng làm mới hồ sơ hoặc tải lại trang.",
          );
        }
        setStatusNotice(
          "Chưa hoàn tất kiểm tra điều kiện học vụ. Vui lòng tải lại trang hoặc làm mới hồ sơ.",
        );
        return;
      }

      checkSaved = true;
      // Re-read the snapshot and staleness together; they may change during AI generation.
      setProfile(await loadAcademicProfile());
      setUncertain(false);
      setStatusNotice("Đã cập nhật kết quả kiểm tra điều kiện học vụ.");
    } catch {
      setUncertain(true);
      setError(
        checkSaved
          ? "Kết quả kiểm tra đã được lưu nhưng chưa thể tải lại hồ sơ mới nhất. Vui lòng làm mới hồ sơ hoặc tải lại trang; hệ thống không tự động gửi lại lượt kiểm tra."
          : "Mất kết nối hoặc chưa nhận được phản hồi từ máy chủ. Hệ thống không tự động gửi lại — vui lòng tải lại trang hoặc làm mới hồ sơ để kiểm tra trạng thái.",
      );
      setStatusNotice(
        checkSaved
          ? "Đã lưu kết quả kiểm tra. Chưa tải được hồ sơ mới nhất."
          : "Chưa xác định được kết quả kiểm tra do lỗi mạng. Vui lòng tải lại trang.",
      );
    } finally {
      setBusy(false);
      statusRef.current?.focus();
    }
  }

  async function refreshProfile() {
    if (busy) return;
    setBusy(true);
    setError("");
    setStatusNotice("Đang tải lại hồ sơ học vụ…");
    try {
      setProfile(await loadAcademicProfile());
      setUncertain(false);
      setStatusNotice("Đã làm mới hồ sơ học vụ.");
    } catch {
      setError(
        "Không thể tải lại hồ sơ học vụ lúc này. Vui lòng tải lại trang.",
      );
      setStatusNotice("Làm mới hồ sơ học vụ thất bại.");
    } finally {
      setBusy(false);
      statusRef.current?.focus();
    }
  }

  const latestCheck = profile.latestCheck;

  return (
    <div className="academic-workspace">
      <p className="academic-banner" role="note">
        <strong>Lưu ý nghiên cứu:</strong> Hệ thống chỉ sử dụng hồ sơ giả lập
        THPT lớp 10–11. Kết quả đối chiếu chỉ nhằm hỗ trợ cán bộ tham khảo (thẩm
        quyền quyết định thuộc cán bộ và nhà trường), không phải quyết định lên
        lớp chính thức của nhà trường.
      </p>

      {!profile.linked ? (
        <section className="panel" aria-labelledby="unlinked-heading">
          <h2 id="unlinked-heading">
            Tài khoản chưa được liên kết với hồ sơ học sinh giả lập
          </h2>
          <p>
            Hiện chưa có hồ sơ học sinh THPT giả lập gắn với tài khoản này tại
            thời điểm tham chiếu{" "}
            <strong>{formatHoChiMinhTimestamp(profile.referenceAt)}</strong>.
          </p>
          <p>
            Vui lòng liên hệ quản trị viên lab (lab administrator) để kiểm tra
            và liên kết tài khoản với hồ sơ học sinh giả lập trước khi thực hiện
            kiểm tra điều kiện học vụ.
          </p>
        </section>
      ) : (
        <section className="panel" aria-labelledby="profile-heading">
          <div className="section-heading">
            <h2 id="profile-heading">Hồ sơ học sinh và snapshot hiện hành</h2>
            <span className="research-label">
              Tham chiếu: {formatHoChiMinhTimestamp(profile.referenceAt)}
            </span>
          </div>

          <div className="academic-grid">
            {profile.student ? (
              <div className="academic-subcard">
                <h3>Thông tin học sinh</h3>
                <dl className="academic-dl">
                  <div>
                    <dt>Họ và tên</dt>
                    <dd>{profile.student.fullName}</dd>
                  </div>
                  <div>
                    <dt>Mã học sinh</dt>
                    <dd>{profile.student.studentCode}</dd>
                  </div>
                  <div>
                    <dt>Khối / Lớp</dt>
                    <dd>
                      Khối {profile.student.gradeLevel} · Lớp{" "}
                      {profile.student.className}
                    </dd>
                  </div>
                  <div>
                    <dt>Năm học</dt>
                    <dd>{profile.student.schoolYear}</dd>
                  </div>
                  <div>
                    <dt>Trạng thái hồ sơ</dt>
                    <dd>{STUDENT_STATUS_LABELS[profile.student.status]}</dd>
                  </div>
                </dl>
              </div>
            ) : null}

            <div className="academic-subcard">
              <h3>Snapshot học vụ áp dụng</h3>
              {profile.snapshot ? (
                <dl className="academic-dl">
                  <div>
                    <dt>Phiên bản snapshot</dt>
                    <dd>v{profile.snapshot.version}</dd>
                  </div>
                  <div>
                    <dt>Giai đoạn chốt</dt>
                    <dd>{PHASE_LABELS[profile.snapshot.phase]}</dd>
                  </div>
                  <div>
                    <dt>Thời điểm chốt (asOf)</dt>
                    <dd>{formatHoChiMinhTimestamp(profile.snapshot.asOf)}</dd>
                  </div>
                  <div>
                    <dt>Mức hoàn chỉnh</dt>
                    <dd>
                      {profile.snapshot.snapshotComplete
                        ? "Đã hoàn chỉnh"
                        : "Chưa hoàn chỉnh"}
                    </dd>
                  </div>
                </dl>
              ) : (
                <p>
                  Chưa có snapshot hồ sơ học vụ nào được chốt cho năm học hiện
                  tại tại thời điểm tham chiếu.
                </p>
              )}
            </div>
          </div>

          <div className="academic-actions">
            <button
              type="button"
              className="primary-button"
              disabled={busy || uncertain}
              onClick={runEligibilityCheck}
            >
              {busy ? "Đang kiểm tra…" : "Kiểm tra điều kiện học vụ"}
            </button>
            {uncertain ? (
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={refreshProfile}
              >
                Làm mới hồ sơ
              </button>
            ) : null}
          </div>

          {error ? (
            <p role="alert" className="form-error academic-feedback">
              {error}
            </p>
          ) : null}

          <div
            ref={statusRef}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            className="academic-status"
          >
            {statusNotice}
          </div>
        </section>
      )}

      {latestCheck && profile.latestCheckStale ? (
        <div className="academic-stale-alert" role="alert">
          <strong>Cảnh báo dữ liệu cũ:</strong> Kết quả kiểm tra bên dưới đã hết
          hiệu lực và không nên coi là trạng thái hiện hành.{" "}
          {profile.latestCheckStaleReason
            ? STALE_REASON_LABELS[profile.latestCheckStaleReason]
            : "Dữ liệu quy tắc hoặc hồ sơ đã thay đổi."}{" "}
          Vui lòng chạy lại &ldquo;Kiểm tra điều kiện học vụ&rdquo; để cập nhật
          kết quả mới.
        </div>
      ) : null}

      {latestCheck ? (
        <section className="panel" aria-labelledby="ket-qua-heading">
          <div className="section-heading">
            <h2 id="ket-qua-heading">Kết quả kiểm tra gần nhất</h2>
            <span className={OVERALL_STATUS_CLASSES[latestCheck.overallStatus]}>
              {OVERALL_STATUS_LABELS[latestCheck.overallStatus]}
            </span>
          </div>

          <p className="academic-reason">
            <strong>Lý do xác định:</strong> {REASON_LABELS[latestCheck.reason]}
          </p>

          <dl className="academic-meta-grid">
            <div>
              <dt>Thời điểm tham chiếu</dt>
              <dd>{formatHoChiMinhTimestamp(latestCheck.referenceAt)}</dd>
            </div>
            <div>
              <dt>Thời điểm thực hiện kiểm tra</dt>
              <dd>{formatHoChiMinhTimestamp(latestCheck.checkedAt)}</dd>
            </div>
            <div>
              <dt>Phiên bản quy tắc</dt>
              <dd>
                {latestCheck.ruleSetCode && latestCheck.ruleVersion !== null
                  ? `${latestCheck.ruleSetCode} v${latestCheck.ruleVersion}`
                  : "Chưa xác định"}
              </dd>
            </div>
            <div>
              <dt>Phiên bản dữ liệu hồ sơ</dt>
              <dd>
                {latestCheck.profileVersion !== null
                  ? `v${latestCheck.profileVersion}`
                  : "Chưa có"}
              </dd>
            </div>
          </dl>

          {latestCheck.requiresStaffReview ? (
            <div className="academic-staff-alert" role="alert">
              <strong>Yêu cầu cán bộ rà soát thủ công (TT89/2026):</strong>{" "}
              Phiên bản quy tắc áp dụng tại thời điểm tham chiếu bắt buộc cán bộ
              nhà trường kiểm tra và xác nhận thủ công trước khi kết luận.
            </div>
          ) : null}

          <div className="academic-subsection">
            <h3>Chi tiết ba điều kiện mô phỏng</h3>
            <table className="academic-table">
              <thead>
                <tr>
                  <th scope="col">Mã &amp; Điều kiện</th>
                  <th scope="col">Giá trị ghi nhận</th>
                  <th scope="col">Ngưỡng yêu cầu</th>
                  <th scope="col">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {latestCheck.conditions.map((condition) => (
                  <tr key={condition.code}>
                    <td data-label="Điều kiện">
                      <strong>{condition.code}</strong>
                      <span className="academic-cond-title">
                        {condition.title}
                      </span>
                    </td>
                    <td data-label="Giá trị ghi nhận">
                      {formatObservedValue(condition)}
                    </td>
                    <td data-label="Ngưỡng yêu cầu">
                      {formatRequiredValue(condition)}
                    </td>
                    <td data-label="Trạng thái">
                      <span
                        className={OVERALL_STATUS_CLASSES[condition.status]}
                      >
                        {CONDITION_STATUS_LABELS[condition.status]}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="academic-subsection">
            <h3>Căn cứ nguồn quy chế ({latestCheck.corpusSourceIds.length})</h3>
            {latestCheck.corpusSourceIds.length > 0 ? (
              <ul className="academic-source-tags">
                {latestCheck.corpusSourceIds.map((sourceId) => (
                  <li key={sourceId} className="academic-source-tag">
                    {sourceId}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="field-note">Không có mã nguồn quy chế đính kèm.</p>
            )}
          </div>

          <div className="academic-subsection">
            <div className="section-heading">
              <h3>Giải thích kết quả</h3>
              <span className="research-label">
                {latestCheck.explanationMode === "ai"
                  ? "Giải thích AI hỗ trợ (đã kiểm tra cấu trúc)"
                  : "Giải thích mẫu xác định"}
              </span>
            </div>
            <p className="academic-explanation-text">
              {latestCheck.explanation}
            </p>
          </div>

          {latestCheck.warnings.length > 0 ? (
            <div className="academic-subsection">
              <h3>Cảnh báo kèm theo</h3>
              <ul className="academic-list">
                {latestCheck.warnings.map((warning) => (
                  <li key={warning}>{WARNING_LABELS[warning]}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="academic-subsection">
            <h3>Trích dẫn tài liệu công khai</h3>
            {latestCheck.explanationCitations.length > 0 ? (
              <ul className="academic-list">
                {latestCheck.explanationCitations.map((citation) => (
                  <li key={citation.chunkId}>
                    <a
                      className="source-link"
                      href={`/api/sources/${encodeURIComponent(citation.documentVersionId)}${citation.page ? `?page=${citation.page}` : ""}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {citation.documentTitle}
                      {citation.page ? ` · trang ${citation.page}` : ""}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="field-note">
                Không có trích dẫn tài liệu công khai bổ sung cho lượt kiểm tra
                này.
              </p>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
