import Link from "next/link";
import { cookies } from "next/headers";
import {
  listConfigVersions,
  listCorpusVersions,
  listExperimentRuns,
  listTestSuiteVersions,
} from "../../../server/composition/evaluation.ts";
import {
  csrfToken,
  readAuthConfig,
  resolveSession,
} from "../../../server/composition/identity.ts";
import { SESSION_COOKIE } from "../../../server/next-adapter.ts";
import ExperimentsWorkspace from "./experiments-workspace.tsx";

export const dynamic = "force-dynamic";

function Message({ children }: { children: React.ReactNode }) {
  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Thực nghiệm đánh giá</h1>
        <p>Môi trường lab · Hàng đợi lượt chạy smoke ngoài Next.js</p>
      </div>
      <section className="panel">{children}</section>
    </main>
  );
}

export default async function ExperimentsPage() {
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
        <p>Chỉ cán bộ được tạo và theo dõi lượt chạy thực nghiệm.</p>
      </Message>
    );
  }

  let runs: Awaited<ReturnType<typeof listExperimentRuns>> | undefined;
  let configs: Awaited<ReturnType<typeof listConfigVersions>> | undefined;
  let corpora: Awaited<ReturnType<typeof listCorpusVersions>> | undefined;
  let suites: Awaited<ReturnType<typeof listTestSuiteVersions>> | undefined;
  let config: ReturnType<typeof readAuthConfig> | undefined;

  try {
    [runs, configs, corpora, suites, config] = await Promise.all([
      listExperimentRuns(ctx, { page: 1, pageSize: 20 }),
      listConfigVersions(ctx, { page: 1, pageSize: 50 }),
      listCorpusVersions(ctx, { page: 1, pageSize: 50 }),
      listTestSuiteVersions(ctx, {
        page: 1,
        pageSize: 50,
        split: "development",
      }),
      Promise.resolve(readAuthConfig()),
    ]);
  } catch {
    return (
      <Message>
        <h2>Chưa thể tải danh sách thực nghiệm</h2>
        <p>Vui lòng kiểm tra cơ sở dữ liệu lab và tải lại trang.</p>
        <Link className="secondary-button" href="/experiments">
          Thử lại
        </Link>
      </Message>
    );
  }

  const frozenConfigs = configs.items
    .filter((item) => item.status === "frozen")
    .map((item) => ({
      id: item.id,
      label: `${item.name} · v${item.version}`,
      sha256: item.sha256 ?? "",
    }));
  const frozenCorpora = corpora.items.map((item) => ({
    id: item.id,
    label: `${item.name} · v${item.version} (${item.documentCount} tài liệu)`,
    sha256: item.manifestSha256,
  }));
  const frozenSmokeSuites = suites.items
    .filter(
      (item) =>
        item.status === "frozen" &&
        item.suiteTier === "smoke" &&
        item.countsTowardResearchMetrics === false,
    )
    .map((item) => ({
      id: item.id,
      label: `${item.name} · v${item.version} (${item.caseCount} ca smoke)`,
      sha256: item.sha256 ?? "",
    }));

  return (
    <main id="noi-dung" className="workspace">
      <Link className="source-link" href="/">
        ← Trang chủ
      </Link>
      <div className="page-heading">
        <h1>Thực nghiệm đánh giá</h1>
        <p>
          Tạo lượt chạy <code>pending</code> cho 2 ca development-smoke với
          adapter giả lập; worker Node.js chạy riêng ngoài Next.js.
        </p>
      </div>
      <ExperimentsWorkspace
        csrf={csrfToken(ctx.sessionBindingHash, config)}
        initialRuns={runs.items}
        frozenConfigs={frozenConfigs}
        frozenCorpora={frozenCorpora}
        frozenSmokeSuites={frozenSmokeSuites}
      />
    </main>
  );
}
