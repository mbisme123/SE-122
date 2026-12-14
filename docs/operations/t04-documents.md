# Vận hành T04 — tài liệu nháp

## Phạm vi

T04 cho cán bộ nhập PDF/TXT tối đa 10 MiB, tạo phiên bản `draft` và xem danh sách metadata. Tệp gốc không nằm trong `public/`, không có URL trực tiếp và chưa được trích xuất/lập chỉ mục; phần đó thuộc T05.

## Cấu hình lab

1. Đặt `DOCUMENT_STORAGE_ROOT` thành đường dẫn tuyệt đối ngoài `public/`. Thư mục `.data/` trong repo chỉ phù hợp lab cục bộ và đã bị Git bỏ qua.
2. Nếu cổng 5432 đã có PostgreSQL khác, đặt `POSTGRES_HOST_PORT=55432` và đổi cổng trong bốn URL PostgreSQL tương ứng. Không dừng dịch vụ không thuộc dự án.
3. Khởi động PostgreSQL, chạy migration/provisioning bằng tài khoản migration riêng. Ứng dụng chỉ dùng `DATABASE_URL` của role `doan2_app`.
4. Đăng nhập cán bộ, mở `/documents` hoặc chọn **Quản lý tài liệu** ở trang tài khoản.

## Kiểm tra nhanh

- Học sinh thấy thông báo chỉ cán bộ được quản lý tài liệu; API trả 403.
- Cán bộ nhập TXT UTF-8 hoặc PDF bắt đầu bằng `%PDF-`; màn hình hiện `Bản nháp · v1`, kích thước và SHA-256.
- Tên traversal/absolute, sai media content, URL không phải HTTPS, khoảng hiệu lực ngược và tệp trên 10 MiB đều bị từ chối trước khi ghi.
- Mỗi object là `<UUID>.bin` dưới `DOCUMENT_STORAGE_ROOT`; tên người dùng chỉ là metadata.
- Reload hoặc restart ứng dụng vẫn liệt kê bản nháp từ PostgreSQL. Không có tệp người dùng mới dưới `public/`.

## Sao lưu và sự cố

- Sao lưu PostgreSQL và `DOCUMENT_STORAGE_ROOT` cùng một mốc; `storage_key` trong DB liên kết tới tên object, còn `sha256` kiểm tra toàn vẹn.
- Nếu ghi DB thất bại trước khi gửi `COMMIT`, ứng dụng dọn object vừa tạo. Nếu mất phản hồi `COMMIT`, ứng dụng giữ object vì bản nháp có thể đã được ghi. Khi xử lý sự cố này, đối chiếu `storage_key` trong PostgreSQL trước khi dọn tệp.
- Nếu kho tệp hoặc DB không sẵn sàng, API trả lỗi chung 503 và không trả đường dẫn, storage key hay stack trace.
- Không sửa migration `002-knowledge.ts` sau khi T04 được phát hành; thay đổi vòng đời tiếp theo dùng migration tiến `002b` của T05.
