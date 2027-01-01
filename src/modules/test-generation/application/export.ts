import type { RequestContext } from "../../../contracts/identity.ts";
import { TECHNIQUE_LABELS } from "../../../contracts/test-generation.ts";
import { plain } from "../domain/text.ts";
import { toDetail } from "./detail.ts";
import { loadRun, type TestGenerationDeps } from "./shared.ts";

export type ExportSheet = {
  name: string;
  rows: string[][];
  widths: number[];
};

const REASONS = {
  batch_failed: "Lô sinh bị lỗi",
  no_budget: "Hết lượt AI cho phép",
  rejected: "Test case không đạt kiểm tra",
  quarantined: "Bị cách ly",
  none_returned: "AI không trả test case",
  pending: "Chưa chạy tới",
  user_deleted: "Người dùng đã xóa",
} as const;

const GAPS = {
  extract_failed: "Lô tách yêu cầu bị lỗi",
  no_budget: "Hết lượt AI trước khi tách đoạn",
  quarantined: "Đoạn bị cách ly, không gửi đi",
  pending: "Đoạn chưa chạy tới",
} as const;

export async function exportRun(
  ctx: RequestContext,
  runId: string,
  deps: TestGenerationDeps,
): Promise<{ fileName: string; sheets: ExportSheet[] }> {
  const run = await loadRun(ctx, runId, deps);
  const detail = toDetail(run);
  const requirements = new Map(detail.requirements.map((r) => [r.code, r]));
  const rules = new Map(run.rules.items.map((item) => [item.id, item.text]));
  const location = (item: (typeof detail.cases)[number]) =>
    [
      item.segmentLabel,
      item.startLine !== null ? `dòng ${item.startLine}–${item.endLine}` : "",
      item.page !== null ? `trang ${item.page}` : "",
    ]
      .filter(Boolean)
      .join(", ");

  const cases: ExportSheet = {
    name: "Test case",
    widths: [18, 20, 40, 30, 40, 30, 40, 12, 40, 18, 16, 40, 30, 14, 30, 20],
    rows: [
      [
        "Mã test case",
        "Module",
        "Tên",
        "Điều kiện trước",
        "Các bước",
        "Dữ liệu",
        run.sourceKind === "code"
          ? "Kết quả mong đợi (theo mã đang làm)"
          : "Kết quả mong đợi",
        "Yêu cầu",
        "Nội dung yêu cầu",
        "Kỹ thuật",
        "Quy tắc áp dụng",
        "Câu trích",
        "Vị trí",
        "Căn cứ",
        "Ghi chú",
        "Chỉnh sửa",
      ],
      ...detail.cases.map((item) => [
        item.code,
        item.module,
        item.title,
        item.preconditions,
        item.steps.map((step, i) => `${i + 1}. ${step}`).join("\n"),
        item.testData,
        item.expected,
        item.requirementCode,
        requirements.get(item.requirementCode)?.statement ?? "",
        TECHNIQUE_LABELS[item.technique],
        item.ruleIds.join(", "),
        item.quote,
        location(item),
        item.evidenceOk ? "Khớp chữ" : "Không khớp",
        item.note,
        item.edited ? "Người dùng đã sửa" : "",
      ]),
    ],
  };

  const count = new Map<string, number>();
  for (const item of detail.cases)
    count.set(item.requirementCode, (count.get(item.requirementCode) ?? 0) + 1);
  const uncovered = new Map(
    detail.coverage.uncovered.map((u) => [u.requirementCode, u.reason]),
  );
  const labels = new Map(detail.segments.map((s) => [s.ref, s.label]));
  const gaps = detail.coverage.segmentGaps.length;
  const coverage: ExportSheet = {
    name: "Độ phủ",
    widths: [20, 60, 14, 40],
    rows: [
      ["Mã", "Nội dung", "Số test case", "Ghi chú"],
      ...detail.requirements.map((r) => {
        const reason = uncovered.get(r.code);
        return [
          r.code,
          r.statement,
          String(count.get(r.code) ?? 0),
          reason ? REASONS[reason] : r.selected ? "" : "Người dùng không chọn",
        ];
      }),
      ...detail.coverage.segmentGaps.map(({ ref, reason }) => [
        ref,
        labels.get(ref) ?? "",
        "0",
        GAPS[reason],
      ]),
      ...detail.coverage.emptySegmentRefs.map((ref) => [
        ref,
        labels.get(ref) ?? "",
        "0",
        "Đoạn không tách được yêu cầu",
      ]),
      ...detail.coverage.omissions.map((item) => [
        item.ref,
        item.sentence,
        "0",
        item.numbers.length
          ? `Câu trong tài liệu chưa có yêu cầu nào nhắc, thiếu số: ${item.numbers.join("; ")}`
          : "Câu trong tài liệu chưa có yêu cầu nào nhắc",
      ]),
      ...detail.coverage.ruleGaps.map((gap) => [
        gap.ruleId,
        rules.get(gap.ruleId) ?? "",
        String(
          detail.cases.filter((c) => c.ruleIds.includes(gap.ruleId)).length,
        ),
        gap.used
          ? `Chưa có ca thử mốc: ${gap.missingNumbers.join("; ")}`
          : "Ràng buộc nghiệp vụ chưa dùng",
      ]),
      ...detail.coverage.unusedTechniques.map((id) => [
        "",
        TECHNIQUE_LABELS[id],
        "0",
        "Kỹ thuật chưa dùng",
      ]),
    ],
  };

  const info: ExportSheet = {
    name: "Thông tin",
    widths: [28, 100],
    rows: [
      ["Mục", "Giá trị"],
      ["Lưu ý", "Bản nháp do AI soạn, cần người đọc lại."],
      ...(gaps
        ? [
            [
              "Độ phủ chưa đầy đủ",
              `Có ${gaps} đoạn chưa được xử lý, xem trang "Độ phủ".`,
            ],
          ]
        : []),
      ...(run.sourceKind === "code"
        ? [
            [
              "Cảnh báo mã nguồn",
              "Kết quả mong đợi mô tả điều mã đang làm, kể cả khi mã sai.",
            ],
          ]
        : []),
      ["File nguồn", run.sourceName],
      ["SHA-256 file nguồn", run.sourceSha256],
      ["SHA-256 file rules", run.rulesSha256],
      ["Cấu hình phòng thủ", run.profile],
      ["Model", run.modelId],
      ["Ngày tạo", run.createdAt.toISOString()],
      ["Số lượt AI", String(run.callsUsed)],
      ["Token vào / ra", `${run.inputTokens} / ${run.outputTokens}`],
      ...run.warnings.map((warning) => ["Cảnh báo", warning]),
      ...run.rules.items.map((item) => [item.id, item.text]),
    ],
  };

  const stem =
    plain(run.sourceName.replace(/\.[^.]*$/, ""))
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "ket-qua";
  return {
    fileName: `test-case-${stem}.xlsx`,
    sheets: [cases, coverage, info],
  };
}
