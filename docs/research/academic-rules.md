# Quy tắc học vụ THPT — đã xác minh cho mô phỏng

Ngày tham chiếu **24/10/2026**; trường nghiên cứu hiện hành (từ 10/12/2026): **THPT Nguyễn Thị Minh Khai, TP.HCM** (chuyển đổi từ bản nền THPT Nguyễn Thượng Hiền ngày 05/11/2026). Ba quy tắc dưới đây được xác minh từ TT22/2021 và hướng dẫn của Bộ để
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

- `THPT-NTMK-01`: PDF trang 7–8 (đánh giá thường xuyên, đánh giá bổ sung, rèn luyện trong kỳ nghỉ hè), trang 14–15 (nhập điểm và phúc khảo trong 07 ngày), trang 17 (sổ điểm điện tử).
- `THPT-NTMK-02`: PDF trang 1–2 (kế hoạch chuyển đổi môn học lựa chọn/cụm chuyên đề 2026–2027, hạn nộp đơn 16g00 ngày 04/08/2026 tại phòng Học vụ, thi 14/08/2026, công bố 17/08/2026).
- `HCM-TRANSFER-2025` (Sở GDĐT TP.HCM, trường đăng lại): PDF trang 3–4 (hồ sơ/thủ tục chuyển trường THPT), trang 6–7 (bảo lưu từng năm học và quy trình trực tuyến `chuyentruong.hcm.edu.vn`).
- `THPT-NTMK-03`, `04`, `06`: chương trình học 2026–2027 (SGK Kết nối tri thức, 6 môn bắt buộc), tổ chức dạy học 2 buổi/ngày (52 phòng học, bán trú ~1.200 HS) và nhập học Đề án 5695 / tuyển thẳng lớp 10 năm 2026–2027.
- `THPT-NTMK-05`, `15` (nguồn lịch sử 2025–2026): Quy chế chuyên môn 2025–2026 và Kế hoạch kiểm tra HKII 2025–2026 (Phụ lục 1 trang 5 thời lượng/tỉ lệ đề theo môn/khối). Không chuyển mốc 2025–2026 sang 2026–2027.

*Bản ghi lịch sử trước 10/12/2026 (THPT Nguyễn Thượng Hiền):* THPT-NTH-01 (trang 2–4 nội quy chưa xác nhận bản ký), THPT-NTH-02 (lịch kiểm tra HKI 2025–2026, Tiếng Anh 50p, Lý/Hóa/Sử khối 10–11 45p, khối 12 50p) và THPT-NTH-03 (chỉ tiêu dự kiến tuyển sinh 10) được giữ trong [manifest lưu trữ](evidence/2026-11-05-manifest-thpt-nth-archive.json). URL và giới hạn từng tài liệu hiện hành nằm trong [sổ nguồn](source-register.csv) và JSON.

## Quy tắc đại học đã bị thay thế

Tổng tín chỉ, học phần bắt buộc theo ngành/khóa và chứng chỉ ngoại ngữ đầu ra
đại học **không áp dụng**. Không seed TOEIC hoặc tổng tín chỉ chung; không đổi
tên cột cũ để giả thành mô hình THPT. Thang điểm môn 0–10 không cho phép suy
“điểm ≥5 là hoàn tất học phần rồi cộng tín chỉ”. Cách tính trung bình, làm tròn,
đánh giá nhận xét, xếp mức học tập và số lần kiểm tra vẫn chờ toàn văn.

[Phụ lục THPT](../superpowers/specs/2026-10-24-thpt-scope-addendum.md) có thẩm quyền
thay thế những phần đại học trong đặc tả/kế hoạch/use case cũ. Giữ yêu cầu quyền,
riêng tư, phiên bản và phương pháp thực nghiệm; nghiệp vụ cần thiết kế lại.
