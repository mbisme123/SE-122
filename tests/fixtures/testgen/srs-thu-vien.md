# Đặc tả hệ thống thư viện

## 1. Giới thiệu

Hệ thống quản lý việc mượn và trả sách của một thư viện nhỏ.

## 2. Chức năng

### UC-01 Đăng ký bạn đọc

Thủ thư nhập họ tên, ngày sinh và thư điện tử. Tuổi bạn đọc phải từ 6 đến 100.
1. Thủ thư mở biểu mẫu đăng ký.
2. Thủ thư nhập thông tin và lưu.
Nếu thư điện tử đã được dùng, hệ thống báo trùng và không tạo thẻ.

### UC-02 Mượn sách

Bạn đọc mượn tối đa 5 cuốn cùng lúc. Hạn mượn là 14 ngày.
Nếu bạn đọc còn sách quá hạn, hệ thống từ chối cho mượn.

### UC-03 Trả sách

Thủ thư quét mã sách để ghi nhận trả. Trả trễ bị phạt 2000 đồng mỗi ngày, tối đa 100000 đồng.

### UC-04 Gia hạn

Mỗi lượt mượn được gia hạn một lần, thêm 7 ngày, khi chưa quá hạn và sách không có người đặt trước.

### UC-05 Đặt trước sách

Bạn đọc được đặt trước tối đa 2 cuốn đang có người mượn. Đơn đặt tự hủy sau 3 ngày kể từ khi sách sẵn sàng.
