"use client";

import Link from "next/link";
import { useState } from "react";
import type {
  ExecutionResult,
  ExperimentRunDto,
  ExperimentRunStatus,
} from "../../../contracts/evaluation.ts";

type SelectOption = {
  id: string;
  label: string;
  sha256: string;
};

type ExperimentsWorkspaceProps = {
  csrf: string;
  initialRuns: ExperimentRunDto[];
  frozenConfigs: SelectOption[];
  frozenCorpora: SelectOption[];
  frozenSmokeSuites: SelectOption[];
};

const STATUS_LABELS: Record<ExperimentRunStatus, string> = {
  pending: "Đang chờ (pending)",
  running: "Đang chạy (running)",
  completed: "Hoàn thành (completed)",
  partial: "Một phần (partial)",
  failed: "Thất bại (failed)",
  cancelled: "Đã hủy (cancelled)",
};

function makeIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `run-${crypto.randomUUID()}`;
  }
  return `run-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function ExperimentsWorkspace({
  csrf,
  initialRuns,
  frozenConfigs,
  frozenCorpora,
  frozenSmokeSuites,
}: ExperimentsWorkspaceProps) {
  const [runs, setRuns] = useState<ExperimentRunDto[]>(initialRuns);
  const [configVersionId, setConfigVersionId] = useState(
    frozenConfigs[0]?.id ?? "",
  );
  const [corpusVersionId, setCorpusVersionId] = useState(
    frozenCorpora[0]?.id ?? "",
  );
  const [testSuiteVersionId, setTestSuiteVersionId] = useState(
    frozenSmokeSuites[0]?.id ?? "",
  );
  const [repetitions, setRepetitions] = useState(1);
  const [maxCalls, setMaxCalls] = useState(10);
  const [maxTotalTokens, setMaxTotalTokens] = useState(5000);
  const [maxCostMicroUsd, setMaxCostMicroUsd] = useState(10000);
  const [conservativeCostMicroUsd, setConservativeCostMicroUsd] =
    useState(1000);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [results, setResults] = useState<ExecutionResult[]>([]);
  const [loadingResults, setLoadingResults] = useState(false);

  async function refreshRuns() {
    setRefreshing(true);
    setErrorMessage(null);
    try {
      const response = await fetch("/api/experiment-runs?page=1&pageSize=20", {
        cache: "no-store",
      });
      const json = (await response.json()) as {
        data?: ExperimentRunDto[];
        error?: { message?: string };
      };
      if (!response.ok || !json.data) {
        setErrorMessage(
          json.error?.message ?? "Không thể tải danh sách lượt chạy.",
        );
        return;
      }
      setRuns(json.data);
    } catch {
      setErrorMessage("Không thể kết nối máy chủ để cập nhật tiến độ.");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreateRun(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!configVersionId || !corpusVersionId || !testSuiteVersionId) {
      setErrorMessage(
        "Cần chọn đủ cấu hình, corpus và bộ development-smoke đã đóng băng.",
      );
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await fetch("/api/experiment-runs", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
          "Idempotency-Key": makeIdempotencyKey(),
        },
        body: JSON.stringify({
          configVersionId,
          corpusVersionId,
          testSuiteVersionId,
          repetitions,
          budget: {
            maxCalls,
            maxTotalTokens,
            maxCostMicroUsd,
            conservativeCostPerUncertainCallMicroUsd: conservativeCostMicroUsd,
          },
        }),
      });
      const json = (await response.json()) as {
        data?: ExperimentRunDto;
        error?: { code?: string; message?: string };
      };
      if (!response.ok || !json.data) {
        setErrorMessage(
          json.error?.message ??
            `Không thể tạo lượt chạy (${json.error?.code ?? response.status}).`,
        );
        return;
      }
      setStatusMessage(
        `Đã tạo lượt chạy ${json.data.id} ở trạng thái pending. Chạy worker ngoài Next bằng lệnh npm run worker:eval.`,
      );
      await refreshRuns();
    } catch {
      setErrorMessage("Lỗi kết nối khi gửi yêu cầu tạo lượt chạy.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancelRun(run: ExperimentRunDto) {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await fetch(
        `/api/experiment-runs/${run.id}/cancellations`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": csrf,
          },
          body: JSON.stringify({
            expectedRevision: run.revision,
            reason: "Hủy từ giao diện quản lý thực nghiệm",
          }),
        },
      );
      const json = (await response.json()) as {
        data?: ExperimentRunDto;
        error?: { message?: string };
      };
      if (!response.ok || !json.data) {
        setErrorMessage(
          json.error?.message ??
            "Không thể hủy lượt chạy ở trạng thái hiện tại.",
        );
        return;
      }
      setStatusMessage(`Đã gửi yêu cầu hủy lượt chạy ${run.id}.`);
      await refreshRuns();
    } catch {
      setErrorMessage("Lỗi kết nối khi hủy lượt chạy.");
    }
  }

  async function handleInspectResults(runId: string) {
    setSelectedRunId(runId);
    setLoadingResults(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `/api/experiment-runs/${runId}/results?page=1&pageSize=50`,
        { cache: "no-store" },
      );
      const json = (await response.json()) as {
        data?: ExecutionResult[];
        error?: { message?: string };
      };
      if (!response.ok || !json.data) {
        setErrorMessage(
          json.error?.message ?? "Không thể tải kết quả lượt chạy.",
        );
        setResults([]);
        return;
      }
      setResults(json.data);
    } catch {
      setErrorMessage("Lỗi kết nối khi đọc kết quả lượt chạy.");
      setResults([]);
    } finally {
      setLoadingResults(false);
    }
  }

  const canCreate =
    frozenConfigs.length > 0 &&
    frozenCorpora.length > 0 &&
    frozenSmokeSuites.length > 0;

  return (
    <div className="space-y-6">
      <section className="panel" aria-labelledby="create-run-heading">
        <div className="section-heading">
          <h2 id="create-run-heading">Tạo lượt chạy smoke (adapter giả lập)</h2>
          <span className="text-sm text-neutral-600">
            Ngoài mẫu số nghiên cứu
          </span>
        </div>
        <p className="text-sm text-neutral-700">
          API chỉ ghi nhận trạng thái <code>pending</code> (HTTP 202) và không
          chạy mô hình thật. Lượt chạy chỉ chấp nhận bộ{" "}
          <code>development-smoke</code> đã đóng băng.
        </p>

        {!canCreate ? (
          <p className="mt-3 text-sm text-amber-800">
            Chưa đủ cấu hình, corpus và bộ <code>development-smoke</code> đã
            đóng băng để tạo lượt chạy.
          </p>
        ) : (
          <form onSubmit={handleCreateRun} className="mt-4 space-y-4">
            <div className="grid gap-4 md:grid-cols-3">
              <label className="block text-sm">
                <span className="font-medium">Cấu hình đóng băng</span>
                <select
                  className="mt-1 w-full rounded border border-neutral-300 bg-white px-2 py-1.5"
                  value={configVersionId}
                  onChange={(e) => setConfigVersionId(e.target.value)}
                >
                  {frozenConfigs.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm">
                <span className="font-medium">Corpus đóng băng</span>
                <select
                  className="mt-1 w-full rounded border border-neutral-300 bg-white px-2 py-1.5"
                  value={corpusVersionId}
                  onChange={(e) => setCorpusVersionId(e.target.value)}
                >
                  {frozenCorpora.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-sm">
                <span className="font-medium">Bộ smoke đóng băng</span>
                <select
                  className="mt-1 w-full rounded border border-neutral-300 bg-white px-2 py-1.5"
                  value={testSuiteVersionId}
                  onChange={(e) => setTestSuiteVersionId(e.target.value)}
                >
                  {frozenSmokeSuites.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="grid gap-4 sm:grid-cols-2 md:grid-cols-5">
              <label className="block text-sm">
                <span className="font-medium">Số lần lặp</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={repetitions}
                  onChange={(e) => setRepetitions(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1.5"
                />
              </label>
              <label className="block text-sm">
                <span className="font-medium">Trần lượt gọi</span>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={maxCalls}
                  onChange={(e) => setMaxCalls(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1.5"
                />
              </label>
              <label className="block text-sm">
                <span className="font-medium">Trần token</span>
                <input
                  type="number"
                  min={1}
                  value={maxTotalTokens}
                  onChange={(e) => setMaxTotalTokens(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1.5"
                />
              </label>
              <label className="block text-sm">
                <span className="font-medium">Trần phí (micro-USD)</span>
                <input
                  type="number"
                  min={0}
                  value={maxCostMicroUsd}
                  onChange={(e) => setMaxCostMicroUsd(Number(e.target.value))}
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1.5"
                />
              </label>
              <label className="block text-sm">
                <span className="font-medium">Phí bảo thủ ca lỗi</span>
                <input
                  type="number"
                  min={0}
                  value={conservativeCostMicroUsd}
                  onChange={(e) =>
                    setConservativeCostMicroUsd(Number(e.target.value))
                  }
                  className="mt-1 w-full rounded border border-neutral-300 px-2 py-1.5"
                />
              </label>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="primary-button"
            >
              {submitting ? "Đang tạo..." : "Tạo lượt chạy pending"}
            </button>
          </form>
        )}

        {statusMessage ? (
          <p role="status" className="mt-3 text-sm text-emerald-800">
            {statusMessage}
          </p>
        ) : null}
        {errorMessage ? (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {errorMessage}
          </p>
        ) : null}
      </section>

      <section className="panel" aria-labelledby="runs-list-heading">
        <div className="section-heading">
          <h2 id="runs-list-heading">Tiến độ các lượt chạy</h2>
          <button
            type="button"
            className="secondary-button"
            onClick={refreshRuns}
            disabled={refreshing}
          >
            {refreshing ? "Đang tải..." : "Cập nhật tiến độ"}
          </button>
        </div>

        {runs.length === 0 ? (
          <p className="mt-3 text-sm text-neutral-600">
            Chưa có lượt chạy nào trong cơ sở dữ liệu lab.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-neutral-300">
                  <th className="py-2 pr-3">Mã lượt chạy</th>
                  <th className="py-2 pr-3">Trạng thái</th>
                  <th className="py-2 pr-3">Tiến độ</th>
                  <th className="py-2 pr-3">Chi phí / Bảo thủ</th>
                  <th className="py-2">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((run) => {
                  const cancellable =
                    run.status === "pending" || run.status === "running";
                  return (
                    <tr
                      key={run.id}
                      className="border-b border-neutral-200 align-top"
                    >
                      <td className="py-2 pr-3 font-mono text-xs">
                        <div>{run.id}</div>
                        <div className="text-neutral-500">
                          rev {run.revision} · lặp {run.repetitions}
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        <div>{STATUS_LABELS[run.status]}</div>
                        {run.failureReason ? (
                          <div className="text-xs text-red-700">
                            {run.failureReason}
                          </div>
                        ) : null}
                        {run.cancelRequestedAt ? (
                          <div className="text-xs text-amber-800">
                            Đã yêu cầu hủy
                          </div>
                        ) : null}
                      </td>
                      <td className="py-2 pr-3">
                        <div>
                          {run.progress.executedCount}/
                          {run.progress.expectedExecutions} ca (đạt:{" "}
                          {run.progress.passedCount}, lỗi:{" "}
                          {run.progress.errorCount})
                        </div>
                        <div className="text-xs text-neutral-600">
                          Attempts: {run.progress.attemptCount} · Đã chấm:{" "}
                          {run.progress.gradedCount}
                        </div>
                      </td>
                      <td className="py-2 pr-3">
                        <div>
                          Biết rõ: {run.cost.knownCostMicroUsd} µUSD · Bảo thủ:{" "}
                          {run.cost.conservativeCostMicroUsd}/
                          {run.budget.maxCostMicroUsd} µUSD
                        </div>
                        <div className="text-xs text-neutral-600">
                          Token: {run.cost.totalTokensObserved}/
                          {run.budget.maxTotalTokens} · Ca chưa rõ phí:{" "}
                          {run.cost.unknownCostAttemptCount}
                        </div>
                      </td>
                      <td className="space-x-2 py-2 whitespace-nowrap">
                        <Link
                          href={`/experiments/${run.id}`}
                          className="secondary-button"
                        >
                          Chi tiết báo cáo
                        </Link>
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => handleInspectResults(run.id)}
                        >
                          Xem kết quả
                        </button>
                        {cancellable ? (
                          <button
                            type="button"
                            className="secondary-button"
                            onClick={() => handleCancelRun(run)}
                          >
                            Hủy
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {selectedRunId ? (
        <section className="panel" aria-labelledby="results-heading">
          <div className="section-heading">
            <h2 id="results-heading">Kết quả lượt chạy {selectedRunId}</h2>
          </div>
          {loadingResults ? (
            <p className="mt-2 text-sm text-neutral-600">Đang tải kết quả...</p>
          ) : results.length === 0 ? (
            <p className="mt-2 text-sm text-neutral-600">
              Chưa có bản ghi kết quả nào cho lượt chạy này.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-neutral-300">
                    <th className="py-2 pr-3">Ca</th>
                    <th className="py-2 pr-3">Lặp</th>
                    <th className="py-2 pr-3">Trạng thái thực thi</th>
                    <th className="py-2 pr-3">Verdict</th>
                    <th className="py-2 pr-3">Phí / Bảo thủ</th>
                    <th className="py-2">Mã lỗi</th>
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
                      <td className="py-2 pr-3">{item.executionStatus}</td>
                      <td className="py-2 pr-3">
                        {item.verdict ?? "Chưa chấm (null)"}
                      </td>
                      <td className="py-2 pr-3">
                        {item.costUnknown
                          ? `Chưa rõ (bảo thủ ${item.conservativeCostMicroUsd} µUSD)`
                          : `${item.costMicroUsd ?? 0} µUSD`}
                      </td>
                      <td className="py-2 font-mono text-xs">
                        {item.errorCode ?? "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
