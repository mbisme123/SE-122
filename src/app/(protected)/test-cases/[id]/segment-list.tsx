import type { SegmentDto } from "../../../../contracts/test-generation.ts";
import { folderOf } from "./folders.ts";

type Props = {
  segments: readonly SegmentDto[];
  picked: ReadonlySet<string>;
  onPick: (refs: readonly string[], on: boolean) => void;
};

/** The parts to choose from; a zipped project is grouped by folder. */
export function SegmentList({
  byFolder,
  ...props
}: Props & { byFolder: boolean }) {
  if (!byFolder) return <Segments {...props} />;
  const folders = new Map<string, SegmentDto[]>();
  for (const segment of props.segments) {
    const folder = folderOf(segment.label);
    const list = folders.get(folder);
    if (list) list.push(segment);
    else folders.set(folder, [segment]);
  }
  return (
    <ul className="testgen-segments">
      {[...folders].map(([folder, segments]) => {
        const open = segments.filter((s) => !s.quarantined).map((s) => s.ref);
        const chosen = open.filter((ref) => props.picked.has(ref)).length;
        return (
          <li key={folder} className="testgen-folder">
            <label>
              <input
                type="checkbox"
                aria-label={`Chọn thư mục ${folder}`}
                checked={chosen > 0 && chosen === open.length}
                disabled={!open.length}
                ref={(box) => {
                  if (box)
                    box.indeterminate = chosen > 0 && chosen < open.length;
                }}
                onChange={(event) => props.onPick(open, event.target.checked)}
              />
              <span>
                <strong>{folder}</strong>
                <small>
                  Đã chọn {chosen}/{segments.length} đoạn
                </small>
              </span>
            </label>
            <details>
              <summary>Xem các đoạn của {folder}</summary>
              <Segments {...props} segments={segments} />
            </details>
          </li>
        );
      })}
    </ul>
  );
}

function Segments({ segments, picked, onPick }: Props) {
  return (
    <ul className="testgen-segments">
      {segments.map((segment) => (
        <li key={segment.ref}>
          <label>
            <input
              type="checkbox"
              checked={picked.has(segment.ref)}
              disabled={segment.quarantined}
              onChange={(event) => onPick([segment.ref], event.target.checked)}
            />
            <span>
              {segment.label}
              <small>
                {segment.chars} ký tự
                {segment.startLine !== null &&
                  ` · dòng ${segment.startLine}–${segment.endLine}`}
                {segment.masked > 0 && ` · ${segment.masked} chỗ đã che`}
                {segment.quarantined && " · bị cách ly, không gửi đi"}
                {segment.excluded &&
                  " · rules yêu cầu không viết; đánh dấu lại thì AI vẫn có thể bỏ qua"}
              </small>
            </span>
          </label>
          {segment.preview !== null && (
            <details>
              <summary>Xem nội dung sẽ gửi</summary>
              <pre className="testgen-preview">{segment.preview}</pre>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}
