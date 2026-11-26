# Kế hoạch DoAn2

Kế hoạch chính: [Kế hoạch làm việc 14 tuần](../docs/superpowers/plans/2026-10-23-doan2-work-plan.md).

Kế hoạch sửa lại T01–T05 sau khi thêm Tailwind và chuyển embedding từ Ollama
sang Gemini: [T01–T05 Gemini và Tailwind](../docs/superpowers/plans/2026-11-14-t01-t05-gemini-tailwind-migration.md).

Kế hoạch T06 đã duyệt dùng Gemini free tier `gemini-3.1-flash-lite`:
[T06 Gemini RAG chat](../docs/superpowers/plans/2026-11-16-t06-gemini-rag-chat.md).
Ghi chú triển khai và giới hạn còn lại: [T06 implementation notes](../docs/superpowers/t06-implementation-notes.md).
Kế hoạch đóng các ghi chú đó: [T06 implementation notes closure](../docs/superpowers/plans/2026-11-18-t06-implementation-notes-closure.md).

Kế hoạch T07 (hồ sơ học sinh THPT giả lập, quy tắc có phiên bản TT22/TT89 và oracle độc lập):
[T07 THPT academic fixtures](../docs/superpowers/plans/2026-11-26-t07-thpt-academic-fixtures.md).

Danh sách theo dõi: [todo.md](todo.md). Thứ tự phụ thuộc, tệp, giao diện, test và tiêu chí nghiệm thu nằm trong kế hoạch chính; không duy trì một bản kế hoạch thứ hai ở đây.

Đề xuất 14 tuần, 1–2 người sau bổ sung module sinh viên/điểm; 25 tác vụ và 21 use case. Bằng chứng Ollama cũ vẫn được giữ làm lịch sử, nhưng phần provider của T01 và T05.3–T05.7 phải mở lại cho Gemini. T02 đã có Tailwind và cần kiểm chứng lại; T03–T04 cần hồi quy theo kế hoạch migration. Cần cập nhật lịch khi có hạn nộp/nhân lực thực tế.

Ngày 14/11/2026: unit 52/52, integration 115/115 và E2E desktop/mobile 12/12;
typecheck, lint, format và build đạt.

Ngày 26/11/2026: Chuyển cả Embedding (T05) và LLM Chat (T06) từ Gemini sang chuẩn
OpenAI (`/v1/embeddings` với `text-embedding-3-small` 1.024 chiều và
`/v1/chat/completions` với `gpt-6-luna`, `store: false`) qua
`OPENAI_BASE_URL=https://api.shopaikey.com/v1` và ngân sách $10. Cả hai live smoke
(`lab:knowledge-smoke` và `lab:chat-smoke`) đều đạt và cleanup hoàn tất; xem
[bằng chứng smoke OpenAI](../docs/research/evidence/2026-11-26-t05-t06-openai-smoke.md).
T01–T06 (bao gồm T05.7) đã đóng đầy đủ.

Ngày 26/11/2026: Hoàn thành T07 theo [kế hoạch T07 THPT](../docs/superpowers/plans/2026-11-26-t07-thpt-academic-fixtures.md): hợp đồng THPT, schema `004-academic-thpt` và quyền chỉ đọc `doan2_app`, 15 học sinh giả lập / 17 snapshot / 2 phiên bản quy tắc TT22 & TT89 / 18 ca oracle viết tay (`eval/fixtures/lab.json`) và `scripts/seed-lab.ts`; unit 70/70, integration 142/142, typecheck/lint/format/build đạt (engine đánh giá, API/UI và giải thích AI thuộc T08).
