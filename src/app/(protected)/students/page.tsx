import Link from "next/link";
import { cookies } from "next/headers";
import {
  csrfToken,
  hasPermission,
  readAuthConfig,
  resolveSession,
} from "../../../server/composition/identity.ts";
import { listStudentsAndCatalog } from "../../../server/composition/student-management.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import StudentManagementWorkspace from "./student-management-workspace.tsx";

export const dynamic = "force-dynamic";

function Message({ children }: { children: React.ReactNode }) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Quản lý học sinh và giáo viên</h1>
        <p>Hồ sơ học sinh THPT, ảnh đại diện khóa sau lưu và cấp tài khoản</p>
      </div>
      <section className="panel">{children}</section>
    </main>
  );
}

export default async function StudentsPage() {
  const cookieStore = await cookies();
  const ctx = await resolveSession(
    cookieStore.get(SESSION_COOKIE)?.value ?? "",
    new Date(),
  );
  if (!ctx) {
    return (
      <Message>
        <h2>Cần đăng nhập</h2>
        <p>Phiên của bạn không tồn tại hoặc đã hết hạn.</p>
        <Link className="source-link" href="/auth/login">
          Đăng nhập
        </Link>
      </Message>
    );
  }
  if (ctx.actor.role !== "staff" || !hasPermission(ctx, "students:manage")) {
    return (
      <Message>
        <h2>Không có quyền truy cập</h2>
        <p>
          Chỉ cán bộ được cấp quyền quản lý học sinh mới có thể sử dụng trang
          này.
        </p>
      </Message>
    );
  }

  let data: Awaited<ReturnType<typeof listStudentsAndCatalog>> | undefined;
  let config: ReturnType<typeof readAuthConfig> | undefined;
  try {
    [data, config] = await Promise.all([
      listStudentsAndCatalog(ctx),
      Promise.resolve(readAuthConfig()),
    ]);
  } catch {
    return (
      <Message>
        <h2>Chưa thể tải danh sách học sinh</h2>
        <p>Vui lòng tải lại trang sau ít phút.</p>
        <a className="secondary-button" href="/students">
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
        <h1>Quản lý học sinh và giáo viên</h1>
        <p>Thêm từng hồ sơ hoặc nhập từ ZIP. Ảnh được khóa ngay sau khi lưu.</p>
      </div>
      <StudentManagementWorkspace
        csrf={csrfToken(ctx.sessionBindingHash, config)}
        initialStudents={[...data.students, ...data.teachers]}
        classes={data.classes}
      />
    </main>
  );
}
