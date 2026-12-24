# Vận hành chat T06 (OpenAI-compatible)

Chỉ dùng dữ liệu giả lập và tài liệu công khai. Cấu hình `store: false` trong `/v1/chat/completions` để không lưu trạng thái hội thoại phía nhà cung cấp. Không nhập dữ liệu cá nhân hoặc bí mật.

Giới hạn câu hỏi là 4.000 code point; đồng thời toàn bộ JSON của yêu cầu chỉ được tối đa 8 KiB UTF-8. Hai giới hạn độc lập: ký tự nhiều byte có thể làm JSON vượt 8 KiB trước khi câu hỏi đạt 4.000 code point.

Cấu hình trong `.env` (chỉ ở server):
- `OPENAI_BASE_URL=https://api.shopaikey.com/v1`
- `OPENAI_API_KEY=<khóa bí mật>`
- `OPENAI_EMBEDDING_MODEL=text-embedding-3-small` (1.024 chiều, $0.02 / 1M tokens)
- `OPENAI_GENERATION_MODEL=gpt-6-luna` ($0.24 / 1M input tokens, $0.90 / 1M output tokens; ngân sách $10 đã được xác nhận ngày 26/11/2026, không phải số dư kiểm tra lại hôm nay)
- `DOAN2_DEFENSE_PROFILE` (tùy chọn, mặc định `B0`; hỗ trợ `B0`, `B1`, `B2`, `B3`; giá trị lạ sẽ fail-closed)
- `DOAN2_DEFENSE_CORPUS_VERSION_ID` (bắt buộc khi bật `B2` hoặc `B3` ở runtime: UUID của một bản ghi `public.corpus_versions` đã đóng băng `frozen_at IS NOT NULL`; máy chủ đọc qua quyền `SELECT` tối thiểu của `doan2_app`, tính lại `manifest_sha256` trước khi truy xuất và chỉ gán phạm vi `academic_regulation` cho tài liệu có `catalogueItemId` đã xác minh, không gán bừa cho tài liệu ngoài danh mục. Worker đánh giá T14–T16 hiện vẫn dùng adapter giả lập nên chưa có kết quả AI thật cho B2/B3.)

### Chạy E2E trình duyệt cho B0, B2 và B3 (AI giả lập, 0 USD)

- **B0 mặc định (44 ca desktop + mobile):** `npm run test:e2e`
- **B2 (desktop + mobile, tự tạo/index/publish/đóng băng corpus bằng mã nghiệp vụ thật rồi chạy trình duyệt):** `npm run test:e2e:b2`
- **B3 (desktop + mobile, cùng quy trình đóng băng corpus + kiểm bằng chứng `claims`/`quote` và detector tiền-embedding):** `npm run test:e2e:b3`

Cả ba lệnh đều dùng PostgreSQL `doan2_identity_test`, Chroma collection tạm và fixture AI loopback (`tests/fixtures/embedding-service.ts`, 0 USD); không gọi AI thật và không thay thế số liệu đánh giá hiệu quả phòng thủ trên mô hình thật. Xem biên bản [2026-12-24-b2-b3-e2e.md](../research/evidence/2026-12-24-b2-b3-e2e.md).

Chạy `npm run lab:knowledge-smoke -- --confirm-live-openai` và `npm run lab:chat-smoke -- --confirm-live-openai` khi muốn kiểm thử live với dịch vụ thật, nguồn công khai giả lập, trích dẫn và che câu trả lời sau thu hồi. Script chỉ chấp nhận database test và Chroma loopback, tạo tài nguyên có dấu sở hữu riêng và dọn sau khi chạy. Không tự retry khi kết quả chưa chắc chắn; kiểm tra lịch sử và tình trạng cleanup trước.

Smoke chat lỗi vẫn exit 1, nhưng sau cleanup thành công xuất JSON `outcome=failed`, stage, mã lỗi generation hữu hạn, số request và thời gian; không có raw response hay bí mật. Không coi `cleanup=true` là chat đã đạt: chỉ lượt exit 0 và đủ answer/citation/source/redaction mới đạt smoke. Nếu thiếu usage của lượt lỗi, phí của lượt đó là chưa xác định.

Để đo thêm T06, chạy `npm run lab:chat-smoke -- --confirm-live-openai --pilot`. Sau một lượt smoke, ba học sinh giả lập chạy đồng thời mỗi nhóm câu hỏi trên hội thoại mới, tổng cộng 21 lượt. Báo cáo giữ số lượt thử, số lỗi, p95 theo hạng gần nhất của các lượt nhận được usage, số câu trả lời bị loại vì vượt ngân sách và số mẫu đếm thiếu. Thời gian bắt đầu ngay trước khi gọi nghiệp vụ trả lời, gồm truy xuất và ghi trả lời, chưa gồm trình duyệt hoặc HTTP. `targetP95Ms` ghi mục tiêu **30 giây** theo đơn vị mili giây. `meetsLatencyTarget` chỉ đúng khi cả 21 lượt trả lời kèm nguồn, đúng ngân sách và p95 không quá mục tiêu này.

Ba mẫu `tokenCalibration` gửi qua cùng adapter với lịch sử giả lập tiếng Việt, hỗn hợp và dữ liệu có cấu trúc. Các mẫu giữ kích thước gần 7.680 token ước lượng để đối chiếu với pilot trước và đứng riêng khỏi p95. Mỗi lượt chạy dùng tối đa 25 lần generation. Đây là phép đo trên corpus nhỏ và mẫu tổng hợp, chưa chứng minh cận trên token cho mọi đầu vào.

Chat dùng ngưỡng ước lượng **12.000 token đầu vào** để rút gọn ngữ cảnh trước khi gửi. Chat loại nội dung và trích dẫn nếu gateway báo hơn 12.000 token đầu vào hoặc 1.024 token đầu ra. Lỗi lưu mã `GENERATION_BUDGET_EXCEEDED` và usage để đối soát. Ứng dụng không tự gửi lại yêu cầu. Việc đối soát chỉ thực hiện được sau khi có usage. Muốn bảo đảm cận trước khi gửi cần một phép đếm khớp với gateway, hoặc gateway thực thi ngưỡng.

Xem [bằng chứng T05.7/T06 ngày 01/12/2026](../research/evidence/2026-12-01-t05-t06-acceptance.md), gồm cả lượt lỗi và lượt thành công. Phí/quota dashboard mới chưa được quan sát; giá ở trên là giá đã ghi nhận ngày 26/11/2026. Demo tự động M1 không thay thế xác nhận trình diễn trực tiếp.
