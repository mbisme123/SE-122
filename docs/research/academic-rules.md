# Quy tắc học vụ THPT — đã xác minh cho mô phỏng

Ngày tham chiếu **24/10/2026**; trường nghiên cứu: **THPT Nguyễn Thượng Hiền,
TP.HCM**. Ba quy tắc dưới đây được xác minh từ TT22/2021 và hướng dẫn của Bộ để
dùng với hồ sơ giả lập lớp 10–11 tại ngày tham chiếu; đây không phải phê duyệt
của trường và không trao quyền quyết định cho phần mềm. Bản ghi trong
[dữ liệu tham khảo](../../data/academic-references.json) dùng trạng thái
`verified_for_simulation`, hiệu lực nền 05/09/2021 và bắt buộc rà phiên bản từ
01/12/2026 khi TT89/2026 có hiệu lực.

## Ba kiểm tra đã xác minh cho lớp 10–11

Căn cứ chung là **phần Trả lời của Bộ GDĐT**, đoạn kết dẫn khoản 1 Điều 12
TT22/2021 trong [MOET-GUIDANCE-2025](https://chinhsachonline.chinhphu.vn/huong-dan-danh-gia-ket-qua-ren-luyen-cua-hoc-sinh-pho-thong-82403.htm).
Phần câu hỏi của người gửi không phải quy định. Mỗi bản ghi JSON giữ source ID,
điều khoản, phạm vi và lý do bị chặn; giao diện đọc trực tiếp những bản ghi này.

| ID | Điều kiện | Đầu vào và giới hạn |
|---|---|---|
| THPT-LEARNING | Kết quả học tập cả năm từ Đạt trở lên | Mức do cán bộ ghi nhận: Đạt/Khá/Tốt; không suy từ một điểm môn |
| THPT-CONDUCT | Kết quả rèn luyện cả năm từ Đạt trở lên | Mức cuối cùng, gồm rèn luyện hè được ghi nhận nếu có |
| THPT-ABSENCES | Không nghỉ quá 45 buổi trong năm | Thiếu dữ liệu phải là `insufficient_data`; chưa xác minh cách đếm/ngoại lệ |

Phạm vi chỉ là hồ sơ **giả lập lớp 10–11**, một năm học và thời điểm chốt xác
định. Cần giữ phiên bản sau đánh giá lại/rèn luyện hè; không ghép số buổi của
hai năm học. Ba điều kiện phải được đánh giá cùng nhau; khi hồ sơ đang hoạt động,
đã xác nhận đầy đủ, thuộc lớp 10–11 và chọn được snapshot/quy tắc hợp lệ thì thứ tự
tổng hợp là: có ít nhất một điều kiện `not_met` → `not_met` (ưu tiên `not_met`
ngay cả khi điều kiện khác là `insufficient_data`); nếu không có `not_met` mà có
`insufficient_data` → `insufficient_data`; chỉ khi cả ba là `met` mới trả `met`.
Ngược lại, nếu hồ sơ đã lưu trữ (`archived`), chưa chốt đầy đủ (`snapshot_complete = false`),
thuộc lớp 12 (`out_of_scope`) hoặc không chọn được snapshot/quy tắc hợp lệ thì
không kết luận đạt/chưa đạt: cả ba điều kiện và tổng hợp đều trả `insufficient_data`.
Kết quả chỉ hỗ trợ cán bộ đối chiếu, không phải quyết định hành chính tự động.
Không triển khai điều kiện dự thi/công nhận tốt nghiệp lớp 12 bằng TT24/TT13.

## Chuỗi nguồn và mốc phiên bản

- TT22/2021 có hiệu lực từ **05/09/2021**. Khoản 1 Điều 12 đặt ba điều kiện;
  Điều 13–14 quy định rèn luyện hè và đánh giá lại.
- Phần trả lời của Bộ ngày **11/11/2025** xác nhận kết quả cuối cùng sau rèn
  luyện hè/đánh giá lại được dùng để xét và nhắc lại ngưỡng 45 buổi.
- TT89/2026 có hiệu lực **01/12/2026**, chưa áp dụng tại ngày tham chiếu
  24/10/2026. Từ mốc này (`2026-12-01T00:00:00+07:00`), hệ thống chuyển sang
  bộ quy tắc v2 có cờ chặn bắt buộc **`requires_staff_review = true`** (tổng hợp
  bắt buộc `insufficient_data`, lý do `staff_review_required`, kể cả khi ba điều
  kiện nền đều `met`), do chưa mã hóa đủ ngoại lệ sửa đổi của TT89; không tái
  sử dụng kết quả tính theo phiên bản cũ.
- Phạm vi mô phỏng loại trừ quyết định tốt nghiệp lớp 12 và các trường hợp cần
  điều chỉnh riêng nếu hồ sơ không chứa đủ căn cứ; cán bộ xử lý ngoại lệ.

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
