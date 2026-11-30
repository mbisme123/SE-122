# Vận hành chat T06 (OpenAI-compatible)

Chỉ dùng dữ liệu giả lập và tài liệu công khai. Cấu hình `store: false` trong `/v1/chat/completions` để không lưu trạng thái hội thoại phía nhà cung cấp. Không nhập dữ liệu cá nhân hoặc bí mật.

Giới hạn câu hỏi là 4.000 code point; đồng thời toàn bộ JSON của yêu cầu chỉ được tối đa 8 KiB UTF-8. Hai giới hạn độc lập: ký tự nhiều byte có thể làm JSON vượt 8 KiB trước khi câu hỏi đạt 4.000 code point.

Cấu hình trong `.env` (chỉ ở server):
- `OPENAI_BASE_URL=https://api.shopaikey.com/v1`
- `OPENAI_API_KEY=<khóa bí mật>`
- `OPENAI_EMBEDDING_MODEL=text-embedding-3-small` (1.024 chiều, $0.02 / 1M tokens)
- `OPENAI_GENERATION_MODEL=gpt-6-luna` ($0.24 / 1M input tokens, $0.90 / 1M output tokens; ngân sách hiện có $10)

Chạy `npm run lab:knowledge-smoke -- --confirm-live-openai` và `npm run lab:chat-smoke -- --confirm-live-openai` khi muốn kiểm thử live với dịch vụ thật, nguồn công khai giả lập, trích dẫn và che câu trả lời sau thu hồi. Script chỉ chấp nhận database test và Chroma loopback, tạo tài nguyên có dấu sở hữu riêng và dọn sau khi chạy. Không tự retry khi kết quả chưa chắc chắn; kiểm tra lịch sử và tình trạng cleanup trước.
