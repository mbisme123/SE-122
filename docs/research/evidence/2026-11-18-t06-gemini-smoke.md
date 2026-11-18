# T06 Gemini — smoke đo token ngày 18/11/2026

- Thời gian: 2026-11-18 14:43:44 UTC / 21:43:44 giờ Việt Nam.
- Commit chạy: `c8c1152`; model `gemini-3.1-flash-lite`, Interactions API v1, `store: false`.
- Request: 2 embedding, 1 đếm token, 1 generation; dữ liệu giả lập và nguồn public.
- Đếm đầu vào: 121 token; usage đầu vào do provider trả: 122 token; chênh lệch quan sát: **+1 token**. Đầu ra: 81 token; độ trễ: 8.121 ms.
- Kiểm tra answer/citation/source/redaction: đạt; script báo cleanup thành công.
- Trước chạy: ảnh do người dùng cung cấp cho thấy Free level và quota 1/15 RPM, 123/250.000 TPM, 2/500 RPD tại thời điểm chụp; thời điểm chụp không hiển thị. Người dùng xác nhận chưa liên kết billing và chấp nhận dùng Free level + chưa liên kết billing làm bằng chứng cho cổng chi phí.
- Charge trên dashboard trước/sau: `not observed` vì mục charge không hiển thị. Quota sau chạy do người dùng cung cấp: RPM 1/15, TPM 123/250.000, RPD 3/500. Không suy ra đã quan sát hóa đơn bằng 0.
- [Bảng giá Gemini chính thức](https://ai.google.dev/gemini-api/docs/pricing), đối chiếu ngày 18/11/2026: Free Tier ghi đầu vào/đầu ra của `gemini-3.1-flash-lite` và đầu vào văn bản của `gemini-embedding-2` là miễn phí.
- Người xác nhận: chủ project trong hội thoại; dữ liệu định danh project và khóa không được lưu trong artifact.

Chênh lệch +1 nhỏ hơn 512 nên giữ ngưỡng prompt 7.680 theo quy tắc kế hoạch. Đây là một quan sát cho một prompt nhỏ, không phải bảo đảm overhead cố định hoặc giới hạn trên cho prompt khác. Không thay ngưỡng từ một mẫu.
