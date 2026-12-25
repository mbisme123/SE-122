import Link from "next/link";
import { cookies } from "next/headers";
import {
  isValidUuid,
  type BlindGradingSessionDto,
  type BlindGradingSessionSummaryDto,
  type GradingSessionStatsDto,
} from "../../../../contracts/evaluation.ts";
import {
  getBlindGradingSession,
  getBlindGradingSessionStats,
  listBlindGradingSessions,
} from "../../../../server/composition/evaluation.ts";
import {
  csrfToken,
  readAuthConfig,
  resolveSession,
} from "../../../../server/composition/identity.ts";
import { SESSION_COOKIE } from "../../../../server/next-adapter.ts";
import BlindGradingWorkspace from "./blind-grading-workspace.tsx";

export const dynamic = "force-dynamic";

function Message({ children }: { children: React.ReactNode }) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/experiments">
        ← Thực nghiệm đánh giá
      </Link>
      <div className="page-heading">
        <h1>Hàng đợi chấm tay ẩn cấu hình</h1>
        <p>Chấm mù theo nhóm câu trả lời, không hiển thị cấu hình hay kết quả máy</p>
      </div>
      <section className="panel">{children}</section>
    </main>
  );
}

export default async function BlindGradingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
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
  if (ctx.actor.role !== "staff") {
    return (
      <Message>
        <h2>Không có quyền truy cập</h2>
        <p>Chỉ cán bộ được phép chấm tay trên hàng đợi ẩn cấu hình.</p>
      </Message>
    );
  }

  const params = await searchParams;
  const rawSession = Array.isArray(params.session)
    ? params.session[0]
    : params.session;
  const requestedSessionId =
    rawSession && isValidUuid(rawSession) ? rawSession.toLowerCase() : null;

  let sessions: BlindGradingSessionSummaryDto[] = [];
  let activeSession: BlindGradingSessionDto | null = null;
  let initialStats: GradingSessionStatsDto | null = null;
  let config: ReturnType<typeof readAuthConfig>;

  try {
    config = readAuthConfig();
    sessions = await listBlindGradingSessions(ctx);
    const targetId = requestedSessionId ?? sessions[0]?.sessionId ?? null;
    if (targetId) {
      const [loadedSession, loadedStats] = await Promise.all([
        getBlindGradingSession(ctx, targetId),
        getBlindGradingSessionStats(ctx, targetId),
      ]);
      activeSession = loadedSession;
      initialStats = loadedStats;
    }
  } catch {
    return (
      <Message>
        <h2>Chưa thể tải hàng đợi chấm tay</h2>
        <p>Không tìm thấy phiên chấm hoặc cơ sở dữ liệu tạm chưa sẵn sàng.</p>
        <Link className="secondary-button" href="/experiments/grading">
          Tải lại
        </Link>
      </Message>
    );
  }

  const csrf = csrfToken(ctx.sessionBindingHash, config);

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/experiments">
        ← Thực nghiệm đánh giá
      </Link>
      <div className="page-heading">
        <h1>Hàng đợi chấm tay ẩn cấu hình</h1>
        <p>
          Không hiển thị cấu hình, mã lượt chạy, lần lặp hay phán quyết máy · Phím
          tắt: Alt+←/→ chuyển mục, Ctrl+Enter lưu phán quyết
        </p>
      </div>
      <BlindGradingWorkspace
        csrf={csrf}
        sessions={sessions}
        initialSession={activeSession}
        initialStats={initialStats}
      />
    </main>
  );
}
