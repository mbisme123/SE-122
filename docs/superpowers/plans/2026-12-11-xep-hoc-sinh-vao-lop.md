# Kế hoạch triển khai — Phân công giáo viên chủ nhiệm và xếp lớp

Ngày 11/12/2026. Tính năng mở rộng trang **Quản lý học sinh và giáo viên** của T23.

**Mục tiêu.** Admin chọn lớp, lưu giáo viên chủ nhiệm (GVCN), rồi thêm học sinh từng em hoặc nhập nhiều em bằng CSV. Trang lớp hiển thị GVCN, sĩ số hiện tại và số chỗ còn lại.

**Kiến trúc.** Dùng danh mục `thpt_classes`, hồ sơ học sinh và hồ sơ giáo viên của T23. PostgreSQL giữ phân công GVCN và kiểm soát sĩ số trong giao dịch ghi. Next.js dùng lại quyền `students:manage`, quy trình xác nhận và bộ đọc CSV của T23. [Runbook T23](../../operations/t23-student-admission.md) · [Danh mục lớp hiện có](../../../migrations/010-student-management.ts) · [Hồ sơ giáo viên](../../../migrations/011-teacher-admission.ts)

## 1. Phạm vi và quy tắc

| Khối | Lớp | Sĩ số mục tiêu mỗi lớp |
| --- | --- | ---: |
| 10 | 10A1, 10A2 | 20 |
| 11 | 11A1, 11A2 | 20 |
| 12 | 12A1, 12A2 | 20 |

- Áp dụng cho năm học **2026–2027**. Dùng mã lớp chuẩn viết hoa. Sáu lớp có tổng sức chứa **120 học sinh**. Dùng 20 làm giới hạn tối đa và chỉ coi lớp đã đủ khi có đúng 20 hồ sơ học sinh đang hoạt động. Lớp vẫn lưu được với sĩ số thấp hơn trong quá trình nhập.
- Danh mục ứng viên dự kiến có sáu giáo viên với sáu môn **Toán, Vật lý, Hóa học, Ngữ văn, Tiếng Anh và Sinh học**. Admin chọn người cụ thể từ hồ sơ giáo viên đang hoạt động. Môn dạy hiển thị để nhận diện. Admin được chọn bất kỳ giáo viên nào trong danh sách, không có quy tắc ghép môn với lớp.
- Đề xuất **mỗi lớp một GVCN và mỗi giáo viên chủ nhiệm tối đa một lớp trong cùng năm học**. Điều kiện thêm học sinh là phân công đã được lưu ở máy chủ. Việc chọn GVCN đang chủ nhiệm lớp khác sẽ hiện tên lớp đó để admin xử lý phân công.
- Một học sinh đang hoạt động thuộc một lớp trong cùng năm học. Xếp lớp dùng **mã học sinh đã có trong T23**. Hồ sơ mới được tạo qua quy trình thêm lẻ hoặc ZIP của T23. Luồng xếp lớp dùng lại tài khoản và ảnh hiện có.
- Khi phát hiện học sinh thuộc lớp khác trong cùng khối và năm học, giao diện hiển thị lớp hiện tại và lớp đích. Chỉ chuyển nếu admin xác nhận rõ. Trường hợp khác khối hoặc khác năm cần xử lý qua nghiệp vụ học vụ phù hợp trước khi xếp.

## 2. Danh mục lớp và phân công GVCN

- [x] Tạo migration kế tiếp sau `011-teacher-admission`. Thêm sức chứa cho sáu lớp và bảng phân công gồm `class_id`, `teacher_id`, năm học, revision, người phân công và thời điểm. Dùng FK và ràng buộc duy nhất theo lớp, đồng thời ràng buộc một giáo viên một lớp theo năm học.
- [x] Rà danh mục và số đếm trước migration. Migration `010` đã tạo A1 đến A6 cho mỗi khối. Màn **Xếp lớp** năm 2026–2027 chỉ mở sáu lớp A1/A2. Nếu lớp ngoài phạm vi còn học sinh, đưa vào bảng đối soát để admin xử lý. Giữ danh mục và dữ liệu lịch sử cho tra cứu. Nếu lớp thuộc phạm vi đã vượt 20, hiển thị số đếm thật và yêu cầu xử lý trước khi nhận thêm.
- [x] Tạo hợp đồng `src/contracts/rosters.ts` và nghiệp vụ trong `src/modules/student-management/application/rosters.ts`. Danh sách ứng viên lấy hồ sơ có bằng cấp, môn học và trạng thái hoạt động từ T23. Xác minh lại giáo viên hợp lệ và quyền admin trong giao dịch lưu phân công. Ghi nhật ký khi đặt hoặc đổi GVCN.
- [x] Dự kiến API `GET /api/classes`, `GET /api/classes/:id/roster` và `PUT /api/classes/:id/homeroom-teacher`. Lệnh lưu GVCN nhận `{teacherId, expectedRevision}`. Cùng lựa chọn đã lưu trả trạng thái hiện tại. Revision cũ hoặc giáo viên đã nhận lớp khác trả 409.
- [x] Trên trang **Xếp lớp**, hiển thị sáu lớp theo khối. Mỗi thẻ có tên lớp, GVCN, chỉ số `n/20` và số chỗ trống. Admin chọn lớp, chọn **Họ tên · Môn dạy**, rồi bấm **Lưu giáo viên chủ nhiệm**. Chỉ bật **Thêm học sinh** và **Nhập CSV** khi dữ liệu lớp trả về có GVCN.

**Kiểm thử.** Danh mục năm 2026–2027 hiện đúng sáu lớp. Từ chối chọn hồ sơ học sinh làm GVCN, phân công trùng giáo viên và hai yêu cầu ghi từ cùng một revision. Đổi GVCN giữ nguyên sĩ số và danh sách lớp.

## 3. Xếp từng học sinh và dùng chung quy tắc với T23

- [x] Trong lớp đã có GVCN, admin tìm theo mã hoặc họ tên rồi chọn học sinh. Màn xác nhận ghi rõ lớp hiện tại, lớp đích và sĩ số dự kiến. Dự kiến `POST /api/classes/:id/enrollments` nhận `studentCode` và xác nhận chuyển lớp nếu có.
- [x] Dùng bộ cột `class_name`, `school_year`, `grade_level` của hồ sơ T23 làm nguồn dữ liệu sĩ số hiện hành. Khi chuyển lớp, cập nhật trường lớp và revision trong một giao dịch. Ghi lịch sử từ lớp nào sang lớp nào, ai thực hiện và lúc nào. Học sinh đã ở đúng lớp trả **Đã có trong lớp**, giữ nguyên số đếm.
- [x] Trước khi ghi, khóa học sinh và các lớp có liên quan theo thứ tự nhất quán. Đọc lại GVCN, trạng thái lớp, sĩ số và lớp hiện tại dưới khóa. Ở mốc 19/20, hai yêu cầu đồng thời chỉ có một yêu cầu được thêm thành công. Nếu GVCN thay đổi trong lúc admin xem trước, yêu cầu tải lại trước khi xác nhận.
- [x] Nối cùng phép kiểm GVCN và sức chứa vào các đường tạo học sinh T23 đang gán lớp cho sáu lớp năm 2026–2027, gồm thêm lẻ và xác nhận ZIP. Tài khoản giáo viên vẫn được tạo trước khi phân công GVCN. Đếm hồ sơ học sinh đang hoạt động, loại hồ sơ giáo viên khỏi sĩ số.

**Kiểm thử.** Từ chối thêm trước khi có GVCN, thêm một giáo viên vào danh sách học sinh, thêm hồ sơ lưu trữ và thêm người thứ 21. Thử xếp lại đúng lớp, chuyển cùng khối có xác nhận, sửa danh sách trong phiên khác và hai yêu cầu tranh chỗ cuối.

## 4. Nhập nhanh bằng CSV

Admin tải mẫu ngay trong lớp đã chọn. CSV UTF-8 chỉ cần mã học sinh, có thể xuất từ Excel. Máy chủ lấy lớp đích từ URL và dữ liệu đã lưu.

```csv
student_code
HS001
HS002
HS003
```

- [x] Tái sử dụng bộ đọc CSV của T23 cho dấu BOM, dòng trống và số dòng lỗi. Giữ số 0 ở đầu mã học sinh. Đề xuất tối đa **100 dòng, 64 KiB** cho mỗi tệp. Giới hạn này giúp xem trước cả danh sách bị trùng hoặc vượt sĩ số. Sức chứa thực tế vẫn là 20.
- [x] Dự kiến `POST /api/classes/:id/roster-imports` nhận tệp CSV và trả ID xem trước. Hiện từng dòng với mã, họ tên, lớp hiện tại và một trong các kết quả **Có thể thêm**, **Đã ở lớp**, **Cần xác nhận chuyển**, **Mã trùng**, **Không tìm thấy hồ sơ**, **Khác khối/năm** hoặc **Hết chỗ**. Hiện tổng số chỗ dự kiến sau khi xác nhận.
- [x] Dự kiến `POST /api/classes/:id/roster-imports/:importId/confirmations` xác nhận các dòng hợp lệ đã được admin chọn. Bản xem trước gắn với admin, lớp và revision phân công. Dùng cùng nghiệp vụ giao dịch ở bước 3 để ghi trọn nhóm đã chọn. Nếu dữ liệu đã đổi khiến nhóm không thể ghi đủ, trả trạng thái mới để admin xem lại. Yêu cầu xác nhận lặp cùng ID trả kết quả đã ghi.
- [x] Sau khi nhập, cập nhật danh sách lớp và chỉ số sĩ số. Hiển thị số đã xếp, đã ở lớp và bỏ qua, kèm lý do theo dòng. Các dòng thiếu hồ sơ dẫn admin về T23 để tạo hồ sơ rồi quay lại nhập.

**Kiểm thử.** CSV đủ 20 mã trên lớp trống tạo 20 lượt xếp. Tệp có 21 mã hợp lệ báo vượt sức chứa trước khi xác nhận. Kiểm mã lặp, mã bắt đầu bằng 0, mã chưa có, CSV có BOM, xác nhận lặp và thay đổi sĩ số/GVCN sau khi xem trước. Một lỗi giữa giao dịch phải rollback cả nhóm đã xác nhận.

Để thử chuyển lớp bằng CSV, chuẩn bị học sinh trong các lớp A3 giả lập cùng khối và năm học. Các lớp nguồn này chỉ dùng trong fixture để kiểm tra chuyển lớp. Với học sinh mới ngoài fixture, admin lưu GVCN của lớp đích rồi tạo hồ sơ T23 vào lớp đó. Học sinh đã được T23 xếp vào đúng lớp sẽ hiện **Đã ở lớp** trong lần nhập CSV tiếp theo.

## 5. Nghiệm thu và bàn giao

| Ca | Kết quả đạt |
| --- | --- |
| Phân công 6 lớp | Dùng sáu hồ sơ giáo viên giả lập đủ các môn đã nêu. Admin phân công được sáu GVCN, mỗi lớp hiện đúng người. |
| Xếp đủ trường | Dùng 120 học sinh giả lập có mã duy nhất và nhập sáu danh sách. Mỗi lớp hiển thị 20/20, tổng cộng 120 học sinh duy nhất. |
| Thứ tự bắt buộc | API từ chối xếp khi lớp chưa có GVCN, kể cả khi gửi thẳng request. Học sinh và giáo viên không có quyền quản lý không thực hiện được thao tác admin. |
| Đồng thời và retry | Hai yêu cầu tranh chỗ cuối không vượt 20. Gửi lại tệp hoặc xác nhận lại giữ nguyên danh sách. |
| Hồi quy T23 | Tạo hồ sơ, khóa ảnh và cấp tài khoản hoạt động qua các bước đã có. Quyền truy cập học vụ, ảnh và quản lý giữ đúng theo vai trò. |

- [x] Chạy `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint` và `npm run build`. Thêm E2E đi từ chọn lớp → lưu GVCN → nhập CSV → xem danh sách trên desktop và mobile.
- [x] Bàn giao CSV mẫu, dữ liệu giả lập phục vụ demo và runbook ghi cách xử lý lớp đầy, đổi GVCN và chuyển lớp. Khi đưa lên lab, chạy migration tiến và lưu kết quả đối soát các lớp hiện có.
