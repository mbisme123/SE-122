import Link from "next/link";
import { cookies } from "next/headers";
import { GRADEBOOK_SCHOOL_YEAR } from "../../../contracts/grades.ts";
import { TimetableError } from "../../../modules/timetable/public.ts";
import {
  csrfToken,
  hasPermission,
  readAuthConfig,
  resolveSession,
} from "../../../server/composition/identity.ts";
import {
  getMyTimetable,
  getTimetablePlan,
} from "../../../server/composition/timetable.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import TimetableWorkspace from "./timetable-workspace.tsx";

export const dynamic = "force-dynamic";

function TimetableShellMessage({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/account">
        ← Tài khoản
      </Link>
      <div className="page-heading">
        <h1>Thời khóa biểu</h1>
        <p>Năm học {GRADEBOOK_SCHOOL_YEAR}</p>
      </div>
      <section className="panel">
        <h2>{heading}</h2>
        {children}
      </section>
    </main>
  );
}

export default async function TimetablePage() {
  let ctx: Awaited<ReturnType<typeof resolveSession>>;
  try {
    const cookieStore = await cookies();
    ctx = await resolveSession(
      cookieStore.get(SESSION_COOKIE)?.value ?? "",
      new Date(),
    );
  } catch {
    return (
      <TimetableShellMessage heading="Chưa thể xác thực phiên">
        <p>
          Hệ thống tạm thời chưa thể kiểm tra phiên đăng nhập. Vui lòng tải lại
          trang sau ít phút.
        </p>
        <div className="academic-actions">
          <a className="secondary-button" href="/timetable">
            Thử lại
          </a>
          <Link className="source-link" href="/account">
            Quay về tài khoản
          </Link>
        </div>
      </TimetableShellMessage>
    );
  }

  if (!ctx) {
    return (
      <TimetableShellMessage heading="Cần đăng nhập">
        <p>
          Phiên của bạn không tồn tại hoặc đã hết hạn. Vui lòng đăng nhập để xem
          hoặc quản lý thời khóa biểu.
        </p>
        <Link className="source-link" href="/auth/login">
          Đăng nhập
        </Link>
      </TimetableShellMessage>
    );
  }

  if (ctx.actor.role === "staff") {
    if (!hasPermission(ctx, "students:manage")) {
      return (
        <TimetableShellMessage heading="Không có quyền truy cập">
          <p>
            Chỉ cán bộ được cấp quyền quản lý học sinh mới có thể lập và công
            bố thời khóa biểu.
          </p>
          <Link className="source-link" href="/account">
            Quay về tài khoản
          </Link>
        </TimetableShellMessage>
      );
    }

    let initialPlan: Awaited<ReturnType<typeof getTimetablePlan>> | null = null;
    let config: ReturnType<typeof readAuthConfig> | null = null;
    try {
      [initialPlan, config] = await Promise.all([
        getTimetablePlan(ctx, { schoolYear: GRADEBOOK_SCHOOL_YEAR, term: 1 }),
        Promise.resolve(readAuthConfig()),
      ]);
    } catch {
      initialPlan = null;
    }

    if (!initialPlan || !config) {
      return (
        <TimetableShellMessage heading="Chưa thể tải thời khóa biểu">
          <p>Vui lòng tải lại trang sau ít phút.</p>
          <a className="secondary-button" href="/timetable">
            Thử lại
          </a>
        </TimetableShellMessage>
      );
    }

    return (
      <main id="noi-dung" className="workspace">
        <a className="source-link" href="/account">
          ← Tài khoản
        </a>
        <div className="page-heading">
          <h1>Quản lý thời khóa biểu THPT</h1>
          <p>
            Năm học {GRADEBOOK_SCHOOL_YEAR} · Lập nháp, kiểm tra xung đột và
            công bố
          </p>
        </div>
        <TimetableWorkspace
          mode="staff"
          csrf={csrfToken(ctx.sessionBindingHash, config)}
          initialPlan={initialPlan}
        />
      </main>
    );
  }

  let initialView: Awaited<ReturnType<typeof getMyTimetable>> | null = null;
  let initialError = "";
  try {
    initialView = await getMyTimetable(ctx, 1);
  } catch (cause) {
    if (cause instanceof TimetableError) {
      if (cause.code === "UNAUTHENTICATED") {
        return (
          <TimetableShellMessage heading="Cần đăng nhập">
            <p>Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.</p>
            <Link className="source-link" href="/auth/login">
              Đăng nhập
            </Link>
          </TimetableShellMessage>
        );
      }
      if (cause.code === "FORBIDDEN") {
        return (
          <TimetableShellMessage heading="Không có quyền truy cập">
            <p>{cause.message}</p>
            <Link className="source-link" href="/account">
              Quay về tài khoản
            </Link>
          </TimetableShellMessage>
        );
      }
    }
    initialError = "Chưa thể tải thời khóa biểu. Vui lòng thử lại.";
  }

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/account">
        ← Tài khoản
      </Link>
      <div className="page-heading">
        <h1>Thời khóa biểu</h1>
        <p>
          Năm học {GRADEBOOK_SCHOOL_YEAR} ·{" "}
          {ctx.actor.role === "teacher" ? "Lịch dạy cá nhân" : "Lịch học của lớp"}
        </p>
      </div>
      <TimetableWorkspace
        mode="viewer"
        initialView={initialView}
        initialError={initialError}
      />
    </main>
  );
}
