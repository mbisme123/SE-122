import type {
  RunDetailDto,
  Technique,
} from "../../../../contracts/test-generation.ts";
import { REJECTED_LABELS, UNCOVERED_LABELS } from "../labels.ts";
import { SegmentGaps } from "./segment-gaps.tsx";

export function Results({
  run,
  techniqueLabels,
}: {
  run: RunDetailDto;
  techniqueLabels: Record<Technique, string>;
}) {
  const { coverage } = run;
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
        {!run.cases.length ? (
          <p>Chưa có test case nào.</p>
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
                {run.cases.map((item) => (
                  <tr key={item.code}>
                    <th scope="row">{item.code}</th>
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
          {coverage.unusedTechniques.length > 0 && (
            <p>
              Kỹ thuật chưa dùng:{" "}
              {coverage.unusedTechniques
                .map((id) => techniqueLabels[id])
                .join(", ")}
              .
            </p>
          )}
          {coverage.unusedBusinessRuleIds.length > 0 && (
            <>
              <h3>Ràng buộc nghiệp vụ chưa được dùng</h3>
              <ul>
                {coverage.unusedBusinessRuleIds.map((id) => (
                  <li key={id}>
                    <strong>{id}</strong> {rules.get(id)}
                  </li>
                ))}
              </ul>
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
