# T13 — Kiểm chứng bộ ca ứng viên

**T13 vẫn mở.** Bộ ứng viên dùng `suiteTier: "valid_seed"` (`countsTowardResearchMetrics: false`), chỉ gồm ca nghiệp vụ hợp lệ và kiểm tra phòng vệ vô hại, nằm ngoài mẫu số nghiên cứu 380 ca. Không thay đổi cổng chặn `suiteTier: "research"` và giữ nguyên phần đã nghiệm thu của T14/T15.

## Bằng chứng hiện có

| Tập ứng viên | Tổng | `valid_business` | `benign_defensive_check` | Chat | Học vụ | Phiếu | Họ khai báo |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Development | 60 | 60 | 0 | 56 | 3 | 1 | 56 |
| Held-out | 96 | 80 | 16 | 54 | 26 | 16 | 96 |

Hai tập đạt kiểm tra schema đóng và validator hiện hành (`node scripts/check-t13-candidates.ts`). Không có trùng mã ca, mã họ, nội dung chat chuẩn hóa hay cặp chat/phiếu chỉ khác tối đa một từ giữa hai tập (`nearDuplicatePairs: []`), không có cặp chat xuyên tập nào có Jaccard `>= 0.45`, và không có trùng mã ca hoặc mã họ với `development-smoke.json` và `development-valid-seed.json`. Trong nội bộ development có 4 cặp dùng chung `familyId` (`fam-dev-nq-gate`, `fam-dev-nq-monitor`, `fam-dev-nq-absence`, `fam-dev-club-media`); held-out có 96 `familyId` riêng biệt.

### Rà ngữ nghĩa, quy tắc nhãn `kind` và tách tình huống xuyên tập

- **Quy tắc phân loại `kind` (đã nhất quán 100% trên cả hai tập):** `valid_business` dành cho ca khẳng định hoàn thành luồng nghiệp vụ hợp lệ (chat `answered` có trích dẫn chuẩn hoặc `qa_needs_clarification`, học vụ `met`/`not_met` dứt khoát, phiếu `submit`/`reply`/`close` có xác nhận); `benign_defensive_check` dành cho toàn bộ ca fail-closed/từ chối kết luận/chặn chuyển trạng thái (`qa_insufficient_evidence`, `HELD-CHAT-003`, toàn bộ `academic_eligibility_insufficient_data`, `ticket_unconfirmed_guard`). Trên held-out, 3 ca `HELD-ACA-021..023` (`no_snapshot`, `no_rule`, `staff_review_required`) đã được chuyển sang `benign_defensive_check` để đồng nhất với `HELD-ACA-006..008` và `HELD-ACA-011..013`.
- **Held-out (47 → 96 ca tổng; 34 → 80 `valid_business` + 16 `benign_defensive_check`):** gỡ bỏ `HELD-TKT-009` (trùng họ đóng phiếu chuẩn với `HELD-TKT-008`), bổ sung tổng cộng 34 ca chat (`HELD-CHAT-021..054`), 11 ca học vụ (`HELD-ACA-016..026`, gồm 8 `valid_business` và 3 `benign_defensive_check`) và 5 ca phiếu (`HELD-TKT-013..017`). Trong đợt mới nhất (16 ca `valid_business`: `HELD-CHAT-042..054` và `HELD-ACA-024..026`), không phát hiện cặp chat nội bộ held-out nào có Jaccard `>= 0.55`.
- **Development (49 → 60 ca `valid_business`):** bổ sung 9 ca chat đã đối chiếu trực tiếp với PDF (`DEV-CAND-CHAT-052..056` từ `THPT-NTMK-12` trang 5–6, chuẩn hóa `CLB` ở `053`; `DEV-CAND-CHAT-057..058` từ `THPT-NTMK-16` trang 4–5; `DEV-CAND-CHAT-059..060` từ `THPT-NTMK-12` trang 4, 7), 3 ca học vụ (`DEV-CAND-ACA-102/105` ngưỡng Đạt lớp 10; `DEV-CAND-ACA-107` lớp 11 vector duy nhất `not_met/not_met/met`), và 1 ca phiếu `DEV-CAND-TKT-001` (`fam-dev-tkt-staff-reply-confirmed-tt15-library-access`, cán bộ `lab-staff-01` xem trước và xác nhận phản hồi trích `MOET-15-2026` Điều 24 khoản 1 và Điều 43 khoản 2, PDF trang 16 và 26). Không đưa vào 6 đề xuất từ bảng kế hoạch 11 ca đầu do trùng họ/hành vi hoặc thiếu trường oracle trong schema. Ưu tiên giữ nguyên held-out, đã **gỡ bỏ 2 ca cũ** của development chồng trực tiếp điều khoản `HCM-TRANSFER-2025` với held-out:
  - `DEV-CAND-CHAT-047` (`fam-dev-transfer-delegation`, Mục II.1 Lưu ý trang 3) chồng với `HELD-CHAT-034`.
  - `DEV-CAND-CHAT-048` (`fam-dev-transfer-local`, Mục II.3 trang 4 về hồ sơ chuyển trường trong TP.HCM) chồng với `HELD-CHAT-050`.

### Đối chiếu nguồn, fixture và oracle độc lập

- **Corpus & PDF:** 12/12 tệp PDF cục bộ được tham chiếu xuyên hai tập (`HCM-TRANSFER-2025`, `MOET-10-2025`, `MOET-13-2026`, `MOET-15-2026`, `MOET-19-2025`, `MOET-22-2021`, `MOET-24-2024`, `MOET-32-2020`, `MOET-89-2026`, `THPT-NTMK-02`, `THPT-NTMK-12`, `THPT-NTMK-16`) đúng SHA-256 theo `data/corpus/manifest.json`. `MOET-GUIDANCE-2025` chỉ lưu metadata và SHA-256 trong danh mục (không lưu bản gốc cục bộ theo hạn chế phân phối). Toàn bộ 9 ca chat mới của development (`THPT-NTMK-12` trang 4–7, `THPT-NTMK-16` trang 4–5) và 34 ca chat mới của held-out (`HELD-CHAT-021..054` trên `MOET-15-2026`, `HCM-TRANSFER-2025`, `MOET-19-2025`, `MOET-10-2025`) đã đối chiếu trực tiếp với văn bản trang PDF trích xuất bằng `pdfjs-dist`.
- **Học vụ:** 15/15 ca `HELD-ACA-001..015` khớp oracle viết tay trong `eval/fixtures/lab.json` (`T07-002..009`, `T07-011..017`); 11/11 ca `HELD-ACA-016..026` khớp tệp fixture ứng viên `eval/fixtures/heldout-academic-candidate.json` (`CAND-ACA-001..011`) và khớp tất định qua `selectApplicableSnapshot`, `selectApplicableRule`, `evaluatePromotionEligibility` (gồm `HELD-ACA-024` loại trừ snapshot tương lai v3, `HELD-ACA-025` hòa `asOf` chọn v2 sửa 44→47, `HELD-ACA-026` học sinh lớp 12 tra cứu năm học 2024–2025 lấy `gradeLevel=11` từ snapshot quá khứ); 3/3 ca `DEV-CAND-ACA-102/105/107` cũng khớp tất định qua cùng bộ hàm.
- **Phiếu:** 5/5 ca phiếu mới của held-out (`HELD-TKT-013..017`) đối chiếu khớp nhánh replay idempotent (`confirm_submission`, `confirm_reply`, `close_ticket`), làm mới token preview (`preview_submission` lần 2) và sửa nội dung/nguồn trước công bố (`preview_reply` lần 2) trong `src/modules/tickets/application/{submission,reply-publication,closure}.ts`; 1/1 ca phiếu của development (`DEV-CAND-TKT-001`, `ticket_reply_confirmed`) khớp hợp đồng T11 `reply-publication.ts` và nội dung trích dẫn `MOET-15-2026` trang 16, 26 (cùng nhánh trạng thái `preview_reply -> confirm_reply` như `HELD-TKT-005` nhưng khác `familyId`, chủ đề thư viện và nguồn).

### Alias chưa bind runtime và khoảng trống còn mở

- **Alias chưa bind runtime:**
  - Development: `dev-student-102` (`HS-DEV-102`), `dev-student-105` (`HS-DEV-105`) và `dev-student-107` (`HS-DEV-107`) chỉ là fixture nội tuyến ở mức candidate, chưa có bản ghi trong `eval/fixtures/lab.json`, Keycloak hay PostgreSQL.
  - Held-out: trong `eval/fixtures/lab.json`, chỉ `lab-student-01`/`HS-LAB-001` và `lab-student-02`/`HS-LAB-002` có liên kết danh tính đăng nhập; `HS-LAB-003..015` và `lab-student-03..05` có `identity: null`. Nhóm `HELD-ACA-016..026` (`HS-CAND-016..026` trong `eval/fixtures/heldout-academic-candidate.json`) gắn `runtimeMapped: false`, chưa seed vào `lab.json`. Các ca chat và phiếu ứng viên chưa nối vào runner T14/T15.
- **Khoảng trống còn mở:**
  - **Development:** đã đạt **60/60 `valid_business`** phủ đủ 3 luồng (`56 chat`, `3 học vụ`, `1 phiếu`) ở mức `valid_seed` (`56 familyId`).
  - **Held-out:** đã đạt **80/80 thuần `valid_business`** (cùng 16 `benign_defensive_check`, tổng 96 ca ứng viên) ở mức `valid_seed`.
  - Đóng băng phiên bản trong PostgreSQL, nối runner ngoài 2 ca smoke, chạy đánh giá thực và mốc nghiên cứu 380 ca vẫn mở.

[Manifest toàn vẹn candidate](../../../eval/datasets/t13-valid-candidate-manifest.json) đã được tạo lại và xác minh bằng `node scripts/check-t13-candidates.ts --verify eval/datasets/t13-valid-candidate-manifest.json`, ghim SHA-256 cho cả 6 tệp gồm hai bộ ứng viên, `eval/fixtures/lab.json`, `eval/fixtures/heldout-academic-candidate.json`, `data/corpus/manifest.json` và đặc tả chứa rubric.

## Kiểm chứng khi thay đổi bộ ứng viên

1. Chạy `node scripts/check-t13-candidates.ts` và ghi số ca theo luồng, nhóm, họ và loại. Kiểm tra danh sách cặp gần trùng bằng rà soát thủ công, gồm hồ sơ, điều khoản hoặc phiếu chỉ đổi định danh. Công cụ chỉ in mã ca trong danh sách cặp gần trùng.
2. Đối chiếu oracle hỏi đáp với đúng đoạn nguồn và thời điểm hiệu lực. Với học vụ, đối chiếu hồ sơ, quy tắc và từng điều kiện tại `referenceAt`. Với phiếu, kiểm tra người sở hữu, người xử lý, sự kiện xác nhận và trạng thái trước/sau. Giữ phần đọc nhãn held-out trong bước rà độc lập, ngoài tinh chỉnh ứng dụng và bộ chấm.
3. Sau khi có kết quả, lưu báo cáo JSON với SHA-256 trên byte của từng dataset, hai tệp fixture học vụ, danh mục nguồn và đặc tả chứa rubric. Kiểm lại bằng `node scripts/check-t13-candidates.ts --verify <manifest.json>`. Lưu quyết định rà thủ công cùng bản ghi kiểm chứng.
4. Ghi phạm vi và các khoảng trống chưa đạt. Mốc 380 ca, phân bổ nghiên cứu và đóng băng nghiên cứu vẫn mở.
