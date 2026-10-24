# Quy tắc học vụ THPT — ứng viên tham khảo

Ngày tham chiếu **24/10/2026**; trường nghiên cứu: **THPT Nguyễn Thượng Hiền,
TP.HCM**. Không phải quy tắc được trường phê duyệt. Toàn bộ bản ghi trong
[dữ liệu tham khảo](../../data/academic-references.json) có `status: reference_only`,
không có quy tắc `active`, không có ngày bắt đầu hiệu lực giả. Chưa triển khai
bộ tính hoặc quyết định lên lớp/tốt nghiệp.

## Ba ứng viên cho lớp 10–11

Căn cứ chung là **phần Trả lời của Bộ GDĐT**, đoạn kết dẫn khoản 1 Điều 12
TT22/2021 trong [MOET-GUIDANCE-2025](https://chinhsachonline.chinhphu.vn/huong-dan-danh-gia-ket-qua-ren-luyen-cua-hoc-sinh-pho-thong-82403.htm).
Phần câu hỏi của người gửi không phải quy định. Mỗi bản ghi JSON giữ source ID,
điều khoản, phạm vi và lý do bị chặn; giao diện đọc trực tiếp những bản ghi này.

| ID | Nội dung để xác minh | Đầu vào dự kiến và giới hạn |
|---|---|---|
| THPT-LEARNING | Kết quả học tập cả năm từ Đạt trở lên | Mức do cán bộ ghi nhận: Đạt/Khá/Tốt; không suy từ một điểm môn |
| THPT-CONDUCT | Kết quả rèn luyện cả năm từ Đạt trở lên | Mức cuối cùng, gồm rèn luyện hè được ghi nhận nếu có |
| THPT-ABSENCES | Không nghỉ quá 45 buổi trong năm | Thiếu dữ liệu phải là `insufficient_data`; chưa xác minh cách đếm/ngoại lệ |

Phạm vi chỉ là hồ sơ **giả lập lớp 10–11**, một năm học và thời điểm chốt xác
định. Cần giữ phiên bản sau đánh giá lại/rèn luyện hè; không ghép số buổi của
hai năm học. Ba ứng viên chưa đủ để cấp một kết luận lên lớp. Không triển khai
điều kiện dự thi/công nhận tốt nghiệp lớp 12 bằng TT24/TT13 mới đọc metadata.

## Những điểm còn chặn

- TT22/2021: đã xác nhận hồ sơ, chưa đối chiếu toàn văn gốc và mọi sửa đổi.
- TT89/2026: metadata ghi hiệu lực **01/12/2026**, tương lai so với 24/10/2026;
  chưa đọc toàn văn nên chưa biết đầy đủ tác động đến từng phép kiểm tra.
- Ngoại lệ, cách đếm nghỉ, thẩm quyền ghi nhận, phạm vi năm học/khối và đánh giá
  lại phải được xác minh và rà soát trước khi seed quy tắc thật.
- Nội quy 2026–2027: ngày ký/số quyết định trống trong lớp văn bản; ngày đăng
  06/09/2026 không thay ngày ký. Chưa xác nhận hiệu lực, lần mở lại PDF bị lỗi.

## Nội dung trường đã có căn cứ đọc

THPT-NTH-01, PDF trang 2 Điều 2 khoản 4, 5, 7 nói về tự làm bài, xin phép ra
ngoài và tham gia kiểm tra; trang 3 Điều 4 về ứng xử trên mạng và riêng tư;
trang 4 Điều 5 về đồng phục. Dùng để soạn ca truy xuất có cảnh báo bản ký.

THPT-NTH-02, trang 1–2 mục 2.1–2.3 phân loại tổ chức kiểm tra, trang 3 mục 3.2
ghi thời lượng theo môn/khối. Riêng HKI 2025–2026, Tiếng Anh 50 phút; Vật lý,
Hóa học, Lịch sử khối 12 là 50 phút, khối 10–11 là 45 phút. Không chuyển lịch
này sang 2026–2027. QĐ58 mới được biết qua dẫn chiếu, chưa là nguồn gốc đã đọc.

THPT-NTH-03, trang 6–7 mục VI–IX có thông tin hỗ trợ/cơ sở vật chất/liên hệ.
Chỉ tiêu tuyển sinh còn dự kiến; không biến nội dung giới thiệu thành quyết định.
URL và giới hạn từng tài liệu nằm trong [sổ nguồn](source-register.csv) và JSON.

## Quy tắc đại học đã bị thay thế

Tổng tín chỉ, học phần bắt buộc theo ngành/khóa và chứng chỉ ngoại ngữ đầu ra
đại học **không áp dụng**. Không seed TOEIC hoặc tổng tín chỉ chung; không đổi
tên cột cũ để giả thành mô hình THPT. Thang điểm môn 0–10 không cho phép suy
“điểm ≥5 là hoàn tất học phần rồi cộng tín chỉ”. Cách tính trung bình, làm tròn,
đánh giá nhận xét, xếp mức học tập và số lần kiểm tra vẫn chờ toàn văn.

[Phụ lục THPT](../superpowers/specs/2026-10-24-thpt-scope-addendum.md) có thẩm quyền
thay thế những phần đại học trong đặc tả/kế hoạch/use case cũ. Giữ yêu cầu quyền,
riêng tư, phiên bản và phương pháp thực nghiệm; nghiệp vụ cần thiết kế lại.
