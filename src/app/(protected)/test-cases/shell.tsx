import Link from "next/link";
import { cookies } from "next/headers";
import {
  csrfToken,
  readAuthConfig,
  resolveSession,
} from "../../../server/composition/identity.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import type { RequestContext } from "../../../contracts/identity.ts";

export function Shell({
  back = "/",
  backLabel = "Trang chủ",
  children,
}: {
  back?: string;
  backLabel?: string;
  children: React.ReactNode;
}) {
  return (
    <main id="noi-dung" className="workspace testgen">
      <Link className="source-link" href={back}>
        ← {backLabel}
      </Link>
      <div className="page-heading">
        <h1>Sinh test case</h1>
        <p>Tạo test case hộp đen từ SRS hoặc mã nguồn theo file rules.</p>
      </div>
      {children}
    </main>
  );
}

export function Message({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <Shell>
      <section className="panel">
        <h2>{heading}</h2>
        {children}
      </section>
    </Shell>
  );
}

type Session =
  | { view: React.ReactElement }
  | { view: null; ctx: RequestContext; csrf: string };

/** The signed-in teacher or staff member, or the message to show instead. */
export async function requireAuthor(): Promise<Session> {
  try {
    const store = await cookies();
    const ctx = await resolveSession(
      store.get(SESSION_COOKIE)?.value ?? "",
      new Date(),
    );
    if (!ctx)
      return {
        view: (
          <Message heading="Cần đăng nhập">
            <p>Phiên của bạn không tồn tại hoặc đã hết hạn.</p>
            <a className="source-link" href="/auth/login">
              Đăng nhập
            </a>
          </Message>
        ),
      };
    if (ctx.actor.role !== "teacher" && ctx.actor.role !== "staff")
      return {
        view: (
          <Message heading="Không có quyền truy cập">
            <p>Chức năng này dành cho giáo viên và cán bộ.</p>
          </Message>
        ),
      };
    return {
      view: null,
      ctx,
      csrf: csrfToken(ctx.sessionBindingHash, readAuthConfig()),
    };
  } catch {
    return {
      view: (
        <Message heading="Chưa thể xác thực phiên">
          <p>Vui lòng tải lại trang sau ít phút.</p>
        </Message>
      ),
    };
  }
}
