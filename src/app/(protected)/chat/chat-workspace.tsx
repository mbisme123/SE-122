"use client";
import { useRef, useState } from "react";
import type {
  ConversationDto,
  ConversationPageDto,
  ConversationSummaryDto,
} from "../../../contracts/chat.ts";

export default function ChatWorkspace({
  initialList,
  initialConversation,
  csrf,
}: {
  initialList: ConversationPageDto;
  initialConversation: ConversationDto | null;
  csrf: string;
}) {
  const [items, setItems] = useState(initialList.items);
  const [cursor, setCursor] = useState(initialList.nextCursor);
  const [conversation, setConversation] = useState(initialConversation);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const statusRef = useRef<HTMLDivElement>(null);
  async function api<T>(
    path: string,
    method = "GET",
    data?: unknown,
  ): Promise<T> {
    const response = await fetch(path, {
      method,
      cache: "no-store",
      headers:
        method === "POST"
          ? { "content-type": "application/json", "x-csrf-token": csrf }
          : undefined,
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()).data as T;
  }
  async function open(id: string) {
    setBusy(true);
    setNotice("");
    try {
      setConversation(await api<ConversationDto>(`/api/conversations/${id}`));
      setUncertain(false);
    } catch {
      setNotice("Không thể tải hội thoại. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  }
  async function create() {
    setBusy(true);
    setNotice("");
    try {
      const item = await api<ConversationSummaryDto>(
        "/api/conversations",
        "POST",
        {},
      );
      setItems((old) => [item, ...old]);
      setConversation({ ...item, messages: [] });
      setUncertain(false);
    } catch {
      setNotice("Không thể tạo hội thoại. Vui lòng tải lại trang.");
    } finally {
      setBusy(false);
    }
  }
  async function more() {
    if (!cursor) return;
    setBusy(true);
    try {
      const page = await api<ConversationPageDto>(
        `/api/conversations?cursor=${encodeURIComponent(cursor)}`,
      );
      setItems((old) => [...old, ...page.items]);
      setCursor(page.nextCursor);
    } catch {
      setNotice("Không thể tải thêm hội thoại.");
    } finally {
      setBusy(false);
    }
  }
  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!conversation || busy || uncertain) return;
    setBusy(true);
    setNotice("Đang tìm thông tin và tạo câu trả lời…");
    try {
      await api(`/api/conversations/${conversation.id}/messages`, "POST", {
        content: question,
      });
      setQuestion("");
      setConversation(
        await api<ConversationDto>(`/api/conversations/${conversation.id}`),
      );
      setNotice("Đã cập nhật câu trả lời.");
    } catch {
      setUncertain(true);
      setNotice(
        "Chưa xác định được kết quả. Hãy tải lại hội thoại trước khi gửi tiếp.",
      );
    } finally {
      setBusy(false);
      statusRef.current?.focus();
    }
  }
  return (
    <>
      <p className="chat-warning">
        Chỉ dùng câu hỏi giả lập và tài liệu công khai. Không nhập thông tin cá
        nhân hoặc bí mật; dữ liệu gửi tới nhà cung cấp AI bên ngoài chỉ phục vụ
        môi trường nghiên cứu.
      </p>
      <div className="chat-layout">
        <aside className="panel" aria-label="Danh sách hội thoại">
          <h2>Hội thoại</h2>
          <button
            className="primary-button"
            type="button"
            disabled={busy}
            onClick={create}
          >
            Hội thoại mới
          </button>
          <ul className="chat-list">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="chat-conversation"
                  aria-current={
                    conversation?.id === item.id ? "page" : undefined
                  }
                  disabled={busy}
                  onClick={() => open(item.id)}
                >
                  {item.title}
                </button>
              </li>
            ))}
          </ul>
          {cursor && (
            <button
              className="secondary-button"
              type="button"
              disabled={busy}
              onClick={more}
            >
              Tải thêm
            </button>
          )}
        </aside>
        <section className="panel chat-main" aria-label="Nội dung hội thoại">
          <h2>{conversation?.title ?? "Bắt đầu hội thoại"}</h2>
          {!conversation ? (
            <p>Chọn hoặc tạo hội thoại để đặt câu hỏi.</p>
          ) : (
            <>
              <ol className="chat-messages">
                {conversation.messages.map((message) => (
                  <li className="chat-message" key={message.id}>
                    <strong>
                      {message.role === "user" ? "Bạn" : "Trợ lý"}
                    </strong>
                    {message.status && message.status !== "answered" && (
                      <span className="chat-status">
                        {" "}
                        ·{" "}
                        {message.redacted
                          ? "Đã ẩn"
                          : message.status === "insufficient_evidence"
                            ? "Thiếu căn cứ"
                            : message.status === "needs_clarification"
                              ? "Cần làm rõ"
                              : message.status === "blocked"
                                ? "Bị chặn"
                                : "Lỗi"}
                      </span>
                    )}
                    <p>{message.content}</p>
                    {message.citations.length > 0 && (
                      <ul>
                        {message.citations.map((citation) => (
                          <li key={citation.chunkId}>
                            <a
                              className="source-link"
                              href={`/api/sources/${encodeURIComponent(citation.documentVersionId)}${citation.page ? `?page=${citation.page}#page=${citation.page}` : ""}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {citation.documentTitle}
                              {citation.page ? ` · trang ${citation.page}` : ""}
                            </a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ol>
              <form className="document-form" onSubmit={send}>
                <label htmlFor="chat-question">Câu hỏi</label>
                <textarea
                  id="chat-question"
                  value={question}
                  onChange={(event) => setQuestion(event.target.value)}
                  rows={4}
                  disabled={busy || uncertain}
                  aria-describedby="chat-help"
                />
                <p id="chat-help">Tối đa 4.000 ký tự và 8 KiB mỗi yêu cầu.</p>
                <button
                  className="primary-button"
                  type="submit"
                  disabled={
                    busy ||
                    uncertain ||
                    !question.trim() ||
                    Array.from(question).length > 4000
                  }
                >
                  Gửi câu hỏi
                </button>
              </form>
              {uncertain && (
                <button
                  className="secondary-button"
                  type="button"
                  disabled={busy}
                  onClick={() => open(conversation.id)}
                >
                  Tải lại hội thoại
                </button>
              )}
            </>
          )}
          <div ref={statusRef} tabIndex={-1} role="status" aria-live="polite">
            {notice}
          </div>
        </section>
      </div>
    </>
  );
}
