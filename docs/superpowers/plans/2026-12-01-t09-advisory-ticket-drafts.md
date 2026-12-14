# T09 Advisory Ticket Drafts Implementation Plan (Codex-Audited)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.
> **Audit note (01/12/2026):** Reviewed via Codex CLI (`gpt-6.1-sol`, medium) against checkout `6cc639d5b76e69a0101192ace96be45c17db9f68`; all 34 findings were incorporated before implementation.

**Goal:** Triển khai hoàn chỉnh T09 — soạn và sửa nháp phiếu tư vấn nội bộ riêng tư cho học sinh THPT (`student` role) bằng cách viết tay hoặc gợi ý AI tùy chọn từ các lượt hội thoại và nguồn tài liệu công khai được chủ tài khoản chủ động chọn, có kiểm soát phiên bản (`expectedRevision`), cô lập tuyệt đối khỏi cán bộ (`staff`) và học sinh khác, cùng cơ chế ẩn nội dung phụ thuộc khi nguồn bị thu hồi/hết hiệu lực, giao diện `/tickets` responsive và đầy đủ kiểm thử unit/integration/E2E.

**Out of scope (dành cho T10–T11):** `action_confirmations`, preview/xác nhận gửi phiếu (`T10`), cán bộ soạn/preview/công bố phản hồi và học sinh đóng phiếu (`T11`).

**Architecture:**
1. **Tầng thuần (không `import "server-only"`, chạy trực tiếp trong `npm test`):**
   - `src/server/json-request.ts`: bộ quét JSON lặp (iterative stack) phát hiện khóa trùng (gồm `\uXXXX` escape) và giới hạn độ sâu tối đa 32.
   - `src/contracts/tickets.ts`: DTO, giới hạn ký tự theo Unicode code point (tiêu đề `1..200`, nội dung `1..8000`), loại bỏ lone surrogate và ký tự điều khiển, kiểm tra strict payload và helper canonical snapshot `buildCanonicalTicketSubmissionSnapshot` cho T10.
   - `src/server/ticket-errors.ts`: `TicketError` và mã lỗi.
   - `src/server/ticket-draft-adapter.ts`: adapter OpenAI `gpt-6-luna` (`store: false`, `max_completion_tokens: 1024`, schema `ticket_draft` strict), prompt whitelist chỉ gồm gợi ý và đoạn hội thoại được chọn, xử lý từ chối/refusal/policy error, áp dụng cùng bộ chuẩn hóa văn bản và kiểm tra chống tuyên bố giả đã gửi/công bố (`verifyTicketDraftOutput`).
2. **Tầng lưu trữ & nghiệp vụ (`import "server-only"`):**
   - `migrations/006-tickets.ts`: 5 bảng (`advisory_tickets`, `advisory_ticket_sources`, `advisory_ticket_dependencies`, `ticket_events`, `ticket_event_sources`), đầy đủ CHECK theo trạng thái/nhánh AI, ràng buộc toàn vẹn tham chiếu qua bảng quan hệ (không dùng `uuid[]`), trigger kiểm tra INSERT/UPDATE/DELETE có khóa dòng cha `FOR UPDATE` và cổng dọn dẹp hẹp chỉ dùng trên `doan2_identity_test` bởi admin khi `doan2.allow_test_cleanup = 'on'`.
   - `scripts/migrate.ts` & `scripts/provision-lab.ts`: đăng ký `006-tickets` và `REVOKE ALL` trước khi `GRANT` quyền tối thiểu cho `doan2_app`.
   - `src/server/ticket-draft-provider.ts` & `src/server/advisory-tickets.ts`: giữ kết nối DB ngắn (giải phóng `PoolClient` trước khi gọi AI), khóa `document_versions` theo thứ tự `id ASC FOR SHARE` và tái kiểm chứng tin nhắn + citation trong transaction ghi cuối cùng, kiểm tra phụ thuộc bảo thủ khi đọc `listTickets`/`getTicket`.
3. **Biên HTTP & UI:**
   - `src/server/ticket-next-adapter.ts`, `/api/tickets`, `/api/tickets/[id]`, `/tickets` (tách nhánh `student` và `staff` phía server để không serialize dữ liệu chat riêng cho cán bộ), liên kết điều hướng ở `layout.tsx`/`account.tsx`, cập nhật `tests/fixtures/embedding-service.ts`, `tests/unit/tickets.test.ts`, `tests/integration/ticket-drafts.test.ts`, `tests/e2e/tickets.spec.ts`, `tests/e2e/navigation-layout.spec.ts`.

## Verification Gates (bắt buộc đạt mã thoát `0` tất cả)
```powershell
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:integration
npm run build
npm run test:e2e
```
