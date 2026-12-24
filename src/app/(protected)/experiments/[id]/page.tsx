import Link from "next/link";
import { cookies } from "next/headers";
import { isValidUuid } from "../../../../contracts/evaluation.ts";
import { EvaluationError } from "../../../../modules/evaluation/public.ts";
import {
  listExperimentResults,
  listTestResultManualGradings,
  summarizeExperimentRun,
} from "../../../../server/composition/evaluation.ts";
import {
  csrfToken,
  readAuthConfig,
  resolveSession,
} from "../../../../server/composition/identity.ts";
import { SESSION_COOKIE } from "../../../../server/next-adapter.ts";
import RunDetailWorkspace from "./run-detail-workspace.tsx";

export const dynamic = "force-dynamic";

function Message({ children }: { children: React.ReactNode }) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/experiments">
        ← Danh sách thực nghiệm
      </Link>
      <div className="page-heading">
        <h1>Báo cáo chi tiết lượt chạy</h1>
        <p>Môi trường lab · Số liệu tổng hợp từ PostgreSQL</p>
      </div>
      <section className="panel">{children}</section>
    </main>
  );
}

export default async function ExperimentRunDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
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
        <p>Chỉ cán bộ được xem báo cáo chi tiết và xuất kết quả thực nghiệm.</p>
      </Message>
    );
  }
  if (!isValidUuid(id)) {
    return (
      <Message>
        <h2>Mã lượt chạy không hợp lệ</h2>
        <p>Định dạng mã lượt chạy phải là UUID hợp lệ.</p>
      </Message>
    );
  }

  let summary: Awaited<ReturnType<typeof summarizeExperimentRun>>;
  let resultsPage: Awaited<ReturnType<typeof listExperimentResults>>;
  let initialAuditsByResult: Record<
    string,
    Awaited<ReturnType<typeof listTestResultManualGradings>>["audits"]
  > = {};
  const config = readAuthConfig();

  try {
    [summary, resultsPage] = await Promise.all([
      summarizeExperimentRun(ctx, id),
      listExperimentResults(ctx, id, { page: 1, pageSize: 100 }),
    ]);
    const firstResult = resultsPage.items[0];
    if (firstResult) {
      const firstGradings = await listTestResultManualGradings(
        ctx,
        firstResult.id,
      );
      initialAuditsByResult = { [firstResult.id]: firstGradings.audits };
    }
  } catch (error) {
    if (error instanceof EvaluationError && error.code === "NOT_FOUND") {
      return (
        <Message>
          <h2>Không tìm thấy lượt chạy</h2>
          <p>Lượt chạy không tồn tại trong cơ sở dữ liệu lab.</p>
        </Message>
      );
    }
    return (
      <Message>
        <h2>Chưa thể tải báo cáo lượt chạy</h2>
        <p>Vui lòng kiểm tra cơ sở dữ liệu lab và tải lại trang.</p>
        <Link className="secondary-button" href={`/experiments/${id}`}>
          Thử lại
        </Link>
      </Message>
    );
  }

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/experiments">
        ← Danh sách thực nghiệm
      </Link>
      <div className="page-heading">
        <h1>Báo cáo lượt chạy</h1>
        <p className="font-mono text-xs">{summary.run.id}</p>
      </div>
      <RunDetailWorkspace
        csrf={csrfToken(ctx.sessionBindingHash, config)}
        initialSummary={summary}
        initialResults={resultsPage.items}
        initialPagination={resultsPage.pagination}
        initialAuditsByResult={initialAuditsByResult}
      />
    </main>
  );
}
