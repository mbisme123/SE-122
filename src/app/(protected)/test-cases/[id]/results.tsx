import { useState } from "react";
import type {
  RunDetailDto,
  Technique,
  TestCaseDto,
} from "../../../../contracts/test-generation.ts";
import { REJECTED_LABELS, UNCOVERED_LABELS } from "../labels.ts";
import { CaseEditor, type CaseChange } from "./case-editor.tsx";
import { Omissions } from "./omissions.tsx";
import { SegmentGaps } from "./segment-gaps.tsx";

export function Results({
  run,
  techniqueLabels,
  busy,
  onSupplement,
  onEdit,
  onDelete,
}: {
  run: RunDetailDto;
  techniqueLabels: Record<Technique, string>;
  busy: boolean;
  onSupplement: () => void;
  onEdit: (id: string, change: CaseChange) => Promise<string>;
  onDelete: (item: TestCaseDto) => void;
}) {
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Cases change only once the run has finished.
  const editable = run.status === "completed";
  const flagged = run.cases.filter((item) => item.flagged);
  const shown = onlyFlagged ? flagged : run.cases;
  const editing = run.cases.find((item) => item.id === editingId);
  const { coverage } = run;
  const { supplement } = coverage;
  const left = run.progress.callLimit - run.progress.callsUsed;
  const labels = new Map(run.segments.map((s) => [s.ref, s.label]));
  const rules = new Map(run.rules.items.map((item) => [item.id, item.text]));
  const statements = new Map(
    run.requirements.map((r) => [r.code, r.statement]),
  );
  return (
    <>
      <section className="panel">
        <h2>Test case ({run.cases.length})</h2>
        {run.cases.length > 0 && (
          <a
            className="source-link"
            href={`/api/test-generation/runs/${run.id}/export`}
            download
          >
            Tải Excel
          </a>
        )}
        <p className="testgen-notice">
          Đây là bản nháp do AI soạn. Câu trích khớp tài liệu không chứng minh
          test case đúng nghĩa; cần người đọc lại.
        </p>
        {run.cases.length > 0 && (
          <label className="testgen-filter">
            <input
              type="checkbox"
              checked={onlyFlagged}
              onChange={(event) => setOnlyFlagged(event.target.checked)}
            />
            Chỉ hiện ca có cảnh báo ({flagged.length})
          </label>
        )}
        {!run.cases.length ? (
          <p>Chưa có test case nào.</p>
        ) : !shown.length ? (
          <p>Không có ca nào đang có cảnh báo.</p>
        ) : (
          <div
            className="testgen-scroll"
            role="region"
            aria-label="Bảng test case"
            tabIndex={0}
          >
            <table className="testgen-table">
              <thead>
                <tr>
                  {[
                    "Mã",
                    "Module",
                    "Tên",
                    "Điều kiện trước",
                    "Các bước",
                    "Dữ liệu",
                    "Kết quả mong đợi",
                    "Yêu cầu · kỹ thuật · quy tắc",
                    "Căn cứ",
                    "Ghi chú",
                  ].map((title) => (
                    <th key={title} scope="col">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((item) => (
                  <tr key={item.id}>
                    <th scope="row">
                      {item.code}
                      {item.edited && <small>Người dùng đã sửa</small>}
                      {editable && (
                        <span className="testgen-case-actions">
                          <button
                            type="button"
                            className="source-link"
                            disabled={busy}
                            aria-label={`Sửa ${item.code}`}
                            onClick={() => setEditingId(item.id)}
                          >
                            Sửa
                          </button>
                          <button
                            type="button"
                            className="source-link"
                            disabled={busy}
                            aria-label={`Xóa ${item.code}`}
                            onClick={() => onDelete(item)}
                          >
                            Xóa
                          </button>
                        </span>
                      )}
                    </th>
                    <td>{item.module}</td>
                    <td>{item.title}</td>
                    <td>{item.preconditions}</td>
                    <td>
                      <ol>
                        {item.steps.map((step, index) => (
                          <li key={index}>{step}</li>
                        ))}
                      </ol>
                    </td>
                    <td>{item.testData}</td>
                    <td>{item.expected}</td>
                    <td>
                      <span title={statements.get(item.requirementCode)}>
                        {item.requirementCode}
                      </span>
                      <br />
                      {techniqueLabels[item.technique]}
                      {item.ruleIds.map((id) => (
                        <span key={id} title={rules.get(id)}>
                          {" "}
                          {id}
                        </span>
                      ))}
                    </td>
                    <td>
                      “{item.quote}”
                      <small>
                        {item.segmentLabel}
                        {item.startLine !== null &&
                          ` · dòng ${item.startLine}–${item.endLine}`}
                        {item.page !== null && ` · trang ${item.page}`}
                      </small>
                      {!item.evidenceOk && (
                        <strong className="form-error">Không khớp</strong>
                      )}
                    </td>
                    <td>{item.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {editable && editing && (
          <CaseEditor
            key={editing.id}
            item={editing}
            techniques={run.rules.techniques}
            techniqueLabels={techniqueLabels}
            busy={busy}
            onSave={(change) => onEdit(editing.id, change)}
            onClose={() => setEditingId(null)}
          />
        )}
      </section>
      {(run.status === "completed" || run.status === "generating") && (
        <section className="panel">
          <h2>Phần chưa phủ</h2>
          <SegmentGaps run={run} />
          <h3>Yêu cầu chưa có test case</h3>
          {coverage.uncovered.length ? (
            <ul>
              {coverage.uncovered.map((item) => (
                <li key={item.requirementCode}>
                  <strong>{item.requirementCode}</strong>{" "}
                  {statements.get(item.requirementCode)} —{" "}
                  {UNCOVERED_LABELS[item.reason]}
                </li>
              ))}
            </ul>
          ) : !run.requirements.some((r) => r.selected) ? (
            <p>Không có yêu cầu nào được chọn.</p>
          ) : coverage.segmentGaps.length ? (
            <p>
              Các yêu cầu đã tách được đều có test case, nhưng còn đoạn chưa xử
              lý ở trên nên độ phủ chưa đầy đủ.
            </p>
          ) : (
            <p>Mọi yêu cầu đã chọn đều có test case.</p>
          )}
          {coverage.emptySegmentRefs.length > 0 && (
            <>
              <h3>Đoạn đã chọn nhưng không tách được yêu cầu</h3>
              <ul>
                {coverage.emptySegmentRefs.map((ref) => (
                  <li key={ref}>{labels.get(ref)}</li>
                ))}
              </ul>
            </>
          )}
          <Omissions run={run} />
          {coverage.unusedTechniques.length > 0 && (
            <p>
              Kỹ thuật chưa dùng:{" "}
              {coverage.unusedTechniques
                .map((id) => techniqueLabels[id])
                .join(", ")}
              .
            </p>
          )}
          {coverage.ruleGaps.length > 0 && (
            <>
              <h3>Ràng buộc nghiệp vụ còn thiếu test case</h3>
              <ul>
                {coverage.ruleGaps.map((gap) => (
                  <li key={gap.ruleId}>
                    <strong>{gap.ruleId}</strong> {rules.get(gap.ruleId)} —{" "}
                    {gap.used
                      ? `chưa thấy ca nào thử mốc ${gap.missingNumbers.join("; ")}`
                      : "chưa có test case nào"}
                  </li>
                ))}
              </ul>
              {supplement.calls > 0 && (
                <>
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={busy || supplement.calls > left}
                    onClick={onSupplement}
                  >
                    Sinh bổ sung cho {supplement.ruleIds.join(", ")} (
                    {supplement.calls} lượt AI)
                  </button>
                  {supplement.calls > left && (
                    <p>Lượt này không còn đủ lượt.</p>
                  )}
                </>
              )}
              <p className="testgen-notice">
                Danh sách này so chữ và con số nên có thể sót hoặc báo dư; hãy
                đọc lại trước khi sinh thêm.
              </p>
            </>
          )}
          {Object.keys(coverage.rejected).length > 0 && (
            <p>
              Đã loại:{" "}
              {Object.entries(coverage.rejected)
                .map(
                  ([reason, count]) =>
                    `${count} ${REJECTED_LABELS[reason] ?? reason}`,
                )
                .join("; ")}
              .
            </p>
          )}
        </section>
      )}
    </>
  );
}
