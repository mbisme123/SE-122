# Vận hành chat T06

Chỉ dùng dữ liệu giả lập và tài liệu công khai. Gemini free tier có thể dùng dữ liệu để cải thiện sản phẩm; `store: false` tắt lưu Interaction nhưng không thay đổi điều khoản free tier. Không nhập dữ liệu cá nhân hoặc bí mật.

Giới hạn câu hỏi là 4.000 code point; đồng thời toàn bộ JSON của yêu cầu chỉ được tối đa 8 KiB UTF-8. Hai giới hạn độc lập: ký tự nhiều byte có thể làm JSON vượt 8 KiB trước khi câu hỏi đạt 4.000 code point.

Cấu hình `GEMINI_API_KEY` và `GEMINI_GENERATION_MODEL=gemini-3.1-flash-lite` trong môi trường lab. Trước 07/05/2027, kiểm tra lại vòng đời model và xin duyệt model thay thế nếu cần. Kiểm tra quota và giá thực tế trên dashboard trước khi chạy live.

Chạy `npm run lab:chat-smoke -- --confirm-live-gemini` để kiểm thử nguồn công khai giả lập, trích dẫn và che câu trả lời sau thu hồi. Script chỉ chấp nhận database test và Chroma loopback, tạo tài nguyên có dấu sở hữu riêng và dọn sau khi chạy. Không tự retry khi kết quả chưa chắc chắn; kiểm tra lịch sử và tình trạng cleanup trước.

Trước smoke, ghi tier, quota, billing và snapshot bảng giá chính thức, đồng thời đặt giới hạn dừng; sau smoke đối chiếu dashboard và ghi vào [mẫu bằng chứng](../research/evidence/t06-gemini-smoke-template.md). Nếu không xem được giá trị, ghi `not observed`, không suy ra phí bằng 0. So sánh token đếm trước với usage đầu vào chỉ là số đo của request đó, không chứng minh overhead cố định cho mọi prompt.
