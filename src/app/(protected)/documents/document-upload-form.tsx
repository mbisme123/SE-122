"use client";

import { useState, type FormEvent } from "react";
import type { DocumentVersionDto } from "../../../contracts/knowledge.ts";

type Props = {
  csrf: string;
  initialVersions: DocumentVersionDto[];
};

function utc(value: FormDataEntryValue | null): string {
  if (typeof value !== "string" || value === "") return "";
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : value;
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

export default function DocumentUploadForm({ csrf, initialVersions }: Props) {
  const [versions, setVersions] = useState(initialVersions);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    setError("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const file = form.get("file");
    if (file instanceof File && file.size > 10 * 1024 * 1024) {
      setError("Tệp vượt quá giới hạn 10 MiB.");
      setPending(false);
      return;
    }
    form.set("effectiveFrom", utc(form.get("effectiveFrom")));
    form.set("effectiveTo", utc(form.get("effectiveTo")));
    try {
      const response = await fetch("/api/documents", {
        method: "POST",
        headers: { "x-csrf-token": csrf },
        body: form,
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(body?.error?.message ?? "upload failed");
      setVersions((current) => [body.data as DocumentVersionDto, ...current]);
      formElement.reset();
      setMessage("Đã tạo bản nháp và lưu tệp trong kho riêng.");
    } catch {
      setError("Chưa thể tạo bản nháp. Kiểm tra tệp và metadata rồi thử lại.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="document-layout">
      <section className="panel" aria-labelledby="upload-heading">
        <h2 id="upload-heading">Nhập tài liệu</h2>
        <p>
          Tạo phiên bản 1 ở trạng thái bản nháp. Hệ thống kiểm tra nội dung thay
          vì tin tên hoặc phần mở rộng của tệp.
        </p>
        <form className="document-form" onSubmit={submit}>
          <label htmlFor="document-title">Tiêu đề</label>
          <input id="document-title" name="title" maxLength={200} required />

          <label htmlFor="document-source">URL nguồn</label>
          <input
            id="document-source"
            name="sourceUrl"
            type="url"
            placeholder="https://…"
            required
          />

          <label htmlFor="document-access">Quyền xem sau khi phát hành</label>
          <select id="document-access" name="accessLevel" defaultValue="staff">
            <option value="staff">Chỉ cán bộ</option>
            <option value="public">Mọi người đã đăng nhập</option>
          </select>

          <div className="date-fields">
            <div>
              <label htmlFor="effective-from">
                Hiệu lực từ (không bắt buộc)
              </label>
              <input
                id="effective-from"
                name="effectiveFrom"
                type="datetime-local"
              />
            </div>
            <div>
              <label htmlFor="effective-to">
                Hiệu lực đến (không bắt buộc)
              </label>
              <input
                id="effective-to"
                name="effectiveTo"
                type="datetime-local"
              />
            </div>
          </div>

          <label htmlFor="document-file">Tệp PDF hoặc TXT</label>
          <input
            id="document-file"
            name="file"
            type="file"
            accept="application/pdf,text/plain,.pdf,.txt"
            required
          />
          <p className="field-note">
            Tối đa 10 MiB. PDF sẽ được trích xuất ở bước lập chỉ mục.
          </p>

          {error ? (
            <p role="alert" className="form-error">
              {error}
            </p>
          ) : null}
          {message ? (
            <p role="status" className="form-success">
              {message}
            </p>
          ) : null}
          <button className="primary-button" type="submit" disabled={pending}>
            {pending ? "Đang tạo…" : "Tạo bản nháp"}
          </button>
        </form>
      </section>

      <section className="panel" aria-labelledby="drafts-heading">
        <div className="section-heading">
          <h2 id="drafts-heading">Bản nháp đã nhập</h2>
          <span className="research-label">{versions.length} phiên bản</span>
        </div>
        {versions.length === 0 ? (
          <p role="status">Chưa có bản nháp nào.</p>
        ) : (
          <ul className="document-list">
            {versions.map((version) => (
              <li key={version.versionId}>
                <div className="document-title-row">
                  <h3>{version.title}</h3>
                  <span className="draft-badge">
                    Bản nháp · v{version.version}
                  </span>
                </div>
                <p>
                  {version.originalFilename} · {size(version.byteLength)}
                </p>
                <p>
                  Quyền:{" "}
                  {version.accessLevel === "staff"
                    ? "Chỉ cán bộ"
                    : "Mọi người đã đăng nhập"}
                </p>
                <p className="checksum">
                  SHA-256: <code>{version.sha256}</code>
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
