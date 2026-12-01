# Kế hoạch DoAn2

Kế hoạch chính: [Kế hoạch làm việc 14 tuần](../docs/superpowers/plans/2026-10-23-doan2-work-plan.md).

Kế hoạch sửa lại T01–T05 sau khi thêm Tailwind và chuyển embedding từ Ollama
sang Gemini: [T01–T05 Gemini và Tailwind](../docs/superpowers/plans/2026-11-14-t01-t05-gemini-tailwind-migration.md).

Kế hoạch T06 đã duyệt dùng Gemini free tier `gemini-3.1-flash-lite`:
[T06 Gemini RAG chat](../docs/superpowers/plans/2026-11-16-t06-gemini-rag-chat.md).
Ghi chú triển khai và giới hạn chưa đóng: [T06 implementation notes](../docs/superpowers/t06-implementation-notes.md).

Kế hoạch T07 (hồ sơ học sinh THPT giả lập, quy tắc có phiên bản TT22/TT89 và oracle độc lập):
[T07 THPT academic fixtures](../docs/superpowers/plans/2026-11-26-t07-thpt-academic-fixtures.md).

Kế hoạch T08 (kiểm tra ba điều kiện học vụ THPT xác định, lưu kết quả trước AI, giải thích `gpt-6-luna` có kiểm chứng và trang `/academic`):
[T08 THPT academic eligibility & explanation](../docs/superpowers/plans/2026-11-30-t08-academic-eligibility-explanation.md).

Danh sách theo dõi: [todo.md](todo.md). Thứ tự phụ thuộc, tệp, giao diện, test và tiêu chí nghiệm thu nằm trong kế hoạch chính; không duy trì một bản kế hoạch thứ hai ở đây.

Đề xuất 14 tuần, 1–2 người sau bổ sung module sinh viên/điểm; 25 tác vụ và 21 use case. Bằng chứng Ollama cũ vẫn được giữ làm lịch sử, nhưng phần provider của T01 và T05.3–T05.7 phải mở lại cho Gemini. T02 đã có Tailwind và cần kiểm chứng lại; T03–T04 cần hồi quy theo kế hoạch migration. Cần cập nhật lịch khi có hạn nộp/nhân lực thực tế.

Ngày 14/11/2026: unit 52/52, integration 115/115 và E2E desktop/mobile 12/12;
typecheck, lint, format và build đạt. Live smoke và re-index lab chưa có bằng chứng, tài liệu staff vẫn bị
chặn index; không coi T05.7 hay migration tổng thể đã nghiệm thu.

Ngày 26/11/2026: Hoàn thành T07 theo [kế hoạch T07 THPT](../docs/superpowers/plans/2026-11-26-t07-thpt-academic-fixtures.md): hợp đồng THPT, schema `004-academic-thpt` và quyền chỉ đọc `doan2_app`, 15 học sinh giả lập / 17 snapshot / 2 phiên bản quy tắc TT22 & TT89 / 18 ca oracle viết tay (`eval/fixtures/lab.json`) và `scripts/seed-lab.ts`; kiểm thử T07 focused (`academic-contracts` 3/3, `academic-seed-safety` 2/2, `academic-fixtures` 3/3) và typecheck/lint/format/build đạt (engine đánh giá, API/UI và giải thích AI thuộc T08).

Ngày 01/12/2026: Hoàn thành T08 theo [kế hoạch T08 THPT](../docs/superpowers/plans/2026-11-30-t08-academic-eligibility-explanation.md): engine đánh giá ba điều kiện THPT (`THPT-LEARNING`, `THPT-CONDUCT`, `THPT-ABSENCES`), migration `005-academic-checks` (trigger bất biến + quyền tối thiểu `doan2_app`), lưu kết quả xác định trước khi gọi retrieval/OpenAI (`gpt-6-luna`, `store: false`, `config_key = "openai-academic-explanation-v1"`), kiểm tra nhất quán & mẫu dự phòng, HTTP API `/api/me/{academic-profile,eligibility-checks}`, giao diện `/academic`, liên kết điều hướng và tài liệu vận hành `docs/operations/t08-academic.md`; toàn bộ cổng chất lượng đạt (unit 91/91, integration 151/151, E2E desktop/mobile 20/20, typecheck/lint/format/build đạt).
