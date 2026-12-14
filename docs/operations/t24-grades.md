# Sổ tay vận hành T24 — Nhập điểm THPT & Phân công giảng dạy

## 1. Phạm vi và quy tắc tính điểm

- **Năm học áp dụng**: `2026-2027`, gồm **2 học kỳ độc lập** (`1`, `2`).
- **Sáu lớp chuẩn**: `10A1`, `10A2`, `11A1`, `11A2`, `12A1`, `12A2` (`roster_managed = true`, `is_unassigned_pool = false`, `active = true`). Nhóm chờ `CHUA_XEP_10/11/12` và lớp ngoài phạm vi (ví dụ `10A3`) bị chặn đọc/ghi điểm (`404`).
- **Sáu môn chuẩn**:
  - `MATH` — Toán
  - `PHYSICS` — Lý
  - `CHEMISTRY` — Hóa
  - `LITERATURE` — Văn
  - `ENGLISH` — Anh
  - `BIOLOGY` — Sinh
- **Cột điểm và 3 trạng thái ô**:
  - Bốn cột điểm từng phần: `oral` (Miệng), `quiz15m` (15 phút), `midterm` (Giữa kỳ), `final` (Cuối kỳ).
  - Thang điểm `0` đến `10`, tối đa 2 chữ số thập phân (lưu nguyên phần trăm `0..1000`).
  - Ba trạng thái ô: `empty` (chưa nhập), `scored` (có điểm — kể cả `0`), `voided` (đã hủy hiệu lực kèm lý do và lịch sử). Cả `empty` và `voided` đưa `null` vào công thức.
- **Công thức và làm tròn**:
  - Khi đủ 4 cột: `tổng kết môn = (miệng + 15 phút + 3 × giữa kỳ + 5 × cuối kỳ) / 10` (lưu độ chính xác phần nghìn `0..10000`).
  - Khi đủ tổng kết cả 6 môn: `điểm học kỳ = tổng 6 tổng kết phần nghìn / 6` (chỉ làm tròn nửa lên tại bước xuất 2 chữ số thập phân).
  - Bảng điểm của giáo viên chỉ trả điểm môn được phân công; snapshot học kỳ được ghi nguyên tử trong cùng transaction vào `public.thpt_term_grade_snapshots` (`formula_version = 'thpt-v1'`) để T25 đọc.

## 2. Phân công giảng dạy & Quyền ghi điểm

- Cán bộ có quyền `students:manage` cấu hình 6 phân công cho năm học tại **Quản lý học sinh và giáo viên → Xếp lớp → Phân công bộ môn** (`GET/PUT /api/teaching-assignments`).
- Mỗi môn gán 1 hồ sơ giáo viên đang hoạt động theo **ID hồ sơ** (không dựa vào chữ tự do trên trường `teacher_subject`), áp dụng ngay cho cả **6 lớp × 2 học kỳ = 12 bảng điểm**.
- Một hồ sơ giáo viên chỉ giữ tối đa 1 môn trong năm học; thay đổi giáo viên tăng `revision` phân công, khóa quyền người cũ ngay và giữ người ghi cũ trong `public.thpt_grade_versions`.
- Giáo viên chủ nhiệm (GVCN) không có thêm quyền nhập điểm các môn khác; mọi tham số `subject` hoặc `subjectCode` gửi lên API bảng điểm đều bị từ chối với `400 SUBJECT_OVERRIDE_FORBIDDEN`.
- Học sinh chuyển lớp cùng năm (ví dụ `10A1 → 10A2`) giữ nguyên điểm; yêu cầu lưu/hủy từ lớp cũ (`10A1`) bị từ chối (`404`).

## 3. Mẫu CSV nhập điểm (`grades-template.csv`)

- **Mã hóa**: UTF-8 (chấp nhận UTF-8 BOM), dùng dấu chấm `.` cho phần thập phân.
- **Giới hạn**: tối đa **100 dòng dữ liệu** và **64 KiB**.
- **Tiêu đề bắt buộc**: `student_code,oral,quiz_15m,midterm,final`.
- **Quy tắc**: giữ nguyên số `0` ở đầu mã học sinh (`00101`); ô trống giữ nguyên điểm hiện tại; ô `0` ghi điểm `0`. Một tệp CSV áp dụng cho đúng một bảng điểm (`lớp · môn · học kỳ`).

```csv
student_code,oral,quiz_15m,midterm,final
00101,8,7,,
00102,,0,7.5,
```

## 4. Mã lỗi HTTP chính

| Mã lỗi | HTTP | Ý nghĩa / Cách xử lý |
| --- | --- | --- |
| `UNAUTHENTICATED` | 401 | Thiếu phiên hoặc phiên hết hạn |
| `FORBIDDEN` | 403 | Sai vai trò, tài khoản giáo viên chưa liên kết hồ sơ hoạt động, hoặc chưa được phân công |
| `NOT_FOUND` | 404 | Lớp ngoài phạm vi (`10A3`, `CHUA_XEP_*`), học sinh ngoài lớp hoặc đã lưu trữ |
| `INVALID_TERM` / `INVALID_SCORE` / `SUBJECT_OVERRIDE_FORBIDDEN` | 400 | Học kỳ khác 1/2, điểm ngoài `0..10` hoặc > 2 chữ số thập phân, hoặc payload cố chỉ định `subject` |
| `REVISION_CONFLICT` / `STALE_IMPORT_PREVIEW` / `IMPORT_EXPIRED` | 409 | Điểm, lớp hoặc phân công đã thay đổi sau khi mở form/xem trước; tải lại trước khi lưu |
| `TEACHER_ALREADY_ASSIGNED` / `GRADE_FIELD_NOT_SCORED` | 409 | Giáo viên đã giữ môn khác trong năm hoặc hủy cột chưa có điểm |
| `CSV_TOO_LARGE` | 413 | Tệp CSV vượt quá 64 KiB |
| `IDEMPOTENCY_CONFLICT` / `INVALID_CSV` / `IMPORT_HAS_INVALID_ROWS` / `INVALID_TEACHER` | 422 | Dùng lại `Idempotency-Key` với payload khác, CSV sai cấu trúc hoặc còn dòng lỗi |

## 5. Đối soát môi trường lab trước khi mở tính năng

Kiểm tra chỉ đọc trên PostgreSQL lab ngày `2026-12-13`:

1. **Tình trạng cơ sở dữ liệu hiện tại**:
   - `.env` cấu hình `DATABASE_URL` / `MIGRATION_DATABASE_URL` trỏ `127.0.0.1:5433/doan2_lab` (dịch vụ Windows `postgresql-x64-18` đang dừng), trong khi Docker Compose (`doan2-lab-postgres-1`) đang chạy PostgreSQL 17.11 tại `127.0.0.1:5432`.
   - `doan2_lab` trên Docker `127.0.0.1:5432` mới áp dụng đến migration `008b-ticket-replies-audit-fixes` (chưa áp dụng `009`–`016`, chưa có bảng `thpt_classes`, `teaching_assignments` và hồ sơ giáo viên T23).
   - `doan2_identity_test` trên `127.0.0.1:5432` đã áp dụng đủ 20 migration đến `016-thpt-grades` và có đủ 6 lớp chuẩn `10A1, 10A2, 11A1, 11A2, 12A1, 12A2` (`roster_managed = true`). Hiện không có hồ sơ giáo viên cố định nào tồn dư ngoài dữ liệu test tạm đã dọn sạch.
2. **Danh sách kiểm tra bắt buộc trước khi bật tính năng trên `doan2_lab`**:
   - Đồng bộ cổng PostgreSQL trong `.env` với instance đang chạy (`POSTGRES_HOST_PORT` hoặc URL `5432`/`5433`), sau đó chạy `npm run db:migrate` và `npm run db:provision`.
   - Tạo đủ 6 hồ sơ giáo viên T23 (`MATH`, `PHYSICS`, `CHEMISTRY`, `LITERATURE`, `ENGLISH`, `BIOLOGY`), cấp tài khoản Keycloak (`role = 'teacher'`), và xác nhận `thpt_students.user_id IS NOT NULL` cho cả 6 tài khoản (tài khoản chưa liên kết `user_id` sẽ bị chặn `403` khi mở `/grades` và được đánh dấu `"Chưa liên kết tài khoản"` trong màn hình **Phân công bộ môn**).
   - Lưu đủ 6 bản ghi phân công tại `/students` → **Xếp lớp** → **Phân công bộ môn**, rồi kiểm tra từng tài khoản mở đủ **12 bảng điểm** (`6 lớp × 2 học kỳ`) tại `/grades` đúng 1 môn được giao.

## 6. Kết quả kiểm thử đã xác minh

- `npm test`: 150/150 ca unit test pass (gồm `tests/unit/grades.test.ts` và `tests/unit/architecture.test.ts`).
- `npm run test:integration`: 213/213 ca integration test pass (gồm `grade-assignments.test.ts`, `grades.test.ts`, `grade-imports.test.ts`, `academic-fixtures.test.ts`, `student-management.test.ts`, `class-rosters.test.ts`, `profile-maintenance.test.ts`).
- `npm run test:e2e -- tests/e2e/grades.spec.ts --project=desktop --project=mobile`: 2/2 pass (desktop và mobile).
- `npm run typecheck`, `npm run lint` (`eslint . && npm run architecture:check`), và `npm run build`: đều pass với mã thoát `0`.
