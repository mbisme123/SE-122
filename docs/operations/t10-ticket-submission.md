# T10 — Vận hành Xem trước & Xác nhận Gửi Phiếu Tư Vấn Nội Bộ

Tài liệu này mô tả phạm vi triển khai, lược đồ PostgreSQL (`007-confirmations`), cấu hình cán bộ phụ trách mặc định, hợp đồng HTTP API và cách kiểm chứng cho **T10** (`Xem trước và xác nhận gửi phiếu tư vấn nội bộ` — UC-08).

## 1. Phạm vi & Ranh giới với T09 / T11

- **Trong phạm vi T10:**
  - Học sinh (`student`) tạo bản xem trước chuẩn hóa ở máy chủ kèm token xác nhận dùng một lần có thời hạn **5 phút** (`POST /api/tickets/:id/submission-previews`).
  - Xác nhận gửi phiếu nguyên tử kèm `Idempotency-Key` (`POST /api/tickets/:id/submissions`): kiểm tra phiên, CSRF/Origin, chủ phiếu, revision, chữ ký SHA-256 nội dung và nguồn đính kèm, hiệu lực nguồn & phụ thuộc AI, và cán bộ phụ trách mặc định đang hoạt động (`role = 'staff'`, `active = true`), rồi tiêu thụ token + gán `assigned_staff_id` + chuyển `draft -> submitted` + ghi `ticket_events` (`submitted`) và `ticket_event_sources` trong cùng một transaction.
  - Tự động thu hồi token mở khi bản nháp được chỉnh sửa hoặc khi phiên đăng nhập bị thu hồi/xóa khỏi `auth_sessions`.
  - Giao diện [SubmissionPreview.tsx](../../src/components/SubmissionPreview.tsx) trong [ticket-workspace.tsx](<../../src/app/(protected)/tickets/ticket-workspace.tsx>) giữ nguyên `pendingSubmission` + `Idempotency-Key` khi mất kết nối không rõ kết quả để đối chiếu/gửi lại an toàn mà không gửi trùng.
- **Ngoài phạm vi T10 (thuộc T11):**
  - Cán bộ soạn/xem trước/công bố phản hồi (`reply-drafts`, `reply-previews`, `replies`) và học sinh đóng phiếu (`closures`).

## 2. Cơ sở dữ liệu & Quyền tối thiểu (`007-confirmations`)

- `public.action_confirmations`:
  - Lưu `actor_id`, `session_binding_hash`, `ticket_id`, `action` (`'submit_ticket' | 'publish_reply'`), `expected_revision` (`1..2147483646`), `content`, `content_sha256`, `token_sha256`, `expires_at` (`<= created_at + 5 minutes`), `consumed_at`, `consumed_xid`, `revoked_at`, `created_xid`.
  - Trigger `action_confirmations_guard()` kiểm tra phiên đăng nhập `authenticated` còn hạn (8 giờ + idle timeout 30 phút) và `users.active = true` đúng vai trò, kiểm tra khớp nội dung với phiếu cha khi `INSERT`, khóa mọi cột bất biến khi `UPDATE` và gán `consumed_xid := pg_current_xact_id()` khi tiêu thụ.
- `public.action_confirmation_sources`:
  - Lưu danh sách `(confirmation_id, ordinal, document_version_id)` đồng bộ từ `advisory_ticket_sources` tại thời điểm xem trước; trigger `SECURITY DEFINER` `action_confirmation_sources_guard()` chỉ cho chèn trong transaction tạo preview.
- Trigger thu hồi khi đăng xuất: `auth_sessions_revoke_confirmations()` (`AFTER DELETE ON public.auth_sessions`, `SECURITY DEFINER`) đặt `revoked_at` cho mọi confirmation chưa tiêu thụ gắn với `OLD.token_hash`.
- Trigger đối chiếu `DEFERRABLE INITIALLY DEFERRED`:
  - `action_confirmations_consume_correspondence_trigger`: ép buộc mọi lượt tiêu thụ token phải có chuyển trạng thái và sự kiện `ticket_events` tương ứng trong cùng transaction (`created_xid = consumed_xid`).
  - `advisory_tickets_event_correspondence_guard()` (nâng cấp từ `006b`): khi phiếu ở trạng thái `submitted`, ép buộc tồn tại `action_confirmations` đã tiêu thụ trong cùng transaction, khớp nguyên văn nội dung (`ticket.title || E'\n\n' || ticket.body`) với `ticket_events.content`, và khớp thứ tự `(ordinal, document_version_id)` trên cả 3 bảng `advisory_ticket_sources`, `action_confirmation_sources` và `ticket_event_sources`.
- Dọn dẹp bảo trì: `public.action_confirmation_maintenance_allowed()` chỉ cho phép role chủ sở hữu (`session_user <> 'doan2_app'`) xóa các dòng chưa tiêu thụ đã hết hạn/đã thu hồi qua `pruneExpiredUnconsumedConfirmations`; các dòng đã tiêu thụ luôn được giữ nguyên.
- Quyền `doan2_app` trong [scripts/provision-lab.ts](../../scripts/provision-lab.ts): chỉ `SELECT, INSERT` trên `action_confirmations`, `action_confirmation_sources` và `UPDATE (consumed_at, revoked_at)` trên `action_confirmations`.

## 3. Cấu hình cán bộ phụ trách mặc định (`src/server/ticket-config.ts`)

- Hệ thống đọc cấu hình fail-closed từ biến môi trường phía server (không đọc từ client hoặc LLM):
  - Đặt **`TICKET_DEFAULT_STAFF_ISSUER`** + **`TICKET_DEFAULT_STAFF_SUBJECT`**, **hoặc** **`TICKET_DEFAULT_STAFF_USER_ID`** (UUID).
  - Thiếu cả hai, chỉ đặt một nửa cặp OIDC, đặt đồng thời cả hai dạng, sai định dạng, hoặc tài khoản cán bộ không tồn tại / `active = false` / `role <> 'staff'` -> từ chối với mã `DEFAULT_STAFF_UNAVAILABLE` (HTTP **503**) và giữ nguyên bản nháp ở trạng thái `draft`.

## 4. HTTP Endpoints

| Method & Path                               | Quyền                                                   | Ghi chú                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/tickets/:id/submission-previews` | `student` (chủ phiếu) + Origin/CSRF                     | Body `{ expectedRevision }`; tạo bản xem trước & token 5 phút (`201`).                                                                                                                                                                                                                                                            |
| `POST /api/tickets/:id/submissions`         | `student` (chủ phiếu) + Origin/CSRF + `Idempotency-Key` | Body `{ expectedRevision, contentHash, confirmationToken }` (từ chối mọi trường dư); chuyển `draft -> submitted` nguyên tử (`201`). Trùng `Idempotency-Key` + cùng payload trả lại `TicketDto` đã lưu; khác payload -> `422`; đang xử lý song song -> `409 TICKET_BUSY`; sai/hết hạn/thu hồi token -> `403 CONFIRMATION_INVALID`. |

Mọi phản hồi thành công và lỗi đều có `Cache-Control: private, no-store`. Không bao giờ xuất `confirmationToken`, `token_sha256`, `session_binding_hash`, `idempotency_key` hoặc `request_sha256` trong `GET /api/tickets` hay `GET /api/tickets/:id`.

## 5. Lệnh kiểm chứng

```powershell
npm run db:migrate
npm run db:provision -- --test
npm run format:check
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run build
npm run test:e2e
```

## Kiểm tra bản push riêng T10 — 03/12/2026

Bản này tách khỏi phần tái cấu trúc và T11; bộ nối phụ thuộc vẫn ở `src/server/advisory-tickets.ts`. Unit 98/98, typecheck, lint, format và production build đạt. Hai ca E2E T10 desktop/mobile đạt.

Chưa xác nhận toàn bộ hồi quy đạt: integration tổng 126/133 (7 lỗi liên quan dịch vụ Chroma chưa chạy); lượt E2E T09/T10 có hai ca T09 thất bại (không tìm thấy ô chỉnh sửa sau tải lại ở desktop, và hết thời gian chờ trạng thái phục hồi lưu ở mobile), cùng lỗi teardown vì không kết nối được Chroma. Không dùng kết quả này thay cho một lượt nghiệm thu toàn bộ ứng dụng.
