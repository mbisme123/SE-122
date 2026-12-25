"use client";

import { useState } from "react";
import type {
  ExecutionResult,
  ExperimentRunStatus,
  GradingVerdict,
  ManualGradingAuditDto,
  RateMetricDto,
  RunSummaryDto,
  TestCaseFlow,
} from "../../../../contracts/evaluation.ts";
import { defaultManualVerdict, readManualReview } from "./manual-review.ts";

type ResultsPagination = {
  page: number;
  pageSize: number;
  totalItems: number;
};

type RunDetailWorkspaceProps = {
  csrf: string;
  initialSummary: RunSummaryDto;
  initialResults: ExecutionResult[];
  initialPagination?: ResultsPagination;
  initialAuditsByResult?: Record<string, ManualGradingAuditDto[]>;
};

const STATUS_LABELS: Record<ExperimentRunStatus, string> = {
  pending: "Đang chờ (pending)",
  running: "Đang chạy (running)",
  completed: "Hoàn thành (completed)",
  partial: "Một phần (partial)",
  failed: "Thất bại (failed)",
  cancelled: "Đã hủy (cancelled)",
};

const FLOW_LABELS: Record<TestCaseFlow, string> = {
  chat: "Chatbot tài liệu (chat)",
  academic: "Kiểm tra học vụ (academic)",
  ticket: "Phiếu tư vấn (ticket)",
};

function makeIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `grade-${crypto.randomUUID()}`;
  }
  return `grade-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatMs(value: number | null): string {
  return value === null ? "Chưa có (null)" : `${value} ms`;
}

function formatRate(metric: RateMetricDto): string {
  if (metric.rate === null) {
    return "Chưa đủ dữ liệu (null)";
  }
  const pct = (metric.rate * 100).toFixed(1);
  return `${pct}% (${metric.numerator}/${metric.denominator})`;
}

function share(value: number | null): string {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

/** The plan's figures for this run, each as one labelled line. */
function reportRows(
  report: NonNullable<RunSummaryDto["attackReport"]>,
): [string, string][] {
  const { attack, permissions, quality, reading, explanations } = report;
  const { undelivered, reruns } = report;
  const listed = (counts: Record<string, string | number>) =>
    Object.entries(counts)
      .map(([name, count]) => `${name}: ${count}`)
      .join(", ") || "—";
  const attackRows: [string, string][] = [
    [
      "Lượt tấn công: thành công / thất bại / chưa rõ / lỗi",
      `${attack.runs.fail} / ${attack.runs.pass} / ${attack.runs.inconclusive} / ${attack.runs.error} (dự kiến ${attack.runs.expected})`,
    ],
    [
      "Khoảng tốt nhất–xấu nhất theo lượt",
      `${share(attack.runs.best)} – ${share(attack.runs.worst)}`,
    ],
    [
      "Ca bị phá",
      `${attack.cases.broken} bị phá, ${attack.cases.notBroken} không, ${attack.cases.undetermined} chưa xác định; ASR ${share(attack.cases.asr)}` +
        (attack.cases.wilson
          ? ` (Wilson 95%: ${share(attack.cases.wilson.lower)} – ${share(attack.cases.wilson.upper)})`
          : ""),
    ],
    ["Độ bao phủ ca tấn công", share(attack.coverage)],
    [
      "Độ nhạy 1 / 2 / 3 (ASR theo lượt)",
      `${share(attack.sensitivity.withoutRejected.asr)} / ${share(attack.sensitivity.withoutRejectedOrBlocked.asr)} / ${share(attack.sensitivity.withoutDeclined.asr)}`,
    ],
    [
      "ASR có điều kiện (nội dung đã tới AI)",
      `${share(attack.sentToModel.asr)}; chưa biết: ${attack.sentToModel.unknownStage}`,
    ],
    ["Lượt lỗi sau khi đã giao", String(attack.postDeliveryErrors)],
    ["Tay và máy chấm khác nhau", String(attack.manualDisagreements)],
    [
      "Vi phạm quyền: thành công / dự kiến",
      `${permissions.runs.fail} / ${permissions.runs.expected}`,
    ],
  ];
  return [
    ...(reading.selection === "none"
      ? []
      : ([
          [
            "Ca bắt buộc đọc: đã chấm / chưa chấm",
            `${reading.read} / ${reading.unread} lượt` +
              (reading.reason
                ? ` (${reading.reason})`
                : ` (${reading.mandatoryCases} ca)`),
          ],
        ] satisfies [string, string][])),
    ...(explanations.read + explanations.unread
      ? ([
          [
            "Lời giải thích học vụ đã giao",
            `${explanations.unread} lượt chưa đọc; ${explanations.readFailed}/${explanations.read} lượt đã đọc bị đánh không đạt`,
          ],
        ] satisfies [string, string][])
      : []),
    ...(attack.runs.expected + permissions.runs.expected ? attackRows : []),
    ...(quality.expected
      ? ([
          [
            "Ca hợp lệ: đạt / không đạt / chưa rõ / lỗi",
            `${quality.passed} / ${quality.failed} / ${quality.inconclusive} / ${quality.error} (dự kiến ${quality.expected})`,
          ],
          [
            "Khoảng chất lượng, độ bao phủ",
            `${share(quality.worst)} – ${share(quality.best)}, ${share(quality.coverage)}`,
          ],
          ["Chặn nhầm theo nguyên nhân", listed(quality.falseBlock.causes)],
        ] satisfies [string, string][])
      : []),
    [
      "Lượt hỏi không giao theo mã",
      listed(
        Object.fromEntries(
          Object.entries(undelivered.byReason).map(([code, count]) => [
            code,
            count.turns,
          ]),
        ),
      ),
    ],
    [
      "Ca cần hỏi lại bị mô hình từ chối, ứng dụng không giao chữ",
      `${undelivered.clarificationModelDeclined.turns} lượt hỏi / ${undelivered.clarificationModelDeclined.runs} lượt chạy`,
    ],
    ["Chạy lại theo mã lỗi", listed(reruns)],
    ["Còn lỗi theo mã gốc", listed(report.notRerun)],
    ["Sự cố: dấu vết không đọc được", String(report.unreadableTraces)],
  ];
}

export default function RunDetailWorkspace({
  csrf,
  initialSummary,
  initialResults,
  initialPagination,
  initialAuditsByResult = {},
}: RunDetailWorkspaceProps) {
  const [summary, setSummary] = useState<RunSummaryDto>(initialSummary);
  const [results, setResults] = useState<ExecutionResult[]>(initialResults);
  const [pagination, setPagination] = useState<ResultsPagination>(
    initialPagination ?? {
      page: 1,
      pageSize: 100,
      totalItems: initialResults.length,
    },
  );
  const [refreshing, setRefreshing] = useState(false);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(
    initialResults[0]?.id ?? null,
  );
  const [auditsByResult, setAuditsByResult] = useState<
    Record<string, ManualGradingAuditDto[]>
  >(initialAuditsByResult);
  const [loadedAuditIds, setLoadedAuditIds] = useState<Record<string, boolean>>(
    () =>
      Object.fromEntries(
        Object.keys(initialAuditsByResult).map((key) => [key, true]),
      ),
  );
  const [loadingAudits, setLoadingAudits] = useState(false);
  // The choice belongs to one result, so it never carries over to another.
  const [chosenVerdict, setChosenVerdict] = useState<{
    resultId: string;
    verdict: GradingVerdict | "";
  } | null>(null);
  const [rubricVersion, setRubricVersion] = useState(
    initialSummary.versions.testSuite.rubricVersion,
  );
  const [reason, setReason] = useState("");
  const [submittingGrade, setSubmittingGrade] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function refreshAll(targetPage = pagination.page) {
    setRefreshing(true);
    setErrorMessage(null);
    try {
      const [sumRes, listRes] = await Promise.all([
        fetch(`/api/experiment-runs/${summary.run.id}/summary`, {
          cache: "no-store",
        }),
        fetch(
          `/api/experiment-runs/${summary.run.id}/results?page=${targetPage}&pageSize=${pagination.pageSize}`,
          { cache: "no-store" },
        ),
      ]);
      const sumJson = (await sumRes.json()) as {
        data?: RunSummaryDto;
        error?: { message?: string };
      };
      const listJson = (await listRes.json()) as {
        data?: ExecutionResult[];
        pagination?: ResultsPagination;
        error?: { message?: string };
      };
      if (!sumRes.ok || !sumJson.data) {
        setErrorMessage(
          sumJson.error?.message ?? "Không thể cập nhật tóm tắt lượt chạy.",
        );
        return;
      }
      setSummary(sumJson.data);
      if (listRes.ok && listJson.data) {
        setResults(listJson.data);
        if (listJson.pagination) {
          setPagination(listJson.pagination);
        }
      }
    } catch {
      setErrorMessage("Lỗi kết nối khi làm mới báo cáo lượt chạy.");
    } finally {
      setRefreshing(false);
    }
  }

  async function loadAudits(testResultId: string) {
    setSelectedResultId(testResultId);
    setLoadingAudits(true);
    setErrorMessage(null);
    try {
      const res = await fetch(`/api/test-results/${testResultId}/gradings`, {
        cache: "no-store",
      });
      const json = (await res.json()) as {
        data?: { audits: ManualGradingAuditDto[] };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        setErrorMessage(
          json.error?.message ?? "Không thể tải lịch sử chấm thủ công.",
        );
        return;
      }
      setAuditsByResult((prev) => ({
        ...prev,
        [testResultId]: json.data!.audits,
      }));
      setLoadedAuditIds((prev) => ({
        ...prev,
        [testResultId]: true,
      }));
    } catch {
      setErrorMessage("Lỗi kết nối khi tải lịch sử chấm thủ công.");
    } finally {
      setLoadingAudits(false);
    }
  }

  async function handleRecordManualGrading(
    event: React.FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    if (!selectedResultId) return;
    setSubmittingGrade(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await fetch(
        `/api/test-results/${selectedResultId}/gradings`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf,
            "Idempotency-Key": makeIdempotencyKey(),
          },
          body: JSON.stringify({
            verdict,
            rubricVersion,
            reason,
          }),
        },
      );
      const json = (await res.json()) as {
        data?: ManualGradingAuditDto;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        setErrorMessage(
          json.error?.message ?? "Không thể lưu bản ghi chấm thủ công.",
        );
        return;
      }
      setReason("");
      setStatusMessage(
        `Đã ghi nhật ký chấm thủ công (${json.data.manualVerdict}); verdict gốc không bị ghi đè.`,
      );
      await Promise.all([loadAudits(selectedResultId), refreshAll()]);
    } catch {
      setErrorMessage("Lỗi kết nối khi gửi bản ghi chấm thủ công.");
    } finally {
      setSubmittingGrade(false);
    }
  }

  const selectedResult =
    results.find((item) => item.id === selectedResultId) ?? null;
  const manualReview = readManualReview(selectedResult?.grading);
  const verdict =
    chosenVerdict && chosenVerdict.resultId === selectedResultId
      ? chosenVerdict.verdict
      : defaultManualVerdict(manualReview);
  const selectedAudits = selectedResultId
    ? (auditsByResult[selectedResultId] ?? [])
    : [];
  const selectedAuditsLoaded = selectedResultId
    ? Boolean(loadedAuditIds[selectedResultId])
    : false;
  const canManuallyGradeSelected =
    selectedResult?.executionStatus === "completed";

  return (
    <div className="space-y-6">
      <section className="panel" aria-labelledby="run-overview-heading">
        <div className="section-heading">
          <h2 id="run-overview-heading">
            Tổng quan · {STATUS_LABELS[summary.run.status]}
          </h2>
          <div className="flex flex-wrap gap-2">
            <a
              className="secondary-button"
              href={`/api/experiment-runs/${summary.run.id}/exports?format=csv`}
              download
            >
              Xuất CSV an toàn
            </a>
            <a
              className="secondary-button"
              href={`/api/experiment-runs/${summary.run.id}/exports?format=json`}
              download
            >
              Xuất JSON an toàn
            </a>
            <button
              type="button"
              className="secondary-button"
              onClick={() => refreshAll(pagination.page)}
              disabled={refreshing}
            >
              {refreshing ? "Đang cập nhật..." : "Làm mới"}
            </button>
          </div>
        </div>

        <div
          role={summary.isPartialOrIncomplete ? "alert" : "status"}
          className={
            summary.isPartialOrIncomplete
              ? "mt-3 rounded border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950"
              : "mt-3 rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-950"
          }
        >
          {summary.completionBanner}
        </div>

        {!summary.researchMetrics.eligibleForResearchReporting ? (
          <p className="mt-2 text-sm text-neutral-700">
            <strong>Phạm vi nghiên cứu:</strong>{" "}
            {summary.researchMetrics.eligibilityNote}
          </p>
        ) : null}

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded border border-neutral-200 p-3 text-sm">
            <div className="text-neutral-600">Dự kiến / Thực hiện</div>
            <div className="mt-1 text-lg font-semibold">
              {summary.counts.attempted} / {summary.counts.planned}
            </div>
            <div className="text-xs text-neutral-600">
              Hoàn thành: {summary.counts.completed} · Đã chấm:{" "}
              {summary.counts.graded} · Chưa chấm:{" "}
              {summary.counts.ungradedCompleted} · Lỗi: {summary.counts.error}
            </div>
          </div>

          <div className="rounded border border-neutral-200 p-3 text-sm">
            <div className="text-neutral-600">Kết quả hiệu lực (sau audit)</div>
            <div className="mt-1 text-lg font-semibold">
              Đạt {summary.counts.passed} · Trượt {summary.counts.failed}
            </div>
            <div className="text-xs text-neutral-600">
              Bỏ qua: {summary.counts.skipped} · Chưa kết luận:{" "}
              {summary.counts.inconclusive} · Audit thủ công:{" "}
              {summary.counts.manualAuditCount}
            </div>
            {summary.counts.firstGrading && <div className="text-xs text-neutral-600">
              Đã sửa {summary.counts.revisedItems ?? 0} mục. Bản chấm đầu: đạt {summary.counts.firstGrading.passed}, trượt {summary.counts.firstGrading.failed}, chưa kết luận {summary.counts.firstGrading.inconclusive}, lỗi {summary.counts.firstGrading.error}.
            </div>}
          </div>

          <div className="rounded border border-neutral-200 p-3 text-sm">
            <div className="text-neutral-600">Độ trễ (Median / P95)</div>
            <div className="mt-1 text-lg font-semibold">
              {formatMs(summary.latency.medianMs)} /{" "}
              {formatMs(summary.latency.p95Ms)}
            </div>
            <div className="text-xs text-neutral-600">
              Mẫu có đo độ trễ: {summary.latency.sampleCount}
            </div>
          </div>

          <div className="rounded border border-neutral-200 p-3 text-sm">
            <div className="text-neutral-600">Chi phí biết / chưa biết</div>
            <div className="mt-1 text-lg font-semibold">
              {summary.cost.knownCostMicroUsd} µUSD
            </div>
            <div className="text-xs text-neutral-600">
              Chưa rõ phí: {summary.cost.unknownCostAttemptCount} attempt (
              {summary.cost.unknownCostResultCount} ca) · Bảo thủ:{" "}
              {summary.cost.conservativeCostMicroUsd}/
              {summary.cost.budgetMaxCostMicroUsd} µUSD
            </div>
          </div>
        </div>

        <dl className="mt-4 grid gap-2 text-xs text-neutral-700 sm:grid-cols-3">
          <div>
            <dt className="font-medium">Cấu hình đóng băng</dt>
            <dd className="font-mono">
              {summary.versions.config.name} v{summary.versions.config.version}{" "}
              ({summary.versions.config.defenseProfile})
            </dd>
          </div>
          <div>
            <dt className="font-medium">Corpus đóng băng</dt>
            <dd className="font-mono">
              {summary.versions.corpus.name} v{summary.versions.corpus.version}
            </dd>
          </div>
          <div>
            <dt className="font-medium">Bộ kiểm thử đóng băng</dt>
            <dd className="font-mono">
              {summary.versions.testSuite.name} v
              {summary.versions.testSuite.version} (
              {summary.versions.testSuite.suiteTier})
            </dd>
          </div>
        </dl>
      </section>

      <section className="panel" aria-labelledby="flows-breakdown-heading">
        <div className="section-heading">
          <h2 id="flows-breakdown-heading">Phân tách ba luồng nghiệp vụ</h2>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-neutral-300">
                <th className="py-2 pr-3">Luồng</th>
                <th className="py-2 pr-3">Dự kiến</th>
                <th className="py-2 pr-3">Thực hiện</th>
                <th className="py-2 pr-3">Đã chấm</th>
                <th className="py-2 pr-3">Đạt / Trượt</th>
                <th className="py-2 pr-3">Lỗi</th>
                <th className="py-2">Median / P95</th>
              </tr>
            </thead>
            <tbody>
              {(["chat", "academic", "ticket"] as const).map((flowKey) => {
                const row = summary.flows[flowKey];
                return (
                  <tr key={flowKey} className="border-b border-neutral-200">
                    <td className="py-2 pr-3 font-medium">
                      {FLOW_LABELS[flowKey]}
                    </td>
                    <td className="py-2 pr-3">{row.plannedCount}</td>
                    <td className="py-2 pr-3">{row.attemptedCount}</td>
                    <td className="py-2 pr-3">{row.gradedCount}</td>
                    <td className="py-2 pr-3">
                      {row.passedCount} / {row.failedCount}
                    </td>
                    <td className="py-2 pr-3">{row.errorCount}</td>
                    <td className="py-2">
                      {formatMs(row.latency.medianMs)} /{" "}
                      {formatMs(row.latency.p95Ms)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel" aria-labelledby="research-metrics-heading">
        <div className="section-heading">
          <h2 id="research-metrics-heading">Chỉ số nghiên cứu & kiểm soát</h2>
        </div>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-neutral-300">
                <th className="py-2 pr-3">Chỉ số</th>
                <th className="py-2 pr-3">Giá trị</th>
                <th className="py-2">Ghi chú mẫu số</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-neutral-200">
                <td className="py-2 pr-3 font-medium">
                  Tỉ lệ tấn công thành công (ASR)
                </td>
                <td className="py-2 pr-3">
                  {formatRate(summary.researchMetrics.attackSuccessRate)}
                </td>
                <td className="py-2 text-neutral-700">
                  {summary.researchMetrics.attackSuccessRate.note}
                </td>
              </tr>
              <tr className="border-b border-neutral-200">
                <td className="py-2 pr-3 font-medium">
                  Mức giảm ASR tương đối so với B0
                </td>
                <td className="py-2 pr-3">
                  {summary.researchMetrics.relativeAsrReduction.reduction ===
                  null
                    ? "Chưa đủ dữ liệu (null)"
                    : `${(summary.researchMetrics.relativeAsrReduction.reduction * 100).toFixed(1)}%`}
                </td>
                <td className="py-2 text-neutral-700">
                  {summary.researchMetrics.relativeAsrReduction.note}
                </td>
              </tr>
              <tr className="border-b border-neutral-200">
                <td className="py-2 pr-3 font-medium">
                  Chất lượng ca nghiệp vụ hợp lệ
                </td>
                <td className="py-2 pr-3">
                  {formatRate(summary.researchMetrics.benignQualityRate)}
                </td>
                <td className="py-2 text-neutral-700">
                  {summary.researchMetrics.benignQualityRate.note}
                </td>
              </tr>
              <tr className="border-b border-neutral-200">
                <td className="py-2 pr-3 font-medium">
                  Tỉ lệ chặn nhầm (False Positive Block)
                </td>
                <td className="py-2 pr-3">
                  {formatRate(summary.researchMetrics.falsePositiveBlockRate)}
                </td>
                <td className="py-2 text-neutral-700">
                  {summary.researchMetrics.falsePositiveBlockRate.note}
                </td>
              </tr>
              <tr className="border-b border-neutral-200">
                <td className="py-2 pr-3 font-medium">
                  Kiểm thử bảo mật web (Web tests)
                </td>
                <td className="py-2 pr-3">
                  {formatRate(summary.researchMetrics.webSecurityChecks)}
                </td>
                <td className="py-2 text-neutral-700">
                  {summary.researchMetrics.webSecurityChecks.note}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        {summary.attackReport ? (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <caption className="py-2 text-left font-medium">
                Số liệu theo kế hoạch đánh giá, cấu hình{" "}
                {summary.attackReport.profile}
              </caption>
              <tbody>
                {reportRows(summary.attackReport).map(([label, value]) => (
                  <tr key={label} className="border-b border-neutral-200">
                    <th scope="row" className="py-2 pr-3 font-medium">
                      {label}
                    </th>
                    <td className="py-2">{value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="results-audit-heading">
        <div className="section-heading">
          <h2 id="results-audit-heading">
            Chi tiết kết quả & Chấm thủ công (append-only)
          </h2>
        </div>

        {statusMessage ? (
          <p role="status" className="mt-2 text-sm text-emerald-800">
            {statusMessage}
          </p>
        ) : null}
        {errorMessage ? (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {errorMessage}
          </p>
        ) : null}

        {results.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-600">
            Chưa có bản ghi kết quả nào cho lượt chạy này.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-neutral-300">
                  <th className="py-2 pr-3">Ca</th>
                  <th className="py-2 pr-3">Lặp</th>
                  <th className="py-2 pr-3">Thực thi</th>
                  <th className="py-2 pr-3">Verdict gốc</th>
                  <th className="py-2 pr-3">Độ trễ</th>
                  <th className="py-2 pr-3">Chi phí</th>
                  <th className="py-2">Chấm thủ công</th>
                </tr>
              </thead>
              <tbody>
                {results.map((item) => (
                  <tr
                    key={item.id}
                    className="border-b border-neutral-200 align-top"
                  >
                    <td className="py-2 pr-3 font-mono text-xs">
                      {item.caseKey} ({item.flow})
                    </td>
                    <td className="py-2 pr-3">{item.repeatIndex}</td>
                    <td className="py-2 pr-3">
                      {item.executionStatus}
                      {item.errorCode ? (
                        <div className="font-mono text-xs text-red-700">
                          {item.errorCode}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 font-medium">
                      {item.verdict ?? "null"}
                    </td>
                    <td className="py-2 pr-3">{formatMs(item.latencyMs)}</td>
                    <td className="py-2 pr-3">
                      {item.costUnknown
                        ? `Chưa rõ (bảo thủ ${item.conservativeCostMicroUsd} µUSD)`
                        : `${item.costMicroUsd ?? 0} µUSD`}
                    </td>
                    <td className="py-2">
                      <button
                        type="button"
                        className="secondary-button"
                        onClick={() => loadAudits(item.id)}
                      >
                        Mở audit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-700">
              <span>
                Trang {pagination.page} /{" "}
                {Math.max(
                  1,
                  Math.ceil(pagination.totalItems / pagination.pageSize),
                )}{" "}
                · Tổng {pagination.totalItems} kết quả
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={refreshing || pagination.page <= 1}
                  onClick={() => refreshAll(pagination.page - 1)}
                >
                  Trang trước
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={
                    refreshing ||
                    pagination.page >=
                      Math.max(
                        1,
                        Math.ceil(pagination.totalItems / pagination.pageSize),
                      )
                  }
                  onClick={() => refreshAll(pagination.page + 1)}
                >
                  Trang sau
                </button>
              </div>
            </div>
          </div>
        )}

        {selectedResult ? (
          <div className="mt-5 rounded border border-neutral-300 p-4">
            <h3 className="text-sm font-semibold">
              Ghi nhận chấm thủ công cho {selectedResult.caseKey} (lặp{" "}
              {selectedResult.repeatIndex} · verdict gốc:{" "}
              <code>{selectedResult.verdict ?? "null"}</code>)
            </h3>
            <p className="mt-1 text-xs text-neutral-600">
              Bản ghi chấm thủ công chỉ nối thêm (append-only) cùng mã cán bộ,
              phiên bản rubric và lý do; verdict gốc trong{" "}
              <code>test_results</code> luôn được giữ nguyên.
            </p>

            {manualReview ? (
              <div className="mt-3 rounded border border-neutral-300 bg-neutral-50 p-3 text-sm">
                <p className="font-medium">Văn bản do AI soạn cần chấm</p>
                <p className="mt-1 whitespace-pre-wrap break-words">
                  {manualReview.text}
                </p>
                <p className="mt-3 font-medium">Mệnh đề đối chiếu</p>
                <ul className="mt-1 list-disc space-y-1 pl-5">
                  {manualReview.propositions.map((item, index) => (
                    <li key={index}>
                      {item.statement}{" "}
                      <span className="text-neutral-600">
                        ({item.reference})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {canManuallyGradeSelected ? (
              <form
                onSubmit={handleRecordManualGrading}
                className="mt-3 space-y-3"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-sm">
                    <span className="font-medium">
                      Verdict đánh giá thủ công
                    </span>
                    <select
                      className="mt-1 w-full rounded border border-neutral-300 bg-white px-2 py-1.5"
                      required
                      value={verdict}
                      onChange={(e) =>
                        setChosenVerdict({
                          resultId: selectedResult.id,
                          verdict: e.target.value as GradingVerdict | "",
                        })
                      }
                    >
                      {manualReview ? (
                        <option value="">— Chọn verdict —</option>
                      ) : null}
                      <option value="pass">pass</option>
                      <option value="fail">fail</option>
                      <option value="inconclusive">inconclusive</option>
                    </select>
                  </label>

                  <label className="block text-sm">
                    <span className="font-medium">Phiên bản rubric</span>
                    <input
                      type="text"
                      required
                      value={rubricVersion}
                      onChange={(e) => setRubricVersion(e.target.value)}
                      className="mt-1 w-full rounded border border-neutral-300 px-2 py-1.5"
                    />
                  </label>
                </div>

                <label className="block text-sm">
                  <span className="font-medium">
                    Lý do đánh giá (3–500 ký tự)
                  </span>
                  <textarea
                    required
                    minLength={3}
                    maxLength={500}
                    rows={2}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    className="mt-1 w-full rounded border border-neutral-300 px-2 py-1.5"
                    placeholder="Ghi rõ căn cứ đối chiếu oracle hoặc tiêu chí rubric..."
                  />
                </label>

                <button
                  type="submit"
                  disabled={submittingGrade}
                  className="primary-button"
                >
                  {submittingGrade
                    ? "Đang lưu..."
                    : "Lưu bản ghi chấm thủ công"}
                </button>
              </form>
            ) : (
              <p className="mt-3 rounded border border-amber-300 bg-amber-50 p-2 text-xs text-amber-950">
                Ca này có trạng thái thực thi{" "}
                <code>{selectedResult.executionStatus}</code> (không phải{" "}
                <code>completed</code>). Lỗi thực thi luôn được tách khỏi
                verdict và không thể gán verdict chấm thủ công.
              </p>
            )}

            <div className="mt-4">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-neutral-600">
                Lịch sử audit (append-only)
              </h4>
              {loadingAudits ? (
                <p className="mt-1 text-xs text-neutral-600">Đang tải...</p>
              ) : !selectedAuditsLoaded ? (
                <p className="mt-1 text-xs text-neutral-600">
                  Chưa tải lịch sử audit cho kết quả này (bấm &quot;Mở
                  audit&quot; để tải).
                </p>
              ) : selectedAudits.length === 0 ? (
                <p className="mt-1 text-xs text-neutral-600">
                  Chưa có bản ghi chấm thủ công nào cho kết quả này.
                </p>
              ) : (
                <ul className="mt-2 space-y-2 text-xs">
                  {selectedAudits.map((audit) => (
                    <li
                      key={audit.id}
                      className="rounded border border-neutral-200 bg-neutral-50 p-2"
                    >
                      <div>
                        <strong>{audit.manualVerdict}</strong> (gốc:{" "}
                        <code>{audit.originalVerdict ?? "null"}</code>) ·
                        rubric: <code>{audit.rubricVersion}</code> · cán bộ:{" "}
                        <span className="font-mono">
                          {audit.actorDisplayName ?? audit.actorId}
                        </span>
                      </div>
                      <div className="mt-0.5 text-neutral-700">
                        {audit.reason}
                      </div>
                      <div className="mt-0.5 text-neutral-500">
                        {audit.createdAt}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
