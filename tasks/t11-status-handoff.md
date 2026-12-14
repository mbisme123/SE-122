# Trạng thái hoàn tất bàn giao T11 (`03/12/2026`)

## 1. Tổng kết

Nhiệm vụ **T11 — Phản hồi đúng cán bộ, xác nhận công bố và chủ phiếu đóng** (gồm cả lập kế hoạch với Codex `gpt-6.2-sol (high)`, triển khai ban đầu bằng Gemini 4 Hydrogen và hai vòng hậu kiểm + khắc phục với Codex `gpt-6.2-sol (high)`) **đã hoàn tất và đạt toàn bộ cổng kiểm chứng**.

## 2. Những gì đã hoàn thành và kiểm chứng

- **Kế hoạch & Triển khai T11 (Vòng 1):**
  - Tài liệu kế hoạch chi tiết [2026-12-02-t11-ticket-replies-and-closure.md](../docs/superpowers/plans/2026-12-02-t11-ticket-replies-and-closure.md) và tài liệu vận hành [t11-ticket-replies.md](../docs/operations/t11-ticket-replies.md).
  - Migration [008-ticket-replies-hardening.ts](../migrations/008-ticket-replies-hardening.ts) và [008b-ticket-replies-audit-fixes.ts](../migrations/008b-ticket-replies-audit-fixes.ts), script dọn xác nhận [prune-confirmations.ts](../scripts/prune-confirmations.ts).
  - Lớp domain, adapter AI, DB deadline & 4 route API T11 (`/api/tickets/[id]/{reply-drafts,reply-previews,replies,closures}`), cùng UI [ReplyPreview.tsx](../src/components/ReplyPreview.tsx), [staff-ticket-queue.tsx](../src/app/(protected)/tickets/staff-ticket-queue.tsx) và [ticket-workspace.tsx](../src/app/(protected)/tickets/ticket-workspace.tsx).
- **Hậu kiểm Vòng 1 (18 phát hiện — 0 Critical, 3 High, 12 Medium, 3 Low) & Vòng 2 (4 phát hiện Medium — 0 Critical, 0 High):**
  - Khóa `ACCESS EXCLUSIVE MODE` cho preflight migration `008`.
  - Giới hạn giao dịch lưu bản nháp sau AI trong `draftTicketReply` bằng `connectBeforeDeadline`, `lockTimeoutMs` còn lại, `setDeadlineStatementTimeout` và kiểm tra `deadlineSignal.aborted`.
  - Mở rộng nhánh dự phòng `previewReply` khi bỏ qua `replyDraftId` để hợp cả `ticket_reply_draft_dependencies` lẫn `ticket_reply_drafts` + `ticket_reply_draft_provenance`.
  - Theo dõi `latestObservedRevisionRef` và `selectedRevisionRef` trên UI `/tickets` để làm mới chi tiết khi danh sách nhận revision mới và chặn từ chối nhầm.
  - Sửa bộ test E2E [ticket-lifecycle.spec.ts](../tests/e2e/ticket-lifecycle.spec.ts) và [ticket-submission.spec.ts](../tests/e2e/ticket-submission.spec.ts) (dùng `.click()` + `toBeHidden()`, giới hạn vùng xem trước và giữ lại `default-staff` khi dọn dữ liệu).

## 3. Kết quả toàn bộ cổng chất lượng cuối cùng

| Cổng kiểm tra | Kết quả |
| --- | --- |
| `npm run db:migrate` | Đạt (`exit 0`) |
| `npm run format:check` | Đạt (`exit 0`) |
| `npm run lint` (kèm `architecture:check`) | Đạt (`exit 0`) |
| `npm run typecheck` | Đạt (`exit 0`) |
| `npm test` (unit) | Đạt **105/105** |
| `npm run test:integration` | Đạt **169/169** (0 failed, 0 skipped) |
| `npm run build` | Đạt (`exit 0`) |
| `npm run test:e2e` (Playwright desktop + mobile) | Đạt **26/26** (0 failed, 0 skipped) |

## 4. Việc còn tồn đọng

- Không còn hạng mục T11 nào dang dở (chưa commit git theo phạm vi yêu cầu hiện tại).
