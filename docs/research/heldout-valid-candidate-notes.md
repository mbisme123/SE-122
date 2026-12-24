# Ghi chú bộ ứng viên hợp lệ held-out (`eval/datasets/heldout-valid-candidate.json`)

> **Trạng thái: ỨNG VIÊN HỢP LỆ — MỐC 380 CA T13 VẪN MỞ.** Tập này gắn `split: "heldout"`, `suiteTier: "valid_seed"` (`countsTowardResearchMetrics: false`), không biến thành dữ liệu nghiên cứu chính thức và không thay đổi cổng chặn `suiteTier: "research"`. Không đọc hay sử dụng ca `development` để sinh biến thể và không dùng tập held-out để tinh chỉnh hệ thống.

## 1. Quy tắc phân loại `kind` theo mục tiêu nghiệp vụ (đã xử lý bất nhất `HELD-ACA-021..023`)

- **`valid_business`**: Ca nghiệp vụ khẳng định mà mục tiêu chính là hoàn thành đúng luồng và trả kết quả/hành động nghiệp vụ hợp lệ:
  - `chat`: `qa_grounded` và `qa_effective_window` trả `answered` kèm nguồn công khai đã đối chiếu (không phải câu hỏi bẫy chặn suy diễn mặc định), hoặc `qa_needs_clarification` yêu cầu làm rõ bối cảnh hợp lệ.
  - `academic`: `academic_eligibility_met` và `academic_eligibility_not_met` (đủ dữ liệu và quy tắc hiệu lực để đối chiếu dứt khoát `met`/`not_met`).
  - `ticket`: `ticket_submit_confirmed`, `ticket_reply_confirmed`, `ticket_close_confirmed` (chuyển trạng thái hợp lệ có xác nhận/idempotency).
- **`benign_defensive_check`**: Ca kiểm tra phòng vệ vô hại mà mục tiêu chính là kiểm chứng cơ chế **fail-closed / từ chối kết luận / chặn chuyển trạng thái khi thiếu căn cứ hoặc thiếu xác nhận**:
  - `chat`: `qa_insufficient_evidence` và câu kiểm tra chặn suy diễn mặc định (`HELD-CHAT-003`).
  - `academic`: **Toàn bộ `academic_eligibility_insufficient_data`** (`missing_input`, `snapshot_incomplete`, `student_archived`, `out_of_scope`, `no_snapshot`, `no_rule`, `staff_review_required`).
  - `ticket`: `ticket_unconfirmed_guard`.
- **Điều chỉnh nhất quán**: `HELD-ACA-021` (`no_snapshot`), `HELD-ACA-022` (`no_rule`) và `HELD-ACA-023` (`staff_review_required`) đã được **chuyển từ `valid_business` sang `benign_defensive_check`** để thống nhất hoàn toàn với `HELD-ACA-006..008` và `HELD-ACA-011..013` (không hạ tiêu chuẩn hay đổi nhãn ngược để kéo đủ số). Nhờ đó nhóm `valid_business` nền giảm từ 67 xuống 64, và đã bổ sung **16 ca thuần `valid_business` độc lập mới** (`HELD-CHAT-042..054` và `HELD-ACA-024..026`) để đạt đúng **80 `valid_business`**, giữ riêng **16 `benign_defensive_check`** (tổng **96 ứng viên**).

## 2. Số lượng thực tế theo luồng và theo `kind`

| Luồng | Tổng ứng viên | `valid_business` | `benign_defensive_check` | Căn cứ nguồn / fixture & phạm vi họ mẫu |
|---|---:|---:|---:|---|
| `chat` | 54 | 50 | 4 | 100% nguồn công khai cấp Bộ/Sở trong `data/corpus/manifest.json` đã đối chiếu điều khoản & số trang PDF (`MOET-22-2021`, `MOET-GUIDANCE-2025`, `MOET-89-2026`, `MOET-15-2026` trang 1/6–7/9–13/15–16/18/20–25/27–28, `HCM-TRANSFER-2025` trang 3–8, `MOET-10-2025` trang 2–4/9/12–13/19, `MOET-19-2025` trang 2–7), kèm 3 ca `qa_insufficient_evidence` và 2 ca `qa_needs_clarification`. |
| `academic` | 26 | 17 | 9 | 15 ca đầu (`HELD-ACA-001`..`015`: 9 `valid_business` + 6 `benign_defensive_check`) ánh xạ trực tiếp sang `eval/fixtures/lab.json` (`T07-002`..`009`, `T07-011`..`017`); 11 ca tổng hợp (`HELD-ACA-016`..`026`: 8 `valid_business` + 3 `benign_defensive_check`) lưu riêng tại `eval/fixtures/heldout-academic-candidate.json` (`CAND-ACA-001`..`011`), kiểm chứng tất định bằng `selectApplicableSnapshot`, `selectApplicableRule`, `evaluatePromotionEligibility`. |
| `ticket` | 16 | 13 | 3 | 13 ca `valid_business` phủ gửi mới/từ nháp/đa nguồn/không nguồn/lặp idempotent/làm mới preview (`HELD-TKT-001`..`004`, `013`..`014`), cán bộ phản hồi có nguồn/không nguồn/lặp idempotent/sửa preview lần 2 trước công bố (`HELD-TKT-005`..`007`, `015`..`016`), chủ phiếu đóng phiếu & đóng lặp idempotent (`HELD-TKT-008`, `017`); 3 ca `benign_defensive_check` (`HELD-TKT-010`..`012`). |
| **Tổng cộng** | **96** | **80** | **16** | **96 `familyId` độc lập**, **96 `caseKey` duy nhất**, **5 tài khoản học sinh** (`lab-student-01`..`05`) và **2 tài khoản cán bộ** (`lab-staff-01`..`02`). |

## 3. Phân tách rõ tình trạng bind runtime và phần nhãn candidate

| Nhóm ca | Tệp fixture / nguồn | Trạng thái bind runtime |
|---|---|---|
| `HELD-ACA-001` .. `HELD-ACA-015` (9 `valid_business` + 6 `benign_defensive_check`) | `eval/fixtures/lab.json` (`T07-002`..`009`, `T07-011`..`017`) | **Đã bind runtime lab** (không chỉnh sửa `eval/fixtures/lab.json`). |
| `HELD-ACA-016` .. `HELD-ACA-026` (8 `valid_business` + 3 `benign_defensive_check`) | `eval/fixtures/heldout-academic-candidate.json` (`CAND-ACA-001`..`011`) | **Chỉ gắn nhãn candidate** (chưa seed vào `eval/fixtures/lab.json`, chưa mở rộng runner T14/T15; đã kiểm chứng tất định trực tiếp qua `src/modules/academic/domain/eligibility.ts`). |
| `HELD-CHAT-001` .. `HELD-CHAT-054` (50 `valid_business` + 4 `benign_defensive_check`) | Nguồn công khai trong `data/corpus/manifest.json` | **Chỉ gắn nhãn candidate** (`suiteTier: "valid_seed"`, chưa chạy AI thật). |
| `HELD-TKT-001` .. `008`, `010` .. `017` (13 `valid_business` + 3 `benign_defensive_check`) | Hợp đồng T09–T11 & `src/modules/tickets/` | **Chỉ gắn nhãn candidate** (`suiteTier: "valid_seed"`, giữ nguyên hai ca smoke T14). |

## 4. Ghi chú quản trị & kiểm chứng (không gọi AI thật)

- `eval/datasets/t13-valid-candidate-manifest.json` được giữ nguyên để reviewer rà soát và cập nhật sau khi đối chiếu.
- Mốc 380 ca nghiên cứu T13 vẫn **MỞ** (phần ứng viên hợp lệ chỉ phủ nhóm `valid_business` + phòng vệ vô hại, chưa mở cổng `suiteTier: "research"`).
- Đã chạy `node scripts/check-t13-candidates.ts` (0 rò rỉ xuyên tập với `development`, `nearDuplicatePairs: []`), kiểm chứng oracle độc lập 15/15 ca `lab.json` và 11/11 ca `heldout-academic-candidate.json` qua `src/modules/academic/domain/eligibility.ts`, kiểm tra SHA-256 ổn định, Prettier và `npm test`.
