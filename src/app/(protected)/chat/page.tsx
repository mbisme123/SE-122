import Link from "next/link";
import { cookies } from "next/headers";
import { csrfToken, readAuthConfig } from "../../../server/auth-config.ts";
import { resolveSession } from "../../../server/identity-access.ts";
import {
  listConversations,
  getConversation,
} from "../../../server/rag-chat.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import ChatWorkspace from "./chat-workspace.tsx";

export const dynamic = "force-dynamic";
async function loadChat() {
  try {
    const cookieStore = await cookies();
    const ctx = await resolveSession(
      cookieStore.get(SESSION_COOKIE)?.value ?? "",
      new Date(),
    );
    if (!ctx) return { status: "signed-out" as const };
    const list = await listConversations(ctx);
    const selected = list.items[0]
      ? await getConversation(ctx, list.items[0].id)
      : null;
    return {
      status: "ready" as const,
      list,
      selected,
      csrf: csrfToken(ctx.sessionBindingHash, readAuthConfig()),
    };
  } catch {
    return { status: "error" as const };
  }
}
export default async function ChatPage() {
  const data = await loadChat();
  if (data.status === "signed-out")
    return (
      <main id="noi-dung" className="workspace">
        <h1>Hỏi đáp học vụ</h1>
        <p>Cần đăng nhập để sử dụng hội thoại.</p>
        <Link className="source-link" href="/auth/login">
          Đăng nhập
        </Link>
      </main>
    );
  if (data.status === "error")
    return (
      <main id="noi-dung" className="workspace">
        <h1>Hỏi đáp học vụ</h1>
        <section className="panel" role="alert">
          <p>Chưa thể tải hội thoại. Vui lòng tải lại trang để thử lại.</p>
          <a className="secondary-button" href="/chat">
            Thử lại
          </a>
        </section>
        <Link className="source-link" href="/">
          Trang chủ
        </Link>
      </main>
    );
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Hỏi đáp học vụ</h1>
        <p>Tra cứu tài liệu công khai trong môi trường nghiên cứu.</p>
      </div>
      <ChatWorkspace
        initialList={data.list}
        initialConversation={data.selected}
        csrf={data.csrf}
      />
    </main>
  );
}
