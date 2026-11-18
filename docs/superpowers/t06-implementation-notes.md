# T06 — Ghi chú trong quá trình triển khai

- Task 3: `countTokens` đo văn bản prompt gửi tới Gemini; overhead do structured schema phía provider có thể không được tính. Cần dự phòng khi áp dụng ngưỡng đầu vào ở Task 6.
- Task 5: cursor giữ đủ micro giây của PostgreSQL; test bao phủ nguồn bị thu hồi, hết hạn, staff và câu trả lời mất trích dẫn. Không đưa các lượt bị che vào lịch sử model.
- Task 6 dùng ngưỡng prompt 7.680 token để dành 512 token cho overhead schema so với giới hạn 8.192. Đây là dự phòng, không chứng minh chính xác overhead phía Gemini; cần đo khi smoke thật. Prompt tối thiểu vượt ngưỡng được lưu thành lượt lỗi và trả validation; kết nối đang giữ khóa được tái sử dụng để tránh tắc khi pool chỉ có một kết nối.
- Task 7: giới hạn body 8 KiB theo kế hoạch có thể từ chối một câu hỏi ít hơn 4.000 code point nếu mã hóa UTF-8 chiếm nhiều byte; hai giới hạn này cần được ghi rõ khi hoàn thiện giao diện và tài liệu.
- Task 8: khi khởi động `next dev` cho E2E, Next.js cảnh báo phiên bản hiện tại có lỗ hổng đã biết và đề nghị nâng cấp bảo mật. Cần đánh giá/nâng cấp riêng; không tự thay phiên bản trong phạm vi T06. Lần chạy E2E đầu dừng do cảnh báo này, cần chạy lại.
