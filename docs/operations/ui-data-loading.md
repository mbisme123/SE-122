# Kiểm tra giao diện và tải dữ liệu

## Điều kiện chạy

- Database lab và database test là hai nơi riêng biệt. Việc kiểm thử thành công
  trên database test không chứng minh database lab đã được cập nhật schema.
- Thiết lập/cập nhật lab theo README bằng `npm run db:provision`. Bảng
  `schema_migrations` phải có `003-chat` để trang hỏi đáp hoạt động; runtime
  `doan2_app` cần các quyền chat theo cột trong script provision.
- Upload và đọc tệp nguồn cần `DOCUMENT_STORAGE_ROOT` là đường dẫn tuyệt đối,
  nằm ngoài `public`. Có thể dùng thư mục `.data/private-documents` trong dự án
  với đường dẫn tuyệt đối tương ứng; `.data` đã được Git bỏ qua. Chỉ cấu hình
  trong `.env`, không đưa tệp tải lên vào Git. Danh sách metadata tài liệu
  không phụ thuộc cấu hình kho tệp, embedding hoặc Chroma.
- Khi đổi `.env`, tải lại ứng dụng; khởi động lại server nếu cấu hình chưa được
  nạp. Danh sách trống là trạng thái hợp lệ, không phải lỗi tải dữ liệu.

## Bản sửa ngày 01/12/2026

Database `doan2_lab` thiếu cả bốn bảng chat; đã bổ sung riêng migration
`003-chat` và các quyền runtime tương ứng trong một transaction. Không áp dụng
các migration học vụ khác và không xóa dữ liệu hiện hữu. Kho tệp riêng của lab
được cấu hình trong `.env`.

Menu được dùng chung giữa các trang; nhóm nút tài khoản có khoảng cách và tự
xuống hàng; bỏ lề trên không phù hợp trong menu và hàng thao tác phiên bản.
Bố cục tài liệu chuyển một cột dưới 900px. Các trang chính có đích đến cho
liên kết bỏ qua điều hướng bằng bàn phím.

## Kiểm chứng

- `knowledge-list-configuration.test.ts`: đọc danh sách tài liệu khi thiếu
  cấu hình kho tệp, đồng thời giữ giới hạn chỉ cán bộ.
- `navigation-layout.spec.ts`: hai vai trò, màn hình 1440/768/375/188px,
  khoảng cách nút tối thiểu 8px, chiều cao tối thiểu 44px, không tràn ngang.
- Kiểm tra trực tiếp student1/staff1 tại 1440/375px: trang tài khoản và chat
  tải được; API danh sách hội thoại trả 200. Cán bộ tải được form và API danh
  sách tài liệu; học sinh bị chặn truy cập quản lý tài liệu đúng quyền.
- Lượt kiểm tra trực tiếp không gửi câu hỏi hoặc tài liệu tới dịch vụ AI;
  không đánh giá chất lượng câu trả lời RAG.
