import Link from "next/link";
import { cookies } from "next/headers";
import { getOwnAcademicProfile } from "../../../server/academic-eligibility.ts";
import { csrfToken, readAuthConfig } from "../../../server/auth-config.ts";
import { resolveSession } from "../../../server/identity-access.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import AcademicWorkspace from "./academic-workspace.tsx";

export const dynamic = "force-dynamic";

function AcademicShellMessage({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Kiểm tra điều kiện học vụ</h1>
        <p>Môi trường nghiên cứu · Hồ sơ giả lập THPT lớp 10–11</p>
      </div>
      <section className="panel">
        <h2>{heading}</h2>
        {children}
      </section>
    </main>
  );
}

export default async function AcademicPage() {
  let ctx: Awaited<ReturnType<typeof resolveSession>>;
  try {
    const cookieStore = await cookies();
    ctx = await resolveSession(
      cookieStore.get(SESSION_COOKIE)?.value ?? "",
      new Date(),
    );
  } catch {
    return (
      <AcademicShellMessage heading="Chưa thể xác thực phiên">
        <p>
          Hệ thống tạm thời chưa thể kiểm tra phiên đăng nhập. Vui lòng tải lại
          trang sau ít phút.
        </p>
        <div className="academic-actions">
          <Link className="source-link" href="/academic">
            Thử lại
          </Link>
          <Link className="source-link" href="/">
            Quay về trang chủ
          </Link>
        </div>
      </AcademicShellMessage>
    );
  }

  if (!ctx) {
    return (
      <AcademicShellMessage heading="Cần đăng nhập">
        <p>
          Phiên của bạn không tồn tại hoặc đã hết hạn. Vui lòng đăng nhập bằng
          tài khoản học sinh để xem hồ sơ học vụ cá nhân.
        </p>
        <Link className="source-link" href="/auth/login">
          Đăng nhập
        </Link>
      </AcademicShellMessage>
    );
  }

  if (ctx.actor.role !== "student") {
    return (
      <AcademicShellMessage heading="Không có quyền truy cập">
        <p>
          Chức năng kiểm tra điều kiện học vụ cá nhân chỉ dành cho tài khoản học
          sinh. Tài khoản cán bộ không có hồ sơ học vụ cá nhân tại đây.
        </p>
        <Link className="source-link" href="/">
          Quay về trang chủ
        </Link>
      </AcademicShellMessage>
    );
  }

  let initialProfile: Awaited<ReturnType<typeof getOwnAcademicProfile>>;
  let csrf: string;
  try {
    const config = readAuthConfig();
    initialProfile = await getOwnAcademicProfile(ctx);
    csrf = csrfToken(ctx.sessionBindingHash, config);
  } catch {
    return (
      <AcademicShellMessage heading="Chưa thể tải hồ sơ học vụ">
        <p>
          Hệ thống tạm thời chưa thể đọc dữ liệu điều kiện học vụ. Vui lòng tải
          lại trang hoặc thử lại sau ít phút.
        </p>
        <div className="academic-actions">
          <Link className="source-link" href="/academic">
            Thử lại
          </Link>
          <Link className="source-link" href="/">
            Quay về trang chủ
          </Link>
        </div>
      </AcademicShellMessage>
    );
  }

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Kiểm tra điều kiện học vụ</h1>
        <p>
          Đối chiếu ba điều kiện học vụ THPT lớp 10–11 trên dữ liệu giả lập.
        </p>
      </div>
      <AcademicWorkspace initialProfile={initialProfile} csrf={csrf} />
    </main>
  );
}
