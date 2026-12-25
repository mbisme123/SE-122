# T11 — Vận hành Phản hồi Cán bộ, Xác nhận Công bố & Sinh viên Đóng Phiếu

Tài liệu này mô tả luồng cán bộ phản hồi và học sinh đóng phiếu trong **T11** (UC-09, UC-10, UC-11), gồm các migration `008-ticket-replies-hardening` và `008b-ticket-replies-audit-fixes`.

## 1. Phạm vi & Ranh giới

- **Trong phạm vi T11:**
  - Cán bộ được phân công xem hàng đợi phiếu đã gửi (có lọc trạng thái), chọn tài liệu công khai, tự soạn hoặc nhờ AI gợi ý phản hồi từ nguồn `public` (`config_key = "openai-ticket-reply-v1"`, `gpt-6-luna`, `store: false`), xem trước chuẩn hóa kèm token 5 phút (`POST /api/tickets/:id/reply-previews`) và xác nhận công bố nguyên tử kèm `Idempotency-Key` (`POST /api/tickets/:id/replies`) chuyển `submitted -> answered`.
  - Học sinh chủ phiếu đọc mục **Phản hồi chính thức từ cán bộ** (tự động che nội dung nếu nguồn hiển thị hoặc phụ thuộc ẩn bị thu hồi/hết hiệu lực) và xác nhận đóng phiếu (`POST /api/tickets/:id/closures`, `answered -> closed`, chỉ đọc, không hỗ trợ mở lại).
- **Ngoài phạm vi T11:**
  - Không gửi email thông báo, không đính kèm tệp, không mở lại phiếu đã đóng, không thay đổi phân công ngoài cấu hình mặc định, không bao gồm T12+ hoặc T23–T25.

## 2. Cơ sở dữ liệu và quyền tối thiểu

- Mỗi migration khóa `advisory_tickets`, `ticket_events`, `action_confirmations`, `action_confirmation_sources` và `ticket_event_sources` ở chế độ `SHARE ROW EXCLUSIVE` trước khi kiểm tra dữ liệu cũ. Hai bảng nguồn phải có thứ tự liên tục `1..N`. Sự kiện `answered` phải có revision bằng revision của phiếu `answered` hoặc bằng revision của phiếu `closed` trừ 1. Sự kiện phải khớp xác nhận đã tiêu thụ về giao dịch, nội dung và nguồn. Giới hạn revision theo trạng thái là `draft <= 2147483644`, `submitted <= 2147483645` và `answered <= 2147483646`.
- Mỗi gợi ý AI thành công tạo một UUID trong `ticket_reply_drafts`, gắn phiếu, cán bộ, hash phiên và revision. `ticket_reply_draft_provenance` lưu toàn bộ phiên bản nguồn, gồm tiêu đề tài liệu đính kèm đã đưa vào prompt, nguồn đã chọn, phiên bản của đoạn truy xuất và phụ thuộc kế thừa từ phiếu hoặc bản nháp cha. Trigger chỉ cho thêm nguồn trong giao dịch tạo bản nháp và kiểm tra nguồn công khai đã phát hành, còn hiệu lực tại `created_at`. Gợi ý thiếu bằng chứng trả `replyDraftId: null` và giữ các bản nháp đã tạo.
- Khi xem trước, máy chủ tính hash và lưu hợp của `sourceRefs`, phụ thuộc bản nháp và phụ thuộc phiếu. Một trình soạn đã mở trước khi nâng cấp có thể dùng dữ liệu `ticket_reply_draft_dependencies` còn khớp với phiên và revision. Khi công bố, `action_confirmation_dependencies` được đối chiếu với `ticket_event_dependencies` trong cùng giao dịch. Nguồn hiển thị hoặc phụ thuộc ẩn bị thu hồi hay hết hiệu lực sẽ che nội dung phản hồi ở các lượt đọc sau.
- Chỉ mục `action_confirmations_one_consumed_per_ticket_action_idx` giới hạn một xác nhận được tiêu thụ cho mỗi phiếu và hành động. Xác nhận chỉ được tiêu thụ trong giao dịch sau giao dịch tạo. Với `doan2_app`, PostgreSQL kiểm tra hạn token theo đồng hồ thực và xác thực vai trò, tài khoản, phiên tại thời điểm muộn hơn giữa `consumed_at` và đồng hồ thực.
- `doan2_app` có quyền `SELECT, INSERT` trên các bảng bản nháp, nguồn gốc và phụ thuộc. Trigger `SECURITY DEFINER` dọn bản nháp theo phiên khi đăng xuất và theo phiếu khi công bố. Trigger đăng xuất khóa các xác nhận mở theo ID tăng dần trước khi thu hồi. [Quyền trong script provision](../../scripts/provision-lab.ts)

## 3. Thứ tự khóa DAG & Adapter AI

- Mọi transaction ghi phiếu đặt `SET LOCAL lock_timeout = '3000ms'` (SQLSTATE `55P03` ánh xạ sang `409 TICKET_BUSY`) và khóa theo thứ tự cố định:
  `auth_sessions` -> `advisory_tickets` -> `action_confirmations` (`ORDER BY id ASC FOR UPDATE`) -> `users` (`ORDER BY id ASC FOR SHARE`) -> `document_versions` (`ORDER BY id ASC FOR SHARE`).
- Xác thực HTTP đọc phiên trước rồi cập nhật `last_seen_at` theo cơ chế `SKIP LOCKED` sau khi kiểm tra vai trò và, với yêu cầu ghi, Origin/CSRF. Danh sách và chi tiết kiểm lại phiên, tài khoản và vai trò trong snapshot đọc. Các thao tác ghi kiểm lại phiên và vai trò trước khi báo lỗi phụ thuộc trạng thái và kiểm lại thời gian sau khi khóa nguồn.
- `draftTicketReply` chỉ truy xuất nguồn công khai qua `externalPublicOnly: true`. Truy vấn nạp dữ liệu PostgreSQL và các giao dịch đọc bị giới hạn theo ngân sách thời gian còn lại. Sau `countTokens`, ngay trước khi gọi sinh nội dung, một snapshot `REPEATABLE READ READ ONLY` mới kiểm tra phiên, tài khoản cán bộ, trạng thái phiếu và toàn bộ nguồn hoặc phụ thuộc của prompt. Ngân sách prompt là `7_680` tokens.
- Adapter gửi hướng dẫn trong message `system` và dữ liệu phiếu, gợi ý nhập tay, đoạn truy xuất, nguồn cho phép dưới dạng JSON trong message `user`. Bộ kiểm tra đầu ra từ chối khóa JSON trùng, URL tùy ý và tuyên bố giả mạo việc công bố hoặc đóng phiếu.

- Với tài liệu cán bộ chọn, tài liệu tối đa 12 đoạn vẫn được lấy theo thứ tự gốc. Với tài liệu dài hơn, truy xuất vector giới hạn theo phiên bản và chạy ngoài giao dịch PostgreSQL. Phần dành cho nguồn chọn có tối đa 12 đoạn, ưu tiên lấy một đoạn từ mỗi nguồn đã qua kiểm tra trước khi bổ sung các đoạn tiếp theo. Lỗi truy xuất đi qua xử lý lỗi gợi ý AI hiện có. Giới hạn token và kiểm tra lại quyền, hiệu lực và nguồn trước khi sinh nội dung vẫn được áp dụng. Nếu không thể giữ ít nhất một đoạn hợp lệ từ mỗi nguồn đã chọn trong ngân sách, ứng dụng báo lỗi đầu vào trước khi sinh.

## 4. HTTP Endpoints

| Method & Path | Quyền | Ghi chú |
|---|---|---|
| `POST /api/tickets/:id/reply-drafts` | `staff` được phân công + Origin/CSRF | `200`. Nhận `useAi` và các trường tùy chọn `expectedRevision`, `body`, `sourceRefs`, `parentDraftId`. Bỏ `expectedRevision` thì máy chủ dùng revision của phiếu đã khóa. |
| `POST /api/tickets/:id/reply-previews` | `staff` được phân công + Origin/CSRF | `201`. Bắt buộc `expectedRevision`, `body`, `sourceRefs` (mảng 0–6 UUID, dùng `[]` nếu không chọn nguồn). Tùy chọn `replyDraftId` và `composerGeneration`. |
| `POST /api/tickets/:id/replies` | `staff` được phân công + Origin/CSRF + `Idempotency-Key` | `201`, tiêu thụ token, chuyển `submitted -> answered`; replay giữ `replayStatus = "answered"` kèm redaction hiện tại. |
| `POST /api/tickets/:id/closures` | `student` chủ phiếu + Origin/CSRF + `Idempotency-Key` | `201`, chuyển `answered -> closed` nguyên tử, chỉ đọc vĩnh viễn. |

Mọi phản hồi đều trả `Cache-Control: private, no-store`. `parentDraftId` và `replyDraftId` khi là UUID phải khớp phiếu, cán bộ, phiên và revision. Preview gửi `replyDraftId: null` cho nội dung viết thủ công mới. Máy chủ kiểm tra nguồn chọn và phụ thuộc của phiếu, đồng thời giữ provenance của các nháp AI khác trong phiên. Client cũ bỏ trường `replyDraftId` tiếp tục kế thừa phụ thuộc của phiên. `composerGeneration` là số nguyên dương an toàn của JavaScript, lưu dưới dạng `bigint`. Yêu cầu có thế hệ cũ hơn bản xem trước mở cùng phiếu, cán bộ, phiên và revision nhận `409 TICKET_CONFLICT` trước khi máy chủ thu hồi token nào.

Giao diện khóa thao tác của phiếu cũ trong khi chuyển sang phiếu khác. Phản hồi từ lần thử lại công bố có thể xác nhận giao dịch trước đó, trong khi giao diện giữ revision mới hơn đã quan sát và tải lại chi tiết hiện tại. Các lần thử lại với kết quả chưa xác định giữ khóa idempotency, gồm timeout, lỗi máy chủ, `409` không đọc được và `2xx` sai DTO. Giao diện tải lại nguồn công khai qua trang `/tickets` và cho phép cán bộ bỏ chọn nguồn vừa mất hiệu lực. Khi AI thiếu bằng chứng, nội dung và ID bản nháp hiện tại được giữ. Cán bộ có thể dùng **Xóa nháp AI để soạn thủ công** để bỏ gắn bản nháp đang soạn.

## 5. Dọn xác nhận hết hạn

Chạy `npm run db:prune-confirmations` với `MIGRATION_DATABASE_URL` trỏ đến cơ sở dữ liệu lab bằng tài khoản quản trị. Lệnh chỉ xóa xác nhận chưa tiêu thụ đã quá hạn và đã được tạo hơn 5 phút, cùng nguồn và phụ thuộc của xác nhận đó. Ngưỡng này giữ đủ cửa sổ giới hạn 20 lần xem trước trong 5 phút trên mỗi cán bộ, phiếu và hành động. Lệnh cũng dọn bản nháp và phụ thuộc không còn phiên cán bộ hợp lệ hoặc không còn khớp trạng thái/phân công/revision của phiếu. Số lượng báo ra là số xác nhận đã xóa.

## 6. Lệnh kiểm chứng

```powershell
npm run db:migrate
npm run db:provision -- --test
npm run format
npm run format:check
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build
npm run test:e2e
```
