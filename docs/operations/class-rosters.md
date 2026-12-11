# Sổ tay vận hành: Xếp lớp học sinh & Phân công giáo viên chủ nhiệm

## Phạm vi áp dụng
- Năm học quản lý xếp lớp: `2026-2027`
- 6 lớp chuẩn được quản lý sĩ số:
  - Khối 10: `10A1`, `10A2`
  - Khối 11: `11A1`, `11A2`
  - Khối 12: `12A1`, `12A2`
- Sĩ số tối đa mỗi lớp: **20 học sinh đang hoạt động** (tối đa **120 học sinh** toàn 6 lớp). Hồ sơ giáo viên không tính vào sĩ số học sinh.
- Hàng đợi chờ xếp lớp theo khối:
  - `CHUA_XEP_10` (Khối 10)
  - `CHUA_XEP_11` (Khối 11)
  - `CHUA_XEP_12` (Khối 12)

## Quy tắc nghiệp vụ bắt buộc
1. **Giáo viên chủ nhiệm (GVCN) trước, học sinh sau**:
   - Quản trị viên (`staff` có quyền `students:manage`) phải chọn và lưu GVCN cho lớp trước khi thêm từng học sinh, nhập CSV xếp lớp, hoặc nhập học sinh mới trực tiếp vào lớp đó ở luồng tuyển sinh T23.
   - Mỗi lớp chỉ có 1 GVCN; trong cùng một năm học, một giáo viên chỉ chủ nhiệm tối đa 1 lớp.
   - Giáo viên chỉ có thể được tạo trước khi gán GVCN (tạo hồ sơ giáo viên không bị chặn bởi sĩ số 20 hay điều kiện lớp đã có GVCN).
2. **Sĩ số & Ranh giới khối/năm học**:
   - Không xếp học sinh khác khối hoặc khác năm học vào lớp chuẩn.
   - Mọi luồng thêm mới (xếp lớp thủ công, nhập CSV xếp lớp, hoặc tuyển sinh trực tiếp vào 6 lớp) đều kiểm tra sĩ số dưới transaction lock.
3. **Chuyển lớp & Kiểm toán**:
   - Chuyển lớp lẻ yêu cầu gửi `expectedStudentRevision` từ phản hồi xác nhận của API. Giao diện CSV yêu cầu chọn từng lượt chuyển lớp, sau đó API đối chiếu lớp nguồn với dữ liệu đã xem trước.
   - Khi GVCN hoặc hồ sơ liên quan thay đổi, tải lại CSV để xem trước trước khi xác nhận. Các bản xem trước tạo trước migration `013-roster-preview-revision` cũng cần tải lại.
   - Mọi lần chuyển lớp được ghi vào `public.student_class_transfer_logs` và `public.student_management_audit_logs`.

## Định dạng mẫu CSV xếp lớp (`roster-template.csv`)
- Mã hóa: UTF-8 (chấp nhận UTF-8 BOM).
- Giới hạn: tối đa 64 KiB, tối đa 100 dòng dữ liệu.
- Cấu trúc: đúng 1 cột tiêu đề `student_code`, giữ nguyên các số 0 đứng đầu mã học sinh.

```csv
student_code
00101
00102
```

## Xử lý sự cố thường gặp
| Mã lỗi | HTTP | Nguyên nhân | Cách khắc phục |
| --- | --- | --- | --- |
| `HOMEROOM_TEACHER_REQUIRED` | 409 | Lớp chưa được lưu GVCN | Chọn GVCN và nhấn **Lưu giáo viên chủ nhiệm** trước |
| `HOMEROOM_TEACHER_CONFLICT` | 409 | Giáo viên đang chủ nhiệm lớp khác cùng năm | Chọn giáo viên khác hoặc đổi GVCN ở lớp kia trước |
| `CLASS_CAPACITY_EXCEEDED` | 409 | Lớp đã đủ 20 học sinh hoặc lô CSV vượt chỗ trống | Bỏ bớt dòng chuyển lớp, chọn lớp khác, hoặc chia nhỏ lô |
| `CLASS_TRANSFER_CONFIRMATION_REQUIRED` | 409 | Học sinh đang thuộc một lớp thực tế khác | Xác nhận chuyển lớp trên giao diện |
| `ROSTER_IMPORT_INVALID_STATE` | 409 | Bản xem trước CSV đã cũ hoặc không còn hợp lệ | Tải lại CSV để xem trước |
| `CLASS_GRADE_MISMATCH` / `CLASS_YEAR_MISMATCH` | 422 | Sai khối hoặc năm học | Chọn đúng lớp cùng khối và năm học `2026-2027` |
| `ROSTER_IMPORT_EXPIRED` | 409 | Bản xem trước CSV quá 30 phút | Tải tệp CSV lên lại để tạo bản xem trước mới |
