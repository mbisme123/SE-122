"use client";

import { useRef, useState } from "react";
import type {
  TicketDto,
  TicketListPageDto,
  TicketStatus,
} from "../../../contracts/tickets.ts";

const STATUS_LABELS: Record<TicketStatus, string> = {
  draft: "Bản nháp",
  submitted: "Đã gửi",
  answered: "Đã phản hồi",
  closed: "Đã đóng",
};

const HCM_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const parts = Object.fromEntries(
    HCM_FORMATTER.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute} (GMT+7)`;
}

export default function StaffTicketQueue({
  initialTickets,
}: {
  initialTickets: TicketListPageDto;
}) {
  const [pageData, setPageData] = useState(initialTickets);
  const [selected, setSelected] = useState<TicketDto | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const [detailBusy, setDetailBusy] = useState(false);
  const [error, setError] = useState("");

  const listSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);

  async function loadPage(page: number) {
    const seq = ++listSeqRef.current;
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;

    setListBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/tickets?page=${page}&pageSize=20`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error();
      const json = (await res.json()) as {
        data?: TicketListPageDto["items"];
        pagination?: TicketListPageDto["pagination"];
      };
      if (!Array.isArray(json?.data) || !json?.pagination) throw new Error();
      if (seq !== listSeqRef.current) return;
      setPageData({ items: json.data, pagination: json.pagination });
    } catch {
      if (controller.signal.aborted || seq !== listSeqRef.current) return;
      setError("Chưa thể tải danh sách phiếu được phân công.");
    } finally {
      if (seq === listSeqRef.current) {
        setListBusy(false);
      }
    }
  }

  async function openDetail(id: string) {
    const seq = ++detailSeqRef.current;
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setDetailBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(id)}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error();
      const json = (await res.json()) as { data?: TicketDto };
      if (!json?.data?.id) throw new Error();
      if (seq !== detailSeqRef.current) return;
      setSelected(json.data);
    } catch {
      if (controller.signal.aborted || seq !== detailSeqRef.current) return;
      setError("Chưa thể mở chi tiết phiếu.");
    } finally {
      if (seq === detailSeqRef.current) {
        setDetailBusy(false);
      }
    }
  }

  const totalPages = Math.max(
    1,
    Math.ceil(
      pageData.pagination.totalItems /
        Math.max(1, pageData.pagination.pageSize),
    ),
  );

  return (
    <div className="ticket-workspace">
      <p className="ticket-banner">
        Vai trò cán bộ chỉ xem được các phiếu đã gửi được phân công trực tiếp.
        Bản nháp riêng tư và lịch sử hỏi đáp của học sinh không xuất hiện tại
        đây.
      </p>
      {error ? (
        <p role="alert" className="ticket-error">
          {error}
        </p>
      ) : null}
      <section className="panel" aria-labelledby="staff-queue-heading">
        <div className="section-heading">
          <h2 id="staff-queue-heading">
            Danh sách phiếu đã phân công ({pageData.pagination.totalItems})
          </h2>
          <button
            type="button"
            className="secondary-button"
            disabled={listBusy}
            onClick={() => void loadPage(pageData.pagination.page)}
          >
            Tải lại
          </button>
        </div>

        {pageData.items.length === 0 ? (
          <p>Hiện chưa có phiếu đã gửi nào được phân công cho bạn.</p>
        ) : (
          <ul className="ticket-list">
            {pageData.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="ticket-item-button"
                  aria-current={selected?.id === item.id ? "true" : undefined}
                  disabled={detailBusy}
                  onClick={() => void openDetail(item.id)}
                >
                  <span className="ticket-item-title">{item.title}</span>
                  <span className="ticket-item-meta">
                    {STATUS_LABELS[item.status]} · v{item.revision} ·{" "}
                    {formatTime(item.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {totalPages > 1 ? (
          <div className="ticket-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={listBusy || pageData.pagination.page <= 1}
              onClick={() => void loadPage(pageData.pagination.page - 1)}
            >
              Trang trước
            </button>
            <span>
              Trang {pageData.pagination.page} / {totalPages}
            </span>
            <button
              type="button"
              className="secondary-button"
              disabled={listBusy || pageData.pagination.page >= totalPages}
              onClick={() => void loadPage(pageData.pagination.page + 1)}
            >
              Trang sau
            </button>
          </div>
        ) : null}
      </section>

      {selected ? (
        <section className="panel" aria-labelledby="staff-detail-heading">
          <h2 id="staff-detail-heading">{selected.title}</h2>
          <p className="ticket-meta-line">
            Trạng thái: {STATUS_LABELS[selected.status]} · Phiên bản v
            {selected.revision}
          </p>
          {selected.contentRedacted ? (
            <p role="alert" className="ticket-error">
              {selected.body}
            </p>
          ) : (
            <p className="ticket-body-preview">{selected.body}</p>
          )}

          {selected.sourceRefs.length > 0 ? (
            <div className="ticket-subsection">
              <h3>Tài liệu đính kèm</h3>
              <ul className="ticket-simple-list">
                {selected.sourceRefs.map((ref, idx) => (
                  <li key={`${ref.documentVersionId ?? "redacted"}-${idx}`}>
                    {ref.redacted
                      ? ref.documentTitle
                      : ref.version === null
                        ? ref.documentTitle
                        : `${ref.documentTitle} (v${ref.version})`}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="ticket-subsection">
            <h3>Lịch sử chính thức</h3>
            {selected.events.length === 0 ? (
              <p className="ticket-help">Chưa có sự kiện chính thức nào.</p>
            ) : (
              <ul className="ticket-simple-list">
                {selected.events.map((ev) => (
                  <li key={ev.id}>
                    <div>
                      <strong>{ev.action}</strong> ({ev.actorRole}) · v
                      {ev.ticketRevision} · {formatTime(ev.createdAt)}
                    </div>
                    {ev.content !== null ? (
                      <p className="ticket-body-preview">{ev.content}</p>
                    ) : null}
                    {ev.sourceRefs.length > 0 ? (
                      <ul className="ticket-simple-list">
                        {ev.sourceRefs.map((ref, idx) => (
                          <li
                            key={`${ev.id}-src-${ref.documentVersionId ?? "redacted"}-${idx}`}
                          >
                            {ref.redacted
                              ? ref.documentTitle
                              : ref.version === null
                                ? ref.documentTitle
                                : `${ref.documentTitle} (v${ref.version})`}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
