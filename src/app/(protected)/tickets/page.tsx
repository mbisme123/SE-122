import Link from "next/link";
import { cookies } from "next/headers";
import {
  listSelectablePublicSources,
  listSelectableReplySources,
  listTickets,
} from "../../../server/composition/tickets.ts";
import {
  csrfToken,
  readAuthConfig,
  resolveSession,
} from "../../../server/composition/identity.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import { listConversations } from "../../../server/composition/chat.ts";
import StaffTicketQueue from "./staff-ticket-queue.tsx";
import TicketWorkspace from "./ticket-workspace.tsx";

export const dynamic = "force-dynamic";

function TicketsShellMessage({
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
        <h1>Phiếu tư vấn nội bộ</h1>
        <p>Môi trường nghiên cứu · Soạn và quản lý bản nháp riêng tư</p>
      </div>
      <section className="panel">
        <h2>{heading}</h2>
        {children}
      </section>
    </main>
  );
}

export default async function TicketsPage() {
  let ctx: Awaited<ReturnType<typeof resolveSession>>;
  try {
    const cookieStore = await cookies();
    ctx = await resolveSession(
      cookieStore.get(SESSION_COOKIE)?.value ?? "",
      new Date(),
    );
  } catch {
    return (
      <TicketsShellMessage heading="Chưa thể xác thực phiên">
        <p>
          Hệ thống tạm thời chưa thể kiểm tra phiên đăng nhập. Vui lòng tải lại
          trang sau ít phút.
        </p>
        <div className="ticket-actions">
          <Link className="source-link" href="/tickets">
            Thử lại
          </Link>
          <Link className="source-link" href="/">
            Quay về trang chủ
          </Link>
        </div>
      </TicketsShellMessage>
    );
  }

  if (!ctx) {
    return (
      <TicketsShellMessage heading="Cần đăng nhập">
        <p>
          Phiên của bạn không tồn tại hoặc đã hết hạn. Vui lòng đăng nhập để
          truy cập phiếu tư vấn học vụ.
        </p>
        <Link className="source-link" href="/auth/login">
          Đăng nhập
        </Link>
      </TicketsShellMessage>
    );
  }

  if (ctx.actor.role === "teacher") {
    return (
      <TicketsShellMessage heading="Không có quyền truy cập">
        <p>Tài khoản giáo viên chưa có quyền sử dụng phiếu tư vấn nội bộ.</p>
      </TicketsShellMessage>
    );
  }

  if (ctx.actor.role === "staff") {
    let staffQueue: Awaited<ReturnType<typeof listTickets>>;
    let initialReplySources: Awaited<
      ReturnType<typeof listSelectableReplySources>
    >;
    let csrf: string;
    try {
      const config = readAuthConfig();
      [staffQueue, initialReplySources] = await Promise.all([
        listTickets(ctx, { page: 1, pageSize: 20 }),
        listSelectableReplySources(ctx),
      ]);
      csrf = csrfToken(ctx.sessionBindingHash, config);
    } catch {
      return (
        <TicketsShellMessage heading="Chưa thể tải hàng đợi phiếu">
          <p>
            Hệ thống tạm thời chưa thể đọc danh sách phiếu được phân công. Vui
            lòng thử lại sau.
          </p>
          <Link className="source-link" href="/tickets">
            Thử lại
          </Link>
        </TicketsShellMessage>
      );
    }

    return (
      <main id="noi-dung" className="workspace">
        <Link className="source-link" href="/">
          ← Trang chủ
        </Link>
        <div className="page-heading">
          <h1>Phiếu tư vấn được phân công</h1>
          <p>
            Cán bộ chỉ xem các phiếu đã gửi được phân công cho mình, soạn hoặc
            nhờ AI gợi ý phản hồi từ nguồn công khai và xác nhận công bố.
          </p>
        </div>
        <StaffTicketQueue
          initialTickets={staffQueue}
          initialSources={initialReplySources}
          csrf={csrf}
        />
      </main>
    );
  }

  let initialTickets: Awaited<ReturnType<typeof listTickets>>;
  let initialConversations: Awaited<ReturnType<typeof listConversations>>;
  let initialSources: Awaited<ReturnType<typeof listSelectablePublicSources>>;
  let csrf: string;
  try {
    const config = readAuthConfig();
    [initialTickets, initialConversations, initialSources] = await Promise.all([
      listTickets(ctx, { page: 1, pageSize: 20 }),
      listConversations(ctx),
      listSelectablePublicSources(ctx),
    ]);
    csrf = csrfToken(ctx.sessionBindingHash, config);
  } catch {
    return (
      <TicketsShellMessage heading="Chưa thể tải phiếu tư vấn">
        <p>
          Hệ thống tạm thời chưa thể tải dữ liệu phiếu tư vấn. Vui lòng tải lại
          trang sau ít phút.
        </p>
        <div className="ticket-actions">
          <Link className="source-link" href="/tickets">
            Thử lại
          </Link>
          <Link className="source-link" href="/">
            Quay về trang chủ
          </Link>
        </div>
      </TicketsShellMessage>
    );
  }

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Phiếu tư vấn học vụ</h1>
        <p>
          Soạn và chỉnh sửa bản nháp riêng tư trước khi xem trước và xác nhận
          gửi.
        </p>
      </div>
      <TicketWorkspace
        initialTickets={initialTickets}
        initialConversations={initialConversations}
        initialSources={initialSources}
        csrf={csrf}
      />
    </main>
  );
}
