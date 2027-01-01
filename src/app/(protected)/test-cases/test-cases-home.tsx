"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  CODE_EXTENSIONS,
  type RunSummaryDto,
} from "../../../contracts/test-generation.ts";
import { api } from "./api.ts";
import { STATUS_LABELS } from "./labels.ts";

const SOURCE_TYPES = [".md", ".txt", ".docx", ".pdf", ".zip"]
  .concat(CODE_EXTENSIONS.map((extension) => `.${extension}`))
  .join(",");

export default function TestCasesHome({
  csrf,
  initialRuns,
}: {
  csrf: string;
  initialRuns: RunSummaryDto[];
}) {
  const router = useRouter();
  const [runs, setRuns] = useState(initialRuns);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const run = await api<{ id: string }>(
        csrf,
        "",
        "POST",
        new FormData(event.currentTarget),
      );
      router.push(`/test-cases/${run.id}`);
    } catch (cause) {
      setError((cause as Error).message);
      sending.current = false;
      setBusy(false);
    }
  }

  async function remove(run: RunSummaryDto) {
    if (!window.confirm(`Xóa lượt "${run.sourceName}" và toàn bộ kết quả?`))
      return;
    try {
      await api(csrf, `/${run.id}`, "DELETE");
      setRuns((items) => items.filter((item) => item.id !== run.id));
    } catch (cause) {
      setError((cause as Error).message);
    }
  }

  return (
    <>
      <section className="panel">
        <h2>Tải tài liệu lên</h2>
        <p className="testgen-notice">
          Nội dung hai file được gửi tới dịch vụ AI bên ngoài. Không tải lên tài
          liệu mật hoặc dữ liệu cá nhân thật. Việc che khóa và mật khẩu không
          bắt được hết; hãy xem lại bản đã che ở bước sau trước khi gửi.
        </p>
        <form className="testgen-form" onSubmit={upload}>
          <label>
            SRS (.docx, .pdf, .md, .txt), một file mã nguồn, hoặc dự án nén .zip
            (bỏ node_modules và .git trước khi nén), tối đa 10 MiB
            <input type="file" name="source" required accept={SOURCE_TYPES} />
          </label>
          <label>
            File rules (tối đa 256 KiB)
            <input
              type="file"
              name="rules"
              required
              accept=".md,.txt,.docx,.pdf"
            />
          </label>
          <a
            className="source-link"
            href="/templates/testgen-rules-mau.md"
            download
          >
            Tải file rules mẫu
          </a>
          <button className="primary-button" type="submit" disabled={busy}>
            {busy ? "Đang đọc file…" : "Tải lên"}
          </button>
        </form>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <section className="panel">
        <h2>Các lượt đã tạo</h2>
        {!runs.length && <p>Chưa có lượt nào.</p>}
        <ul className="testgen-runs">
          {runs.map((run) => (
            <li key={run.id}>
              <Link className="source-link" href={`/test-cases/${run.id}`}>
                {run.sourceName}
              </Link>
              <span>
                {STATUS_LABELS[run.status]} ·{" "}
                {new Date(run.createdAt).toLocaleString("vi-VN", {
                  timeZone: "Asia/Ho_Chi_Minh",
                })}
              </span>
              <button
                type="button"
                className="secondary-button"
                onClick={() => remove(run)}
              >
                Xóa
              </button>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
