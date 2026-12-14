import Link from "next/link";
import { cookies } from "next/headers";
import { GRADEBOOK_SCHOOL_YEAR } from "../../../contracts/grades.ts";
import { GradesError } from "../../../modules/grades/public.ts";
import { getOwnTranscript } from "../../../server/composition/grades.ts";
import { resolveSession } from "../../../server/composition/identity.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import TranscriptWorkspace from "./transcript-workspace.tsx";

export const dynamic = "force-dynamic";

function TranscriptShellMessage({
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
        <h1>Bảng điểm của tôi</h1>
        <p>Năm học {GRADEBOOK_SCHOOL_YEAR} · Chỉ đọc</p>
      </div>
      <section className="panel">
        <h2>{heading}</h2>
        {children}
      </section>
    </main>
  );
}

export default async function MyGradesPage() {
  let ctx: Awaited<ReturnType<typeof resolveSession>>;
  try {
    const cookieStore = await cookies();
    ctx = await resolveSession(
      cookieStore.get(SESSION_COOKIE)?.value ?? "",
      new Date(),
    );
  } catch {
    return (
      <TranscriptShellMessage heading="Chưa thể xác thực phiên">
        <p>
          Hệ thống tạm thời chưa thể kiểm tra phiên đăng nhập. Vui lòng tải lại
          trang sau ít phút.
        </p>
        <div className="academic-actions">
          <a className="secondary-button" href="/my-grades">
            Thử lại
          </a>
          <Link className="source-link" href="/account">
            Quay về tài khoản
          </Link>
        </div>
      </TranscriptShellMessage>
    );
  }

  if (!ctx) {
    return (
      <TranscriptShellMessage heading="Cần đăng nhập">
        <p>
          Phiên của bạn không tồn tại hoặc đã hết hạn. Vui lòng đăng nhập bằng
          tài khoản học sinh để xem bảng điểm cá nhân.
        </p>
        <Link className="source-link" href="/auth/login">
          Đăng nhập
        </Link>
      </TranscriptShellMessage>
    );
  }

  if (ctx.actor.role !== "student") {
    return (
      <TranscriptShellMessage heading="Không có quyền truy cập">
        <p>
          Trang bảng điểm cá nhân chỉ dành cho tài khoản học sinh. Tài khoản
          giáo viên hoặc cán bộ không có bảng điểm cá nhân tại đây.
        </p>
        <div className="academic-actions">
          {ctx.actor.role === "teacher" ? (
            <Link className="source-link" href="/grades">
              Đi tới trang Nhập điểm
            </Link>
          ) : null}
          <Link className="source-link" href="/account">
            Quay về tài khoản
          </Link>
        </div>
      </TranscriptShellMessage>
    );
  }

  let initialTranscript: Awaited<ReturnType<typeof getOwnTranscript>> | null =
    null;
  let initialError = "";

  try {
    initialTranscript = await getOwnTranscript(ctx, 1);
  } catch (cause) {
    if (cause instanceof GradesError) {
      if (cause.code === "UNAUTHENTICATED") {
        return (
          <TranscriptShellMessage heading="Cần đăng nhập">
            <p>
              Phiên của bạn không tồn tại hoặc đã hết hạn. Vui lòng đăng nhập
              lại để xem bảng điểm.
            </p>
            <Link className="source-link" href="/auth/login">
              Đăng nhập
            </Link>
          </TranscriptShellMessage>
        );
      }
      if (cause.code === "FORBIDDEN") {
        return (
          <TranscriptShellMessage heading="Không có quyền truy cập">
            <p>{cause.message}</p>
            <Link className="source-link" href="/account">
              Quay về tài khoản
            </Link>
          </TranscriptShellMessage>
        );
      }
    }
    initialError = "Chưa thể tải bảng điểm. Vui lòng thử lại.";
  }

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/account">
        ← Tài khoản
      </Link>
      <div className="page-heading">
        <h1>Bảng điểm của tôi</h1>
        <p>Năm học {GRADEBOOK_SCHOOL_YEAR} · Chỉ đọc</p>
      </div>
      <TranscriptWorkspace
        initialTranscript={initialTranscript}
        initialError={initialError}
      />
    </main>
  );
}
