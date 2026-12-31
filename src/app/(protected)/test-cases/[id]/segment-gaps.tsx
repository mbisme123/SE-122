import type { RunDetailDto } from "../../../../contracts/test-generation.ts";
import { GAP_LABELS } from "../labels.ts";

export function SegmentGaps({ run }: { run: RunDetailDto }) {
  const labels = new Map(run.segments.map((s) => [s.ref, s.label]));
  if (!run.coverage.segmentGaps.length) return null;
  return (
    <>
      <h3>Đoạn chưa được xử lý</h3>
      <ul className="testgen-warnings">
        {run.coverage.segmentGaps.map(({ ref, reason }) => (
          <li key={ref}>
            {labels.get(ref)} — {GAP_LABELS[reason]}
          </li>
        ))}
      </ul>
    </>
  );
}
