# T09 — Vận hành Soạn & Sửa Nháp Phiếu Tư Vấn Nội Bộ (`/tickets`)

Tài liệu này mô tả phạm vi triển khai, lược đồ PostgreSQL, quyền tối thiểu, HTTP API và cách kiểm chứng cho **T09** (`Soạn/sửa nháp phiếu tư vấn nội bộ` — UC-07).

## 1. Phạm vi & Ranh giới với T10–T11

- **Trong phạm vi T09:**
  - Học sinh (`student`) tạo bản nháp thủ công (`useAi: false`) hoặc nhờ AI gợi ý (`useAi: true`, `gpt-6-luna`, `store: false`) chỉ từ các lượt hội thoại và tài liệu công khai đã phát hành mà học sinh **chủ động chọn**.
  - Sửa bản nháp (`PATCH /api/tickets/:id`) với khóa lạc quan `expectedRevision`.
  - Xem danh sách (`GET /api/tickets`) và chi tiết (`GET /api/tickets/:id`) với cơ chế cô lập vai trò/chủ sở hữu và tự động ẩn nội dung phụ thuộc khi nguồn bị thu hồi hoặc hết hiệu lực.
  - Giao diện `/tickets` tách nhánh server cho `student` và `staff` (không serialize dữ liệu hội thoại/nguồn riêng của học sinh sang giao diện cán bộ).
- **Ngoài phạm vi T09 (thuộc T10–T11):**
  - Xem trước và xác nhận gửi phiếu qua `action_confirmations` (`T10`).
  - Cán bộ soạn/xem trước/công bố phản hồi và học sinh đóng phiếu (`T11`).

## 2. Cơ sở dữ liệu & Quyền tối thiểu (`006-tickets`)

- **Cơ sở dữ liệu & Quyền tối thiểu (`006-tickets` & `006b-tickets-hardening`):**
  - `public.advisory_tickets`: lưu phiếu với kiểm tra máy trạng thái (`draft -> submitted -> answered -> closed`), telemetry AI (`manual` vs `ai_assisted`), và trigger `advisory_tickets_guard()` + trigger deferred `advisory_tickets_event_correspondence_guard()` bắt buộc phiếu mới phải là `draft` revision 1, khóa sửa trường bất biến và ép mỗi revision đều có bản ghi `ticket_events` khớp trạng thái khi `COMMIT`.
  - `public.advisory_ticket_sources`: lưu 1..6 tài liệu công khai đính kèm rõ ràng; trigger `advisory_ticket_sources_guard()` khóa dòng cha `FOR UPDATE` để chặn sửa/xóa khi phiếu không còn ở `draft`.
  - `public.advisory_ticket_dependencies`: theo dõi bí mật các `document_version_id` mà lượt tạo nháp AI phụ thuộc (gồm citation từ lượt trợ lý đã chọn và nguồn truyền cho AI), không lộ lịch sử hội thoại gốc; bất biến và chỉ cho phép chèn trong transaction tạo bản nháp ban đầu (`created_xid = pg_current_xact_id()`).
  - `public.ticket_events` & `public.ticket_event_sources`: nhật ký append-only có kiểm tra actor/status/revision theo khóa dòng cha và ràng buộc tham chiếu đầy đủ tới `document_versions` (dùng `FOR SHARE` và khóa `created_xid` trong transaction tạo sự kiện, không cần quyền `UPDATE` cho `doan2_app` và không dùng mảng `uuid[]` thiếu khóa ngoại).
  - Cổng dọn dẹp kiểm thử `public.ticket_test_cleanup_allowed()` chỉ cho phép `DELETE` khi `current_database() = 'doan2_identity_test'`, đúng chủ sở hữu bảng (`current_user` là owner của `advisory_tickets`, khác `doan2_app`) và bật `doan2.allow_test_cleanup = 'on'`.
  - Ngân sách token gợi ý AI dùng cận trên bảo thủ `estimateConservativeTicketPromptTokens` (`ceil(UTF8 bytes / 2) + 128 <= 7.680`).
- Quyền `doan2_app` được cấp qua `scripts/provision-lab.ts` sau bước `REVOKE ALL`: chỉ có `SELECT, INSERT` và `UPDATE` giới hạn cột trên `advisory_tickets`, `SELECT, INSERT, DELETE` trên `advisory_ticket_sources`, và chỉ `SELECT, INSERT` trên `advisory_ticket_dependencies`, `ticket_events`, `ticket_event_sources`.

## 3. HTTP Endpoints

| Method & Path | Quyền | Ghi chú |
|---|---|---|
| `GET /api/tickets` | `student`, `staff` | Phân trang `page` (1..100000), `pageSize` (1..100), `status`. Cán bộ chỉ thấy phiếu `submitted`/`answered`/`closed` được phân công cho mình; `?status=draft` trả rỗng. |
| `POST /api/tickets` | `student` + Origin/CSRF | Tạo bản nháp (`201`). Thân JSON tối đa `131.072` byte; tiêu đề `1..200` code points, nội dung `1..8000` code points. |
| `GET /api/tickets/:id` | `student` (chủ), `staff` (được phân công & không phải `draft`) | Ngoài quyền trả `404`. Tự động che nguồn/nội dung nếu nguồn phụ thuộc bị thu hồi hoặc hết hạn. Cán bộ chỉ nhận sự kiện chính thức. |
| `PATCH /api/tickets/:id` | `student` (chủ) + Origin/CSRF | Cập nhật bản nháp khi `status = 'draft'` và khớp `expectedRevision` (`200`, sai phiên bản/trạng thái trả `409`). |

Mọi response từ các endpoint trên đều trả `Cache-Control: private, no-store`.

## 4. Lệnh kiểm chứng

```powershell
npm run db:migrate
npm run db:provision
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:integration
npm run build
npm run test:e2e
```
