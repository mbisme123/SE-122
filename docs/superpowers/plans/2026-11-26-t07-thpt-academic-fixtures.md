# T07 THPT Academic Fixtures, Versioned Rules & Independent Oracle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xây dựng mô hình dữ liệu học vụ THPT (lớp 10–11), bộ 15 hồ sơ học sinh giả lập với ít nhất hai tài khoản lab được liên kết bằng danh tính `(issuer, subject)` đã xác minh, bộ quy tắc có phiên bản và nguồn căn cứ (TT22/2021 và mốc rà soát TT89/2026 từ 01/12/2026), công cụ seed an toàn cho DB lab (`scripts/seed-lab.ts`) và nhãn oracle độc lập phục vụ T08.

**Architecture:** Thay thế mô hình tín chỉ/học phần đại học cũ bằng mô hình **THPT Nguyễn Thượng Hiền, TP.HCM** theo phụ lục `2026-10-24-thpt-scope-addendum.md`. PostgreSQL lưu danh mục học sinh có revision (`thpt_students`), snapshot hồ sơ học vụ bất biến theo phiên bản (`thpt_academic_snapshots`) và quy tắc bất biến theo phiên bản (`thpt_rule_versions`). Script `scripts/seed-lab.ts` chỉ chạy trên DB lab loopback đã xác minh (`doan2_lab` hoặc `doan2_identity_test`), kiểm tra schema trước khi ghi, chỉ liên kết user có sẵn và dùng một transaction có khóa để kiểm tra xung đột rồi insert hoặc bỏ qua bản ghi giống hệt. T07 cung cấp dữ liệu và nhãn kỳ vọng viết tay; engine tính kết quả thuộc T08.

**Tech Stack:** Next.js 16.4.5, TypeScript 6.0.3 strict, Node.js 24 (`node:test`), PostgreSQL 17 (`pg`), SHA-256 deterministic checksums.

**Spec:** [Phụ lục THPT có thẩm quyền](../specs/2026-10-24-thpt-scope-addendum.md); [Quy tắc học vụ THPT](../../research/academic-rules.md); [Dữ liệu nguồn tham khảo](../../../data/academic-references.json); [UC-06](../../use-cases.md#uc-06), [UC-14](../../use-cases.md#uc-14); [Danh tính lab T03](../../operations/t03-lab.md).

**Revision 26/11/2026:** Cập nhật theo review đã được người dùng chấp thuận. Đây là kế hoạch triển khai, chưa phải bằng chứng T07 đã hoàn thành; mọi checkbox triển khai vẫn để mở.

## Global Constraints

- **Nghiêm cấm mô hình đại học:** Không sử dụng tín chỉ, học phần bắt buộc, GPA hệ 4, chuẩn ngoại ngữ TOEIC hay phép suy `điểm >= 5 → qua môn → cộng tín chỉ`. Mọi bảng, cột, DTO và fixture phải dùng thuật ngữ THPT (`học sinh`, `khối 10/11`, `năm học`, `kết quả học tập`, `kết quả rèn luyện`, `số buổi nghỉ`).
- **Ba quy tắc THPT lớp 10–11 duy nhất được xác minh cho mô phỏng (`verified_for_simulation`):**
  1. `THPT-LEARNING`: Kết quả học tập cả năm từ `dat` trở lên (`dat | kha | tot`), do cán bộ ghi nhận (dùng kết quả cuối cùng sau đánh giá lại nếu có).
  2. `THPT-CONDUCT`: Kết quả rèn luyện cả năm từ `dat` trở lên (`dat | kha | tot`), bao gồm kết quả rèn luyện hè cuối cùng nếu có.
  3. `THPT-ABSENCES`: Tổng số buổi nghỉ trong năm học không quá `45` buổi (`absences <= 45`). Thiếu số buổi nghỉ (`null`) phải trả về `insufficient_data`, tuyệt đối không mặc định bằng `0`.
- **Phạm vi và giới hạn:** Chỉ áp dụng cho hồ sơ **giả lập lớp 10–11**, một năm học xác định. Không triển khai xét tốt nghiệp lớp 12 (TT24/TT13). Kết quả chỉ hỗ trợ cán bộ đối chiếu (`decisionAuthority: "staff"`), không phải quyết định hành chính tự động.
- **Mốc phiên bản theo thời gian (`Asia/Ho_Chi_Minh`):**
  - Bộ quy tắc v1 (`MOET-22-2021` + `MOET-GUIDANCE-2025`): hiệu lực từ `2021-09-05T00:00:00+07:00` đến trước `2026-12-01T00:00:00+07:00` (tương ứng `effective_to = 2026-12-01T00:00:00+07:00`).
  - Bộ quy tắc v2 là phiên bản chặn để rà soát `MOET-89-2026`: hiệu lực từ `2026-12-01T00:00:00+07:00` (`effective_to = NULL`), `requires_staff_review = true` cho **toàn bộ v2** trong T07. Chưa mã hóa đủ ngoại lệ nên không coi việc đổi version là đã xác minh xong sửa đổi; hành vi kết quả được chốt trong mục Quyết định triển khai.
- **An toàn dữ liệu & DB lab:** Fixture chuẩn có đúng 15 học sinh giả lập mang mã `HS-LAB-001`..`HS-LAB-015`, tên giả lập, năm học `2025-2026`, không có dữ liệu cá nhân thật. Liên kết tài khoản chỉ qua cặp `(issuer, subject)` đã xác minh một-một, không match theo email/display_name. `seedLab` từ chối mọi URL DB ngoài loopback (`127.0.0.1`, `localhost`, `[::1]`) hoặc tên DB ngoài `doan2_lab` / `doan2_identity_test`.
- **Tách quyền runtime (`doan2_app`):** Runtime chỉ có quyền `SELECT` trên `thpt_students`, `thpt_academic_snapshots`, `thpt_rule_versions` ở T07 (quyền ghi quản trị do `T23`/`T24` cấp riêng khi triển khai module quản lý cán bộ). Không có API nào cho `student` ghi hồ sơ.
- **Không gọi LLM/OpenAI:** T07 hoàn toàn xác định (deterministic), không gọi OpenAI/Chroma trong build hoặc test.

## Quyết định triển khai đã chốt

1. **Không ghi đè phiên bản:** Khóa snapshot là `(student_id, school_year, version)`; khóa rule là `(rule_set_code, version)`. Cùng khóa và cùng payload chuẩn hóa/checksum thì no-op, giữ nguyên ID và `created_at`; khác payload thì lỗi `FIXTURE_CONFLICT` và rollback. Không dùng `ON CONFLICT DO UPDATE` để thay snapshot/rule. Seed cũng từ chối thay đổi học sinh hoặc liên kết hiện hữu; cập nhật danh mục có revision thuộc T23. Hai rule dùng chung `ruleSetCode: "THPT-PROMOTION"`, `version: 1 | 2`, không tạo hai họ rule khác nhau chỉ để đổi phiên bản.
2. **Danh tính demo:** `HS-LAB-001/002` lần lượt gắn `student1/2`, issuer chính xác `http://127.0.0.1:8080/realms/doan2-lab`, subject chính xác `58e56aef-bf9e-464f-bf19-f85880452701/58e56aef-bf9e-464f-bf19-f85880452702` theo `lab/keycloak/doan2-lab-realm.json`. Phải đăng nhập qua OIDC trước và đối chiếu cặp thực tế trong `users` nếu realm đã đổi. User phải tồn tại, `active = true`, `role = 'student'`, chưa gắn học sinh khác. Thiếu/sai identity thì dừng; seed không tạo user, đổi role, kích hoạt user hoặc tự tráo chủ hồ sơ. `HS-LAB-003`..`015` có `identity: null`; `HS-LAB-013` là ca kiểm tra chưa liên kết rõ ràng. Integration test tạo user tổng hợp trong setup riêng, không dùng tài khoản demo để chứng minh xác thực OIDC.
3. **Chuẩn hóa có giới hạn:** NFC và trim chỉ áp dụng trường hiển thị/mã học sinh. `issuer`, `subject` là định danh opaque: kiểm tra kiểu, độ dài, chuỗi rỗng/NUL nhưng giữ nguyên và so sánh chính xác; không trim, NFC hoặc đổi hoa/thường. Timestamp hợp lệ được chuẩn hóa về ISO UTC có mili giây trong payload đã parse và payload tái dựng từ DB; `referenceDate` vẫn là ngày `YYYY-MM-DD`. Checksum là SHA-256 trên canonical JSON với key object sắp xếp đệ quy, giữ thứ tự array. Checksum toàn fixture gồm cả oracle; checksum snapshot/rule chỉ gồm payload fixture của bản ghi, loại UUID DB/`created_at` phát sinh và nhãn oracle, không tính từ checksum đã lưu sẵn.
4. **Chọn dữ liệu trước khi đánh giá:** Chốt `schoolYear` của yêu cầu; lọc `(student_id, school_year)` trước, chỉ lấy `as_of <= referenceAt`, rồi `ORDER BY as_of DESC, version DESC LIMIT 1`. Chọn rule có khối phù hợp và `effective_from <= referenceAt < effective_to` (NULL là không có cận trên), dùng ngày yêu cầu thay vì ngày snapshot. Không fallback sang năm khác, snapshot tương lai hoặc rule v1 đã hết hiệu lực; không có đúng một rule thì `insufficient_data`.
5. **Hai lớp trạng thái:** Nếu hồ sơ active, hoàn chỉnh, thuộc lớp 10–11 và chọn được snapshot/rule, đánh giá từng điều kiện rồi tổng hợp: có `not_met` → `not_met`; nếu không có `not_met` mà có `insufficient_data` → `insufficient_data`; còn lại `met`. Nếu archived/chưa chốt/ngoài phạm vi/không chọn được dữ liệu thì không kết luận: các điều kiện và tổng hợp đều `insufficient_data`. Với v2, có thể giữ trạng thái từng điều kiện để đối chiếu, nhưng **tổng hợp bắt buộc `insufficient_data`**, `requiresStaffReview: true`, lý do `staff_review_required`, kể cả ba điều kiện cơ sở đều `met`. T07 không có thao tác tự bỏ cờ; xác minh/ngoại lệ mới cần phiên bản quy tắc đã được rà soát riêng.
6. **Không chồng lấn với dữ liệu đã seed:** Validator kiểm tra nội bộ fixture. Trong DB, mọi seed dùng transaction `READ COMMITTED` và `pg_advisory_xact_lock(207619, 5)` trước khi đọc/ghi học vụ; sau khóa, kiểm tra cả rule hiện hữu và rule mới theo giao của `applicable_grades` và khoảng `[effective_from, effective_to)`, loại bản ghi trùng khóa có payload giống hệt. Chồng lấn thì rollback. Đây là guard của đường ghi quản trị ở T07, không tuyên bố `CHECK` đơn hàng tự ngăn được overlap; T23/T24 hoặc công cụ ghi mới phải dùng lại khóa/kiểm tra này hoặc bổ sung ràng buộc DB tương đương trước khi cấp quyền ghi. Không cần extension PostgreSQL mới.
7. **Cô lập test và cleanup:** Chạy trên `doan2_identity_test`; mỗi lượt tạo fixture dẫn xuất trong thư mục tạm, đổi student code sang `HS-TEST-<runId8>-001`..`015`, đổi toàn bộ tham chiếu tương ứng và dùng issuer `https://academic-test.invalid/<uuid>`. Giữ rule chuẩn để có thể tái sử dụng bản ghi cùng checksum. Theo dõi chính xác ID đã tạo; cleanup trong transaction có khóa seed `(207619, 5)`, theo thứ tự snapshot → student → user của lượt chạy. Chỉ xóa rule do lượt đó tạo nếu sau cleanup không còn snapshot học vụ nào trong DB; nếu còn dữ liệu khác thì giữ rule dùng chung và ghi nhận, vì T07 chưa có bảng theo dõi ai đang tham chiếu rule. Không xóa rule có sẵn, không xóa theo tiền tố chung/issuer demo, không `TRUNCATE`, không reset DB. Suite học vụ giữ session advisory lock riêng `(207619, 6)` qua setup–cleanup; khóa này khác khóa seed để vẫn kiểm tra được hai seed chạy đồng thời. Fixture dẫn xuất không thay tệp chuẩn và không dùng để sửa nhãn oracle bằng engine.
8. **Đồng bộ đặc tả trong Task 1:** Cập nhật `academic-rules.md` về thứ tự tổng hợp và gate rà soát v2; thêm ghi chú cập nhật có ngày vào phụ lục THPT để phân biệt trạng thái ban đầu `reference_only` với `verified_for_simulation` hiện có trong catalogue, không xóa lịch sử hoặc tuyên bố TT89 đã xác minh đầy đủ. Chuyển riêng UC-06/UC-14 sang mô hình THPT và ranh giới T07/T08; giữ yêu cầu quyền, riêng tư và nguồn. Các use case khác thuộc T23/T24 vẫn là công việc sau, không đánh dấu hoàn thành thay.

## Review Focus

Năm lỗi biên/rủi ro dễ bị bỏ sót; mỗi dòng được khóa bằng một test cụ thể trong task sở hữu:

1. **Dữ liệu thiếu và gate:** Giữ `null` khác `0`; chốt ưu tiên `not_met` khi thiếu từng đầu vào, nhưng archived/chưa chốt/lớp 12 và gate v2 không được trả kết luận `met` — nhãn tay và validation ở Task 1 & Task 3; tính toán nghiệp vụ đối chiếu oracle ở T08.
2. **Thời gian và năm học:** Giữ cả snapshot trước/sau hè, cùng `as_of` chọn version cao nhất trong đúng năm; loại snapshot tương lai; chọn đúng rule ở biên `2026-12-01+07:00`, không fallback khi thiếu rule — nhãn tay ở Task 3, truy vấn dữ liệu ở Task 4.
3. **Ghi đè lịch sử hoặc tráo liên kết:** Seed lặp lại giữ ID/checksum/thời gian; cùng khóa khác payload, đổi identity, user thiếu/inactive/staff/đã gắn học sinh khác đều rollback — Task 4.
4. **Đích DB, schema và ghi dở:** URL không hợp lệ bị chặn trước kết nối; schema/quyền không đúng bị chặn trước ghi; lỗi DB giữa transaction không để lại hàng nào của fixture — Task 4.
5. **Xung đột giữa các lượt seed:** Overlap với rule đã có hoặc hai seed đồng thời không gây ghi sai/trùng; cleanup chỉ xóa dữ liệu do lượt test tạo và giữ nguyên dữ liệu có sẵn — Task 4.

---

## File Map

### Create
- `src/contracts/academic.ts` — Kiểu dữ liệu THPT (`ThptGradeLevel`, `ThptRating`, `ConditionStatus`, `ThptStudentFixture`, `ThptSnapshotFixture`, `ThptRuleVersionFixture`, `AcademicLabFixture`, `AcademicOracleCase`) và hàm validate runtime an toàn (`parseAcademicLabFixture`, `computeFixtureChecksum`).
- `migrations/004-academic-thpt.ts` — Migration tạo các bảng `thpt_students`, `thpt_academic_snapshots`, `thpt_rule_versions` với ràng buộc `CHECK`, `UNIQUE`, `FOREIGN KEY ON DELETE RESTRICT` và index truy vấn theo `(student_id, as_of DESC, version DESC)`.
- `eval/fixtures/lab.json` — Bộ 15 học sinh THPT giả lập (gồm 1 lớp 12 ngoài phạm vi, 1 archived, 2 đã liên kết và 13 chưa liên kết user), 17 snapshots với ca sát ngưỡng 45/46 buổi/thiếu dữ liệu/trước–sau hè, 2 phiên bản quy tắc và 18 nhãn oracle viết tay.
- `scripts/seed-lab.ts` — Script CLI & hàm thư viện `seedLab(filePath, options?)` kiểm tra DB lab/schema/quyền, validate fixture, liên kết user có sẵn theo `(issuer, subject)` chính xác, insert hoặc no-op các bản ghi trong một transaction nguyên tử có khóa; từ chối mọi xung đột payload/liên kết.
- `tests/unit/academic-contracts.test.ts` — Unit test kiểm tra schema runtime, từ chối điểm/buổi nghỉ âm, lớp sai, mã trùng, nguồn không tồn tại trong `data/corpus/manifest.json`, khoảng hiệu lực quy tắc chồng lấn và kiểm chứng checksum ổn định.
- `tests/integration/academic-fixtures.test.ts` — Integration test chạy trên `doan2_identity_test` kiểm tra migration 004, quyền least-privilege của `doan2_app` (chỉ đọc, không sửa/xóa), từ chối đích DB ngoài lab, tính idempotent của `seedLab`, bảo toàn `null` khác `0`, và đối chiếu dữ liệu đã seed với bảng `oracleCases` độc lập.
- `tests/unit/academic-seed-safety.test.ts` — Test chặn URL trước kết nối và từ chối kết quả preflight schema/quyền không hợp lệ bằng mock `pg`, không thay đổi schema đang được suite khác sử dụng.

### Modify
- `scripts/migrate.ts` — Đăng ký `004-academic-thpt.ts` sau `003-chat.ts`.
- `scripts/provision-lab.ts` — Thu hồi quyền mặc định (`REVOKE ALL`) và cấp quyền tối thiểu (`GRANT SELECT`) cho `doan2_app` trên 3 bảng THPT mới.
- `package.json` — Thêm script `"lab:seed": "node --env-file-if-exists=.env scripts/seed-lab.ts"`.
- `docs/research/academic-rules.md`, `docs/superpowers/specs/2026-10-24-thpt-scope-addendum.md`, `docs/use-cases.md` — Đồng bộ trạng thái xác minh, thứ tự tổng hợp, gate v2 và nghiệp vụ THPT của UC-06/UC-14 trong Task 1.
- `tasks/plan.md` & `tasks/todo.md` — Gắn liên kết kế hoạch T07 và chỉ đánh dấu `[x] T07` sau khi toàn bộ test & quality gates đạt.

---

### Task 1: Định nghĩa hợp đồng dữ liệu THPT và bộ kiểm tra runtime (`src/contracts/academic.ts`)

**Files:**
- Create: `src/contracts/academic.ts`
- Create: `tests/unit/academic-contracts.test.ts`
- Modify: `docs/research/academic-rules.md`
- Modify: `docs/superpowers/specs/2026-10-24-thpt-scope-addendum.md`
- Modify: `docs/use-cases.md` (chỉ UC-06/UC-14)

**Interfaces:**
- Produces:
  - `export type ThptGradeLevel = 10 | 11 | 12;`
  - `export type ThptRating = "tot" | "kha" | "dat" | "chua_dat";`
  - `export type ConditionStatus = "met" | "not_met" | "insufficient_data";`
  - `export type ThptStudentStatus = "active" | "archived";`
  - `export type AcademicLabFixture` (chứa `schemaVersion: "thpt-v1"`, `school`, `schoolYear`, `referenceDate`, `rules`, `students`, `snapshots`, `oracleCases`)
  - `export function parseAcademicLabFixture(raw: unknown, allowedCorpusIds: ReadonlySet<string>): AcademicLabFixture`
  - `export function computeFixtureChecksum(fixture: AcademicLabFixture): string`
  - `export function computeAcademicRecordChecksum(record: ThptSnapshotFixture | ThptRuleVersionFixture): string`

**Hợp đồng payload bắt buộc:**
- `ThptStudentFixture`: `studentCode`, `fullName`, `gradeLevel`, `className`, `schoolYear`, `status`, `identity: { issuer: string; subject: string } | null`. Mã học sinh dài 1..32 sau chuẩn hóa; chỉ fixture chuẩn bắt buộc bộ mã `HS-LAB-001`..`015`, parser cũng chấp nhận mã dẫn xuất dành cho test.
- `ThptSnapshotFixture`: `studentCode`, `schoolYear`, `gradeLevel`, `version`, `asOf`, `phase`, `learningRating: ThptRating | null`, `conductRating: ThptRating | null`, `absences: number | null`, `snapshotComplete`. Đây là payload checksum snapshot; liên kết DB UUID được suy từ `studentCode`, không nằm trong payload.
- `ThptRuleVersionFixture`: `ruleSetCode`, `version`, `applicableGrades`, `effectiveFrom`, `effectiveTo: string | null`, `maxAbsences`, `minLearningRating`, `minConductRating`, `requiresStaffReview`, `corpusSourceIds`, `verifiedBy`, `verifiedAt`. `verifiedBy` là nhãn người nghiên cứu xác nhận fixture, không giả thành phê duyệt của trường; `verifiedAt` là timestamp cố định trong fixture, lưu vào cột `verified_at`.
- `schoolYear` có dạng `YYYY-YYYY`, năm sau bằng năm trước + 1; snapshot tham chiếu student tồn tại và khớp năm học/khối trong phạm vi fixture một năm của T07. `applicableGrades` không rỗng, không trùng, chỉ chứa 10/11. `corpusSourceIds` không rỗng, không trùng, tồn tại trong manifest; kiểm tra căn cứ tương ứng với rule v1/v2 và catalogue, không chỉ sự tồn tại của ID.

**Hợp đồng oracle dùng chung với T08:**
```ts
export type AcademicOracleReason =
  | "conditions_met" | "condition_not_met" | "missing_input"
  | "snapshot_incomplete" | "student_archived" | "out_of_scope"
  | "no_snapshot" | "no_rule" | "ambiguous_rule" | "staff_review_required";

export interface AcademicOracleCase {
  caseId: string;
  studentCode: string;
  schoolYear: string;
  referenceAt: string;
  expectedSnapshot: { schoolYear: string; version: number; asOf: string } | null;
  expectedRule: { ruleSetCode: string; version: number } | null;
  expectedConditions: Record<
    "THPT-LEARNING" | "THPT-CONDUCT" | "THPT-ABSENCES", ConditionStatus
  >;
  expectedOverall: ConditionStatus;
  requiresStaffReview: boolean;
  reason: AcademicOracleReason;
  rationale: string;
  corpusSourceIds: readonly string[];
}
```
Nhãn trạng thái/rationale do tác giả soạn tay từ fixture và nguồn; parser chỉ kiểm tra hình dạng, enum, ID duy nhất, tham chiếu hợp lệ và các cặp snapshot/rule được khai báo có tồn tại. Không tự tính lại trạng thái từ rating để tạo/xác nhận nhãn. T07 kiểm tra truy vấn chọn dữ liệu bằng các trường `expectedSnapshot`/`expectedRule`; T08 mới gọi engine thật rồi đối chiếu từng điều kiện, tổng hợp, cờ review và reason với oracle này. Không thêm evaluator production hoặc evaluator test sao chép engine vào T07.

- [ ] **Step 1: Viết unit test thất bại cho validation hợp đồng THPT**

Trong `tests/unit/academic-contracts.test.ts`, viết các ca kiểm thử:
```ts
test("parseAcademicLabFixture rejects negative absences, duplicate student codes, invalid ratings and unknown corpus sources", () => {
  // 1. absences = -1 hoặc 1.5 -> throws /absences/i
  // 2. mã học sinh trùng sau khi trim (" HS-LAB-001 " và "HS-LAB-001") -> throws /duplicate student code/i
  // 3. hai học sinh liên kết cùng một cặp chính xác (issuer, subject) -> throws /duplicate identity link/i
  // 4. rating không thuộc tot|kha|dat|chua_dat -> throws /rating/i
  // 5. rule tham chiếu sourceId không có trong data/corpus/manifest.json -> throws /unknown corpus source/i
  // 6. hai phiên bản rule chồng lấn khoảng hiệu lực cho cùng khối lớp -> throws /overlapping rule/i
  // 7. absences = null khác absences = 0 và cả hai đều hợp lệ
  // 8. issuer/subject khác dạng Unicode hoặc khác hoa/thường không bị hợp nhất
  // 9. snapshot trỏ student không tồn tại, sai schoolYear/gradeLevel -> throws
  // 10. năm học 2025-2027, rule grades rỗng/trùng/lớp 12, nguồn rỗng -> throws
  // 11. lớp 12 là dữ liệu fixture hợp lệ để kiểm ngoài phạm vi; lớp 9/13 bị từ chối
  // 12. oracle caseId trùng, expected snapshot/rule không tồn tại -> throws
});

test("computeFixtureChecksum is deterministic regardless of object key order", () => {
  // cùng dữ liệu nhưng đổi thứ tự key JSON -> cùng SHA-256 hex 64 ký tự
});
```

- [ ] **Step 2: Chạy unit test để xác nhận thất bại (RED)**

Run: `node --test tests/unit/academic-contracts.test.ts`
Expected: FAIL vì `src/contracts/academic.ts` chưa tồn tại.

- [ ] **Step 3: Triển khai `src/contracts/academic.ts`**

Cài đặt các kiểu và validator theo hợp đồng trên; giữ nguyên issuer/subject, bảo toàn nullable rating/absences, từ chối NUL và các tham chiếu sai. `absences === null || (Number.isSafeInteger(absences) && absences >= 0 && absences <= 365)` là giới hạn dữ liệu lab; mốc thời gian phải là ISO hợp lệ có offset/Z. So sánh thời gian theo instant; hai khoảng chạm cận không là overlap. Implement hai hàm checksum theo Quyết định 3; test thay một giá trị làm đổi hash, đổi thứ tự key không đổi hash, UUID DB và thời gian insert không tham gia hash bản ghi. Đồng bộ ba tài liệu được liệt kê trong Files theo Quyết định 8; không đánh dấu công việc T08/T23/T24 đã xong.

- [ ] **Step 4: Chạy lại unit test (GREEN)**

Run: `node --test tests/unit/academic-contracts.test.ts`
Expected: PASS.

Rà lại UC-06/UC-14, phụ lục và tài liệu quy tắc: cùng quy ước `not_met` ưu tiên khi chỉ thiếu đầu vào, cùng gate v2, không còn quy tắc tín chỉ/TOEIC có thể thực thi trong hai use case này.

- [ ] **Step 5: Commit**

```bash
git add src/contracts/academic.ts tests/unit/academic-contracts.test.ts docs/research/academic-rules.md docs/superpowers/specs/2026-10-24-thpt-scope-addendum.md docs/use-cases.md
git commit -m "feat: add THPT academic contracts and fixture validator"
```

---

### Task 2: Tạo Migration PostgreSQL THPT và phân quyền tối thiểu (`004-academic-thpt.ts`)

**Files:**
- Create: `migrations/004-academic-thpt.ts`
- Modify: `scripts/migrate.ts`
- Modify: `scripts/provision-lab.ts`
- Create: `tests/integration/academic-fixtures.test.ts` (phần kiểm tra schema & grants)

**Interfaces:**
- Consumes: `migrations/001-identity.ts` (`public.users`), `scripts/migrate.ts`, `scripts/provision-lab.ts`.
- Produces tables:
  - `public.thpt_students`: `id uuid PK DEFAULT gen_random_uuid()`, `student_code text NOT NULL UNIQUE` (trimmed, 1..32), `full_name text NOT NULL`, `grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12))`, `class_name text NOT NULL`, `school_year text NOT NULL` (`^\d{4}-\d{4}$`, hai năm liên tiếp), `status text NOT NULL CHECK (status IN ('active', 'archived'))`, `user_id uuid UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT` (nullable cho chưa liên kết), `revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)`, `created_at timestamptz NOT NULL DEFAULT now()`.
  - `public.thpt_academic_snapshots`: `id uuid PK DEFAULT gen_random_uuid()`, `student_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT`, `school_year text NOT NULL` (hai năm liên tiếp), `grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12))`, `version integer NOT NULL CHECK (version >= 1)`, `as_of timestamptz NOT NULL`, `phase text NOT NULL CHECK (phase IN ('end_of_year', 'after_reassessment_and_summer'))`, `learning_rating text CHECK (learning_rating IN ('tot', 'kha', 'dat', 'chua_dat'))`, `conduct_rating text CHECK (conduct_rating IN ('tot', 'kha', 'dat', 'chua_dat'))`, `absences integer CHECK (absences >= 0 AND absences <= 365)`, `snapshot_complete boolean NOT NULL DEFAULT false`, `checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$')`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (student_id, school_year, version)`.
  - `public.thpt_rule_versions`: `id uuid PK DEFAULT gen_random_uuid()`, `rule_set_code text NOT NULL`, `version integer NOT NULL CHECK (version >= 1)`, `applicable_grades smallint[] NOT NULL` (mảng một chiều, không rỗng/NULL/phần tử trùng, chỉ 10/11), `effective_from timestamptz NOT NULL`, `effective_to timestamptz`, `max_absences integer NOT NULL CHECK (max_absences > 0)`, `min_learning_rating text NOT NULL CHECK (min_learning_rating = 'dat')`, `min_conduct_rating text NOT NULL CHECK (min_conduct_rating = 'dat')`, `requires_staff_review boolean NOT NULL DEFAULT false`, `corpus_source_ids text[] NOT NULL` (không rỗng/NULL/phần tử trùng), `verified_by text NOT NULL` (không rỗng), `verified_at timestamptz NOT NULL`, `checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$')`, `created_at timestamptz NOT NULL DEFAULT now()`, `UNIQUE (rule_set_code, version)`, `CHECK (effective_to IS NULL OR effective_to > effective_from)`.

Chỉ `learning_rating`, `conduct_rating`, `absences`, `user_id`, `effective_to` được nullable theo nghiệp vụ. Không suy `CHECK` đơn hàng là cơ chế ngăn rule overlap; guard ghi được triển khai/test ở Task 4. Quyền runtime chỉ đọc bảo vệ đường ứng dụng; người quản trị DB vẫn là vai trò tin cậy, không tuyên bố checksum ngăn được admin sửa trực tiếp.

- [ ] **Step 1: Viết integration test thất bại cho schema 004 và quyền `doan2_app`**

Trong `tests/integration/academic-fixtures.test.ts`, viết test kiểm tra:
- Migration `004-academic-thpt` chạy thành công và idempotent.
- Ràng buộc DB từ chối `absences = -1`, `grade_level = 9`, `effective_to <= effective_from`, trùng `(student_id, school_year, version)` và trùng `user_id` giữa hai học sinh.
- Từ chối NULL ở trường bắt buộc, năm học không liên tiếp, `revision < 0`, `applicable_grades` rỗng/chứa NULL/chứa lớp 12/trùng phần tử và `corpus_source_ids` rỗng/chứa NULL/trùng phần tử; cho phép rating/absences/user_id NULL đúng hợp đồng.
- Role runtime `doan2_app` đọc (`SELECT`) được cả 3 bảng nhưng bị PostgreSQL từ chối (`permission denied`) khi thử `INSERT`, `UPDATE` hoặc `DELETE` trên bất kỳ bảng THPT nào.

- [ ] **Step 2: Chạy integration test để xác nhận thất bại (RED)**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/academic-fixtures.test.ts`
Expected: FAIL vì bảng `thpt_students` / migration 004 chưa tồn tại.

- [ ] **Step 3: Viết `migrations/004-academic-thpt.ts` và cập nhật `scripts/migrate.ts`, `scripts/provision-lab.ts`**

- Tạo `migrations/004-academic-thpt.ts` theo schema trên, thêm index `thpt_academic_snapshots_lookup_idx ON (student_id, school_year, as_of DESC, version DESC)` và `thpt_rule_versions_effective_idx ON (effective_from, effective_to)`. Dùng CHECK không cần extension cho tập grades hợp lệ; kiểm cardinality/NULL/trùng nguồn ở DB bằng helper bất biến thuần dữ liệu nếu CHECK cần helper, không tra catalogue trong CHECK.
- Import và đăng ký `004-academic-thpt.ts` trong `scripts/migrate.ts`.
- Trong `scripts/provision-lab.ts`: thêm `REVOKE ALL ON public.thpt_students, public.thpt_academic_snapshots, public.thpt_rule_versions FROM doan2_app` và `GRANT SELECT ON public.thpt_students, public.thpt_academic_snapshots, public.thpt_rule_versions TO doan2_app`.

- [ ] **Step 4: Chạy integration test schema & hồi quy identity/chat (GREEN)**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/academic-fixtures.test.ts tests/integration/identity.test.ts tests/integration/chat-schema.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add migrations/004-academic-thpt.ts scripts/migrate.ts scripts/provision-lab.ts tests/integration/academic-fixtures.test.ts
git commit -m "feat: add THPT academic schema and read-only runtime grants"
```

---

### Task 3: Soạn bộ 15 hồ sơ giả lập, 2 phiên bản quy tắc và bảng Oracle độc lập (`eval/fixtures/lab.json`)

**Files:**
- Create: `eval/fixtures/lab.json`
- Modify: `tests/unit/academic-contracts.test.ts`

**Interfaces:**
- Consumes: `src/contracts/academic.ts`, `data/corpus/manifest.json`.
- Produces: Tệp `eval/fixtures/lab.json` chứa đúng 15 học sinh giả lập (`HS-LAB-001`..`HS-LAB-015`), năm học `2025-2026`, `referenceDate: "2026-10-24"`, 17 snapshots, 2 phiên bản chung mã `THPT-PROMOTION` (v1 TT22/2021 và v2 chờ rà soát TT89/2026 từ `2026-12-01T00:00:00+07:00`) và đúng 18 `oracleCases` viết tay theo hợp đồng Task 1. Fixture chuẩn liên kết đúng hai identity demo; 13 hồ sơ còn lại chưa liên kết, không giả lập thêm tài khoản OIDC chưa tồn tại.

**Phân bổ 15 hồ sơ giả lập trong `eval/fixtures/lab.json`:**
1. `HS-LAB-001` (lớp 10, gắn `student1` lab): `tot` / `tot` / `0` buổi → **Đạt (`met`)** (biên dưới 0 buổi nghỉ).
2. `HS-LAB-002` (lớp 11, gắn `student2` lab): `dat` / `dat` / `45` buổi → **Đạt (`met`)** (đúng ngưỡng 45 buổi, mức tối thiểu Đạt).
3. `HS-LAB-003` (lớp 10): `kha` / `tot` / `46` buổi → **Chưa đạt (`not_met`)** (vượt ngưỡng đúng 1 buổi).
4. `HS-LAB-004` (lớp 11): `chua_dat` / `tot` / `10` buổi → **Chưa đạt (`not_met`)** (học tập chưa đạt).
5. `HS-LAB-005` (lớp 10): `kha` / `chua_dat` / `5` buổi → **Chưa đạt (`not_met`)** (rèn luyện chưa đạt).
6. `HS-LAB-006` (lớp 10): `chua_dat` / `chua_dat` / `50` buổi → **Chưa đạt (`not_met`)** (trượt cả 3 điều kiện).
7. `HS-LAB-007` (lớp 11): `tot` / `kha` / `null` buổi → **Thiếu dữ liệu (`insufficient_data`)** (thiếu số buổi nghỉ, không coi bằng 0).
8. `HS-LAB-008` (lớp 10): `null` / `tot` / `12` buổi → **Thiếu dữ liệu (`insufficient_data`)** (thiếu kết quả học tập).
9. `HS-LAB-009` (lớp 11): `kha` / `null` / `20` buổi → **Thiếu dữ liệu (`insufficient_data`)** (thiếu kết quả rèn luyện).
10. `HS-LAB-010` (lớp 10): `chua_dat` / `null` / `null` → **Chưa đạt (`not_met`)** (ưu tiên `not_met` khi đã có 1 điều kiện chắc chắn chưa đạt dù điều kiện khác thiếu dữ liệu).
11. `HS-LAB-011` (lớp 11, 2 snapshot):
    - v1 (`as_of: 2026-05-30T17:00:00+07:00`, `end_of_year`): `dat` / `chua_dat` / `15` → tại `2026-06-15`: `not_met`.
    - v2 (`as_of: 2026-08-20T17:00:00+07:00`, `after_reassessment_and_summer`): `dat` / `dat` / `15` → tại `2026-10-24`: `met`.
12. `HS-LAB-012` (lớp 10, 2 snapshot cùng `as_of: 2026-08-25T17:00:00+07:00`): v1 `end_of_year`, học tập `chua_dat`; v2 `after_reassessment_and_summer`, học tập `dat`; cả hai có rèn luyện `tot`, nghỉ `0`, `snapshotComplete: true` → chọn version cao nhất và tổng hợp `met`.
13. `HS-LAB-013` (lớp 11, `identity: null`, `snapshot_complete: false`): `tot` / `tot` / `2` → **Thiếu dữ liệu (`insufficient_data`)** vì bảng tổng hợp chưa được cán bộ xác nhận đầy đủ. Giữ trường hợp chưa liên kết làm dữ liệu cho test quyền T08; không suy rằng student bất kỳ được phép đọc hồ sơ chưa có chủ.
14. `HS-LAB-014` (lớp 10, `status: "archived"`): `tot` / `tot` / `0` → **Thiếu dữ liệu (`insufficient_data`)** cho kiểm tra hiện tại vì hồ sơ đã lưu trữ.
15. `HS-LAB-015` (lớp 12, `grade_level: 12`): `tot` / `tot` / `0` → **Thiếu dữ liệu (`insufficient_data`)** (ngoài phạm vi lớp 10–11, không tự kết luận tốt nghiệp THPT).
- Đánh số `T07-001`..`T07-015` cho 15 ca cơ sở theo thứ tự trên, cùng `referenceAt: "2026-10-24T12:00:00+07:00"`; `HS-LAB-011` ở ca cơ sở dùng snapshot v2. `T07-016` dùng `HS-LAB-011` tại `2026-06-15T12:00:00+07:00`, chọn snapshot v1, tổng hợp `not_met`. `T07-017/018` cùng dùng `HS-LAB-001` tại `2026-11-30T23:59:59+07:00` và `2026-12-01T00:00:00+07:00`: lần lượt rule v1, tổng hợp `met`, review false; rule v2, ba điều kiện cơ sở `met` nhưng tổng hợp `insufficient_data`, review true, reason `staff_review_required`. Như vậy 18 ca có danh sách xác định, không tự cộng/bớt để đủ số.
- Ca cơ sở 013/014/015 đặt cả ba điều kiện `insufficient_data`, lần lượt reason `snapshot_incomplete`/`student_archived`/`out_of_scope`; lớp 12 không có `expectedRule`. Ca 010 có learning `not_met`, conduct/absences `insufficient_data`, tổng hợp `not_met`. Các ca 007/008/009 chỉ thiếu điều kiện tương ứng, tổng hợp `insufficient_data`. `rationale` ghi ngắn gọn lý do và nguồn, không gọi engine để sinh nhãn.

- [ ] **Step 1: Thêm test trong `tests/unit/academic-contracts.test.ts` xác thực `eval/fixtures/lab.json`**

Assert:
- `eval/fixtures/lab.json` parse hợp lệ với `allowedCorpusIds` đọc trực tiếp từ `data/corpus/manifest.json`.
- Có đúng 15 học sinh, 17 snapshots, 2 rule versions và 18 case ID như danh sách trên; đúng hai cặp identity khác nhau khớp realm lab, các hồ sơ khác có identity NULL, `HS-LAB-013` nằm trong nhóm chưa liên kết. Không chứa trường nghiệp vụ đại học (`credit`, `toeic`, `gpa`, `tín chỉ`).
- Có đủ ba trạng thái, cả hai ranh giới TT22/TT89, ca hai snapshot trước/sau hè và ca cùng `as_of` chọn version cao nhất. Assert trực tiếp các nhãn đặc biệt 007/010/013/014/015/018 theo bảng, không viết hàm tính từ rating để tạo expected.

- [ ] **Step 2: Chạy unit test để xác nhận thất bại (RED)**

Run: `node --test tests/unit/academic-contracts.test.ts`
Expected: FAIL vì `eval/fixtures/lab.json` chưa tồn tại.

- [ ] **Step 3: Tạo `eval/fixtures/lab.json`**

Soạn đầy đủ 15 hồ sơ, 17 snapshots, 2 rule versions và 18 `oracleCases` độc lập theo đúng phân bổ trên.

- [ ] **Step 4: Chạy lại unit test (GREEN)**

Run: `node --test tests/unit/academic-contracts.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add eval/fixtures/lab.json tests/unit/academic-contracts.test.ts
git commit -m "feat: add 15 synthetic THPT student fixtures and independent oracle"
```

---

### Task 4: Xây dựng công cụ `scripts/seed-lab.ts` an toàn và kiểm thử tích hợp

**Files:**
- Create: `scripts/seed-lab.ts`
- Create: `tests/unit/academic-seed-safety.test.ts`
- Modify: `package.json`
- Modify: `tests/integration/academic-fixtures.test.ts`

**Interfaces:**
- Consumes: các kiểu/checksum/validator của Task 1, schema/grants đã provision của Task 2, fixture Task 3 và `scripts/provision-lab.ts` (`validateLabUrls`). Seed không tự migrate/provision hoặc sửa quyền.
- Produces:
  - `export async function seedLab(filePath: string, options?: { adminUrl?: string; runtimeUrl?: string; database?: "doan2_lab" | "doan2_identity_test" }): Promise<{ checksum: string; studentCount: number; snapshotCount: number; ruleVersionCount: number }>`
  - CLI `npm run lab:seed [-- --file <fixture-path>]` (mặc định `eval/fixtures/lab.json`, `MIGRATION_DATABASE_URL` / `DATABASE_URL` và đích `doan2_lab`; test truyền tường minh cả URL và `database: "doan2_identity_test"`). Các count là số bản ghi fixture đã kiểm chứng sau seed, không phải số INSERT mới; lần seed thứ hai vẫn trả 15/17/2 trên fixture chuẩn.

- [ ] **Step 1: Viết integration test thất bại cho `seedLab` trong `tests/integration/academic-fixtures.test.ts`**

Setup/cleanup tuân theo Quyết định 7. Chạy `seedLab(derivedFixturePath, { adminUrl: testAdminUrl, runtimeUrl: testRuntimeUrl, database: "doan2_identity_test" })`, không seed identity demo vào DB test. Bao phủ các ca:
1. `rejects unsafe targets before connecting`: remote, sai tên DB, hai URL khác host/port/DB, query/hash hoặc runtime role sai đều bị chặn trước `Pool`/kết nối. Kiểm CLI mặc định chỉ nhận `doan2_lab`, không suy đích test từ URL.
2. `requires provisioned schema and grants`: thiếu migration 004, cột/ràng buộc/index bắt buộc hoặc runtime có quyền ghi → dừng trước ghi, không tự sửa schema/quyền. Dùng mock kết quả truy vấn `pg` trong `tests/unit/academic-seed-safety.test.ts` cho schema/quyền sai, assert không có lệnh INSERT/UPDATE/DELETE; integration kiểm tra preflight thật trên DB đã provision. Không phá bảng/quyền đang được các suite khác sử dụng.
3. `preserves nulls and complete fixture`: nạp đúng 15/17/2, học sinh tương ứng 007 giữ `absences === null`, 001 giữ `0`, các rating NULL không bị đổi thành `chua_dat`; chỉ hai user có sẵn được liên kết, không có user mới do seed tạo.
4. `retries identical fixtures without mutation`: seed hai lần giữ checksum, số hàng, ID, `created_at`, revision, identity và checksum bản ghi; không chỉ kiểm count.
5. `rejects conflicting historical payloads`: đổi snapshot rating với cùng version, hoặc tham số/nguồn/hiệu lực rule với cùng khóa → `FIXTURE_CONFLICT`; rollback cả các hàng mới xuất hiện trước xung đột. Version mới không xung đột chỉ được thêm nếu các ràng buộc khác hợp lệ; không sửa version cũ.
6. `rejects invalid or reassigned identities`: user không tồn tại/inactive/staff/đã gắn học sinh khác; fixture đổi chủ của student có sẵn; mã student có sẵn nhưng payload khác → từ chối, không đổi role/active/owner/revision hoặc dữ liệu trước đó. Chuỗi issuer/subject gần giống không được match thay thế.
7. `selects declared snapshots and rules`: bằng role runtime, truy vấn theo đúng năm học/referenceAt và đối chiếu `expectedSnapshot`/`expectedRule` của 18 oracle case, cùng các trường dữ liệu thô và checksum. Với lớp 12 không có rule phù hợp. Test bổ sung trên fixture dẫn xuất/transaction rollback: snapshot tương lai bị loại, không có snapshot hợp lệ trả rỗng, năm khác không bị chọn, mốc trước rule đầu tiên hoặc nằm trong khoảng trống không fallback, rule overlap được nhận biết là không duy nhất. Truy vấn dữ liệu trong test không tính kết quả học vụ; kiểm trạng thái từng điều kiện/tổng hợp thuộc T08.
8. `rejects overlaps against existing rules`: fixture tự hợp lệ nhưng một rule mới chồng khoảng với rule có sẵn trên khối chung → rollback; khoảng chạm cận và khối không giao nhau không bị coi là overlap. Test fixture dẫn xuất riêng để kiểm khoảng trống; không sửa rule chuẩn đã seed.
9. `serializes concurrent seeds`: hai `seedLab` cùng fixture chạy đồng thời vẫn một bộ hàng với cùng checksum; hai bộ có rule mới xung đột chỉ một bộ được ghi, bộ còn lại lỗi và không để lại student/snapshot mồ côi. Không giữ khóa suite `(207619, 6)` trong các kết nối seed.
10. `rolls back a database error mid-seed`: tạo test-only trigger có điều kiện đúng student code riêng của lượt test để PostgreSQL ném lỗi khi insert snapshot sau khi đã insert student; xác nhận không còn hàng mới và hàng cũ không đổi. Luôn gỡ trigger/function trong `finally`; không thêm tham số chèn lỗi vào API production.
11. `cleans only records created by this run`: tạo dữ liệu sentinel không thuộc lượt test và thử cả tình huống rule chuẩn đã tồn tại; cleanup giữ nguyên sentinel, user/rule có sẵn và dữ liệu demo, chỉ xóa ID đã ghi nhận do lượt test tạo. Dọn artifact test kể cả khi assertion/seed thất bại; không xóa user bị FK RESTRICT trước student/snapshot.

- [ ] **Step 2: Chạy integration test để xác nhận thất bại (RED)**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/academic-fixtures.test.ts`
Expected: FAIL vì `scripts/seed-lab.ts` chưa tồn tại.

Run: `node --test tests/unit/academic-seed-safety.test.ts`
Expected: FAIL vì cùng module seed chưa tồn tại; test URL xác nhận không kết nối khi input bị từ chối.

- [ ] **Step 3: Triển khai `scripts/seed-lab.ts` và thêm `lab:seed` vào `package.json`**

- Kiểm tra URL bằng `validateLabUrls` trước khi tạo `Pool`.
- Đọc `data/corpus/manifest.json` lấy `allowedCorpusIds`, đọc/validate fixture; đường dẫn CLI được resolve từ cwd, mặc định lab rõ ràng. Không log URL/mật khẩu, identity hoặc toàn bộ hồ sơ khi báo lỗi.
- Preflight chỉ đọc: đối chiếu `current_database()`, migration `004-academic-thpt`, các cột/type/nullability, constraint và index Task 2; kiểm runtime SELECT và không có INSERT/UPDATE/DELETE/TRUNCATE trên cả ba bảng. Sai preflight → lỗi an toàn trước mọi INSERT; không gọi `migrate`/`provisionLab` trong seed.
- Dùng một `PoolClient` admin cho `BEGIN ISOLATION LEVEL READ COMMITTED` → khóa `(207619, 5)` → kiểm user bằng cặp chính xác và khóa hàng user theo thứ tự ID cố định để ngăn đổi role/active trong lúc liên kết → kiểm payload/liên kết hiện hữu và overlap toàn DB → insert hoặc no-op theo Quyết định 1 → `COMMIT`. User thiếu không được tạo. Tính checksum từ payload canonical trước khi so với DB; tái dựng payload từ cột DB để phát hiện dữ liệu bị sửa nhưng checksum lưu chưa đổi. Gán `verified_at` từ fixture, không dùng thời gian chạy để làm thay đổi payload. Rollback mọi ghi khi lỗi; release client/end pool trong `finally`.
- Thêm `"lab:seed": "node --env-file-if-exists=.env scripts/seed-lab.ts"` vào `package.json`.

- [ ] **Step 4: Chạy integration test và toàn bộ cổng chất lượng (GREEN)**

Run:
```powershell
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:integration
npm run build
```
Expected: Tất cả exit 0, không lỗi TypeScript/ESLint/Prettier, không gọi mạng ngoài.

Các unit/integration test dùng dữ liệu và dịch vụ giả lập/local đã provision; không chạy live provider smoke. Nếu thiếu PostgreSQL test hoặc schema chưa provision, báo lỗi và thiết lập điều kiện lab theo tài liệu T03 thay vì skip test. Các lệnh schema/preflight/transaction phải thực sự được kiểm chứng trước khi đánh dấu T07 hoàn thành.

- [ ] **Step 5: Cập nhật `tasks/plan.md`, `tasks/todo.md` và Commit**

Giữ/cập nhật link kế hoạch T07 đã có trong `tasks/plan.md`, cập nhật số liệu test thực tế và chỉ đánh dấu `[x] T07` sau khi các bước trên đạt. Ghi rõ T07 mới xác minh dữ liệu/chọn phiên bản; độ đúng engine, quyền API và giải thích AI còn thuộc T08. Không đánh dấu T08/T23/T24 đã xong.

```bash
git add scripts/seed-lab.ts package.json tests/unit/academic-seed-safety.test.ts tests/integration/academic-fixtures.test.ts tasks/plan.md tasks/todo.md
git commit -m "feat: add validated THPT academic lab fixtures and seed tool"
```

---

## Self-Review

- **Spec coverage:** Task 1 đồng bộ ba tài liệu có mâu thuẫn và UC-06/UC-14; T07 dùng kết quả học tập/rèn luyện cuối cùng do cán bộ ghi nhận, không tự tính từ điểm môn. v2 là gate chờ rà soát, không tuyên bố đã triển khai mọi sửa đổi/ngoại lệ TT89.
- **Type consistency:** Task 1 chốt payload student/snapshot/rule và `AcademicOracleCase`; Task 2 ánh xạ camelCase → snake_case, thêm provenance `verified_at`, index đúng năm học; Task 3 giữ chính xác 15/17/2/18; Task 4 trả count theo fixture kể cả no-op.
- **History/identity:** Khác payload cùng khóa bị từ chối; danh mục có revision không bị gọi nhầm là snapshot bất biến. Seed không tạo user hoặc tráo owner; demo và test có identity tách biệt, opaque identity không bị chuẩn hóa.
- **Review Focus:** Năm nhóm rủi ro có nhãn tay/validation ở Task 1 & Task 3, ràng buộc/grants ở Task 2 và test dữ liệu/preflight/xung đột/rollback/concurrency/cleanup ở Task 4. Test kết quả engine theo oracle nằm ở T08, không được tính nhầm là đã chạy trong T07.
- **Non-goals:** Không triển khai engine `checkEligibility`/`aggregateEligibility`, API kiểm tra học vụ, giao diện `/academic`, giải thích AI, sửa hồ sơ cán bộ hoặc quyết định hành chính. Không thêm endpoint xác thực giả, không seed tài khoản từ email, không reset DB. T08 phải đối chiếu từng điều kiện/tổng hợp/review/reason với oracle và kiểm quyền hồ sơ của chính người đăng nhập, gồm hồ sơ chưa liên kết/khác chủ.
