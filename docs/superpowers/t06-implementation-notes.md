# T06 — Ghi chú trong quá trình triển khai

- Task 3: `countTokens` đo văn bản prompt gửi tới Gemini; overhead do structured schema phía provider có thể không được tính. Cần dự phòng khi áp dụng ngưỡng đầu vào ở Task 6.
- Task 5: cursor giữ đủ micro giây của PostgreSQL; test bao phủ nguồn bị thu hồi, hết hạn, staff và câu trả lời mất trích dẫn. Không đưa các lượt bị che vào lịch sử model.
