# Kế hoạch chi tiết T10 — Xem trước & Xác nhận gửi phiếu tư vấn nội bộ (UC-08)

Tài liệu này khóa thiết kế, lược đồ PostgreSQL, ranh giới bảo mật, hợp đồng HTTP/UI và kế hoạch kiểm thử cho **T10** (thuộc giai đoạn Tuần 8 trong [kế hoạch tổng thể](./2026-10-23-doan2-work-plan.md)). Kế hoạch đã được **Codex CLI (`gpt-6.1-sol`, `reasoning_effort = high`)** rà soát tĩnh ở pha lập kế hoạch và cập nhật đầy đủ **18 phát hiện** trước khi triển khai.

## 1. Phạm vi (chỉ T10 — UC-08)

- **Trong phạm vi T10:**
  - Tạo bản xem trước chuẩn hóa ở máy chủ kèm token xác nhận dùng một lần thời hạn 5 phút gắn với phiên/tác nhân/phiếu/revision/contentHash (`POST /api/tickets/:id/submission-previews`, `previewSubmission`).
  - Xác nhận gửi phiếu nguyên tử kèm `Idempotency-Key` (`POST /api/tickets/:id/submissions`, `submitTicket`): kiểm tra token/phiên/nguồn/revision, gán cán bộ phụ trách mặc định còn hoạt động từ cấu hình máy chủ, tiêu thụ token, chuyển trạng thái `draft -> submitted`, ghi `ticket_events` (`submitted`) + `ticket_event_sources`, và trả về `TicketDto`.
  - Thu hồi token xác nhận chưa tiêu thụ khi đăng xuất (`AFTER DELETE ON public.auth_sessions`) và khi chỉnh sửa bản nháp (`editTicketDraft`).
  - Migration `migrations/007-confirmations.ts`, đăng ký trong `scripts/migrate.ts`, cấp quyền tối thiểu `doan2_app` trong `scripts/provision-lab.ts`.
  - Thành phần UI `src/components/SubmissionPreview.tsx` tích hợp vào `src/app/(protected)/tickets/ticket-workspace.tsx`.
  - Kiểm thử unit, integration (`tests/integration/ticket-submission.test.ts`), E2E (`tests/e2e/ticket-submission.spec.ts`), tài liệu vận hành `docs/operations/t10-ticket-submission.md`, `.env.example`, `README.md`.
- **Ngoài phạm vi T10 (thuộc T11):** `reply-drafts`, `reply-previews`, `replies`, `closures`.

## 2. Cơ sở dữ liệu & Phân quyền tối thiểu (`migrations/007-confirmations.ts`)

### 2.1 Bảng `public.action_confirmations` & `public.action_confirmation_sources`

- `public.action_confirmations`:
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT`
  - `session_binding_hash text NOT NULL CHECK (session_binding_hash ~ '^[0-9a-f]{64}$')`
  - `ticket_id uuid NOT NULL REFERENCES public.advisory_tickets(id) ON DELETE RESTRICT`
  - `action text NOT NULL CHECK (action IN ('submit_ticket', 'publish_reply'))`
  - `expected_revision integer NOT NULL CHECK (expected_revision >= 1 AND expected_revision < 2147483647)` (ngăn tràn `int4` khi `revision + 1`)
  - `content text NOT NULL CHECK (length(btrim(content)) > 0 AND char_length(content) <= 16000)`
  - `content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$')`
  - `token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$')`
  - `created_at timestamptz NOT NULL`
  - `expires_at timestamptz NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes')`
  - `consumed_at timestamptz CHECK (consumed_at IS NULL OR (consumed_at >= created_at AND consumed_at < expires_at))`
  - `consumed_xid xid8` (do trigger gán từ `pg_current_xact_id()` khi tiêu thụ)
  - `revoked_at timestamptz CHECK (revoked_at IS NULL OR revoked_at >= created_at)`
  - `created_xid xid8 NOT NULL DEFAULT pg_current_xact_id()`
  - Ràng buộc nhất quán:
    - `CHECK ((consumed_at IS NULL AND consumed_xid IS NULL) OR (consumed_at IS NOT NULL AND consumed_xid IS NOT NULL))`
    - `CHECK (NOT (consumed_at IS NOT NULL AND revoked_at IS NOT NULL))`
    - `CHECK ((action = 'submit_ticket' AND char_length(content) <= 16000) OR (action = 'publish_reply' AND char_length(content) <= 8000))`
  - Chỉ mục:
    - `action_confirmations_session_open_idx` trên `(session_binding_hash)` `WHERE consumed_at IS NULL AND revoked_at IS NULL`
    - `action_confirmations_ticket_open_idx` trên `(ticket_id, action)` `WHERE consumed_at IS NULL AND revoked_at IS NULL`
    - `action_confirmations_expires_open_idx` trên `(expires_at)` `WHERE consumed_at IS NULL AND revoked_at IS NULL`
    - `action_confirmations_actor_ticket_created_idx` trên `(actor_id, ticket_id, action, created_at DESC)`
- `public.action_confirmation_sources`:
  - `confirmation_id uuid NOT NULL REFERENCES public.action_confirmations(id) ON DELETE RESTRICT`
  - `ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 6)`
  - `document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT`
  - `PRIMARY KEY (confirmation_id, ordinal)`, `UNIQUE (confirmation_id, document_version_id)`
  - Chỉ mục `action_confirmation_sources_version_idx` trên `(document_version_id)`.

### 2.2 Triggers & Bảo vệ giao dịch

1. `public.action_confirmation_maintenance_allowed()`: chỉ cho phép `session_user` là chủ sở hữu bảng (`<> 'doan2_app'`) dọn dẹp các dòng chưa tiêu thụ đã hết hạn hoặc đã thu hồi; bảo toàn mọi bản ghi đã tiêu thụ phục vụ đối chiếu kiểm toán.
2. `public.action_confirmations_guard()`:
   - Chặn `DELETE` trừ khi `ticket_test_cleanup_allowed()` hoặc (`action_confirmation_maintenance_allowed()` khi `consumed_at IS NULL` và `(revoked_at IS NOT NULL OR expires_at <= clock_timestamp())`).
   - `INSERT`: bắt buộc `consumed_at IS NULL`, `consumed_xid IS NULL`, `revoked_at IS NULL`, `created_xid = pg_current_xact_id()`, tồn tại phiên `authenticated` còn hiệu lực cả thời hạn 8 giờ lẫn idle timeout 30 phút gắn user `active = true` đúng role (`student` cho `submit_ticket`, `staff` cho `publish_reply`), và khớp trạng thái/revision/nội dung phiếu cha.
   - `UPDATE`: khóa cứng mọi cột trừ chuyển tiếp một lần từ `(consumed_at IS NULL AND revoked_at IS NULL)` sang `consumed_at` (trigger tự gán `consumed_xid := pg_current_xact_id()`) hoặc `revoked_at` (`consumed_xid IS NULL`).
3. `public.action_confirmation_sources_guard()` (`SECURITY DEFINER`): khóa `FOR SHARE` trên dòng cha `action_confirmations`, chỉ cho chèn trong transaction tạo preview khi chưa tiêu thụ/thu hồi.
4. `public.auth_sessions_revoke_confirmations()` (`AFTER DELETE ON public.auth_sessions`, `SECURITY DEFINER`): tự động thu hồi mọi token đang mở theo `session_binding_hash = OLD.token_hash`.
5. `public.action_confirmations_consume_correspondence_guard()` (`DEFERRABLE INITIALLY DEFERRED`): bắt buộc mọi lần tiêu thụ token đều phải có chuyển trạng thái + sự kiện tương ứng (`submitted`/`answered`) trong cùng `consumed_xid = created_xid`.
6. Nâng cấp `public.advisory_tickets_event_correspondence_guard()` (`DEFERRABLE INITIALLY DEFERRED`): với `NEW.status = 'submitted'`, ép buộc tồn tại `ticket_events` (`submitted`), tồn tại `action_confirmations` đã tiêu thụ trong cùng `consumed_xid = ev.created_xid` khớp `expected_revision = NEW.revision - 1` và `submitted_content_sha256`, khớp nguyên văn `ev.content = ac.content = (NEW.title || E'\n\n' || NEW.body)`, và khớp tuyệt đối mảng có thứ tự `(ordinal, document_version_id)` qua cả 3 bảng `advisory_ticket_sources`, `action_confirmation_sources`, và `ticket_event_sources`.

### 2.3 Quyền tối thiểu `doan2_app`

- `REVOKE ALL ON public.action_confirmations, public.action_confirmation_sources FROM doan2_app`
- `GRANT SELECT, INSERT ON public.action_confirmations, public.action_confirmation_sources TO doan2_app`
- `GRANT UPDATE (consumed_at, revoked_at) ON public.action_confirmations TO doan2_app`

## 3. Thứ tự khóa toàn cục (Global Lock Ordering DAG), Config & Nghiệp vụ

- **Thứ tự khóa chống deadlock:**
  1. `auth_sessions` (`FOR SHARE OF s`)
  2. `advisory_tickets` (`FOR UPDATE` ở `editTicketDraft`/`previewSubmission`; `FOR UPDATE NOWAIT` ở `submitTicket`, ánh xạ `55P03` -> `409 TICKET_BUSY`)
  3. `action_confirmations` (`FOR UPDATE`)
  4. `users` (`ORDER BY id ASC FOR SHARE` cho tập `[actorId, staffId]` loại trùng)
  5. `document_versions` (`ORDER BY id ASC FOR SHARE OF v` chỉ trên bảng `document_versions` với ID loại trùng)
- **Thời điểm thẩm định cuối cùng:** Cả `previewSubmission` và `submitTicket` chỉ chốt `now` (`previewNow` / `submitNow`) **sau khi đã giữ toàn bộ các khóa có thể chờ**, rồi mới kiểm tra lại hạn phiên (8h + idle 30p), `user.active/role`, hạn token 5 phút, và hiệu lực từng nguồn/phụ thuộc.
- **Cấu hình cán bộ mặc định (`src/server/ticket-config.ts`):** Đọc fail-closed từ `TICKET_DEFAULT_STAFF_USER_ID` (UUID) hoặc cặp `TICKET_DEFAULT_STAFF_ISSUER` + `TICKET_DEFAULT_STAFF_SUBJECT`. Thiếu, thiếu một nửa, sai định dạng, đặt chồng chéo cả hai, hoặc tài khoản cán bộ không active/đúng role -> `DEFAULT_STAFF_UNAVAILABLE` (HTTP 503), giữ nguyên `draft`. Bổ sung `defaultStaffTarget` vào bộ nối phụ thuộc trong `src/server/advisory-tickets.ts`.
- **Canonical request hash & Idempotency:** Chuẩn hóa `ticketId.toLowerCase()` trước khi tính `requestSha256`; kiểm tra idempotency ở `ticket_events` trước khi từ chối theo revision/token; trả `422` nếu trùng `Idempotency-Key` nhưng khác payload, trả `TicketDto` đã lưu nếu trùng payload (kể cả sau restart hoặc sau khi token hết hạn).
- **Giới hạn revision:** `TICKET_MAX_MUTABLE_REVISION = TICKET_MAX_REVISION - 1`; phát hiện `revision >= TICKET_MAX_REVISION` trả `409 TICKET_CONFLICT` trước khi `revision + 1`.

## 4. Hợp đồng HTTP & Giao diện người dùng

- `POST /api/tickets/[id]/submission-previews` -> HTTP `201` (`Cache-Control: private, no-store`), nhận `{ expectedRevision }`, trả `ActionPreviewDto`.
- `POST /api/tickets/[id]/submissions` -> HTTP `201` (`Cache-Control: private, no-store`), bắt buộc header `Idempotency-Key` hợp lệ (`/^[A-Za-z0-9._:-]{1,128}$/`) và `{ expectedRevision, contentHash, confirmationToken }` (từ chối mọi trường dư).
- `src/components/SubmissionPreview.tsx` + `src/app/(protected)/tickets/ticket-workspace.tsx`:
  - Khóa xem trước khi đang có thay đổi cục bộ chưa lưu kèm nhắc nhở tiếng Việt rõ ràng.
  - Guard sequence (`previewSeqRef` / `submitSeqRef`) + `AbortController` ngăn phản hồi trễ ghi đè trạng thái sau khi chuyển phiếu/sửa/hủy.
  - Lưu `pendingSubmission` bất biến tách khỏi `activePreview`: nếu mạng lỗi/đứt phản hồi không rõ kết quả, giữ nguyên ý định & `Idempotency-Key` qua chuyển phiếu/hết hạn token để đối chiếu bằng `GET /api/tickets/:id` hoặc thử gửi lại chính xác ý định đó.
  - Không bao giờ render `confirmationToken` vào DOM/thuộc tính/log.

## 5. Rà soát & Kiểm chứng

1. Cập nhật seed T09 (`tests/integration/ticket-drafts.test.ts`, `tests/e2e/tickets.spec.ts`) tương thích `007-confirmations`.
2. Unit tests (`tests/unit/tickets.test.ts`), Integration tests (`tests/integration/ticket-submission.test.ts` — bao phủ đầy đủ DB guards, grants `doan2_app`, pruning bảo toàn bản ghi đã tiêu thụ, timeout phiên giữa lock wait, thu hồi khi logout, khóa nhân viên/nguồn đồng thời, `NOWAIT` 409/replay, mixed-case UUID, max revision, rollback ép lỗi, và HTTP boundary tests cho cả 2 route), và E2E tests (`tests/e2e/ticket-submission.spec.ts` với `test.use({ trace: "off" })` tránh ghi token vào trace).
3. Chạy đủ 7 cổng chất lượng -> rà soát sau triển khai với **Codex CLI (`gpt-6.1-sol`, `high`)** -> sửa toàn bộ phát hiện (nếu có) -> chạy lại 7 cổng chất lượng trên mã nguồn cuối cùng trước khi đóng T10.
