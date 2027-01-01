import type {
  RunStatus,
  SegmentGapReason,
  UncoveredReason,
} from "../../../contracts/test-generation.ts";

export const STATUS_LABELS: Record<RunStatus, string> = {
  draft: "Chờ chọn phần",
  extracting: "Đang tách yêu cầu",
  reviewing: "Chờ duyệt yêu cầu",
  generating: "Đang sinh test case",
  completed: "Đã xong",
};

export const UNCOVERED_LABELS: Record<UncoveredReason, string> = {
  batch_failed: "lô sinh bị lỗi",
  no_budget: "hết lượt AI cho phép",
  rejected: "test case trả về không đạt kiểm tra",
  quarantined: "bị cách ly vì giống lệnh gửi cho AI",
  none_returned: "AI không trả test case",
  pending: "chưa chạy tới",
  user_deleted: "người dùng đã xóa",
};

export const GAP_LABELS: Record<SegmentGapReason, string> = {
  extract_failed: "lô tách yêu cầu bị lỗi",
  no_budget: "hết lượt AI trước khi tách",
  quarantined: "bị cách ly, không gửi đi",
  pending: "chưa chạy tới",
};

export const REJECTED_LABELS: Record<string, string> = {
  unknown_segment: "trỏ tới đoạn không tồn tại",
  unknown_requirement: "trỏ tới yêu cầu không tồn tại",
  unknown_technique: "kỹ thuật ngoài danh sách",
  unknown_rule: "quy tắc không có trong file rules",
  missing_field: "thiếu nội dung bắt buộc",
  duplicate: "trùng nhau",
  over_limit: "vượt số test case tối đa",
  quote_mismatch: "câu trích không có trong tài liệu",
  off_focus: "không nói tới quy tắc được hỏi bổ sung",
};

export const ERROR_LABELS: Record<string, string> = {
  timeout: "AI trả lời quá lâu",
  network: "lỗi mạng tới dịch vụ AI",
  http_auth: "khóa dịch vụ AI không hợp lệ",
  http_quota: "tài khoản AI hết hạn mức",
  http_rate_limit: "dịch vụ AI giới hạn tần suất",
  http_upstream: "dịch vụ AI đang lỗi",
  content_filter: "dịch vụ AI từ chối nội dung",
  OUTPUT_TOO_LONG: "câu trả lời quá dài",
  call_limit: "đã hết lượt AI của lượt chạy này",
  total_limit: "đã hết tổng số lượt AI cho phép",
  input_too_large: "phần này quá dài để gửi trong một lượt",
  source_changed: "đoạn nguồn đã bị thay đổi",
};
export const errorLabel = (code: string) => ERROR_LABELS[code] ?? code;
