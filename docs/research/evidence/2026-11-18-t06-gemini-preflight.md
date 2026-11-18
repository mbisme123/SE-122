# T06 Gemini — bằng chứng trước smoke đo token

- Ghi nhận: 2026-11-18 14:37 UTC / 21:37 giờ Việt Nam. Thời điểm chụp các ảnh không hiển thị; số liệu quota có thể đã thay đổi.
- Người dùng cung cấp ảnh dashboard cho thấy project ở **Free level**; người dùng xác nhận không đăng ký trả phí.
- Ảnh giới hạn Gemini 3.1 Flash Lite cho thấy tại thời điểm chụp: RPM 1/15, TPM 123/250.000 và RPD 2/500. Đây là số dùng/giới hạn, không phải chi phí.
- Billing/charge quan sát trên dashboard: `not observed`; người dùng xác nhận mục này không hiển thị. Không suy ra khoản charge thực tế bằng 0.
- [Bảng giá Gemini chính thức](https://ai.google.dev/gemini-api/docs/pricing), đối chiếu ngày 18/11/2026: Free Tier của `gemini-3.1-flash-lite` ghi miễn phí đầu vào và đầu ra; `gemini-embedding-2` ghi miễn phí đầu vào văn bản. Đây là thông tin biểu giá, không phải bằng chứng hóa đơn project.
- Ngân sách người dùng nêu: chỉ Free Tier, không đăng ký trả phí; dữ liệu cho phép: tổng hợp giả lập và nguồn public.
- Smoke đo token mới: **chưa chạy**; counted/billed/delta, chi phí sau chạy và cleanup của lần đo mới đều `not observed`. Cổng đối chiếu billing/charge vẫn mở; không đánh dấu T06/M1 hoàn tất từ tài liệu này.

Lần smoke cũ ngày 18/11/2026 đã đạt answer/citation/source/redaction và cleanup; lần đó chưa đo `countTokens` so với input usage nên không dùng làm kết quả cho phép đo mới.
