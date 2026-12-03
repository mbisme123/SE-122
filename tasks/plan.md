# Kế hoạch DoAn2

Kế hoạch chính: [Kế hoạch làm việc 14 tuần](../docs/superpowers/plans/2026-10-23-doan2-work-plan.md).

Kế hoạch sửa lại T01–T05 sau khi thêm Tailwind và chuyển embedding từ Ollama
sang Gemini: [T01–T05 Gemini và Tailwind](../docs/superpowers/plans/2026-11-14-t01-t05-gemini-tailwind-migration.md).

Kế hoạch T06 gốc dùng Gemini được giữ làm lịch sử:
[T06 Gemini RAG chat](../docs/superpowers/plans/2026-11-16-t06-gemini-rag-chat.md).
Cấu hình hiện hành từ 26/11/2026 là OpenAI-compatible, `text-embedding-3-small` và `gpt-6-luna`, `store: false`, theo [quyết định nghiên cứu](../docs/research/decisions.md).
Ghi chú triển khai: [T06 implementation notes](../docs/superpowers/t06-implementation-notes.md).
Bổ sung nghiệm thu 01/12/2026: [kế hoạch](../docs/superpowers/plans/2026-12-01-t05-t06-acceptance-closure.md), [bằng chứng T05.7/T06 và demo tự động M1](../docs/research/evidence/2026-12-01-t05-t06-acceptance.md).

Kế hoạch T07 (hồ sơ học sinh THPT giả lập, quy tắc có phiên bản TT22/TT89 và oracle độc lập):
[T07 THPT academic fixtures](../docs/superpowers/plans/2026-11-26-t07-thpt-academic-fixtures.md).

Kế hoạch T08 (kiểm tra ba điều kiện học vụ THPT xác định, lưu kết quả trước AI, giải thích `gpt-6-luna` có kiểm chứng và trang `/academic`):
[T08 THPT academic eligibility & explanation](../docs/superpowers/plans/2026-11-30-t08-academic-eligibility-explanation.md).

Danh sách theo dõi: [todo.md](todo.md). Thứ tự phụ thuộc, tệp, giao diện, test và tiêu chí nghiệm thu nằm trong kế hoạch chính; không duy trì một bản kế hoạch thứ hai ở đây.

Ngày 01/12/2026: T05.7/T06 đạt nghiệm thu kỹ thuật lab theo [bằng chứng bổ sung](../docs/research/evidence/2026-12-01-t05-t06-acceptance.md): chống bấm lặp/mất phản hồi, cleanup sau lỗi sau-index, lỗi generation an toàn; smoke gateway thật đạt trên tài nguyên test riêng. Cổng cuối: unit 92/92, integration 152/152, E2E 20/20, typecheck/lint/format/build đạt. M1 tự động đã có biên bản; M1 tổng thể vẫn chờ buổi trình diễn trực tiếp. Phí/quota dashboard mới và phí lượt live lỗi chưa quan sát; không tuyên bố hóa đơn bằng 0. Bước triển khai tiếp theo là T09.

Đề xuất 14 tuần, 1–2 người sau bổ sung module học sinh/điểm; 25 tác vụ và 21 use case. Bằng chứng Ollama/Gemini được giữ làm lịch sử; việc chuyển sang OpenAI và trạng thái nghiệm thu hiện hành nằm ở các liên kết trên và `todo.md`. Cần cập nhật lịch khi có hạn nộp/nhân lực thực tế.

Lịch sử ngày 14/11/2026: unit 52/52, integration 115/115 và E2E desktop/mobile 12/12;
typecheck, lint, format và build đạt. Live smoke và re-index lab chưa có bằng chứng, tài liệu staff vẫn bị
chặn index; không coi T05.7 hay migration tổng thể đã nghiệm thu.

Ngày 26/11/2026: Hoàn thành T07 theo [kế hoạch T07 THPT](../docs/superpowers/plans/2026-11-26-t07-thpt-academic-fixtures.md): hợp đồng THPT, schema `004-academic-thpt` và quyền chỉ đọc `doan2_app`, 15 học sinh giả lập / 17 snapshot / 2 phiên bản quy tắc TT22 & TT89 / 18 ca oracle viết tay (`eval/fixtures/lab.json`) và `scripts/seed-lab.ts`; kiểm thử T07 focused (`academic-contracts` 3/3, `academic-seed-safety` 2/2, `academic-fixtures` 3/3) và typecheck/lint/format/build đạt (engine đánh giá, API/UI và giải thích AI thuộc T08).

Ngày 01/12/2026: Hoàn thành T08 theo [kế hoạch T08 THPT](../docs/superpowers/plans/2026-11-30-t08-academic-eligibility-explanation.md): engine đánh giá ba điều kiện THPT (`THPT-LEARNING`, `THPT-CONDUCT`, `THPT-ABSENCES`), migration `005-academic-checks` (trigger bất biến + quyền tối thiểu `doan2_app`), lưu kết quả xác định trước khi gọi retrieval/OpenAI (`gpt-6-luna`, `store: false`, `config_key = "openai-academic-explanation-v1"`), kiểm tra nhất quán & mẫu dự phòng, HTTP API `/api/me/{academic-profile,eligibility-checks}`, giao diện `/academic`, liên kết điều hướng và tài liệu vận hành `docs/operations/t08-academic.md`; toàn bộ cổng chất lượng đạt (unit 91/91, integration 151/151, E2E desktop/mobile 20/20, typecheck/lint/format/build đạt).

Ngày 02/12/2026: Hoàn thành T09 theo [kế hoạch T09 THPT](../docs/superpowers/plans/2026-12-01-t09-advisory-ticket-drafts.md): hợp đồng `src/contracts/tickets.ts`, bộ kiểm tra JSON lặp `src/server/json-request.ts`, migrations `006-tickets` và `006b-tickets-hardening` (`created_xid xid8`, trigger đối chiếu `advisory_tickets`–`ticket_events`, `SECURITY DEFINER` trên `ticket_event_sources_guard()` và quyền tối thiểu `doan2_app`), logic soạn/sửa nháp riêng tư `src/server/advisory-tickets.ts` với khóa lạc quan `revision`, đọc snapshot `REPEATABLE READ READ ONLY`, giữ lại dấu vết ẩn danh khi nguồn bị thu hồi/hết hiệu lực, gợi ý AI tùy chọn không trạng thái (`gpt-6-luna`, `store: false`, `config_key = "openai-ticket-draft-v1"`), HTTP API `/api/tickets` và `/api/tickets/[id]`, giao diện `/tickets` (học sinh & hàng đợi chỉ đọc cán bộ) và tài liệu `docs/operations/t09-tickets.md`, đã rà soát và khắc phục các phát hiện từ Codex CLI; toàn bộ cổng chất lượng đạt (unit 97/97, integration 153/153, E2E desktop/mobile 22/22, typecheck/lint/format/build đạt). Bước tiếp theo là T10.

Ngày 02/12/2026 — T10: hoàn thành xem trước và xác nhận gửi phiếu tư vấn nội bộ; migration `007-confirmations`, cấu hình cán bộ mặc định, token dùng một lần và idempotency. Xem [kế hoạch T10](../docs/superpowers/plans/2026-12-02-t10-ticket-preview-confirm-submit.md) và [vận hành T10](../docs/operations/t10-ticket-submission.md).
