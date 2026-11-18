# T06 — Ghi chú trong quá trình triển khai

- Task 3: `countTokens` đo văn bản prompt gửi tới Gemini; overhead do structured schema phía provider có thể không được tính. Cần dự phòng khi áp dụng ngưỡng đầu vào ở Task 6.
- Task 5: cursor giữ đủ micro giây của PostgreSQL; test bao phủ nguồn bị thu hồi, hết hạn, staff và câu trả lời mất trích dẫn. Không đưa các lượt bị che vào lịch sử model.
- Task 6 dùng ngưỡng prompt 7.680 token để dành 512 token cho overhead schema so với giới hạn 8.192. Đây là dự phòng, không chứng minh chính xác overhead phía Gemini; cần đo khi smoke thật. Prompt tối thiểu vượt ngưỡng được lưu thành lượt lỗi và trả validation; kết nối đang giữ khóa được tái sử dụng để tránh tắc khi pool chỉ có một kết nối.
