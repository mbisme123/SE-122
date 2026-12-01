# Vận hành kiểm tra điều kiện học vụ T08

T08 triển khai luồng đối chiếu ba điều kiện học vụ THPT lớp 10–11 xác định bằng mã ứng dụng (`THPT-LEARNING`, `THPT-CONDUCT`, `THPT-ABSENCES`) từ dữ liệu giả lập T07, lưu bền vững kết quả tự chứa trước khi gọi AI và sinh giải thích có kiểm chứng qua giao thức OpenAI (`gpt-6-luna`, `store: false`). Hệ thống chỉ phục vụ nghiên cứu, không dùng hồ sơ thật và không đưa ra quyết định lên lớp chính thức của nhà trường (`decisionAuthority` thuộc cán bộ/nhà trường).

## Điểm cuối và giao diện

- **`/academic`** (`src/app/(protected)/academic/page.tsx`, `academic-workspace.tsx`):
  - Giao diện chỉ dành cho vai trò `student`. Phiên chưa đăng nhập thấy liên kết `/auth/login`; vai trò `staff` thấy `"Không có quyền truy cập"` kèm liên kết về `/`.
  - Học sinh chưa liên kết bản ghi `public.thpt_students` thấy thông báo `"Tài khoản chưa được liên kết với hồ sơ học sinh giả lập"`, không dựng bảng hồ sơ giả.
  - Hiển thị biểu ngữ lưu ý nghiên cứu, thông tin học sinh/snapshot (`end_of_year` → `"Cuối năm học"`, `after_reassessment_and_summer` → `"Sau đánh giá lại và rèn luyện hè"`), cảnh báo hết hiệu lực (`latestCheckStale`), cảnh báo bắt buộc rà soát cán bộ khi `requiresStaffReview === true` (TT89/2026), bảng ba điều kiện (phân biệt rõ `null` → `"Chưa có dữ liệu"` với `0`), danh sách `corpusSourceIds`, trích dẫn an toàn tới `/api/sources/<documentVersionId>` và phần giải thích render thuần qua JSX text (không `dangerouslySetInnerHTML`).
  - Nút `"Kiểm tra điều kiện học vụ"` gửi `POST /api/me/eligibility-checks` với `x-csrf-token` và body `"{}"`, khóa nút khi đang xử lý và **không tự động retry** khi gặp lỗi mạng/không chắc chắn.
  - Sau khi POST thành công, tải lại toàn bộ hồ sơ qua GET để đồng bộ snapshot, thời điểm tham chiếu và cảnh báo `latestCheckStale` do máy chủ tính. Nếu GET thất bại, thông báo kết quả đã lưu và khóa gửi lại; nút làm mới chỉ đọc lại hồ sơ, không tạo lượt kiểm tra mới.
- **`GET /api/me/academic-profile`**:
  - Chỉ cho phép `student` (`staff` → `403 FORBIDDEN`, chưa đăng nhập → `401 UNAUTHENTICATED`), trả `Cache-Control: private, no-store`, từ chối mọi query string.
  - Đọc dữ liệu trong giao dịch `REPEATABLE READ READ ONLY`, kiểm tra checksum T07 của snapshot và quy tắc, tính `latestCheckStale` và `latestCheckStaleReason` (`profile_link_changed` | `student_status_changed` | `snapshot_changed` | `rule_changed` | `record_changed`), đồng thời tái kiểm tra trạng thái `published`, `access_level = 'public'` và cửa sổ hiệu lực của các trích dẫn đã lưu.
- **`POST /api/me/eligibility-checks`**:
  - Chỉ cho phép `student`, kiểm tra `Origin` trùng `APP_URL`, `x-csrf-token`, từ chối query string và đọc stream tối đa 1.024 byte (chỉ chấp nhận body rỗng hoặc `{}` không trùng khóa).
  - Giao dịch 1 (`REPEATABLE READ`) đánh giá xác định, chèn bản ghi tự chứa kèm `template_fallback` vào `public.thpt_academic_checks` và `COMMIT` + giải phóng `PoolClient` trước khi gọi Chroma hoặc OpenAI.
  - Nếu `reason !== "no_profile"`, hệ thống truy xuất tùy chọn tối đa 4 chunk `public` (`externalPublicOnly: true`), gọi `gpt-6-luna` với `store: false`, kiểm tra nhất quán và cập nhật lời giải thích/trích dẫn hoặc cảnh báo (`AI_EXPLANATION_UNAVAILABLE`, `AI_EXPLANATION_BLOCKED`, `AI_EXPLANATION_INCONSISTENT`) ngoài giao dịch 1.

## Biến môi trường `ACADEMIC_REFERENCE_AT`

- `ACADEMIC_REFERENCE_AT` là biến cấu hình tùy chọn chỉ đọc phía máy chủ, được chuẩn hóa qua `normalizeIsoTimestamp`.
- Khi được khai báo (ví dụ `ACADEMIC_REFERENCE_AT=2026-10-24T12:00:00+07:00` trong `playwright.config.ts`), biến này ấn định `reference_at` dùng để chọn snapshot (`as_of <= reference_at`) và quy tắc (`effective_from <= reference_at < effective_to`), tách biệt hoàn toàn với `checked_at` (thời điểm thực thi thực tế).
- Nếu không đặt `ACADEMIC_REFERENCE_AT`, máy chủ mặc định dùng `ctx.now`. Không endpoint HTTP nào nhận `referenceAt`, `studentId` hay ngưỡng quy tắc từ client.

## Giới hạn và phạm vi kiểm chứng

- **Khóa đồng thời trong tiến trình (`inFlightActors`):** `productionInFlightAcademicChecks` là `Set<string>` theo `actor.id` trong bộ nhớ của một tiến trình Node.js duy nhất (trả `409 CHECK_BUSY` khi cùng học sinh gửi trùng lượt kiểm tra trong cùng tiến trình). Đây là giới hạn cho môi trường lab đơn tiến trình; nếu mở rộng đa tiến trình/nhiều instance cần thay bằng khóa phân tán hoặc PostgreSQL advisory lock.
- **Phạm vi trình kiểm tra nhất quán (`verifyExplanationConsistency`):** Bộ kiểm tra xác minh JSON schema `academic_explanation`, đối chiếu `declaredOverallStatus`, `declaredRequiresStaffReview`, `declaredReason`, đủ 3 `conditionNotes` đúng mã/trạng thái, `citedChunkIds` nằm trong danh sách chunk `public` đã cấp, số buổi nghỉ không bị bịa sai và các mẫu khẳng định/phủ định trái `overallStatus` hoặc tuyên bố quyết định chính thức của nhà trường. Đây là rào chắn cấu trúc và phát hiện mâu thuẫn xác định, **không** phải bộ chứng minh ngữ nghĩa tổng quát hay thay thế rà soát chuyên môn; do đó phần sự kiện xác định + lưu ý thẩm quyền luôn được ghép cứng qua `composeVerifiedExplanation` và quy tắc TT89 (`requiresStaffReview = true`) luôn giữ `overallStatus = "insufficient_data"`.
- **Mã cấu hình `config_key`:** Bản ghi `public.thpt_academic_checks` lưu `config_key = "openai-academic-explanation-v1"` để truy vết adapter hiện tại (`gpt-6-luna`, `store: false`, schema `academic_explanation`). Mã này **chưa phải** bản cấu hình đánh giá B0–B3 được đóng băng ở T12.

## Toàn vẹn dữ liệu & kiểm thử

- Migration `005-academic-checks` gắn trigger `thpt_academic_checks_guard` cấm `UPDATE` mọi cột định danh, metadata nguồn và kết quả xác định; vai trò runtime `doan2_app` vẫn chỉ có quyền `SELECT` trên `thpt_students`, `thpt_academic_snapshots`, `thpt_rule_versions` và chỉ được `UPDATE` các cột giải thích/telemetry trên `thpt_academic_checks`.
- Chạy kiểm thử:
  - Unit: `npm test` (`tests/unit/eligibility.test.ts` gồm 18 ca oracle T07 + verifier + adapter).
  - Integration: `npm run test:integration` (`tests/integration/academic-check.test.ts`).
  - E2E: `npm run test:e2e` (`tests/e2e/academic.spec.ts` trên desktop và mobile với fixture loopback `127.0.0.1:11435`).
