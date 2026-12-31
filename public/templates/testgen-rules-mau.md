# Quy tắc sinh test case

> Mẫu do nhóm tự soạn ngày 31/12/2026, dùng với `docs/reports/SRS-DoAn2.docx`. Đây không phải mẫu của giảng viên. Dòng bắt đầu bằng dấu `>` là ghi chú, hệ thống bỏ qua. Có thể sửa, bớt hoặc thay toàn bộ nội dung để dùng cho dự án khác.

## Phần 1. Quy tắc viết test case

### Kỹ thuật áp dụng

- Phân vùng tương đương: mỗi trường dữ liệu có ít nhất một nhóm hợp lệ và một nhóm không hợp lệ; mỗi nhóm chỉ cần một giá trị đại diện.
- Phân tích giá trị biên: với mỗi giới hạn số, độ dài hoặc thời gian, lấy giá trị ngay dưới, đúng bằng và ngay trên giới hạn.
- Bảng quyết định: khi kết quả phụ thuộc từ hai điều kiện trở lên, mỗi test case là một tổ hợp điều kiện cho ra kết quả khác nhau.
- Chuyển trạng thái: với đối tượng có trạng thái, kiểm cả bước chuyển được phép và bước chuyển bị cấm.
- Kiểm thử theo use case: có một test case cho luồng chính và một test case cho mỗi luồng phụ hoặc luồng lỗi quan trọng.
- Đoán lỗi: thêm trường hợp dễ sai như ô trống, khoảng trắng, gửi lặp, hết hạn giữa chừng hoặc hai người cùng sửa.

### Cách viết

- Chỉ kiểm thử hộp đen: mô tả thao tác và kết quả nhìn thấy từ bên ngoài, không nhắc tên hàm, tên biến hay câu lệnh cơ sở dữ liệu.
- Mỗi test case chỉ kiểm một điều. Trường hợp không hợp lệ chỉ có một dữ liệu sai, các dữ liệu còn lại đều đúng.
- Tên test case nêu điều kiện và kết quả, ví dụ "Nhập điểm 10,01 thì bị từ chối".
- Điều kiện trước nêu rõ vai trò đăng nhập và dữ liệu đã có sẵn.
- Mỗi bước là một hành động của người dùng, viết bắt đầu bằng động từ.
- Dữ liệu thử phải là giá trị cụ thể, không viết chung chung như "điểm hợp lệ". Chỉ dùng dữ liệu giả.
- Kết quả mong đợi phải quan sát được và chỉ hiểu theo một cách. Không viết "hệ thống hoạt động đúng".
- Nếu tài liệu không nói rõ kết quả hoặc thông báo, ghi điều còn thiếu vào phần ghi chú, không tự đặt ra.
- Nếu quy tắc trong tệp này khác tài liệu yêu cầu, viết theo tài liệu yêu cầu và ghi điểm khác nhau vào phần ghi chú.

### Cách liệt kê

- Mã test case: TC-{MODULE}-{STT}
- Liệt kê theo: module
- Số test case tối đa mỗi yêu cầu: 5

## Phần 2. Quy tắc nghiệp vụ

### Module cần viết test case

- Đăng nhập và đăng xuất: UC-01, UC-02
- Kiểm tra điều kiện học vụ: UC-06
- Phiếu tư vấn: UC-07, UC-08
- Nhập, sửa và hủy điểm: UC-20
- Nhập hồ sơ hàng loạt: UC-22
- Quy tắc và phân quyền dùng chung: 3.2, 4.1

### Module không viết test case

- Thời khóa biểu
- Hỏi đáp quy định học vụ
- Thử nghiệm và đánh giá
- Quản lý tài liệu

### Ràng buộc nghiệp vụ cần kiểm

- Phiên đăng nhập hết hạn sau 8 giờ, hoặc sau 30 phút không hoạt động; kiểm riêng từng giới hạn.
- Người dùng không tự đổi được vai trò của mình bằng dữ liệu gửi lên.
- Điểm từ 0 đến 10, tối đa 2 chữ số thập phân. Ô trống và ô đã hủy khác với điểm 0.
- Tổng kết môn = (miệng + 15 phút + 3 × giữa kỳ + 5 × cuối kỳ) / 10, chỉ tính khi đủ bốn cột.
- Hủy một cột điểm phải có lý do và phải giữ lịch sử.
- Tệp CSV điểm tối đa 100 dòng và 64 KiB; còn một dòng lỗi thì không xác nhận được cả tệp.
- Nghỉ 45 buổi vẫn đạt, 46 buổi là chưa đạt; thiếu dữ liệu thì không coi là 0.
- Từ ngày 01/12/2026, kết quả tổng hợp của kiểm tra điều kiện học vụ luôn cần cán bộ rà soát.
- Phiếu tư vấn: tiêu đề tối đa 200 ký tự, nội dung tối đa 8.000 ký tự, tối đa 10 lượt chat và 6 nguồn.
- Phiếu chỉ chuyển từ nháp sang đã gửi sau khi học sinh xem trước và xác nhận trong 5 phút; sửa nội dung thì phải xem trước lại.
- Gửi lặp cùng khóa và cùng nội dung không tạo thêm phiếu hoặc điểm; cùng khóa nhưng khác nội dung thì bị từ chối.
- Tệp ZIP hồ sơ tối đa 25 MiB khi nén, 50 MiB khi giải nén, 250 tệp và 100 dòng; bản xem trước hết hạn sau 30 phút.
- Với mỗi chức năng có phân quyền, có ít nhất một test case dùng vai trò không được phép.
