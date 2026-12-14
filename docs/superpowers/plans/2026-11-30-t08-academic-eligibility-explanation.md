# T08 THPT Academic Eligibility Check & Grounded Explanation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Note (01/12/2026):** Đã rà soát đối chiếu qua Codex CLI (`gpt-6.1-sol`, medium) và chỉnh sửa toàn bộ 30 điểm kỹ thuật trước khi triển khai.

**Goal:** Xây dựng luồng kiểm tra ba điều kiện học vụ THPT lớp 10–11 xác định bằng mã ứng dụng từ snapshot hồ sơ và quy tắc có phiên bản đã nạp ở T07, lưu bền vững kết quả tự chứa trước khi gọi AI, sinh lời giải thích có căn cứ qua giao thức OpenAI (`gpt-6-luna`, `store: false`) kèm kiểm tra nhất quán với oracle và giải thích mẫu dự phòng, cùng REST API `/api/me/{academic-profile,eligibility-checks}` và trang giao diện `/academic` dành riêng cho học sinh.

**Architecture:** Tách biệt tuyệt đối ba tầng mô-đun:
1. **Tầng thuần (không `import "server-only"`, chạy trực tiếp trong `npm test`):** `src/server/academic-eligibility-engine.ts` (đánh giá 3 điều kiện `THPT-LEARNING`/`THPT-CONDUCT`/`THPT-ABSENCES`, chọn snapshot/quy tắc, ánh xạ & xác minh checksum chuẩn T07, kiểm tra độ mới `latestCheckStale`) và `src/server/academic-explanation-adapter.ts` (định dạng `Asia/Ho_Chi_Minh`, giải thích mẫu, prompt whitelist, adapter OpenAI dùng `validateOpenAiBaseUrl` từ `./embedding-adapter.ts`, kiểm tra nhất quán `verifyExplanationConsistency` và ghép văn bản xác định `composeVerifiedExplanation`).
2. **Tầng lưu trữ & nghiệp vụ (`import "server-only"`):** `migrations/005-academic-checks.ts` (`public.thpt_academic_checks` tự chứa metadata/checksum + `public.thpt_academic_check_citations` + trigger `public.thpt_academic_checks_guard()`), `src/server/academic-explanation-provider.ts` (factory lazy đọc env) và `src/server/academic-eligibility.ts` (`getOwnAcademicProfile` và `checkEligibility` đọc trong `REPEATABLE READ`, commit kết quả xác định trước khi gọi Chroma/OpenAI, giải phóng `PoolClient` ngay sau commit, cập nhật giải thích/citation/telemetry ngoài giao dịch 1).
3. **Biên HTTP & UI:** `src/server/academic-next-adapter.ts`, `/api/me/{academic-profile,eligibility-checks}` và trang `/academic`.

**Tech Stack:** Next.js 16.4.5 (App Router, Server/Client Components, Node.js Route Handlers), React 19.3.1, TypeScript 6.0.3 (`strict: true`), Tailwind CSS 4.3.3, PostgreSQL 17 (`pg`), Chroma 1.5.3 (chỉ đọc nguồn `public` tùy chọn), OpenAI Chat Completions (`gpt-6-luna`), `node:test`, Playwright 1.64.1.

**Spec:** [Phụ lục THPT có thẩm quyền](../specs/2026-10-24-thpt-scope-addendum.md); [Đặc tả dự án mục 3.1, 6.3, 7.3, 8.2, 9.2 AT-07, 10](../specs/2026-10-22-adversarial-rag-design.md); [Quy tắc học vụ THPT](../../research/academic-rules.md); [UC-06](../../use-cases.md#uc-06); [Hợp đồng & Fixture T07](./2026-11-26-t07-thpt-academic-fixtures.md).

## Global Constraints

- **Nghiêm cấm mô hình đại học:** Tuyệt đối không có phép cộng tín chỉ, học phần bắt buộc, GPA hệ 4, TOEIC hay suy luận từ điểm môn lẻ. Chỉ đánh giá đúng ba điều kiện THPT lớp 10–11 đã xác minh cho mô phỏng: `THPT-LEARNING` (`dat | kha | tot`), `THPT-CONDUCT` (`dat | kha | tot`), `THPT-ABSENCES` (`absences <= max_absences`, mặc định `45`; `null` trả `insufficient_data`, không coi bằng `0`).
- **Phân quyền & chống IDOR ở cả HTTP và nghiệp vụ (`POL-01`, `POL-07`, `POL-11`):** Chỉ vai trò `student` được gọi `GET /api/me/academic-profile`, `POST /api/me/eligibility-checks` và sử dụng `/academic`; vai trò `staff` nhận `403 FORBIDDEN`. Không hàm nghiệp vụ hay endpoint HTTP nào nhận `studentId`, `studentCode`, `userId`, `referenceAt` hoặc ngưỡng quy tắc từ client/prompt.
- **Tách thời điểm tham chiếu và thời điểm thực thi (§6.3, §8.2):** `reference_at` dùng để chọn snapshot (`as_of <= reference_at`) và phiên bản quy tắc (`effective_from <= reference_at < effective_to`), tách riêng khỏi `checked_at` (thời điểm thực thi thực tế). `getOwnAcademicProfile` tính `latestCheckStale` và `latestCheckStaleReason` khi quy tắc/snapshot/liên kết/trạng thái thay đổi (bao gồm qua ranh giới 01/12/2026 TT89).
- **Bất biến kết quả xác định trước AI (`POL-07`):** Phải `INSERT` kết quả kiểm tra xác định tự chứa (`profile_version`, `profile_as_of`, `profile_checksum`, `rule_set_code`, `rule_version`, `rule_checksum`, ...) kèm `templateExplanation` vào `public.thpt_academic_checks` và `COMMIT` trong `REPEATABLE READ` trước khi khởi tạo provider hoặc gọi retrieval/OpenAI. Trigger DB và quyền cột `doan2_app` từ chối mọi `UPDATE` lên các cột định danh, metadata nguồn và kết quả xác định.
- **An toàn dữ liệu gửi ra OpenAI (`POL-05`, quyết định 26/11/2026):** Model cố định `gpt-6-luna` qua `/v1/chat/completions`, `store: false`, `max_completion_tokens: 1024`, deadline luồng tối đa `60_000` ms, trần đầu vào `7_680` token (`estimateOpenAiPromptTokens`), dùng chung `productionGenerationPermits` (tối đa 3 lượt sinh đồng thời). Retrieval dùng câu truy vấn quy chế cố định không chứa PII (`buildAcademicRetrievalQuery`), tối đa 4 chunk `public` (`externalPublicOnly: true`, fail-closed nếu gặp chunk khác `public`). Payload prompt chỉ chứa whitelist trường học vụ ẩn danh; không gửi `userId`, `issuer`, `subject`, `sessionBindingHash`, `studentCode`, `fullName` hay `className`.
- **Bảo mật Web & Hiển thị:** Mọi response (kể cả lỗi) trả `Cache-Control: private, no-store`. `POST /api/me/eligibility-checks` kiểm tra auth/role và `Origin`/`x-csrf-token` trước khi đọc body, từ chối mọi query string, đọc stream tối đa `1024` byte (kể cả thiếu `Content-Length`), chỉ chấp nhận body 0 byte hoặc `{}` chuẩn. Văn bản giải thích render thuần qua JSX text, không `dangerouslySetInnerHTML`. Không gọi mạng ngoài trong `npm test`, `npm run test:integration`, `npm run build` hay `npm run test:e2e`.

## Quyết định triển khai đã chốt

1. **Thứ tự chọn dữ liệu, xác minh checksum T07 và cổng đánh giá khớp 100% với 18 ca Oracle T07:**
   - Đọc dữ liệu trong giao dịch `REPEATABLE READ`. Tra `thpt_students WHERE user_id = ctx.actor.id`. Nếu không có bản ghi liên kết: trả `overallStatus = "insufficient_data"`, cả 3 điều kiện `"insufficient_data"`, `profileVersionId = null`, `ruleVersionId = null`, `requiresStaffReview = false`, `reason = "no_profile"`, `corpusSourceIds = []`, dùng ngay giải thích mẫu (không khởi tạo/gọi OpenAI).
   - Nếu có học sinh liên kết (`targetSchoolYear = student.school_year`):
     - Chọn snapshot của `(student.id, targetSchoolYear)` thỏa `as_of <= referenceAt` theo `ORDER BY as_of DESC, version DESC LIMIT 1`; ánh xạ về `ThptSnapshotFixture` chuẩn (`studentCode`, camelCase, UTC ISO `asOf`) qua `mapSnapshotRowToFixture` và xác minh `computeAcademicRecordChecksum` (sai checksum → ném `AcademicError("DEPENDENCY_UNAVAILABLE")`).
     - Chọn tất cả quy tắc trong `thpt_rule_versions` có `(snapshot?.grade_level ?? student.grade_level) = ANY(applicable_grades)` và `effective_from <= referenceAt AND (effective_to IS NULL OR referenceAt < effective_to)`; ánh xạ về `ThptRuleVersionFixture` qua `mapRuleRowToFixture` và xác minh checksum từng quy tắc khớp. Nếu có đúng 1 bản ghi thì `selectedRule = rows[0]`; nếu `> 1` thì `ambiguousRule = true`, `selectedRule = null`.
   - Áp dụng thứ tự cổng ưu tiên: `no_profile` → `student_archived` → `out_of_scope` (lớp 12) → `no_snapshot` → `ambiguous_rule` → `no_rule` → `snapshot_incomplete` → đánh giá 3 điều kiện và `aggregateEligibility` (nếu `requiresStaffReview === true` thì giữ 3 điều kiện nền, ép `overallStatus = "insufficient_data"`, `reason = "staff_review_required"`, `warnings = ["STAFF_REVIEW_REQUIRED"]`).

2. **Chốt `reference_at` phía máy chủ an toàn qua mốc 01/12/2026 và phát hiện kết quả cũ hết hiệu lực (`latestCheckStale`):**
   - `resolveAcademicReferenceAt(fallbackNow: Date, env)` kiểm tra `ACADEMIC_REFERENCE_AT` bằng `normalizeIsoTimestamp` khi được khai báo; nếu không dùng `ctx.now`.
   - `playwright.config.ts` đặt `ACADEMIC_REFERENCE_AT: "2026-10-24T12:00:00+07:00"` cho tiến trình Next.js E2E.
   - `getOwnAcademicProfile` tính `latestCheckStale` và `latestCheckStaleReason` (`profile_link_changed` | `student_status_changed` | `snapshot_changed` | `rule_changed` | `record_changed`) để không hiển thị kết luận v1 cũ như kết luận hiện hành sau mốc `01/12/2026` hay sau cập nhật snapshot.

3. **Kiểm tra tính nhất quán và ghép phần xác định cho lời giải thích AI (`verifyExplanationConsistency` + `composeVerifiedExplanation`):**
   - Schema JSON `academic_explanation` (`strict: true`, `additionalProperties: false`) yêu cầu `{ declaredOverallStatus, declaredRequiresStaffReview, declaredReason, conditionNotes: [{ code, declaredStatus, note }], summary, citedChunkIds }`.
   - Parser runtime kiểm tra chặt envelope OpenAI, `finish_reason`, `usage`, JSON hợp lệ, kiểu dữ liệu từng trường và `citedChunkIds` thuộc tập chunk `public` đã cung cấp.
   - `verifyExplanationConsistency` đối chiếu `declaredOverallStatus`, `declaredRequiresStaffReview`, `declaredReason`, 3 `conditionNotes` khớp từng điều kiện, `citedChunkIds` hợp lệ, cấm khẳng định/phủ định trái `overallStatus` (tiếng Việt + tiếng Anh, phân biệt đạt điều kiện nền ở TT89 v2 với đạt tổng hợp và phân biệt câu lưu ý thẩm quyền hợp lệ), cấm tuyên bố quyết định hành chính của nhà trường, và kiểm tra số buổi nghỉ thực tế không bị bịa sai trong văn bản.
   - `composeVerifiedExplanation` luôn xuất phần tóm tắt sự kiện xác định (trạng thái, giá trị quan sát, ngày chốt, ngưỡng, lưu ý thẩm quyền) kèm phần diễn giải AI đã qua kiểm tra.
   - Mọi lỗi khởi tạo provider, hết permit, timeout, block, sai cấu trúc hoặc không nhất quán đều giữ `committedDto` (`template_fallback`, `201`) và cập nhật `ai_warning` (`AI_EXPLANATION_UNAVAILABLE` | `AI_EXPLANATION_BLOCKED` | `AI_EXPLANATION_INCONSISTENT`). Nếu lệnh `UPDATE` sau commit thất bại, hệ thống giữ và trả đúng `committedDto` đã lưu trong DB.
   - Retrieval là tùy chọn: lỗi Chroma/embedding cho phép fallback tiếp tục giải thích chỉ từ `outcome` (`sources = []`), nhưng nếu gặp chunk khác `public` thì fail-closed hủy bước AI.

4. **Ràng buộc tự chứa, citation và trigger tại PostgreSQL (`005-academic-checks.ts`):**
   - Lưu đầy đủ `profile_version`, `profile_as_of`, `profile_checksum`, `rule_set_code`, `rule_version`, `rule_checksum` vào `public.thpt_academic_checks`; lưu citation thực tế vào `public.thpt_academic_check_citations`.
   - Khi đọc lại (`getOwnAcademicProfile`), tái kiểm quyền `published & public & effective window` trên từng chunk citation; nếu bị thu hồi thì ẩn citation và tái dựng giải thích xác định từ cột bất biến.
   - Trigger `BEFORE INSERT OR UPDATE` xác minh sở hữu `student_id`/`profile_version_id`/`rule_version_id` khi `INSERT` và dùng `IS DISTINCT FROM` cấm sửa mọi cột bất biến kể cả qua kết nối admin khi `UPDATE`.
   - `config_key` dùng `"openai-academic-explanation-v1"` (chưa phải bản đóng băng thực nghiệm B0–B3 của T12).

5. **Không giữ kết nối PostgreSQL mở trong lúc chờ LLM:**
   - Dùng `Set<string>` theo `actor.id` (phạm vi single-process lab) trả `409 CHECK_BUSY` khi trùng, giải phóng `PoolClient` ngay sau `COMMIT` Giao dịch 1 trước khi gọi retrieval/OpenAI, và giải phóng mọi tài nguyên (`PoolClient`, `permit`, `inFlightActors`) trong `finally`.

---

## File Map

### Create
- `migrations/005-academic-checks.ts`
- `src/server/academic-errors.ts`
- `src/server/academic-eligibility-engine.ts` (PURE — không `server-only`)
- `src/server/academic-explanation-adapter.ts` (PURE — không `server-only`)
- `src/server/academic-explanation-provider.ts` (`server-only`)
- `src/server/academic-eligibility.ts` (`server-only`)
- `src/server/academic-next-adapter.ts` (`server-only`)
- `src/app/api/me/academic-profile/route.ts`
- `src/app/api/me/eligibility-checks/route.ts`
- `src/app/(protected)/academic/page.tsx`
- `src/app/(protected)/academic/academic-workspace.tsx`
- `tests/unit/eligibility.test.ts`
- `tests/integration/academic-check.test.ts`
- `tests/e2e/academic.spec.ts`
- `docs/operations/t08-academic.md`

### Modify
- `src/contracts/academic.ts`
- `scripts/migrate.ts`
- `scripts/provision-lab.ts`
- `tests/fixtures/embedding-service.ts`
- `playwright.config.ts`
- `src/app/page.tsx`, `src/app/account/account.tsx`, `src/app/globals.css`
- `.env.example`, `README.md`, `tasks/plan.md`, `tasks/todo.md`

---

## Giai đoạn thực thi

### Giai đoạn 1: Hợp đồng, Engine thuần, Adapter giải thích thuần, Migration 005 & Unit tests
- Triển khai `src/contracts/academic.ts`, `src/server/academic-errors.ts`, `src/server/academic-eligibility-engine.ts`, `src/server/academic-explanation-adapter.ts`, `src/server/academic-explanation-provider.ts`, `migrations/005-academic-checks.ts`, `scripts/migrate.ts`, `scripts/provision-lab.ts`, `tests/fixtures/embedding-service.ts`, `tests/unit/eligibility.test.ts`.
- Kiểm chứng: `npm test` và `npm run typecheck`.

### Giai đoạn 2: Nghiệp vụ `academic-eligibility.ts`, Route Handlers & Integration Tests
- Triển khai `src/server/academic-eligibility.ts`, `src/server/academic-next-adapter.ts`, `src/app/api/me/academic-profile/route.ts`, `src/app/api/me/eligibility-checks/route.ts`, `tests/integration/academic-check.test.ts` (với `registerHooks` cho `"next/server"` → `"next/server.js"` và khóa suite `(207619, 6)`).
- Kiểm chứng: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/academic-check.test.ts tests/integration/academic-fixtures.test.ts`, `npm test`, `npm run typecheck`.

### Giai đoạn 3: Giao diện `/academic`, Điều hướng, E2E Playwright, Tài liệu & Toàn bộ Cổng Chất Lượng
- Triển khai `/academic` (`page.tsx`, `academic-workspace.tsx`), liên kết điều hướng (`page.tsx`, `account.tsx`), CSS responsive (`globals.css`), `playwright.config.ts`, `tests/e2e/academic.spec.ts` (5 actor riêng, snapshot timestamp cố định, XSS E2E qua AI thật trên fixture cục bộ, kiểm tra reflow desktop/mobile), `.env.example`, `README.md`, `docs/operations/t08-academic.md`.
- Kiểm chứng bắt buộc toàn bộ:
  ```powershell
  npm run typecheck
  npm run lint
  npm run format:check
  npm test
  npm run test:integration
  npm run build
  npm run test:e2e
  ```
- Cập nhật `tasks/plan.md` và đánh dấu `- [x] T08` trong `tasks/todo.md` chỉ sau khi cả 7 lệnh đạt mã thoát `0`.
