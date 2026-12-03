# Kế hoạch chi tiết T11 — Cán bộ phản hồi, Xác nhận công bố và Sinh viên đóng phiếu (UC-09, UC-10, UC-11)

Tài liệu này mô tả thiết kế, lược đồ PostgreSQL, thứ tự khóa giao dịch, hợp đồng HTTP/UI và kiểm thử cho **T11**. Vòng rà soát trước triển khai có 17 phát hiện. Phần hậu kiểm bao gồm 18 phát hiện (3 High, 12 Medium, 3 Low) và migration nâng cấp `008b-ticket-replies-audit-fixes`. [Kế hoạch tổng thể Tuần 8](./2026-10-23-doan2-work-plan.md) · [Đặc tả use case](../../use-cases.md)

---

## 1. Phạm vi (T11 — UC-09, UC-10, UC-11)

- **Trong phạm vi T11:**
  - Hai migration `008-ticket-replies-hardening` và `008b-ticket-replies-audit-fixes` đăng ký liên tiếp trong `scripts/migrate.ts`. Bản nháp AI có ID bất biến và bảng nguồn gốc riêng. Phụ thuộc đi từ bản xem trước đến sự kiện công bố. `scripts/provision-lab.ts` cấp quyền tối thiểu cho `doan2_app`.
  - Hợp đồng trình duyệt an toàn trong `src/contracts/tickets.ts` (nới biên headroom revision 3 bước để phiếu `draft` luôn còn đủ chỗ chuyển `submitted -> answered -> closed`; parser cho `reply-drafts`, `reply-previews`, `closures`).
  - Adapter & provider soạn gợi ý phản hồi AI (`src/server/ticket-reply-adapter.ts`, `src/server/ticket-reply-provider.ts`, `config_key = "openai-ticket-reply-v1"`, `gpt-6-luna`, `store: false`) có kiểm tra bằng chứng, đường dẫn `insufficientEvidence`, plain-text không tự bịa URL, kiểm soát ngân sách prompt (`7_680` tokens) và truyền `AbortSignal` vào `retrieveSources` (`src/server/knowledge-base.ts`).
  - Nghiệp vụ máy chủ gồm `listSelectableReplySources`, `draftTicketReply`, `previewReply`, `publishReply` và `closeTicket`. Kiểm tra quyền và phiên theo thứ tự khóa thống nhất. Công bố thử lại sau khi đã đóng phiếu giữ `replayStatus = "answered"` với redaction theo nguồn hiển thị và phụ thuộc ẩn tại thời điểm đọc.
  - Bốn HTTP route Next.js (`/api/tickets/[id]/{reply-drafts,reply-previews,replies,closures}`) qua `src/server/ticket-next-adapter.ts`.
  - Giao diện `/tickets`: `src/components/ReplyPreview.tsx`, hoàn thiện `staff-ticket-queue.tsx`, `ticket-workspace.tsx`, `page.tsx`, và cập nhật kiểm thử đơn vị/tích hợp/E2E (`tests/unit/tickets.test.ts`, `tests/integration/ticket-replies.test.ts`, `tests/e2e/ticket-lifecycle.spec.ts`, cập nhật fixture/seed T09–T10 tương thích `008`) cùng tài liệu `docs/operations/t11-ticket-replies.md`.
- **Ngoài phạm vi T11:**
  - Không thêm email, đính kèm tệp, mở lại phiếu `closed`, tự động phân công ngoài cấu hình mặc định, hoặc các tác vụ T12+ / T23–T25.

---

## 2. Cơ sở dữ liệu và phân quyền tối thiểu

### 2.1 Kiểm tra tiền điều kiện nâng cấp (Upgrade Preflight)
- `008` và `008b` dùng chung preflight. Trước khi đọc, khóa `advisory_tickets`, `ticket_events`, `action_confirmations`, `action_confirmation_sources` và `ticket_event_sources` ở chế độ `SHARE ROW EXCLUSIVE`. Kiểm tra headroom (`draft <= 2147483644`, `submitted <= 2147483645`, `answered <= 2147483646`), ordinal liên tục `1..N` và revision chính xác của sự kiện `answered` (bằng revision phiếu `answered` hoặc revision phiếu `closed` trừ 1). Xác nhận `publish_reply` đã tiêu thụ phải khớp nội dung, thứ tự nguồn và `consumed_xid = e.created_xid`. Dữ liệu không hợp lệ làm migration rollback.

### 2.2 Bảng bảo toàn nguồn gốc & phụ thuộc ẩn (Provenance)
1. `public.ticket_reply_drafts` và `public.ticket_reply_draft_provenance`.
   - Mỗi bản nháp có `id` UUID, `ticket_id`, `actor_id`, `session_binding_hash`, `expected_revision`, `created_at` và `created_xid`. Trigger `SECURITY DEFINER` yêu cầu phiên cán bộ hoạt động và phiếu được phân công đang `submitted` đúng revision.
   - Mỗi nguồn có khóa chính `(draft_id, document_version_id)`. Trigger `SECURITY DEFINER` khóa bản nháp cha `FOR SHARE` và chỉ nhận nguồn `published`, `public`, còn hiệu lực tại `created_at` trong giao dịch tạo bản nháp. Bản nháp và nguồn gốc là bất biến. Đăng xuất, công bố hoặc bảo trì bản nháp hết phiên hay hết khớp phiếu mới dọn các dòng này.
   - `ticket_reply_draft_dependencies` giữ phụ thuộc của bản nháp từ trước `008b` cho trình soạn còn mở, đối chiếu theo phiên và revision. Luồng tạo nháp mới ghi theo UUID.
2. `public.action_confirmation_dependencies`:
   - `(confirmation_id, document_version_id)`, khóa chính `(confirmation_id, document_version_id)`.
   - Trigger `action_confirmation_dependencies_guard()` (`SECURITY DEFINER`): khóa cha `action_confirmations` `FOR SHARE`, chỉ cho `INSERT` trong cùng transaction tạo preview (`created_xid = pg_current_xact_id()`, chưa tiêu thụ/thu hồi) và tài liệu `published` + `public` + còn hiệu lực tại `parent_row.created_at`.
3. `public.ticket_event_dependencies`:
   - `(event_id, document_version_id)`, khóa chính `(event_id, document_version_id)`.
   - Trigger `ticket_event_dependencies_guard()` (`SECURITY DEFINER`): khóa cha `ticket_events` `FOR SHARE`, chỉ cho `INSERT` trong cùng transaction tạo event `answered` (`created_xid = pg_current_xact_id()`) và tài liệu `published` + `public` + còn hiệu lực tại `parent_row.created_at`.

### 2.3 Chỉ mục & Nâng cấp Trigger
- Chỉ mục duy nhất bán phần: `CREATE UNIQUE INDEX action_confirmations_one_consumed_per_ticket_action_idx ON public.action_confirmations(ticket_id, action) WHERE consumed_at IS NOT NULL;` (chặn tiêu thụ 2 token cho cùng hành động trên 1 phiếu).
- `advisory_tickets_guard()`:
  - Ràng buộc headroom revision: `draft -> draft <= 2147483644`, `draft -> submitted <= 2147483645`, `submitted -> answered <= 2147483646`, `answered -> closed <= 2147483647`.
  - `submitted -> answered`: kiểm tra `assigned_staff_id` là user `role = 'staff' AND active = true`.
  - `answered -> closed`: kiểm tra `owner_id` là user `role = 'student' AND active = true`.
- `action_confirmations_guard()` bảo toàn `composer_generation` khi cập nhật. Trường này nullable và dùng `bigint` để chứa số nguyên dương an toàn JavaScript đến `9007199254740991`.
  - Bảo trì xác nhận, nguồn và phụ thuộc chỉ xóa khi `consumed_at IS NULL`, `expires_at < clock_timestamp()` và `created_at < clock_timestamp() - interval '5 minutes'`.
  - Khi chèn, kiểm tra headroom `expected_revision` (`submit_ticket <= 2147483644`, `publish_reply <= 2147483645`).
  - Khi tiêu thụ, `OLD.created_xid` phải khác giao dịch hiện tại, trừ trường hợp cleanup test được cho phép. Với `doan2_app`, token phải còn hạn tại `clock_timestamp()` và phiên cùng tài khoản phải hợp lệ tại `GREATEST(NEW.consumed_at, clock_timestamp())`. Trigger ghi giao dịch xác nhận vào `NEW.consumed_xid`.
- `action_confirmation_sources_guard()` (`SECURITY DEFINER`) & `ticket_event_sources_guard()` (`SECURITY DEFINER`):
  - Giữ `SECURITY DEFINER`, bổ sung kiểm tra mỗi `document_version_id` chèn vào phải có `status = 'published'`, `access_level = 'public'` và còn hiệu lực tại thời điểm tạo dòng cha.
- `auth_sessions_revoke_confirmations()` (`SECURITY DEFINER`) khóa các xác nhận mở theo ID tăng dần trước khi thu hồi. Trigger dọn `ticket_reply_draft_provenance`, `ticket_reply_drafts` và `ticket_reply_draft_dependencies` theo phiên đã xóa. Trigger công bố dọn ba bảng theo phiếu.
- `action_confirmations_consume_correspondence_guard()` (`DEFERRABLE INITIALLY DEFERRED`):
  - Nhánh `publish_reply`: join `advisory_tickets t` (`t.id = NEW.ticket_id`, `t.assigned_staff_id = NEW.actor_id`, `t.status IN ('answered', 'closed')`) và `ticket_events e` (`e.ticket_id = t.id`, `e.action = 'answered'`, `e.actor_id = NEW.actor_id`, `e.ticket_revision = NEW.expected_revision + 1`, `e.created_xid = NEW.consumed_xid`, `e.content = NEW.content`); kiểm tra khớp tuyệt đối mảng có thứ tự `(ordinal, document_version_id)` và tính liên tục `1..N` giữa `action_confirmation_sources` và `ticket_event_sources`; kiểm tra khớp tập `document_version_id` giữa `action_confirmation_dependencies` và `ticket_event_dependencies`; kiểm tra mọi phiên bản trong hợp hai tập vẫn `published`, `public` và còn hiệu lực tại `NEW.consumed_at`.
- `advisory_tickets_event_correspondence_guard()` (`DEFERRABLE INITIALLY DEFERRED`):
  - Giữ nhánh `submitted`; thêm nhánh `answered` ép buộc tồn tại `action_confirmations` (`publish_reply`, `c.ticket_id = NEW.id`, `c.actor_id = NEW.assigned_staff_id`, `c.expected_revision = NEW.revision - 1`, `c.consumed_xid = ev_row.created_xid`), khớp `ev_row.content` với `conf_row.content`, khớp thứ tự nguồn `action_confirmation_sources` == `ticket_event_sources`, và khớp tập phụ thuộc `action_confirmation_dependencies` == `ticket_event_dependencies`.

### 2.4 Quyền tối thiểu `doan2_app` (`scripts/provision-lab.ts`)
- Thu hồi quyền cũ và cấp `SELECT, INSERT` trên `ticket_reply_drafts`, `ticket_reply_draft_provenance`, `ticket_reply_draft_dependencies`, `action_confirmation_dependencies` và `ticket_event_dependencies`.
- `npm run db:prune-confirmations` dùng `MIGRATION_DATABASE_URL`. Lệnh dùng giới hạn thời gian nghiêm ngặt ở trên, khóa ứng viên theo ID với `FOR UPDATE SKIP LOCKED` và xóa bảng con trước bảng cha. [Quy trình vận hành](../../operations/t11-ticket-replies.md)

---

## 3. Hợp đồng, Adapter AI & Thứ tự khóa toàn cục

- **Hợp đồng (`src/contracts/tickets.ts`, browser-safe không dùng `node:crypto`):**
  - `TICKET_MAX_REVISION = 2_147_483_647`
  - `TICKET_MAX_CLOSE_EXPECTED_REVISION = 2_147_483_646`
  - `TICKET_MAX_REPLY_EXPECTED_REVISION = 2_147_483_645`
  - `TICKET_MAX_SUBMIT_EXPECTED_REVISION = 2_147_483_644`
  - `TICKET_MAX_MUTABLE_REVISION = 2_147_483_644`
  - `parseReplyDraftInput` nhận `useAi` và `expectedRevision`, `body`, `sourceRefs`, `parentDraftId` tùy chọn. Nếu thiếu revision, dùng revision của phiếu đã khóa. `parentDraftId` phải thuộc phiếu, cán bộ, phiên và revision đang xử lý, với phụ thuộc còn đọc được trước embedding.
  - `parseReplyPreviewInput` yêu cầu `sourceRefs` dưới dạng mảng 0–6 UUID, kể cả khi rỗng. Hai trường tùy chọn là `replyDraftId` (UUID) và `composerGeneration` (số nguyên dương an toàn). `parseTicketCloseInput` kiểm tra revision đóng phiếu.
- **Canonical snapshot & AI Reply (`src/server/ticket-reply-adapter.ts`, `src/server/ticket-reply-provider.ts`):**
  - `buildCanonicalTicketReplySnapshot({ body, sourceRefs, dependencyRefs })` tạo SHA-256 trên JSON `{ v: 1, action: "publish_reply", body, sourceRefs, dependencyRefs }`.
  - Truy xuất chỉ dùng nguồn `public` (`externalPublicOnly: true`) với `AbortSignal`. Timeout nạp dữ liệu và đọc PostgreSQL lấy từ ngân sách còn lại. Sau khi đếm token và cắt bớt đoạn để vừa `7_680` tokens, mở snapshot `REPEATABLE READ READ ONLY` mới ngay trước khi sinh nội dung để kiểm tra phiên, tài khoản, phiếu và toàn bộ nguồn/phụ thuộc.
  - Lưu gợi ý có bằng chứng với `replyDraftId` mới. Nguồn gốc gồm tiêu đề tài liệu đính kèm đã vào prompt, phụ thuộc phiếu và bản nháp cha, nguồn đã truy xuất và nguồn đã chọn. Gợi ý thiếu bằng chứng trả `replyDraftId: null` và giữ các bản nháp cũ.
  - Gửi hướng dẫn ở message `system` và dữ liệu JSON ở message `user`. Kiểm tra cấu trúc JSON để từ chối khóa trùng trước khi phân tích đầu ra.
  - Bản xem trước xác thực liên kết `replyDraftId` rồi đưa hợp `sourceRefs`, phụ thuộc bản nháp và phụ thuộc phiếu vào hash và `action_confirmation_dependencies`. Nếu có thế hệ mới hơn trên xác nhận mở cùng phiếu, cán bộ, phiên và revision, trả `409 TICKET_CONFLICT` trước khi thu hồi bản xem trước.
- **Thứ tự khóa DAG toàn cục (`SET LOCAL lock_timeout = '3000ms'`):**
  1. `auth_sessions` (`FOR SHARE OF s`)
  2. `advisory_tickets` (`FOR UPDATE` cho preview/draft-persist; `FOR UPDATE NOWAIT` cho `submitTicket`, `publishReply`, `closeTicket`)
  3. `action_confirmations` (khóa toàn bộ dòng mở của `(ticket_id, action)` theo `ORDER BY id ASC FOR UPDATE`)
  4. `users` (`ORDER BY id ASC FOR SHARE` qua `lockAndVerifyActors`)
  5. `document_versions` (`ORDER BY v.id ASC FOR SHARE OF v`)
- Danh sách và chi tiết kiểm lại phiên và vai trò trong snapshot đọc. Giao dịch ghi kiểm lại phiên và vai trò trước các lỗi theo trạng thái (`409`, `422`, `429`) và kiểm tra thời gian lại sau khi khóa nguồn. Adapter HTTP chỉ cập nhật hoạt động phiên sau xác thực quyền và Origin/CSRF, với `SKIP LOCKED` để bỏ qua phiên đang bị khóa.
- **Idempotency & Replay:**
  - Truy vấn `(actor_id, action, ticket_id, idempotency_key)`; xác thực lại actor (`users` `active` + đúng `role`) và phiên trước khi trả kết quả hoặc báo `422` khác payload.
  - Replay `publishReply` (kể cả sau khi token hết hạn hoặc sau khi học sinh đã `closed`) trả `TicketDto` với trạng thái `answered` ở revision sự kiện phản hồi nhưng vẫn áp dụng che nội dung (redaction) theo trạng thái nguồn/phụ thuộc tại thời điểm hiện tại.
- **Lịch sử & Che nội dung (`loadTicketDetailWithClient`):**
  - Sắp xếp theo `ticket_revision ASC, created_at ASC, id ASC`; suy ra `actorRole` lịch sử từ `action` (`answered -> staff`, còn lại `student`).
  - Redaction sự kiện `answered` dựa trên hợp của `ticket_event_sources` và `ticket_event_dependencies`.

---

## 4. HTTP Endpoints & Giao diện

| Method & Path | Quyền | Ghi chú |
|---|---|---|
| `POST /api/tickets/[id]/reply-drafts` | `staff` (được phân công) + Origin/CSRF | `200`, bản nháp riêng có `replyDraftId` khi AI tạo được gợi ý. |
| `POST /api/tickets/[id]/reply-previews` | `staff` (được phân công) + Origin/CSRF | `201`, lưu bản chuẩn, token 5 phút, nguồn và phụ thuộc. Giới hạn 20 bản xem trước trên mỗi cán bộ và phiếu trong 5 phút. |
| `POST /api/tickets/[id]/replies` | `staff` (được phân công) + Origin/CSRF + `Idempotency-Key` | `201`, tiêu thụ token, chuyển `submitted -> answered` nguyên tử. |
| `POST /api/tickets/[id]/closures` | `student` (chủ phiếu) + Origin/CSRF + `Idempotency-Key` | `201`, chuyển `answered -> closed` nguyên tử, không cho mở lại. |

- Giao diện `/tickets` (`staff-ticket-queue.tsx`, `ReplyPreview.tsx`, `ticket-workspace.tsx`, `page.tsx`):
  - Cán bộ khóa thao tác phiếu cũ trong khi chuyển phiếu và kiểm tra ID, thế hệ chọn và revision trước thao tác. Tải lại nguồn công khai bằng `router.refresh()`, giữ nguồn vừa không khả dụng để cán bộ bỏ chọn và hủy bản xem trước khi nguồn được chọn thay đổi. Việc tạo lại gợi ý dùng `parentDraftId` và giữ nội dung cũ khi thiếu bằng chứng. Nút **Xóa nháp AI để soạn thủ công** bỏ liên kết bản nháp đang soạn.
  - Học sinh đọc **Phản hồi chính thức từ cán bộ** theo trạng thái redaction và có thể đóng phiếu. Cả hai giao diện đối chiếu thế hệ chọn cùng revision mới nhất để kết quả về trễ không ghi đè trạng thái mới hơn. Lần làm mới danh sách sau ghi dùng bộ lọc và trang hiện tại.
  - `pendingReplies` và `pendingClosures` giữ `Idempotency-Key` khi kết quả chưa xác định. Chỉ xóa khi nhận DTO `201` hợp lệ cho đúng phiếu và hành động, hoặc cặp mã HTTP/mã lỗi xác định thao tác chưa commit. Kiểm tra thế hệ soạn sau khi phân tích cả phản hồi thành công lẫn lỗi.

---

## 5. Kiểm chứng & Hậu kiểm

- Kiểm tra đơn vị hợp đồng HTTP, cách chia message, dữ liệu nội bộ bị loại khỏi prompt và khóa JSON trùng bị từ chối.
- Kiểm tra tích hợp dưới quyền `doan2_app`, đối chiếu từng trigger và từng sai lệch riêng trong giao dịch công bố. Kiểm tra thu hồi nguồn kế thừa, provenance giữa hai tab, Origin/CSRF, phiên khác cùng actor, quyền đọc trước công bố, tranh chấp khóa phiên, hết ngân sách đọc/đếm token, hạn mức và prune khi chưa đủ 5 phút. Dùng thời gian thực tương đối cho luồng runtime và tạo fixture lịch sử E2E qua admin với hai giao dịch xem trước và xác nhận.
- Trên desktop và mobile, chạy toàn bộ vòng đời với nội dung XSS inert từ xem trước qua công bố đến giao diện học sinh, đo reflow khi đang soạn/xem trước/thử lại, giữ GET của phiếu mới và chuyển tiếp POST xem trước cũ sau POST mới.
- Chạy `npm run db:migrate`, `npm run db:provision -- --test`, `npm run format`, `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:integration`, `npm run build` và `npm run test:e2e`.
