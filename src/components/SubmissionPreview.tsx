"use client";

import type { ActionPreviewDto } from "../contracts/tickets.ts";

export type PendingSubmissionIntent = {
  ticketId: string;
  expectedRevision: number;
  contentHash: string;
  confirmationToken: string;
  idempotencyKey: string;
  title: string;
  expiresAt: string;
};

export type PendingSubmissionState = {
  intent: PendingSubmissionIntent;
  uncertain: boolean;
  error: string;
};

export default function SubmissionPreview({
  preview,
  pendingState,
  busy,
  blocked,
  formatTime,
  onConfirm,
  onCancel,
  onRetryPending,
  onCheckStatus,
}: {
  preview: ActionPreviewDto | null;
  pendingState: PendingSubmissionState | null;
  busy: boolean;
  blocked: boolean;
  formatTime: (iso: string) => string;
  onConfirm: () => void;
  onCancel: () => void;
  onRetryPending: () => void;
  onCheckStatus: () => void;
}) {
  if (!preview && !pendingState) {
    return null;
  }

  return (
    <section
      className="ticket-preview-panel"
      aria-labelledby="ticket-submission-preview-heading"
    >
      <h3 id="ticket-submission-preview-heading">
        Xem trước trước khi xác nhận gửi phiếu
      </h3>

      {pendingState?.uncertain ? (
        <div role="alert" className="ticket-conflict-box">
          <p>
            <strong>Chưa xác định được kết quả gửi phiếu:</strong> yêu cầu gửi
            phiếu “{pendingState.intent.title}” (v
            {pendingState.intent.expectedRevision}) đã được gửi nhưng kết nối bị
            gián đoạn trước khi nhận xác nhận. Hệ thống giữ nguyên khóa đối
            chiếu để bạn thử gửi lại an toàn mà không tạo bản gửi trùng.
          </p>
          {pendingState.error ? <p>{pendingState.error}</p> : null}
          <div className="ticket-actions">
            <button
              type="button"
              className="primary-button"
              disabled={busy || blocked}
              onClick={onRetryPending}
            >
              {busy ? "Đang gửi lại…" : "Thử gửi lại (cùng mã xác nhận)"}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy || blocked}
              onClick={onCheckStatus}
            >
              Kiểm tra trạng thái phiếu
            </button>
          </div>
        </div>
      ) : null}

      {preview ? (
        <>
          <p className="ticket-banner">
            <strong>Bản xem trước — Phiếu CHƯA được gửi.</strong> Chỉ nội dung
            và tài liệu công khai bên dưới sẽ được chia sẻ tới cán bộ phụ trách
            mặc định sau khi bạn bấm xác nhận; hệ thống không tự đính kèm toàn
            bộ lịch sử hỏi đáp hoặc hồ sơ học vụ.
          </p>

          <p className="ticket-meta-line">
            Phiên bản xem trước: <strong>v{preview.revision}</strong> · Hiệu lực
            xác nhận đến: <strong>{formatTime(preview.expiresAt)}</strong>
          </p>

          <div className="ticket-field">
            <strong>Tiêu đề sẽ gửi</strong>
            <p className="ticket-body-preview">{preview.title}</p>
          </div>

          <div className="ticket-field">
            <strong>Nội dung sẽ gửi</strong>
            <p className="ticket-body-preview">{preview.body}</p>
          </div>

          <div className="ticket-subsection">
            <strong>Tài liệu đính kèm sẽ chia sẻ</strong>
            {preview.sourceRefs.length === 0 ? (
              <p className="ticket-help">Không có tài liệu đính kèm.</p>
            ) : (
              <ul className="ticket-simple-list">
                {preview.sourceRefs.map((ref, idx) => (
                  <li key={`${ref.documentVersionId ?? "redacted"}-${idx}`}>
                    {ref.redacted
                      ? ref.documentTitle
                      : ref.version === null
                        ? ref.documentTitle
                        : `${ref.documentTitle} (v${ref.version})`}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="ticket-actions">
            <button
              type="button"
              className="primary-button"
              disabled={busy || blocked || Boolean(pendingState?.uncertain)}
              onClick={onConfirm}
            >
              {busy ? "Đang xác nhận gửi…" : "Xác nhận gửi phiếu"}
            </button>
            <button
              type="button"
              className="secondary-button"
              disabled={busy || blocked}
              onClick={onCancel}
            >
              Hủy xem trước
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
