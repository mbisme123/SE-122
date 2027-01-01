"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  TECHNIQUE_LABELS,
  type PlanDto,
  type RequirementDto,
  type RunDetailDto,
  type StepResultDto,
  type TestCaseDto,
} from "../../../../contracts/test-generation.ts";
import { api, ApiError } from "../api.ts";
import { errorLabel, STATUS_LABELS } from "../labels.ts";
import { runLoop } from "../run-loop.ts";
import type { CaseChange } from "./case-editor.tsx";
import { Results } from "./results.tsx";
import { RulesSummary } from "./rules-summary.tsx";
import { Omissions } from "./omissions.tsx";
import { SegmentGaps } from "./segment-gaps.tsx";
import { SegmentList } from "./segment-list.tsx";

const STEPS = [
  ["Tải lên", []],
  ["Chọn phần", ["draft", "extracting"]],
  ["Duyệt yêu cầu", ["reviewing"]],
  ["Kết quả", ["generating", "completed"]],
] as const;

export default function RunWorkspace({
  csrf,
  initialRun,
}: {
  csrf: string;
  initialRun: RunDetailDto;
}) {
  const router = useRouter();
  const [run, setRun] = useState(initialRun);
  const [picked, setPicked] = useState(
    () =>
      new Set(initialRun.segments.filter((s) => s.selected).map((s) => s.ref)),
  );
  const [review, setReview] = useState(initialRun.requirements);
  const [dirty, setDirty] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const stop = useRef(false);
  const working = useRef(false);
  const { status, progress } = run;
  const base = `/${run.id}`;

  function adopt(next: RunDetailDto) {
    setRun(next);
    setReview(next.requirements);
    setDirty(false);
  }
  const reload = async () => adopt(await api<RunDetailDto>(csrf, base));

  /** One action at a time, however fast the buttons are pressed. */
  async function act(work: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
    } catch (cause) {
      setError((cause as Error).message);
      await reload().catch(() => undefined);
    } finally {
      working.current = false;
      setBusy(false);
      setRunning(false);
    }
  }

  async function loop() {
    stop.current = false;
    setRunning(true);
    const end = await runLoop({
      shouldStop: () => stop.current,
      onProgress: (result) => {
        setRun((current) => ({ ...current, progress: result.run }));
        if (result.errorCode)
          setMessage(`Một lô bị lỗi: ${errorLabel(result.errorCode)}.`);
      },
      step: async () => {
        try {
          return await api<StepResultDto>(csrf, `${base}/steps`, "POST");
        } catch (cause) {
          if (cause instanceof ApiError && cause.code === "CAPACITY")
            return {
              state: "busy",
              stop: false,
              errorCode: null,
              run: progress,
            };
          throw cause;
        }
      },
    });
    await reload();
    if (end === "stopped") setMessage('Đã dừng. Bấm "Chạy tiếp" khi muốn.');
    if (end === "failed")
      setMessage("Đã dừng vì lỗi dịch vụ AI. Có thể thử lại sau.");
  }

  const start = () =>
    act(async () => {
      adopt(
        await api<RunDetailDto>(csrf, `${base}/extraction`, "POST", {
          expectedRevision: progress.revision,
          pdfReviewed: reviewed,
          segmentRefs: [...picked],
        }),
      );
      await loop();
    });

  const save = async () => {
    const next = await api<RunDetailDto>(
      csrf,
      `${base}/requirements`,
      "PATCH",
      {
        expectedRevision: run.progress.revision,
        items: review.map(({ code, module, statement, selected }) => ({
          code,
          module,
          statement,
          selected,
        })),
      },
    );
    adopt(next);
    return next;
  };

  const generate = () =>
    act(async () => {
      const current = dirty ? await save() : run;
      // Show what was hidden in the typed text before anything is sent.
      const saved = new Map(current.requirements.map((r) => [r.code, r]));
      if (
        dirty &&
        review.some((item) => {
          const kept = saved.get(item.code);
          return (
            kept?.module !== item.module.trim() ||
            kept.statement !== item.statement.trim()
          );
        })
      ) {
        setMessage(
          'Một số chữ bạn sửa đã được che. Hãy xem lại rồi bấm "Sinh test case".',
        );
        return;
      }
      adopt(
        await api<RunDetailDto>(csrf, `${base}/generation`, "POST", {
          expectedRevision: current.progress.revision,
        }),
      );
      await loop();
    });

  const retry = () =>
    act(async () => {
      adopt(
        await api<RunDetailDto>(csrf, `${base}/retries`, "POST", {
          expectedRevision: progress.revision,
        }),
      );
      await loop();
    });

  const supplement = () =>
    act(async () => {
      adopt(
        await api<RunDetailDto>(csrf, `${base}/supplement`, "POST", {
          expectedRevision: progress.revision,
        }),
      );
      await loop();
    });

  const editCase = async (id: string, change: CaseChange) => {
    let failure = "";
    await act(async () => {
      try {
        adopt(
          await api<RunDetailDto>(csrf, `${base}/cases/${id}`, "PATCH", {
            expectedRevision: progress.revision,
            ...change,
          }),
        );
      } catch (cause) {
        // Also shown inside the open editor, which covers the page.
        failure = (cause as Error).message;
        throw cause;
      }
    });
    return failure;
  };

  const deleteCase = (item: TestCaseDto) =>
    act(async () => {
      if (!window.confirm(`Xóa test case ${item.code}? Không khôi phục được.`))
        return;
      adopt(
        await api<RunDetailDto>(csrf, `${base}/cases/${item.id}`, "DELETE", {
          expectedRevision: progress.revision,
        }),
      );
    });

  const remove = () =>
    act(async () => {
      if (!window.confirm("Xóa lượt này và toàn bộ kết quả?")) return;
      await api(csrf, base, "DELETE");
      router.push("/test-cases");
      router.refresh();
    });

  const edit = (code: string, change: Partial<RequirementDto>) => {
    setDirty(true);
    setReview((items) =>
      items.map((item) => (item.code === code ? { ...item, ...change } : item)),
    );
  };

  const chosen = review.filter((r) => r.selected).length;
  const left = progress.callLimit - progress.callsUsed;
  // The server plans with the same code it will run; ask when the choice moves.
  const planInput =
    status === "draft"
      ? JSON.stringify({ segmentRefs: [...picked], items: [] })
      : status === "reviewing"
        ? JSON.stringify({
            segmentRefs: [],
            items: review.map(({ code, module, statement, selected }) => ({
              code,
              module,
              statement,
              selected,
            })),
          })
        : "";
  const [planned, setPlanned] = useState<(PlanDto & { key: string }) | null>(
    null,
  );
  useEffect(() => {
    if (!planInput) return;
    let stale = false;
    const timer = setTimeout(() => {
      api<PlanDto>(csrf, `${base}/plan`, "POST", JSON.parse(planInput)).then(
        (plan) => {
          if (!stale) setPlanned({ ...plan, key: planInput });
        },
        // The limit is enforced again when the step starts.
        () => undefined,
      );
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [csrf, base, planInput]);
  const plan = planned?.key === planInput ? planned : null;
  const overBudget = !!plan && plan.calls > left;
  const estimate = plan ? String(plan.calls) : "…";
  const tooLarge = plan?.oversized
    ? ` ${plan.oversized} phần quá dài nên sẽ không gửi được.`
    : "";
  const active = status === "extracting" || status === "generating";
  // Requirements a finished batch left without a test case can be asked again.
  const missing =
    status === "completed"
      ? run.coverage.uncovered.filter(
          (u) => u.reason === "none_returned" || u.reason === "rejected",
        ).length
      : 0;
  const failed =
    run.failures.length > 0 &&
    (status === "reviewing" || status === "completed");

  return (
    <>
      <section className="panel">
        <h2>{run.sourceName}</h2>
        <ol className="testgen-steps" aria-label="Các bước">
          {STEPS.map(([label, states]) => (
            <li
              key={label}
              aria-current={
                (states as readonly string[]).includes(status)
                  ? "step"
                  : undefined
              }
            >
              {label}
            </li>
          ))}
        </ol>
        <p role="status" aria-live="polite">
          {STATUS_LABELS[status]} · Đã dùng {progress.callsUsed}/
          {progress.callLimit} lượt AI
          {active &&
            ` · Xong ${progress.doneBatches}/${progress.totalBatches} lô`}
          {running && " · Đang chạy…"}
        </p>
        {message && <p className="testgen-notice">{message}</p>}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {run.warnings.length > 0 && (
          <ul className="testgen-warnings">
            {run.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
        {run.skipped.length > 0 && (
          <details className="testgen-skipped">
            <summary>Bỏ qua {run.skipped.length} mục khi đọc file</summary>
            <ul>
              {run.skipped.map((item, index) => (
                <li key={`${index} ${item.path}`}>
                  <code>{item.path}</code>: {item.reason}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="action-group">
          {active && !running && (
            <button
              type="button"
              className="primary-button"
              disabled={busy}
              onClick={() => act(loop)}
            >
              Chạy tiếp
            </button>
          )}
          {running && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                stop.current = true;
                setMessage("Sẽ dừng sau lô đang chạy.");
              }}
            >
              Dừng
            </button>
          )}
          {(failed || missing > 0) && (
            <button
              type="button"
              className="secondary-button"
              disabled={busy || left <= 0}
              onClick={retry}
            >
              {failed
                ? "Thử lại phần lỗi"
                : `Sinh lại cho ${missing} yêu cầu chưa có test case`}
            </button>
          )}
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={remove}
          >
            Xóa lượt
          </button>
        </div>
        {(failed || missing > 0) && left <= 0 && (
          <p>
            Lượt này đã dùng hết {progress.callLimit} lượt gọi AI nên không thử
            lại được. Có thể tải Excel phần đã có, hoặc tạo lượt mới cho phần
            còn thiếu.
          </p>
        )}
        {run.failures.length > 0 && (
          <ul className="testgen-warnings">
            {run.failures.map((failure) => (
              <li key={failure.errorCode}>
                {failure.count} lô lỗi: {errorLabel(failure.errorCode)}
              </li>
            ))}
          </ul>
        )}
      </section>

      <RulesSummary run={run} />

      {status === "draft" && (
        <section className="panel">
          <h2>Chọn phần cần viết test case</h2>
          <p className="testgen-notice">
            Hệ thống chỉ che được một số dạng khóa và mật khẩu quen thuộc, không
            bắt được hết. Hãy mở từng đoạn để xem đúng nội dung sẽ gửi tới dịch
            vụ AI, và không gửi tài liệu mật.
          </p>
          <div className="action-group">
            <button
              type="button"
              className="secondary-button"
              onClick={() =>
                setPicked(
                  new Set(
                    run.segments
                      .filter((s) => !s.quarantined)
                      .map((s) => s.ref),
                  ),
                )
              }
            >
              Chọn tất cả
            </button>
            <button
              type="button"
              className="secondary-button"
              onClick={() => setPicked(new Set())}
            >
              Bỏ chọn tất cả
            </button>
          </div>
          <SegmentList
            byFolder={
              run.sourceKind === "code" && /\.zip$/i.test(run.sourceName)
            }
            segments={run.segments}
            picked={picked}
            onPick={(refs, on) =>
              setPicked((current) => {
                const next = new Set(current);
                for (const ref of refs)
                  if (on) next.add(ref);
                  else next.delete(ref);
                return next;
              })
            }
          />
          <p>
            Sẽ gửi {picked.size}/{run.segments.length} đoạn đã đánh dấu. Cần{" "}
            {estimate} lượt AI để tách yêu cầu (còn {left}).{tooLarge}
          </p>
          {run.rules.pdfInput && (
            <>
              <p className="testgen-pdf-notice">
                PDF có thể chứa chữ không nhìn thấy và bảng có thể mất cột. Hãy
                mở các đoạn sẽ gửi và mục &quot;Rules đã hiểu&quot; để xem bản
                trích.
              </p>
              <label className="testgen-pick">
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(event) => setReviewed(event.target.checked)}
                />
                Tôi đã xem bản trích từ PDF
              </label>
            </>
          )}
          <button
            type="button"
            className="primary-button"
            disabled={
              busy ||
              !picked.size ||
              overBudget ||
              (run.rules.pdfInput && !reviewed)
            }
            onClick={start}
          >
            Bắt đầu tách yêu cầu
          </button>
        </section>
      )}

      {status === "reviewing" && (
        <section className="panel">
          <h2>Duyệt yêu cầu</h2>
          <SegmentGaps run={run} />
          <Omissions run={run} />
          {!review.length && (
            <p>Chưa tách được yêu cầu nào từ các đoạn đã chọn.</p>
          )}
          <ul className="testgen-requirements">
            {review.map((item) => (
              <li key={item.code}>
                <label className="testgen-pick">
                  <input
                    type="checkbox"
                    checked={item.selected}
                    onChange={(event) =>
                      edit(item.code, { selected: event.target.checked })
                    }
                  />
                  <strong>{item.code}</strong>
                </label>
                <label>
                  Module
                  <input
                    value={item.module}
                    maxLength={200}
                    onChange={(event) =>
                      edit(item.code, { module: event.target.value })
                    }
                  />
                </label>
                <label>
                  Yêu cầu
                  <textarea
                    value={item.statement}
                    maxLength={1000}
                    rows={2}
                    onChange={(event) =>
                      edit(item.code, { statement: event.target.value })
                    }
                  />
                </label>
                <blockquote>
                  “{item.quote}” <small>{item.segmentLabel}</small>
                </blockquote>
                {item.excludedByRules && (
                  <p className="testgen-notice">
                    Thuộc module rules loại trừ nên được bỏ chọn sẵn. Đánh dấu
                    lại thì AI vẫn có thể không viết test case cho yêu cầu này.
                  </p>
                )}
                {item.similarTo && (
                  <p className="testgen-notice">
                    Gần trùng với {item.similarTo}. Bỏ chọn nếu chỉ cần một.
                  </p>
                )}
                {!item.evidenceOk && (
                  <p className="form-error">
                    Câu trích không khớp tài liệu, hãy kiểm lại.
                  </p>
                )}
              </li>
            ))}
          </ul>
          <p>
            Đã chọn {chosen} yêu cầu, cần {estimate} lượt AI (còn {left}).
            {tooLarge}
          </p>
          <div className="action-group">
            <button
              type="button"
              className="secondary-button"
              disabled={busy || !dirty}
              onClick={() => act(async () => void (await save()))}
            >
              Lưu phần duyệt
            </button>
            <button
              type="button"
              className="primary-button"
              disabled={busy || !chosen || overBudget}
              onClick={generate}
            >
              Sinh test case
            </button>
          </div>
        </section>
      )}

      {(status === "generating" || status === "completed") && (
        <Results
          run={run}
          techniqueLabels={TECHNIQUE_LABELS}
          busy={busy}
          onSupplement={supplement}
          onEdit={editCase}
          onDelete={deleteCase}
        />
      )}
    </>
  );
}
