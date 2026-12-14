import Link from "next/link";
import { cookies } from "next/headers";
import {
  csrfToken,
  readAuthConfig,
  resolveSession,
} from "../../../server/composition/identity.ts";
import {
  getTeacherGradebook,
  listTeacherGradebooks,
} from "../../../server/composition/grades.ts";
import { GradesError } from "../../../modules/grades/public.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import GradebookWorkspace from "./gradebook-workspace.tsx";

export const dynamic = "force-dynamic";

function Message({ children }: { children: React.ReactNode }) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Nhập điểm THPT</h1>
        <p>Nhập điểm từng phần và qua CSV theo phân công bộ môn</p>
      </div>
      <section className="panel">{children}</section>
    </main>
  );
}

export default async function GradesPage() {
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
  if (ctx.actor.role !== "teacher") {
    return (
      <Message>
        <h2>Không có quyền truy cập</h2>
        <p>Chỉ tài khoản giáo viên được phân công mới có thể mở trang nhập điểm.</p>
      </Message>
    );
  }

  let overview: Awaited<ReturnType<typeof listTeacherGradebooks>>;
  let initialGradebook: Awaited<ReturnType<typeof getTeacherGradebook>> | null =
    null;
  const config = readAuthConfig();

  try {
    overview = await listTeacherGradebooks(ctx);
    if (overview.assigned && overview.classes[0]) {
      initialGradebook = await getTeacherGradebook(ctx, {
        classId: overview.classes[0].id,
        term: 1,
      });
    }
  } catch (cause) {
    if (cause instanceof GradesError && cause.code === "FORBIDDEN") {
      return (
        <Message>
          <h2>Chưa đủ điều kiện nhập điểm</h2>
          <p>{cause.message}</p>
        </Message>
      );
    }
    return (
      <Message>
        <h2>Chưa thể tải bảng điểm</h2>
        <p>Vui lòng tải lại trang sau ít phút.</p>
        <a className="secondary-button" href="/grades">
          Thử lại
        </a>
      </Message>
    );
  }

  if (!overview.assigned || !overview.assignment) {
    return (
      <Message>
        <h2>Chưa được phân công môn học</h2>
        <p>
          Hồ sơ giáo viên{" "}
          {overview.teacher
            ? `${overview.teacher.teacherCode} (${overview.teacher.fullName})`
            : ""}{" "}
          hiện chưa được phân công phụ trách môn nào trong năm học{" "}
          {overview.schoolYear}. Vui lòng liên hệ cán bộ quản lý lớp để cấu hình.
        </p>
      </Message>
    );
  }

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/account">
        ← Tài khoản
      </Link>
      <div className="page-heading">
        <h1>Nhập điểm môn {overview.assignment.subjectLabel}</h1>
        <p>
          Giáo viên: {overview.assignment.teacherCode} —{" "}
          {overview.assignment.teacherName} · Năm học {overview.schoolYear}
        </p>
      </div>
      <GradebookWorkspace
        csrf={csrfToken(ctx.sessionBindingHash, config)}
        initialOverview={overview}
        initialGradebook={initialGradebook}
      />
    </main>
  );
}
