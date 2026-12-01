# Vận hành chat T06 (OpenAI-compatible)

Chỉ dùng dữ liệu giả lập và tài liệu công khai. Cấu hình `store: false` trong `/v1/chat/completions` để không lưu trạng thái hội thoại phía nhà cung cấp. Không nhập dữ liệu cá nhân hoặc bí mật.

Giới hạn câu hỏi là 4.000 code point; đồng thời toàn bộ JSON của yêu cầu chỉ được tối đa 8 KiB UTF-8. Hai giới hạn độc lập: ký tự nhiều byte có thể làm JSON vượt 8 KiB trước khi câu hỏi đạt 4.000 code point.

Cấu hình trong `.env` (chỉ ở server):
- `OPENAI_BASE_URL=https://api.shopaikey.com/v1`
- `OPENAI_API_KEY=<khóa bí mật>`
- `OPENAI_EMBEDDING_MODEL=text-embedding-3-small` (1.024 chiều, $0.02 / 1M tokens)
- `OPENAI_GENERATION_MODEL=gpt-6-luna` ($0.24 / 1M input tokens, $0.90 / 1M output tokens; ngân sách $10 đã được xác nhận ngày 26/11/2026, không phải số dư kiểm tra lại hôm nay)

Chạy `npm run lab:knowledge-smoke -- --confirm-live-openai` và `npm run lab:chat-smoke -- --confirm-live-openai` khi muốn kiểm thử live với dịch vụ thật, nguồn công khai giả lập, trích dẫn và che câu trả lời sau thu hồi. Script chỉ chấp nhận database test và Chroma loopback, tạo tài nguyên có dấu sở hữu riêng và dọn sau khi chạy. Không tự retry khi kết quả chưa chắc chắn; kiểm tra lịch sử và tình trạng cleanup trước.

Smoke chat lỗi vẫn exit 1, nhưng sau cleanup thành công xuất JSON `outcome=failed`, stage, mã lỗi generation hữu hạn, số request và thời gian; không có raw response hay bí mật. Không coi `cleanup=true` là chat đã đạt: chỉ lượt exit 0 và đủ answer/citation/source/redaction mới đạt smoke. Nếu thiếu usage của lượt lỗi, phí của lượt đó là chưa xác định.

Xem [bằng chứng T05.7/T06 ngày 01/12/2026](../research/evidence/2026-12-01-t05-t06-acceptance.md), gồm cả lượt lỗi và lượt thành công. Phí/quota dashboard mới chưa được quan sát; giá ở trên là giá đã ghi nhận ngày 26/11/2026. Demo tự động M1 không thay thế xác nhận trình diễn trực tiếp.
