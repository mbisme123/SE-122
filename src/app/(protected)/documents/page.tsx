import Link from "next/link";
import { cookies } from "next/headers";
import { csrfToken, readAuthConfig } from "../../../server/auth-config.ts";
import { resolveSession } from "../../../server/identity-access.ts";
import { listDocumentVersions } from "../../../server/knowledge-base.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import DocumentUploadForm from "./document-upload-form.tsx";

export const dynamic = "force-dynamic";

function Message({ children }: { children: React.ReactNode }) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Tài liệu nguồn</h1>
        <p>Môi trường nghiên cứu · Tệp riêng không có URL công khai</p>
      </div>
      <section className="panel">{children}</section>
    </main>
  );
}

export default async function DocumentsPage() {
  const cookieStore = await cookies();
  const ctx = await resolveSession(
    cookieStore.get(SESSION_COOKIE)?.value ?? "",
    new Date(),
  );
  if (!ctx)
    return (
      <Message>
        <h2>Cần đăng nhập</h2>
        <p>Phiên của bạn không tồn tại hoặc đã hết hạn.</p>
        <Link className="source-link" href="/auth/login">
          Đăng nhập
        </Link>
      </Message>
    );
  if (ctx.actor.role !== "staff")
    return (
      <Message>
        <h2>Không có quyền truy cập</h2>
        <p>Chỉ cán bộ được quản lý tài liệu.</p>
      </Message>
    );
  let data: Awaited<ReturnType<typeof listDocumentVersions>> | undefined;
  let config: ReturnType<typeof readAuthConfig> | undefined;
  try {
    [data, config] = await Promise.all([
      listDocumentVersions(ctx),
      Promise.resolve(readAuthConfig()),
    ]);
  } catch {
    return (
      <Message>
        <h2>Chưa thể tải tài liệu</h2>
        <p>Vui lòng tải lại trang sau ít phút.</p>
        <a className="secondary-button" href="/documents">
          Thử lại
        </a>
      </Message>
    );
  }
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Tài liệu nguồn</h1>
        <p>Nhập bản nháp PDF/TXT · Tối đa 10 MiB mỗi tệp</p>
      </div>
      <DocumentUploadForm
        csrf={csrfToken(ctx.sessionBindingHash, config)}
        initialVersions={data}
      />
    </main>
  );
}
