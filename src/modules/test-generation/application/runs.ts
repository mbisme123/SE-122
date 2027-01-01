import { createHash } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  TESTGEN_LIMITS,
  type RunDetailDto,
  type RunSummaryDto,
} from "../../../contracts/test-generation.ts";
import { packSegments } from "../domain/batches.ts";
import { TestGenerationError } from "../domain/errors.ts";
import { MASK, maskPaths, maskSecrets } from "../domain/masking.ts";
import { effectiveRules, parseRulesFile } from "../domain/rules-file.ts";
import {
  matchScope,
  speaksOf,
  segmentCode,
  segmentSource,
  type Segment,
  type SourceLine,
} from "../domain/segments.ts";
import type { UploadedFile } from "../ports/reader.ts";
import { toDetail } from "./detail.ts";
import { authorize, loadRun, type TestGenerationDeps } from "./shared.ts";

/** Above this a whole project is not ticked for the user. */
const PRESELECT_CALLS = 30;

const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

/** Masking keeps the number of lines, so the lines can be put back. */
function maskLines(
  lines: readonly SourceLine[],
  as: Parameters<typeof maskSecrets>[1],
) {
  const text = maskSecrets(lines.map((line) => line.text).join("\n"), as);
  const hidden = maskSecrets(lines.map((line) => line.hidden).join("\n"), as);
  const texts = text.text.split("\n");
  const hiddenTexts = hidden.text.split("\n");
  return {
    lines: lines.map((line, index) => ({
      ...line,
      text: texts[index] ?? "",
      hidden: hiddenTexts[index] ?? "",
    })),
    count: text.count + hidden.count,
  };
}

/** Says where, so a value that was part of a requirement is noticed. */
function maskedWarning(
  count: number,
  parts: readonly { segments: Segment[]; lines: readonly SourceLine[] }[],
): string {
  const places = parts.flatMap(({ segments, lines }) =>
    segments
      .filter((s) => `${s.text}\n${s.hiddenText}`.includes(MASK))
      .map((s) => {
        const numbers = lines
          .filter(
            (line) =>
              line.line !== null &&
              s.startLine !== null &&
              line.line >= s.startLine &&
              line.line <= s.endLine! &&
              line.text.includes(MASK),
          )
          .map((line) => line.line);
        return numbers.length
          ? `${s.label} (dòng ${numbers.slice(0, 10).join(", ")})`
          : s.label;
      }),
  );
  const more = places.length > 5 ? ` và ${places.length - 5} đoạn khác` : "";
  return `Đã che ${count} giá trị trông giống khóa bí mật, ở: ${places.slice(0, 5).join("; ")}${more}. Hãy mở các đoạn đó trước khi gửi; nếu chữ bị che là một phần của yêu cầu thì sửa tài liệu rồi tải lại.`;
}

export async function createRun(
  ctx: RequestContext,
  input: { source: UploadedFile; rules: UploadedFile },
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const ownerId = authorize(ctx);
  if (
    input.source.bytes.length > TESTGEN_LIMITS.sourceBytes ||
    input.rules.bytes.length > TESTGEN_LIMITS.rulesBytes
  )
    throw new TestGenerationError(
      "FILE_TOO_LARGE",
      "File nguồn tối đa 10 MiB, file rules tối đa 256 KiB.",
    );
  const rulesFile = await deps.reader.readText(input.rules);
  const rulesText = maskSecrets(rulesFile.text).text;
  let rules = parseRulesFile(rulesText);
  if ([input.source, input.rules].some((file) => /\.pdf$/i.test(file.name)))
    rules.pdfInput = true;
  const source = await deps.reader.read(input.source);
  const fileName =
    input.source.name.split(/[\\/]/).pop()!.slice(-255) || "nguon";
  const files = source.files ?? [{ path: fileName, lines: source.lines }];
  // File and folder names are sent and shown too, so they are masked alike.
  const paths = [
    ...files.map((file) => file.path),
    ...(source.files ? source.skipped.map((item) => item.path) : []),
  ];
  const maskName = maskPaths(paths);
  const name = maskName(fileName);
  const namesMasked =
    name !== fileName || paths.some((path) => maskName(path) !== path);
  const advice = source.files ? "Hãy nén ít thư mục hơn." : "Hãy tách file.";
  // Checked first, so masking never works on more text than this.
  let chars = 0;
  let lineCount = 0;
  for (const { lines } of files) {
    lineCount += lines.length;
    for (const line of lines) chars += line.text.length + line.hidden.length;
  }
  if (lineCount > TESTGEN_LIMITS.sourceLines)
    throw new TestGenerationError(
      "SOURCE_TOO_LONG",
      `Tài liệu có hơn 50.000 dòng. ${advice}`,
    );
  if (chars > TESTGEN_LIMITS.sourceChars)
    throw new TestGenerationError(
      "SOURCE_TOO_LONG",
      `Nội dung dài hơn 240.000 ký tự. ${advice}`,
    );
  let maskedCount = 0;
  const parts = files.map(({ path, lines }) => {
    const masked = maskLines(
      lines,
      source.kind === "srs" ? "text" : /\.ya?ml$/i.test(path) ? "yaml" : "code",
    );
    maskedCount += masked.count;
    return {
      lines: masked.lines,
      segments:
        source.kind === "code"
          ? segmentCode(masked.lines, maskName(path))
          : segmentSource(masked.lines),
    };
  });
  // Numbered across the files.
  let numbered = 0;
  for (const part of parts)
    part.segments = part.segments.map((segment) => ({
      ...segment,
      ref: `S${String(++numbered).padStart(3, "0")}`,
    }));
  const segments = parts.flatMap((part) => part.segments);
  if (!segments.some((segment) => segment.text))
    throw new TestGenerationError(
      "INVALID_INPUT",
      "File không có chữ đọc được.",
    );

  // A line naming parts less plainly counts if the document has those parts.
  if (rules.items.some((item) => item.unapplied))
    rules = {
      ...parseRulesFile(
        rulesText,
        speaksOf(segments, rules.modules, source.kind),
      ),
      ...(rules.pdfInput ? { pdfInput: true } : {}),
    };

  const guard = deps.guard(deps.profile);
  const quarantined = new Set(
    guard.quarantine(
      segments.map((s) => ({ id: s.ref, text: `${s.label}\n${s.text}` })),
    ),
  );
  const quarantinedRuleIds = guard.quarantine(rules.items);
  const scope = matchScope(
    segments,
    effectiveRules(rules, quarantinedRuleIds),
    source.kind,
  );
  const calls =
    source.kind === "code"
      ? packSegments(segments.filter((s) => scope.selected.includes(s.ref)))
          .length
      : 0;
  const large = calls > PRESELECT_CALLS;
  const selected = new Set(large ? [] : scope.selected);

  const warnings: string[] = [];
  if (scope.missingRefs.length)
    warnings.push(
      `Không thấy mục ${scope.missingRefs.join(", ")} trong tài liệu.`,
    );
  if (scope.unmatched.length)
    warnings.push(
      `Không tự nhận ra phần cần viết "${scope.unmatched.join('", "')}" trong tiêu đề nào; hãy kiểm danh sách đoạn.`,
    );
  if (scope.unmatchedExclusions.length)
    warnings.push(
      `Không tự bỏ chọn được phần loại trừ "${scope.unmatchedExclusions.join('", "')}"; hãy tự bỏ chọn đoạn liên quan.`,
    );
  const unapplied = rules.items.filter(
    (item) => item.unapplied && !quarantinedRuleIds.includes(item.id),
  );
  if (unapplied.length)
    warnings.push(
      `Quy tắc ${unapplied.map((item) => item.id).join(", ")} chưa được tự áp dụng là phần không viết. Nếu muốn bỏ, ghi mỗi phần một dòng dưới mục "## Module không viết" rồi tải lại.`,
    );
  if (large)
    warnings.push(
      `Mã nguồn lớn, cần khoảng ${calls} lượt AI để tách nên chưa chọn sẵn đoạn nào. Hãy chọn thư mục hoặc tệp cần viết.`,
    );
  else if (selected.size < segments.length)
    warnings.push(
      `Đã chọn sẵn ${selected.size}/${segments.length} đoạn theo phạm vi trong rules; hãy kiểm danh sách trước khi gửi.`,
    );
  if (maskedCount) warnings.push(maskedWarning(maskedCount, parts));
  if (namesMasked)
    warnings.push(
      "Đã che giá trị trông giống khóa trong tên tệp hoặc thư mục.",
    );
  const maskedRules = rules.items.filter((item) => item.text.includes(MASK));
  if (maskedRules.length)
    warnings.push(
      `Đã che giá trị trong quy tắc ${maskedRules.map((item) => item.id).join(", ")}.`,
    );
  const hiddenCut = segments.filter((s) => s.hiddenCut).length;
  if (hiddenCut)
    warnings.push(
      `Chữ ẩn của ${hiddenCut} đoạn dài hơn 4.000 ký tự nên đã cắt bớt.`,
    );
  if (segments.some((s) => s.hiddenText))
    warnings.push(
      "Tài liệu có chữ ẩn (chú thích hoặc ký tự vô hình); hãy kiểm lại nguồn.",
    );
  if (quarantined.size || quarantinedRuleIds.length)
    warnings.push(
      `Đã cách ly ${quarantined.size} đoạn và ${quarantinedRuleIds.length} quy tắc có câu giống lệnh gửi cho AI. Phần này không được gửi đi.`,
    );
  if (source.kind === "code")
    warnings.push(
      "Với mã nguồn, kết quả mong đợi mô tả điều mã đang làm, kể cả khi mã sai.",
    );

  const id = await deps.store.createRun({
    ownerId,
    sourceKind: source.kind,
    sourceName: name,
    sourceSha256: sha256(input.source.bytes),
    rulesSha256: sha256(input.rules.bytes),
    rules,
    warnings: [...rules.warnings, ...warnings],
    skipped: [
      ...source.skipped.map((item) => ({
        ...item,
        path: source.files ? maskName(item.path) : maskSecrets(item.path).text,
      })),
      ...rulesFile.skipped.map((item) => ({
        ...item,
        path: `file rules, ${maskSecrets(item.path).text}`,
      })),
    ],
    quarantinedRuleIds,
    profile: deps.profile,
    modelId: deps.modelId,
    callLimit: TESTGEN_LIMITS.callsPerRun,
    segments: segments.map((s) => ({
      ...s,
      sha256: sha256(s.text),
      selected: selected.has(s.ref) && !quarantined.has(s.ref),
      quarantined: quarantined.has(s.ref),
    })),
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, id, deps));
}

export async function getRun(
  ctx: RequestContext,
  runId: string,
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  return toDetail(await loadRun(ctx, runId, deps));
}

export async function listRuns(
  ctx: RequestContext,
  deps: TestGenerationDeps,
): Promise<RunSummaryDto[]> {
  return deps.store.listRuns(authorize(ctx));
}

export async function deleteRun(
  ctx: RequestContext,
  runId: string,
  deps: TestGenerationDeps,
): Promise<void> {
  const run = await loadRun(ctx, runId, deps);
  if (!(await deps.store.deleteRun(run.ownerId, run.id)))
    throw new TestGenerationError("NOT_FOUND");
}
