import {
  TECHNIQUE_LABELS,
  type RunDetailDto,
} from "../../../../contracts/test-generation.ts";

export function RulesSummary({ run }: { run: RunDetailDto }) {
  const { rules } = run;
  const business = rules.items.filter((item) => item.kind === "business");
  return (
    <section className="panel">
      <h2>Rules đã hiểu</h2>
      <p>
        {rules.techniques.length} kỹ thuật · {rules.modules.length} module ·{" "}
        {business.length} ràng buộc nghiệp vụ · tối đa{" "}
        {rules.maxCasesPerRequirement} test case mỗi yêu cầu · mã{" "}
        <code>{rules.codePattern}</code>
      </p>
      <p>
        Kỹ thuật:{" "}
        {rules.techniques.map((id) => TECHNIQUE_LABELS[id]).join(", ")}.
        {rules.modules.length > 0 &&
          ` Module cần viết: ${rules.modules.map((m) => m.name).join("; ")}.`}
        {rules.excludedModules.length > 0 &&
          ` Không viết: ${rules.excludedModules.join("; ")}.`}
      </p>
      <details>
        <summary>Xem {rules.items.length} quy tắc</summary>
        <ul>
          {rules.items.map((item) => (
            <li key={item.id}>
              <strong>{item.id}</strong> {item.text}
              {run.quarantinedRuleIds.includes(item.id) && (
                <em> (bị cách ly, không gửi đi)</em>
              )}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
