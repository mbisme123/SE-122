"use client";

import type { ActionPreviewDto } from "../contracts/tickets.ts";

export type PendingReplyIntent = {
  ticketId: string;
  expectedRevision: number;
  contentHash: string;
  confirmationToken: string;
  idempotencyKey: string;
  body: string;
  expiresAt: string;
};

export type PendingReplyState = {
  intent: PendingReplyIntent;
  uncertain: boolean;
  error: string;
};

export default function ReplyPreview({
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
  pendingState: PendingReplyState | null;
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
      aria-labelledby="ticket-reply-preview-heading"
    >
      <h3 id="ticket-reply-preview-heading">
        Xem trước trước khi xác nhận công bố phản hồi
      </h3>

      {pendingState?.uncertain ? (
        <div role="alert" className="ticket-conflict-box">
          <p>
            <strong>Chưa xác định được kết quả công bố phản hồi:</strong> yêu
            cầu công bố phản hồi cho phiếu ở phiên bản v
            {pendingState.intent.expectedRevision} đã được gửi nhưng kết nối bị
            gián đoạn trước khi nhận xác nhận. Hệ thống giữ nguyên khóa đối
            chiếu để bạn thử lại an toàn mà không tạo phản hồi trùng.
          </p>
          {pendingState.error ? <p>{pendingState.error}</p> : null}
          <div className="ticket-actions">
            <button
              type="button"
              className="primary-button"
              disabled={busy || blocked}
              onClick={onRetryPending}
            >
              {busy
                ? "Đang công bố lại…"
                : "Thử công bố lại (cùng mã xác nhận)"}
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
            <strong>Bản xem trước — Phản hồi CHƯA được công bố.</strong> Chỉ nội
            dung phản hồi và các tài liệu công khai bên dưới sẽ hiển thị cho học
            sinh sau khi bạn bấm xác nhận công bố.
          </p>

          <p className="ticket-meta-line">
            Phiên bản xem trước: <strong>v{preview.revision}</strong> · Hiệu lực
            xác nhận đến: <strong>{formatTime(preview.expiresAt)}</strong>
          </p>

          <div className="ticket-field">
            <strong>Nội dung phản hồi sẽ công bố</strong>
            <p className="ticket-body-preview">{preview.body}</p>
          </div>

          <div className="ticket-subsection">
            <strong>Tài liệu công khai trích dẫn</strong>
            {preview.sourceRefs.length === 0 ? (
              <p className="ticket-help">Không có tài liệu trích dẫn.</p>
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
              {busy ? "Đang xác nhận công bố…" : "Xác nhận công bố phản hồi"}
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
