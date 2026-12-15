# T26 — Vận hành Thời khóa biểu THPT

## 1. Phạm vi và vai trò

- **Cán bộ có quyền `students:manage`:** lập, kiểm tra, sinh nháp, chỉnh sửa, khóa ô và công bố thời khóa biểu tại `/timetable` (liên kết từ `/account` → **Thời khóa biểu**).
- **Học sinh và Giáo viên:** chỉ xem bản đã công bố của học kỳ tại `/timetable` (`GET /api/me/timetable?term=1|2`). Học sinh thấy môn và giáo viên của lớp mình đang theo học; giáo viên thấy toàn bộ các lớp mình phụ trách trong tuần.

## 2. Quy trình cấu hình và công bố

1. **Kiểm tra phân công bộ môn (T24 theo lớp):** vào `/students` → **Xếp lớp** → **Phân công bộ môn**, bảo đảm mỗi cặp lớp–môn cần dạy đều đã gán hồ sơ giáo viên đang hoạt động (mỗi giáo viên phụ trách tối đa một môn trong năm học).
2. **Chọn học kỳ** tại `/timetable`. Năm học hiện mở là 2026–2027. Hai học kỳ có lịch độc lập. Nếu tải kỳ mới thất bại, tiêu đề và dữ liệu vẫn thuộc kỳ trước.
3. **Đặt ngày học và giờ chuông:**
   - Chọn các thứ có học (từ Thứ 2 đến Thứ 7).
   - Đặt giờ bắt đầu cho 9 vị trí (`S1–S5`, `C1–C4`); mỗi tiết dài đúng **45 phút**, các tiết không chồng lấn và có khoảng nghỉ giữa `S5` và `C1`.
4. **Bật khung ô học và định mức theo khối (10, 11, 12):**
   - Mỗi khối bật các ô học chung (tất cả lớp cùng khối học cùng tập ô).
   - Nhập định mức tuần từng môn cho từng khối sao cho **tổng định mức đúng bằng số ô đã bật của khối**.
5. **Lưu nháp và sinh lịch tự động:**
   - Bấm **Lưu nháp** (`PUT /api/timetables`), sau đó bấm **Sinh lịch tự động** (`POST /api/timetables/generate`).
   - Có thể khóa các ô đã ưng ý (**Khóa**) rồi sinh lại phần còn trống; có thể dùng **Đổi 2 ô** để hoán đổi hai ô trong một lần lưu nguyên tử.
6. **Công bố:** khi bảng kiểm tra quy tắc không còn lỗi, bấm **Công bố lịch** (`POST /api/timetables/publish`). Hệ thống lưu trữ bản công bố cũ (nếu có) và kích hoạt bản mới trong một giao dịch nguyên tử.

### Bảo vệ bản nháp

- Khi thay đổi chưa lưu, chọn Hủy trong hộp thoại đổi kỳ hoặc tải lại để giữ nội dung và bấm **Lưu nháp**. Khi sao chép, kiểm tra số tiết của bản nháp sẽ bị thay thế trước khi xác nhận. Nguồn phải là lịch đã công bố hoặc lưu trữ trong cùng năm học.
- Khi tắt ngày, tắt ô hoặc áp dụng khung chuẩn, hệ thống báo số tiết bị loại khỏi nháp. Nếu có tiết khóa, mở khóa và lưu nháp trước. Sau khi đổi khung, kiểm tra lại định mức.
- Khi lưu, sinh, sao chép và công bố, gửi `expectedVersionId` và `expectedRevision` từ `versionId` và `revision` của bản nháp đang hiển thị. Mỗi lần công bố tạo nháp mới với ID khác và revision bắt đầu lại từ 1. Thiếu thông tin trả HTTP 400. Nếu một trong hai giá trị đã thay đổi, máy chủ trả HTTP 409. Tải lại và đối chiếu trước khi sửa tiếp.

### Dữ liệu mẫu Minh Khai ngày 15/12/2026

Đã nhập 36 phân công lớp–môn cho năm 2026–2027. Trong từng cặp GV001–GV002, GV003–GV004, GV005–GV006, GV007–GV008, GV009–GV010 và GV011–GV012, giáo viên mã lẻ phụ trách ba lớp A1, mã chẵn phụ trách ba lớp A2. Các cặp lần lượt dạy Toán, Lý, Hóa, Văn, Anh và Sinh.

Nhật ký dùng định danh nhập mẫu bị vô hiệu hóa `t26-2026-2027`. Thao tác này không cấp quyền, liên kết tài khoản hoặc công bố lịch. Trước khi demo cần kiểm tra quyền `students:manage` của cán bộ, liên kết tài khoản giáo viên và hồ sơ học sinh đúng năm.

## 3. Cách đọc mã lỗi thường gặp và hướng xử lý

| Mã lỗi | Nguyên nhân | Cách xử lý |
| --- | --- | --- |
| `DAILY_LIMIT` | Một lớp có quá 2 tiết cùng môn trong một ngày (tính gộp cả sáng và chiều). | Dời bớt tiết sang ngày khác hoặc dùng **Đổi 2 ô**. |
| `GRADE_SLOT_MISMATCH` | Tiết học nằm ở ô chưa bật cho khối của lớp. | Bật thêm ô cho khối hoặc xóa/dời tiết về ô đang mở. |
| `WEEKLY_QUOTA_MISMATCH` / `QUOTA_TOTAL_MISMATCH` | Số tiết xếp chưa khớp định mức môn hoặc tổng định mức lệch số ô mở của khối. | Bổ sung/chỉnh tiết hoặc cân lại định mức và số ô mở. |
| `TEACHER_CONFLICT` | Một giáo viên bị xếp trùng giờ ở hai lớp (cùng khối hoặc khác khối). | Bấm **Đi tới ô** để xem hai lớp trùng và dời một trong hai lớp. |
| `SUBJECT_DAILY_CAPACITY_EXCEEDED` | Định mức tuần của môn vượt `sum(min(2, số ô bật mỗi ngày))`. | Giảm định mức tuần hoặc bật thêm ngày học. |
| `TEACHER_CAPACITY_EXCEEDED` | Tổng tiết giáo viên phải dạy vượt số ô thời gian khác nhau của các lớp giáo viên đó dạy. | Phân công thêm giáo viên khác cho một số lớp hoặc mở thêm ô lệch nhau. |
| `LOCKED_SLOT_CONFLICT` | Thay đổi ngày học, ô khối hoặc định mức làm ảnh hưởng tới ô đang khóa. | Mở khóa các ô liên quan trước khi thay đổi khung/định mức. |
| `TIMETABLE_CONFLICT` (khi đổi GV ở T24) | Giáo viên mới đã có tiết dạy lớp khác ở cùng ô trên thời khóa biểu đã công bố. | Dời tiết trên thời khóa biểu và công bố lại trước khi đổi phân công. |
| `SOLVER_LIMIT` | Bộ tìm kiếm hết ngân sách nút/thời gian trước khi kết luận. | Giữ nháp hiện tại, khóa bớt ô hoặc chỉnh tay phần còn lại. |
| `REVISION_CONFLICT` | Có cán bộ khác vừa sửa hoặc công bố phiên bản mới hơn. | Bấm **Tải lại bản mới nhất** rồi thao tác lại. |

## 4. Phục hồi lịch cũ và xử lý hồ sơ ngừng hoạt động

- **Dùng lại lịch đã công bố hoặc đã lưu trữ:** chọn phiên bản trong danh sách **Sao chép vào nháp** tại `/timetable`. Hệ thống tự đối chiếu lại với phân công giáo viên hiện hành và giữ cấu hình/tiết hợp lệ sang bản nháp mới để kiểm tra trước khi công bố.
- **Giáo viên ngừng hoạt động:** khi hồ sơ giáo viên bị lưu trữ, màn hình cán bộ hiển thị cảnh báo và đánh dấu ô bằng trạng thái **Chờ phân công lại**; học sinh cũng thấy **Chờ phân công lại** ở môn tương ứng, còn tài khoản giáo viên đã lưu trữ bị ẩn lịch dạy. Cán bộ vào `/students` phân công giáo viên thay thế để đồng bộ lại.

## 5. Chuyển đổi dữ liệu T24→T26, sao lưu và diễn tập khôi phục

> **Cảnh báo vận hành:** Sau khi chạy migration `017-class-teaching-assignments` và `018-timetables`, **không chạy lại mã ứng dụng cũ (trước T26)** trên cơ sở dữ liệu đã chuyển đổi, vì bản cũ không lọc `is_legacy = false` và không truyền `classId` khi cập nhật phân công.

1. **Sao lưu trước khi nâng cấp:**
   ```bash
   pg_dump --format=custom --no-owner --file=pre_t26_backup.dump "$MIGRATION_DATABASE_URL"
   ```
2. **Áp dụng migration và cấp quyền tối thiểu:**
   ```bash
   npm run db:migrate
   npm run db:provision
   ```
   Kiểm tra lại số dòng phân công cũ được giữ nguyên (`is_legacy = true`), số phân công hiện hành được nhân ra theo từng lớp (`is_legacy = false`), và toàn bộ bản ghi `thpt_subject_grades`, `thpt_grade_versions`, `thpt_term_grade_snapshots` giữ nguyên số lượng.
3. **Diễn tập khôi phục trên cơ sở dữ liệu thử:**
   - Khôi phục `pre_t26_backup.dump` vào một database thử riêng (`pg_restore`), kiểm tra đối chiếu bảng điểm, chạy lại `npm run db:migrate` và `npm run db:provision` để xác nhận quy trình chuyển đổi lặp lại an toàn trước khi thao tác trên môi trường chính.
