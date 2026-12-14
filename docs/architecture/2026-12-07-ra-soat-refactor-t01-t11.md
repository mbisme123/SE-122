# Rà soát refactor Modular Monolith T01–T11

Ngày rà soát 07/12/2026. Phạm vi gồm sáu commit từ `05839cf` đến `fa2900a` và các thay đổi đang có trong workspace tại thời điểm kiểm tra.

## Lỗi đã xác nhận

### 1. T09 đổi hành vi API khi cán bộ lọc bản nháp

Trước refactor, `GET /api/tickets?status=draft` của cán bộ trả `200` với danh sách rỗng. Bản refactor trả `422 INVALID_INPUT` vì tầng nghiệp vụ từ chối riêng bộ lọc này. Đây là ca duy nhất báo lỗi trong lần chạy integration đầy đủ. Nên bỏ điều kiện từ chối riêng để khôi phục hành vi cũ. Truy vấn vẫn giới hạn cán bộ ở phiếu được phân công có trạng thái `submitted`, `answered` hoặc `closed`. [Kiểm tra bộ lọc](../../src/modules/tickets/application/queries.ts#L32) · [Truy vấn PostgreSQL](../../src/modules/tickets/infrastructure/postgres.ts#L1123) · [Ca integration](../../tests/integration/ticket-drafts.test.ts#L1493)

### 2. T06 khởi tạo provider trước khi kiểm tra câu hỏi

Ca thử cô lập với tài khoản học sinh hợp lệ, câu hỏi chỉ có khoảng trắng và thiếu `OPENAI_API_KEY` cho thấy hàm nghiệp vụ trả `INVALID_INPUT`, còn hàm gọi qua composition dừng ở lỗi cấu hình. HTTP adapter ánh xạ lỗi này thành `503 DEPENDENCY_UNAVAILABLE` thay vì `422 INVALID_INPUT`. Nên trì hoãn khởi tạo provider để giữ thứ tự kiểm tra đầu vào như trước refactor. [Composition Chat](../../src/server/composition/chat.ts#L55) · [Kiểm tra câu hỏi](../../src/modules/chat/application/answer.ts#L43) · [Ánh xạ lỗi HTTP](../../src/server/chat-next-adapter.ts#L36)

## Lỗi cần kiểm chứng thêm

### 3. T09 có thể mở lại nút lưu khi đối chiếu chưa xong

Khi máy chủ đã ghi bản nháp nhưng trình duyệt nhận `503`, giao diện yêu cầu tải lại danh sách phiếu trước khi cho lưu tiếp. Qua đọc mã, nếu người dùng đổi bộ lọc trong lúc đối chiếu, request tải danh sách sẽ bị hủy. Hàm tải kết thúc bình thường và bên gọi xóa cờ `createUncertain` dù request đối chiếu chưa cập nhật danh sách. Người dùng có thể bấm lưu lại và tạo bản nháp trùng. Nên chỉ mở lại nút sau khi lần tải dùng để đối chiếu đã cập nhật danh sách thành công. Ca E2E hiện có kiểm tra `503` sau khi ghi thành công và đạt trên cả desktop lẫn mobile. Tình huống đổi bộ lọc giữa hai bước chưa được chạy trên trình duyệt. [Xử lý request bị hủy](../../src/app/(protected)/tickets/ticket-workspace.tsx#L339) · [Nút tải lại danh sách](../../src/app/(protected)/tickets/ticket-workspace.tsx#L1486) · [Ca E2E hiện có](../../tests/e2e/tickets.spec.ts#L415)

### 4. T10 trên mobile có lúc không mở lại nút xem trước

Trong lần chạy E2E đầy đủ, nút **Xem trước trước khi gửi** vẫn bị vô hiệu hóa sau khi khôi phục nội dung bản nháp về giá trị đã lưu. Ca lỗi tại bước kiểm tra `toBeEnabled()` sau 20 giây. Ca desktop đạt và ba lượt chạy lại riêng trên mobile đều đạt. Nguyên nhân và khả năng lỗi liên quan đến refactor vẫn chưa được xác định. [Bước lỗi trong E2E](../../tests/e2e/ticket-submission.spec.ts#L191) · [Điều kiện bật nút trong giao diện](../../src/app/(protected)/tickets/ticket-workspace.tsx#L1795)

## Phần còn thiếu

### 5. Checker kiến trúc bỏ sót type import dạng biểu thức

Ca thử trực tiếp với `inspectModuleSource` xác nhận checker chấp nhận `type T = import("pg").Pool` trong `chat/domain`. Nên kiểm tra thêm nút AST `ImportTypeNode` và thêm ca hồi quy để chặn phụ thuộc này. [Checker](../../scripts/check-architecture.ts#L144) · [Unit test checker](../../tests/unit/architecture.test.ts)

### 6. Tài liệu kiến trúc chưa phản ánh trạng thái hiện tại

README vẫn ghi nghiệp vụ chưa chuyển vào module. Tài liệu kiến trúc ghi đã hoàn tất chuyển T01–T11 nhưng vẫn liệt kê các đợt chuyển module là bước tiếp theo. Cần cập nhật mô tả hiện hành và ghi rõ mốc của bằng chứng nghiệm thu bước 1–2. [README](../../README.md#L23) · [Tài liệu kiến trúc](modular-monolith.md#L29) · [Danh sách bước tiếp theo](modular-monolith.md#L54)

### 7. T06 chưa xác nhận mục tiêu độ trễ và giới hạn token trước khi gửi

Pilot ghi nhận p95 **28,4 giây** với mục tiêu **15 giây** khi ba người dùng chạy đồng thời. Ngưỡng **12.000 token đầu vào** hiện áp dụng cho ước lượng trước khi gửi và số token gateway báo sau phản hồi. Việc lọc theo số thực tế diễn ra sau khi gateway đã xử lý, nên giới hạn thực tế trước khi gửi vẫn chưa được xác nhận. Hai lần rà soát này không chạy lại pilot dùng gateway thật. [Bằng chứng pilot](../research/evidence/2026-12-01-t05-t06-acceptance.md#L3) · [Hướng dẫn vận hành T06](../operations/t06-chat.md#L17)

## Kết quả kiểm thử

| Lần kiểm tra | Hạng mục | Kết quả |
| --- | --- | --- |
| 1 | Unit | 120/120 đạt |
| 1 | Integration độc lập với các dịch vụ Docker | 12/12 đạt |
| 1 | Typecheck, lint, architecture check, format check, production build | Đạt |
| 1 | Integration đầy đủ và E2E | Chưa chạy đầy đủ vì PostgreSQL, Chroma và Keycloak chưa lắng nghe |
| 2 | Integration đầy đủ với Docker | 171/172 đạt. Suite T09 dừng tại bước lọc `status=draft` bằng tài khoản cán bộ |
| 2 | E2E đầy đủ với Docker | 25/26 đạt. Desktop 13/13, mobile 12/13. Ca lỗi là T10 mobile |
| 2 | Chạy lại riêng T10 mobile | 3/3 đạt |
