"use client";

import { useRef, useState, type FormEvent } from "react";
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
  const [selected, setSelected] = useState<{
    documentId: string;
    title: string;
  } | null>(null);
  const busy = useRef(false);

  async function run(
    url: string,
    init: RequestInit,
    success: string,
    onSuccess?: () => void,
  ): Promise<boolean> {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    setMessage("");
    setError("");
    let completed = false;
    try {
      const response = await fetch(url, {
        ...init,
        headers: { ...init.headers, "x-csrf-token": csrf },
      });
      if (!response.ok) throw new Error("request failed");
      completed = true;
      onSuccess?.();
      setMessage(success);
    } catch {
      setError("Chưa thể hoàn tất yêu cầu. Vui lòng kiểm tra và thử lại.");
    } finally {
      try {
        const response = await fetch("/api/documents", { cache: "no-store" });
        if (!response.ok) throw new Error("refresh failed");
        const body = await response.json();
        setVersions(body.data as DocumentVersionDto[]);
      } catch {
        setError("Chưa thể tải trạng thái mới. Vui lòng tải lại trang.");
      }
      busy.current = false;
      setPending(false);
    }
    return completed;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const file = form.get("file");
    if (file instanceof File && file.size > 10 * 1024 * 1024) {
      setError("Tệp vượt quá giới hạn 10 MiB.");
      return;
    }
    if (selected) form.set("title", selected.title);
    form.set("effectiveFrom", utc(form.get("effectiveFrom")));
    form.set("effectiveTo", utc(form.get("effectiveTo")));
    await run(
      selected
        ? `/api/documents/${selected.documentId}/versions`
        : "/api/documents",
      { method: "POST", body: form },
      selected
        ? "Đã tạo phiên bản mới."
        : "Đã tạo bản nháp và lưu tệp trong kho riêng.",
      () => {
        formElement.reset();
        setSelected(null);
      },
    );
  }

  function action(
    version: DocumentVersionDto,
    kind: "indexing" | "publications" | "revocations",
  ) {
    const init: RequestInit = { method: "POST" };
    if (kind !== "indexing") {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify({ expectedRevision: version.revision });
    }
    void run(
      `/api/document-versions/${version.versionId}/${kind}`,
      init,
      kind === "indexing"
        ? "Đã lập chỉ mục."
        : kind === "publications"
          ? "Đã phát hành."
          : "Đã thu hồi.",
    );
  }

  const groups = new Map<string, DocumentVersionDto[]>();
  for (const version of versions)
    groups.set(version.documentId, [
      ...(groups.get(version.documentId) ?? []),
      version,
    ]);
  const labels: Record<DocumentVersionDto["status"], string> = {
    draft: "Bản nháp",
    failed: "Lập chỉ mục thất bại",
    indexed: "Đã lập chỉ mục",
    published: "Đã phát hành",
    revoked: "Đã thu hồi",
  };

  return (
    <div className="document-layout">
      <section className="panel" aria-labelledby="upload-heading">
        <h2 id="upload-heading">
          {selected ? "Tạo phiên bản mới" : "Nhập tài liệu"}
        </h2>
        <p>
          {selected
            ? "Tải lên tệp mới cho tài liệu đã chọn."
            : "Tạo phiên bản 1 ở trạng thái bản nháp. Hệ thống kiểm tra nội dung thay vì tin tên hoặc phần mở rộng của tệp."}
        </p>
        <p className="mt-2 text-sm">
          Lập chỉ mục gửi nội dung tài liệu công khai tới nhà cung cấp AI bên
          ngoài. Tài liệu chỉ dành cho cán bộ chưa được phép lập chỉ mục.
        </p>
        <form className="document-form" onSubmit={submit}>
          <label htmlFor="document-title">Tiêu đề</label>
          <input
            key={selected?.documentId ?? "new"}
            id="document-title"
            name="title"
            maxLength={200}
            defaultValue={selected?.title ?? ""}
            readOnly={!!selected}
            required
          />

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
            {pending
              ? "Đang xử lý…"
              : selected
                ? "Tạo phiên bản"
                : "Tạo bản nháp"}
          </button>
          {selected ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => setSelected(null)}
              disabled={pending}
            >
              Hủy tạo phiên bản
            </button>
          ) : null}
        </form>
      </section>

      <section className="panel" aria-labelledby="drafts-heading">
        <div className="section-heading">
          <h2 id="drafts-heading">Tài liệu đã nhập</h2>
          <span className="research-label">{versions.length} phiên bản</span>
        </div>
        {versions.length === 0 ? (
          <p>Chưa có bản nháp nào.</p>
        ) : (
          <ul className="document-list">
            {[...groups.entries()].map(([documentId, entries]) => (
              <li key={documentId}>
                <div className="document-title-row">
                  <h3>{entries[0].title}</h3>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={pending}
                    onClick={() => {
                      setSelected({ documentId, title: entries[0].title });
                      document
                        .getElementById("upload-heading")
                        ?.scrollIntoView({ behavior: "smooth" });
                    }}
                  >
                    Thêm phiên bản
                  </button>
                </div>
                {entries
                  .sort((a, b) => b.version - a.version)
                  .map((version) => (
                    <section
                      key={version.versionId}
                      className="document-version"
                      aria-label={`${version.title} phiên bản ${version.version}`}
                    >
                      <p className="draft-badge">
                        {labels[version.status]} · v{version.version} · revision{" "}
                        {version.revision}
                      </p>
                      <p>
                        {version.originalFilename} · {size(version.byteLength)}
                        {version.pageCount !== null
                          ? ` · ${version.pageCount} trang`
                          : ""}
                      </p>
                      <p>
                        Quyền:{" "}
                        {version.accessLevel === "staff"
                          ? "Chỉ cán bộ"
                          : "Mọi người đã đăng nhập"}
                      </p>
                      {version.failureCode ? (
                        <p>Không thể lập chỉ mục: {version.failureCode}</p>
                      ) : null}
                      <div className="version-actions">
                        {version.status === "draft" ||
                        version.status === "failed" ? (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={pending}
                            onClick={() => action(version, "indexing")}
                          >
                            Lập chỉ mục
                          </button>
                        ) : null}
                        {version.status === "indexed" ? (
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={pending}
                            onClick={() => action(version, "publications")}
                          >
                            Phát hành
                          </button>
                        ) : null}
                        {version.status === "published" ? (
                          <>
                            <a
                              className="source-link"
                              href={`/api/sources/${version.versionId}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              Xem nguồn
                            </a>
                            <button
                              type="button"
                              className="secondary-button"
                              disabled={pending}
                              onClick={() => action(version, "revocations")}
                            >
                              Thu hồi
                            </button>
                          </>
                        ) : null}
                      </div>
                    </section>
                  ))}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
