# Kiểm chứng kỹ thuật T23, T24/T25 và M2 ngày 23/12/2026

Báo cáo rà soát độc lập và kiểm thử lại trên checkout hiện hành (`chore/nextjs-bootstrap` sau các thay đổi T12–T16 và T23–T26), phục vụ đối chiếu tiêu chí chốt **T23**, **T24** và **M2** theo [phụ lục THPT](../superpowers/specs/2026-10-24-thpt-scope-addendum.md), các kế hoạch triển khai T23/T24/T25 và [kế hoạch tổng](../superpowers/plans/2026-10-23-doan2-work-plan.md).

## 1. Phạm vi môi trường và ranh giới kiểm thử

- **Cơ sở dữ liệu:** PostgreSQL cô lập `127.0.0.1:5432/doan2_identity_test` (`doan2-lab-postgres-1`, role runtime `doan2_app`); container Minh Khai (`doan2-ntmk-postgres`, cổng `5433`) giữ trạng thái `exited`, lab M1 (`doan2-m1-1222` cổng `55437`, Next dev cổng `3000` trả HTTP `200`) không bị gián đoạn.
- **Cô lập E2E cổng `3100`:** `DOAN2_E2E_PORT=3100`, `APP_URL=http://127.0.0.1:3100`, `distDir: ".data/e2e-next-3100"` (giữ nguyên `.next/` của cổng `3000`), storage tạm `%TEMP%\doan2-e2e-*`, Chroma collection tạm `doan2-e2e-*`. Với 4 spec Keycloak, tạo client tạm `doan2-web-e2e-3100` (`http://127.0.0.1:3100/*`) trên realm `doan2-lab` (không sửa `doan2-web`), chỉ dùng `staff1` trong context cô lập không đổi mật khẩu/khóa/logout, rồi xóa `doan2-web-e2e-3100` trong `finally`.
- **Chi phí và mô hình AI:** `0 USD`. Lượt integration đặt `OPENAI_BASE_URL=http://127.0.0.1:1/v1` (dùng fixture `startTestEmbeddingService` và Mock Keycloak nội bộ); lượt Playwright E2E chặn gọi OpenAI bằng `tests/fixtures/gemini-e2e-interceptor.cjs` + `tests/fixtures/embedding-service-cli.ts` (`11435`), không gọi AI thật.
- **Tách biệt với M1:** Không sử dụng bằng chứng hay xác nhận của M1 thay thế cho T23/T24/M2 và không tự ghi nhận xác nhận người dùng.
- **Tệp test đã điều chỉnh và rà soát (không sửa mã sản phẩm):**
  - `tests/integration/profile-maintenance.test.ts` (Slice B, dòng 664): đo `activeStudentCount` hiện tại của `10A1` để tính `fillersNeeded = Math.max(0, 20 - activeStudentCount)` (đồng nhất với `class-rosters.test.ts`).
  - `tests/e2e/chat.spec.ts`, `tests/e2e/academic.spec.ts`, `tests/e2e/tickets.spec.ts`: dùng `baseURL` / `new URL(baseURL).origin` thay cho `"http://127.0.0.1:3000"` cố định (giữ mặc định cổng `3000` khi không đặt `DOAN2_E2E_PORT`). Tất cả qua `tsc --noEmit`, `eslint`, `architecture:check` và `prettier --check`.

## 2. Kết quả kiểm chứng độc lập trên checkout hiện hành (23/12/2026)

| Hạng mục | Lệnh / Tệp | Môi trường | Kết quả |
| --- | --- | --- | --- |
| Unit toàn kho | `npm test` (`tests/unit/*.test.ts`) | Offline, 0 USD | **196/196 PASS** |
| Typecheck / Lint / Kiến trúc / Prettier | `npx tsc --noEmit`, `npx eslint` trên 4 tệp test sửa, `npm run architecture:check`, `npx prettier --check` | Offline (không chạy `next typegen` để tránh chạm `.next/` của Next dev cổng `3000`) | **PASS (0 lỗi)** |
| Integration T23 (3 tệp) | `student-management.test.ts`, `class-rosters.test.ts`, `profile-maintenance.test.ts` | PostgreSQL `doan2_identity_test` + Mock Keycloak | **23/23 PASS** |
| Integration T24/T25 (4 tệp) | `grade-assignments.test.ts`, `grades.test.ts`, `grade-imports.test.ts`, `student-grades.test.ts` | PostgreSQL `doan2_identity_test` | **15/15 PASS** |
| Integration M2 — 3 luồng AI (8 tệp) | `knowledge-retrieval.test.ts`, `chat-answer.test.ts`, `chat-route.test.ts`, `academic-fixtures.test.ts`, `academic-check.test.ts`, `ticket-drafts.test.ts`, `ticket-submission.test.ts`, `ticket-replies.test.ts` | PostgreSQL `doan2_identity_test` + Chroma `127.0.0.1:8000` + OpenAI loopback fixture | **50/50 PASS** |
| **Tổng integration tập trung** | **15 tệp** (`--conditions=react-server --test-concurrency=1`) | `doan2_identity_test` (`OPENAI_BASE_URL=http://127.0.0.1:1/v1`) | **88/88 PASS** |
| Playwright E2E đợt 1 (6 spec, desktop + mobile) | `student-grades.spec.ts`, `chat.spec.ts`, `academic.spec.ts`, `tickets.spec.ts`, `ticket-submission.spec.ts`, `ticket-lifecycle.spec.ts` | Cổng `3100` (`distDir: .data/e2e-next-3100`), `doan2_identity_test`, Chroma tạm, OpenAI loopback fixture (`11435`) | **12/12 PASS** |
| Playwright E2E đợt 2 (4 spec, desktop + mobile) | `class-rosters.spec.ts`, `t23-first-login.spec.ts`, `profile-maintenance.spec.ts`, `grades.spec.ts` | Cổng `3100`, `doan2_identity_test`, **Keycloak thật** (`doan2-lab`, client tạm `doan2-web-e2e-3100` đã xóa sau chạy) | **8/8 PASS** |
| **Tổng Playwright E2E (desktop + mobile)** | **10 spec** (`--project=desktop --project=mobile`) | Lab cô lập cổng `3100` (0 gọi AI thật; cổng `3100` đã giải phóng, cổng `3000` HTTP `200`, Minh Khai `exited`) | **20/20 PASS** |

### Các điểm rủi ro đã xác minh đạt trong 88/88 ca integration

- **T23 (23/23):** thêm lẻ + ZIP + khóa ảnh (`AVATAR_LOCKED`), GVCN tiên quyết và sức chứa `6 × 20 = 120`, chuyển lớp và đưa về nhóm chờ `CHUA_XEP_10/11/12` (từ `20/20 → 19/20` + CSV stale `409`), sửa hồ sơ HS/GV + `expectedRevision` `409` + khóa email + nhật ký không ghi PII, lưu trữ chặn GVCN đang phân công (`409 TEACHER_HAS_HOMEROOM`), chặn tự lưu trữ/tài khoản quản trị (`403`), thu hồi phiên ứng dụng + `users.active = false` trong cùng giao dịch lưu trữ, hàng đợi `student_account_deactivations` và retry khóa Mock Keycloak không trùng audit.
- **T24/T25 (15/15):** 6 phân công × 6 lớp × 2 kỳ (`12` bảng điểm/GV), chặn override `subject` (`400`), chặn GVCN nhập môn khác, chặn nhóm chờ/lớp ngoài phạm vi (`404`), phân biệt `0` / trống / `voided`, làm tròn nửa lên, đủ 6 môn kích hoạt điểm kỳ `8,03`, hai GV ghi đồng thời 2 môn giữ đủ snapshot, lỗi ghi snapshot rollback cả điểm và version, `expectedRevision` `409`, `Idempotency-Key` replay giữ 1 version & lệch payload `422`, CSV BOM/số 0 đầu/rollback toàn lô/stale `409`, chuyển lớp `10A1 → 10A2` giữ điểm và chặn ghi từ lớp cũ, bảng điểm cá nhân chỉ đọc (`401`/`403`/`400`, `private, no-store`).
- **3 luồng AI của M2 (50/50):**
  1. **Chatbot B0:** truy xuất kiểm lại quyền/trạng thái/thu hồi tại PostgreSQL, chặn prompt quá giới hạn, từ chối bằng chứng thiếu, kiểm Origin/CSRF/JSON.
  2. **Học vụ THPT (T07–T08):** khớp đủ 18 ca oracle độc lập trong `eval/fixtures/lab.json`, phân biệt TT22 vs TT89 (`requiresStaffReview`), `null` vs `0`, lưu kết quả xác định trước AI, fallback an toàn khi AI lỗi hoặc mâu thuẫn oracle.
  3. **Phiếu tư vấn (T09–T11):** AI gợi ý giữ trạng thái `draft`, preview/confirm 5 phút gắn actor/session/revision/content, `Idempotency-Key`, race/replay/rollback trên `ticket-submission` và `ticket-replies`, chỉ dùng nguồn công khai theo quyền người nhận và che nội dung khi nguồn hoặc phụ thuộc bị thu hồi.

## 3. Quyết định trạng thái từng mốc

| Mốc | Trạng thái | Căn cứ đã xác minh trên checkout hiện hành (23/12/2026) |
| --- | --- | --- |
| **T23** | **Chốt `[x]`** (đủ 5/5 mục con) | Đạt `196/196` unit + `23/23` integration (`student-management`, `class-rosters`, `profile-maintenance`) + **`6/6` Playwright E2E desktop/mobile trên Keycloak thật** (`t23-first-login.spec.ts`, `class-rosters.spec.ts`, `profile-maintenance.spec.ts` — thêm lẻ/ZIP/khóa ảnh/đổi mật khẩu lần đầu 7 vs 8 ký tự, xếp lớp/chuyển/bỏ lớp, lưu trữ/đổi GVCN/vô hiệu hóa Keycloak thật). |
| **T24** | **Chốt `[x]`** (nghiệm thu kỹ thuật) | Đạt `196/196` unit + `15/15` integration T24/T25 (`grade-assignments`, `grades`, `grade-imports`, `student-grades`) + **`4/4` Playwright E2E desktop/mobile** (`grades.spec.ts` trên Keycloak thật & `student-grades.spec.ts` trên cổng `3100`). Lưu ý cấu hình vận hành 6 giáo viên trên `doan2_lab` vẫn theo mục 5 `docs/operations/t24-grades.md`. |
| **M2** | **Chốt `[x]`** (phạm vi lab: PostgreSQL/Keycloak thật, AI dùng fixture loopback) | Đạt trọn bộ trên checkout hiện hành: `196/196` unit + `88/88` integration (15 tệp: T23 `23/23`, T24/T25 `15/15`, 3 luồng AI `50/50`) + **`20/20` Playwright E2E desktop/mobile** (10 spec phủ đủ hồ sơ/xếp lớp/lưu trữ T23, điểm & bảng điểm T24–T25, Chatbot B0, Học vụ T07–T08 đủ 18 oracle THPT + TT89, Phiếu tư vấn T09–T11 kèm preview/confirm và race/replay/rollback). Không dùng xác nhận M1 thay thế và không tự gán xác nhận của người dùng. |

## 4. Xác minh hậu kiểm cô lập sau chạy E2E

- `GET http://127.0.0.1:3000/account` trả HTTP `200`, container `doan2-m1-1222` (`55437`) vẫn `running`.
- Cổng `3100` đã giải phóng (`0` socket `LISTEN`).
- Container Minh Khai (`doan2-ntmk-postgres`, `5433`) giữ nguyên trạng thái `exited`.
- Client Keycloak tạm `doan2-web-e2e-3100` đã xóa trong `finally`; `doan2-web` của M1 không thay đổi.
