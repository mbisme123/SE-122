# Sinh test case với AI thật — 01/01/2027

Đo thử của tác vụ 2.4 (mục 1–7) và đợt đo lại sau khi sửa theo review (mục 8). Model `gpt-6-luna` qua cổng tương thích OpenAI, defense profile `B3`. Người chạy và người đọc kết quả là cùng một tác nhân đã viết mã: **đây là tự đọc, không phải đánh giá độc lập**, và không đo tỉ lệ đúng/sai trên toàn bộ.

## 1. Tổng

| Số đo | Giá trị |
|---|---|
| Lượt gọi đã giữ chỗ (kể cả lỗi) | 73 / 120 |
| Trả lời thành công / quá 90 giây / bị bộ chặn chi phí dừng / bị ngắt do máy khởi động lại | 61 / 5 / 4 / 3 |
| Token vào / ra theo cổng báo (lượt thành công) | 157.999 / 138.972 |
| Token vào lớn nhất / ra lớn nhất | 4.596 / 4.331 |
| Token vào thật so với ước lượng trước khi gửi | 0,39–0,64 lần |
| Chi phí theo số cổng báo / tính dè dặt | 0,20 / 0,23 USD |

Trần đã duyệt: 1 USD; mức dừng đặt ra: 0,50 USD. Chi phí tính dè dặt lấy số lớn hơn giữa token ra cổng báo và `token suy nghĩ + ký tự / 2,5`, và tính mức xấu nhất cho lượt không có phản hồi.

## 2. Từng bộ

| Bộ | Đoạn gửi | Yêu cầu | Đã có test case | Test case | Lượt gọi | Thời gian AI trả lời được |
|---|---:|---:|---:|---:|---:|---:|
| `muon-sach.ts` + rules tự do | 1 | 5 | 5 | 20 | 5 | ~1 phút |
| `SRS-DoAn2.docx` + rules mẫu | 9 / 54 | 120 | 89 | 184 | 60 | ~12 phút (thêm ~6 phút chờ lượt quá hạn) |
| SRS thư viện + rules thư viện | 2 / 6 | 6 | 6 | 13 | 3 | ~30 giây |

Kết quả SRS DoAn2 và file code được sinh **trước** lần sửa chỉ dẫn cuối (gửi kèm câu trích, bắt buộc có kết quả quan sát được). Bộ thư viện chạy lại sau lần sửa đó; lần chạy trước sửa ra 4 yêu cầu, 7 test case, trong đó 3 ca ghi kết quả mong đợi là "không thể xác định".

## 3. Yêu cầu chưa có test case (SRS DoAn2)

Không có yêu cầu nào bị bỏ chọn hoặc cách ly.

| Lý do | Sau lượt sinh đầu | Sau khi thử lại |
|---|---:|---:|
| Lô lỗi (quá hạn hoặc bộ chặn) | 24 | 0 |
| Hết 60 lượt của một lượt chạy | 0 | 23 |
| Lô đã xong nhưng AI không trả | 20 | 7 |
| Lô đã xong nhưng mọi ca bị loại | 18 | 1 |
| **Tổng** | **62** | **31** |

Hai dòng giữa là lỗi đã xử lý: ứng dụng nay cho sinh lại riêng các yêu cầu đó. Ca bị loại cộng dồn: 57 sai câu trích, 6 quy tắc không tồn tại, 6 thiếu trường, 1 quá số lượng, 1 sai mã yêu cầu. Xem 16 câu trích sai được giữ lại để chẩn đoán: cả 16 là model chép câu yêu cầu đã viết lại thay vì chữ trong tài liệu, vì lượt sinh không được gửi câu trích đã kiểm.

## 4. Lỗi chỉ lộ ra với AI thật, đã sửa

| Đo được | Sửa |
|---|---|
| Ở mức suy luận mặc định, một lô dùng 3.861/4.096 token để suy nghĩ; lô sau quá 90 giây | `reasoning_effort: low`, sau đó `none` |
| Lô tách 8.000 ký tự không trả yêu cầu nào cho 6/9 mục | Lô tách 4.000 ký tự |
| 120 yêu cầu × 2 mỗi lượt cần 60 lượt, quá trần còn lại | 3 yêu cầu mỗi lượt sinh |
| Dùng hết 4.096 token, trả danh sách rỗng, vẫn báo `stop` | Coi là bị cắt, chia đôi lô |
| Yêu cầu bị bỏ sót không thử lại được | Sinh lại cho yêu cầu chưa có test case |
| Khoảng 1/5 số ca bị loại vì sai câu trích | Gửi kèm câu trích đã kiểm |
| Một ca "TEST / TEST" được nhận | Loại ca có kết quả mong đợi chỉ lặp tên |

Lượt quá 90 giây dồn vào hai khoảng thời gian cổng chậm (có lượt chỉ ~50 token/giây). Hơn 30 lượt sinh cùng cỡ lô ngay sau đó mất 3–21 giây, kể cả lượt ra 4.331 token, nên không đổi cỡ lô sinh hay thời gian chờ.

## 5. Đọc kết quả SRS DoAn2

Mã dưới đây bỏ tiền tố `TC-`.

**Dùng được.** Giới hạn 20 lần xem trước thử đủ lần 20 và 21 (`PHIEU-TU-VAN-021`, `-022`); CSV 100 dòng, 101 dòng và 64 KiB + 1 byte (`NHAP-SUA-VA-HUY-DIEM-028` đến `-030`); ZIP 26 MiB (`NHAP-HO-SO-HANG-LOAT-006`); bốn trường OIDC sai lần lượt (`DANG-NHAP-VA-DANG-XUAT-007` đến `-010`). Bộ thư viện: trả trễ 51 ngày vẫn phạt 100.000 đồng (`LIB-YC-006-002`).

**Sai rõ.**

| Ca | Sai |
|---|---|
| `NHAP-SUA-VA-HUY-DIEM-003` | (8 + 7 + 3×8 + 5×9) / 10 = 8,40, ca ghi 8,60 |
| `NHAP-SUA-VA-HUY-DIEM-010` | Trung bình của 6,80 và năm điểm 5,00 là 5,30, ca ghi 6,83 |
| `KIEM-TRA-DIEU-KIEN-HOC-VU-026` | Học sinh lớp 12 phải ra "chưa đủ dữ liệu", ca ghi "chưa đạt" |
| `DANG-NHAP-VA-DANG-XUAT-017` | "MatKhauC123!" được ghi là 8 ký tự, thật ra 12 |
| `DANG-NHAP-VA-DANG-XUAT-050` | Kết quả mong đợi là một câu chép từ file rules |
| `KIEM-TRA-DIEU-KIEN-HOC-VU-017`, `-019` | Bịa điểm rèn luyện 85 và thời gian nghỉ "9 tháng 10 ngày" |
| `PHIEU-TU-VAN-001` | Tên, bước, kết quả đều là "TEST" (nay bị loại) |

**Module đã loại vẫn lọt vào** qua quy tắc dùng chung: `QUY-TAC-VA-PHAN-QUYEN-DUNG-CHU-002`, `-003`, `-013` thử trang hỏi đáp và lập chỉ mục tài liệu, dù rules ghi không viết cho hai module này.

**Thiếu.** Không có ca kiểm chính giới hạn phiên 30 phút không hoạt động (chỉ có ca đăng xuất lấy phiên đã hết hạn làm điều kiện), và không có ca cho giới hạn điểm 0–10 với 2 chữ số thập phân (chỉ có 10,01 và −0,1 nằm trong ca của yêu cầu khác), dù rules nhắc đích danh cả hai.

**Kỹ thuật.** Đủ sáu loại (phân vùng 45, use case 43, biên 34, đoán lỗi 26, bảng quyết định 26, chuyển trạng thái 10), nhưng nhãn không luôn đúng: nhiều ca "bảng quyết định" chỉ đổi một điều kiện. File code chỉ ra nhãn "biên".

## 6. Vì sao 120 yêu cầu thay vì khoảng 30

Số 30 trong kế hoạch là giả định, không đo. Chín mục được chọn (khoảng 12.000 ký tự) thật sự dày quy tắc, nhưng cách tách còn vụn và trùng:

- Mỗi bước của luồng chính thành một yêu cầu, kể cả bước chỉ hiển thị ("Học sinh thấy phiếu đã gửi", "Giáo viên thấy điểm và tổng kết mới").
- Bảng quy tắc 3.2, ma trận 4.1, mục "Kết quả" và "Nghiệm thu" lặp lại luồng của use case: ngưỡng 45 buổi, sau 01/12/2026, tự khai `role=staff`, gửi lặp cùng khóa đều xuất hiện hai lần trở lên.

Ước theo cách đọc: còn khoảng 75–80 hành vi khác nhau. **Đề xuất, chưa làm:** chỉ dẫn tách gộp mỗi luồng (chính hoặc phụ) và mỗi dòng quy tắc thành một yêu cầu, không tách bước hiển thị; gộp dòng "Nghiệm thu" vào yêu cầu tương ứng; gắn cờ yêu cầu gần trùng ở bước duyệt để người dùng bỏ chọn. Cần đo lại bằng AI thật.

## 7. Chưa kiểm

- Chưa có người chấm độc lập; chưa đo tỉ lệ đúng.
- SRS DoAn2 đủ chưa chạy lại với chỉ dẫn cuối (mục 8 chỉ chạy các module chính).
- Chưa thử câu lệnh ẩn với AI thật, chưa so B0–B3.
- Chưa xác nhận giá và hóa đơn thật của nhà cung cấp.

## 8. Đo lại sau khi sửa

Đề xuất ở mục 6 đã làm, cùng với: danh sách rule còn thiếu và sinh bổ sung, kiểm lại phép tính bằng mã, cảnh báo chép câu rule, bỏ chọn sẵn module đã loại. Cùng người viết mã tự đọc, **không phải đánh giá độc lập**.

### 8.1. Lượt gọi và chi phí

| Số đo | Đợt này | Cộng dồn hai đợt |
|---|---:|---:|
| Lượt gọi đã giữ chỗ | 35 (cả 35 trả lời được) | 108 / 120, còn 12 |
| Token vào / ra | 115.352 / 82.740 | 273.351 / 221.712 |
| Chi phí tính dè dặt | ~0,11 USD | 0,34 USD (mức dừng 0,50) |
| Thời gian AI trả lời | 7,4 phút | 31,6 phút |

Token vào lớn nhất 4.556; ra lớn nhất 4.096, tức vẫn có câu trả lời bị cắt ở trần.

### 8.2. Trước và sau, cùng đoạn tài liệu

"Trước" lấy từ lượt chạy SRS DoAn2 ở mục 2, chỉ tính các yêu cầu thuộc đúng phạm vi đó.

| Phạm vi | | Yêu cầu | Được chọn | Đã có test case | Test case | Ca có phép tính |
|---|---|---:|---:|---:|---:|---:|
| UC-20 | trước | 19 | 19 | 12 | 21 | 0 |
| UC-20 | sau, gồm sinh bổ sung | 13 | 13 | 13 | 31 | 1 |
| 3.2, 4.1, UC-01, 02, 06, 07, 08 | trước | 83 | 83 | 62 | 138 | 0 |
| 3.2, 4.1, UC-01, 02, 06, 07, 08 | sau, đã duyệt tay | 73 | 59 | 56 | 157 | 7 |

- Ca bị loại đợt này: UC-20 không có; phạm vi lớn 5 quá số lượng, 1 sai câu trích. Đợt trước cả lượt chạy mất 71 ca, trong đó 57 sai câu trích; lỗi đó đã sửa **trước** đợt này nên không tính vào mức cải thiện. Số ca bị loại riêng cho từng module của đợt trước không được ghi.
- Duyệt tay phạm vi lớn: chọn lại 5 yêu cầu bị bỏ chọn nhầm (2 do AI xếp vào "Khác", 3 do bị coi là module đã loại), bỏ chọn 9 yêu cầu trùng hoặc ngoài phạm vi. Cờ "gần trùng" báo nhầm 4 dòng ma trận quyền; hai loại báo nhầm sau đó đã sửa, **chưa đo lại**.
- Chưa có test case: 3 yêu cầu (2 do model bỏ sót, 1 do chạm trần tổng lượt của đợt đo). UC-22 (nhập hồ sơ bằng ZIP) không chạy vì hết phần lượt.

### 8.3. Tự tính lại mọi ca có con số tính toán

| Ca | Kết quả |
|---|---|
| UC-20 `…-010`: (8+7+3×6+5×9)/10 = 7,8 | đúng |
| Phạm vi lớn: tổng kết 8,40; điểm học kỳ 7,58 và 9,00; tổng kết 7,80 | đúng |
| Ba ca "chưa đủ sáu môn" (`NHAP-SUA-VA-HUY-DIEM-009` đến `-011`) | kết quả đúng, nhưng dòng "Phép tính" kể thêm môn thứ sáu 5,00 không có trong dữ liệu; **không bị gắn cờ** |
| `QUY-TAC-VA-PHAN-QUYEN-DUNG-CHU-015` | 7,80 đúng nhưng bị gắn "Cần kiểm tra lại số" vì model không ghi phép tính (báo dư) |

Không còn thấy ca tính ra số sai như hai ca 8,60 và 6,83 ở mục 5. Cỡ mẫu nhỏ (8 ca), chưa kết luận được model đã tính đúng.

### 8.4. Đọc kết quả

**Tốt hơn.** Có đủ các mốc rules nêu đích danh mà đợt trước thiếu một phần: phiên 30 phút và 29 phút, 8 giờ và 7 giờ 59 phút (`DANG-NHAP-VA-DANG-XUAT-019` đến `-022`); CSV 100/101 dòng, đúng 64 KiB và 64 KiB + 1 byte, xem trước quá 30 phút (UC-20); điểm 0 và 10,01. UC-20 đủ sáu kỹ thuật, mọi yêu cầu được chọn đều có ca.

**Vẫn sai** (mã bỏ tiền tố `TC-`; đây là những ca thấy khi đọc, không phải danh sách đủ):

| Ca | Sai |
|---|---|
| `KIEM-TRA-DIEU-KIEN-HOC-VU-006` | Tên: ngày 30/11 không cần cán bộ rà soát; kết quả: có |
| `KIEM-TRA-DIEU-KIEN-HOC-VU-014` | Ô số buổi nghỉ trống mà điều kiện nghỉ "đạt" |
| `KIEM-TRA-DIEU-KIEN-HOC-VU-026` | Trước 01/12 không áp chế độ rà soát, kết quả lại ghi có |
| `QUY-TAC-VA-PHAN-QUYEN-DUNG-CHU-018` | Phiên bản hiện tại là 4, kết quả ghi "vẫn là 3" và điểm vẫn 7,00 |
| UC-20 `NHAP-SUA-VA-HUY-DIEM-015` | Giáo viên B đã lưu 8,0, kết quả ghi "không ghi đè điểm 7,5" |
| UC-20 `NHAP-SUA-VA-HUY-DIEM-006` | Câu chữ hỏng ("ô cursaor con nhấp nháy") |
| UC-20 `NHAP-SUA-VA-HUY-DIEM-022`, `-023` | Ca ZIP nằm dưới yêu cầu CSV của UC-20 (ngoài phạm vi; nguyên nhân đã sửa cho lượt mới) |
| UC-20 `NHAP-SUA-VA-HUY-DIEM-030`, `-031` | Bịa màn hình và vai trò liên quan AI, thuộc module đã loại |

**Còn thiếu mốc.** Không có ca nhập đúng điểm 10. Lúc đo, ứng dụng cũng không báo thiếu vì đọc tên lớp "10A1" thành số 10; đã sửa sau đợt đo. Các mốc còn được nêu là thiếu ở phạm vi lớn: NV-03 (0; 2), NV-06 (100; 64), NV-09 (10), NV-12 (25; 50; 250; 100; 30, thuộc UC-22 không chạy).

**Nhận định.** Số yêu cầu vụn giảm và độ phủ tăng rõ trên cùng phạm vi, nên giữ cách mới. Độ đúng của kết quả mong đợi chưa tốt lên tới mức dùng thẳng được: vẫn phải đọc lại từng ca.
