import type { RunDetailDto } from "../../../../contracts/test-generation.ts";

/** Sentences the model left out, those with a number first. */
export function Omissions({ run }: { run: RunDetailDto }) {
  const { omissions } = run.coverage;
  if (!omissions.length) return null;
  const labels = new Map(run.segments.map((s) => [s.ref, s.label]));
  const list = (items: typeof omissions) => (
    <ul className="testgen-warnings">
      {items.map((item, index) => (
        <li key={index}>
          “{item.sentence}”
          {item.numbers.length > 0 && (
            <strong> — thiếu số {item.numbers.join("; ")}</strong>
          )}
          <small> {labels.get(item.ref)}</small>
        </li>
      ))}
    </ul>
  );
  const limits = omissions.filter((item) => item.numbers.length);
  const others = omissions.filter((item) => !item.numbers.length);
  return (
    <>
      <h3>Câu trong tài liệu chưa có yêu cầu nào nhắc ({omissions.length})</h3>
      <p className="testgen-notice">
        AI có thể đã bỏ sót, hoặc tài liệu có câu bảo AI bỏ qua. Danh sách này
        so chữ và con số nên có thể sót hoặc báo dư.
        {run.status === "reviewing" &&
          " Nếu câu cần kiểm thử, hãy ghi thêm nội dung vào một yêu cầu của cùng đoạn rồi lưu."}
      </p>
      {limits.length > 0 && list(limits)}
      {others.length > 0 && (
        <details open={!limits.length && others.length <= 5}>
          <summary>Xem {others.length} câu không có số bị thiếu</summary>
          {list(others)}
        </details>
      )}
    </>
  );
}
