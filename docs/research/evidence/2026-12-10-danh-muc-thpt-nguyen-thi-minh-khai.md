# Danh mục rà soát và bảng nguồn thiếu — THPT Nguyễn Thị Minh Khai (10/12/2026)

Báo cáo rà soát theo Mục 1 của [kế hoạch chuyển corpus](../../superpowers/plans/2026-12-09-chuyen-corpus-sang-thpt-nguyen-thi-minh-khai.md). Bản manifest cũ của THPT Nguyễn Thượng Hiền (22 nguồn, khóa ngày 05/11/2026) được lưu đối chiếu nguyên trạng tại [2026-11-05-manifest-thpt-nth-archive.json](./2026-11-05-manifest-thpt-nth-archive.json).

Đợt đầu rà 26 nguồn. Đợt bổ sung cùng ngày đưa Nội quy học sinh `THPT-NTMK-16` và Điều lệ trường phổ thông `MOET-15-2026` vào manifest, nâng tổng số lên 28. [Sổ nguồn hiện hành](../source-register.csv)

## 1. Bảng quyết định rà soát nguồn (22 ứng viên cổng trường + 10 văn bản Bộ/Quốc hội giữ lại)

Ghi chú kỹ thuật:
- Các bài đăng dạng `/ct/...` hoặc `/ctmb/...` trên `thptnguyenthiminhkhai.hcm.edu.vn` sinh token `/tai/...` thay đổi theo từng lượt GET (`TAI_STABLE=false`), nên `officialUrl`/`landingUrl` giữ URL bài đăng ổn định và `documentUrl` để `null`. Bản PDF trong `data/corpus/originals/` được tải trực tiếp từ liên kết `urlgoc` của trang gốc và đối chiếu SHA-256 bằng `Get-FileHash`.
- Các tệp có chữ trên `filethpt.hcm.shieldix.app` và `filethpt.hcm.shieldixcloud.com` có URL tệp trực tiếp ổn định.
- Quyền lưu bản gốc: toàn bộ 16 PDF chọn vào manifest thuộc nhóm văn bản hành chính/quy phạm pháp luật công khai theo khoản 2 Điều 15 Văn bản hợp nhất 155/VBHN-VPQH (`LAW-IP-2025`), không sao chép giao diện web.

### 1.1 Nguồn THPT Nguyễn Thị Minh Khai và Sở GDĐT TP.HCM (16 nguồn đưa vào `manifest.json`)

| Mã nguồn | Lô | Cơ quan ban hành | Tiêu đề | Trang | Byte | SHA-256 | Mốc hiệu lực / Năm học | Thay thế | Trang dẫn tra cứu | Quyết định & Lý do |
| --- | --- | --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| `THPT-NTMK-01` | A | THPT Nguyễn Thị Minh Khai | Quy chế kiểm tra, đánh giá học sinh từ năm học 2025–2026 | 17 | 963,452 | `73fae91819951696b776bf738596303df174ee386e95c5477be5b61a46b0e13e` | Từ 2025–2026 (bản đăng chưa điền số QĐ/ngày ký; đăng 22/10/2025) | `Quy chế kiểm tra, đánh giá 2023–2024` | Tr. 7–8 (đánh giá TX, bổ sung, rèn luyện hè), Tr. 14–15 (nhập điểm, phúc khảo ≤ 7 ngày), Tr. 17 (SĐĐT) | `include` — Nguồn trường chính về kiểm tra, đánh giá, rèn luyện hè và phúc khảo; trích xuất 48 chunk sạch. |
| `THPT-NTMK-02` | A | THPT Nguyễn Thị Minh Khai | Kế hoạch tổ chức ôn tập, kiểm tra, đánh giá các môn học chuyển đổi năm học 2026–2027 | 2 | 808,823 | `dfeffb0fee1ad0aa51a9dfd581bc9f14fd90d922080c21a75347040be58ed6a0` | Năm học 2026–2027 (đăng 05/08/2026; URL bài ổn định, `/tai/` theo phiên) | — | Tr. 1 (Mục I–II: đối tượng chuyển đổi môn/cụm chuyên đề), Tr. 2 (hạn nộp đơn 16g00 04/08/2026 tại phòng Học vụ, thi 14/08/2026, công bố 17/08/2026) | `include` — Có đủ mốc ngày và nơi nộp hồ sơ chuyển đổi môn năm 2026–2027; trích xuất 3 chunk. |
| `HCM-TRANSFER-2025` | A | Sở Giáo dục và Đào tạo TP.HCM *(trường đăng lại)* | Hướng dẫn thực hiện hồ sơ, thủ tục chuyển trường, xin học lại, bảo lưu kết quả học tập học sinh phổ thông từ năm học 2025–2026 | 8 | 794,334 | `3caea929782bf2b388d164b775869a7fde9440f111e535985b0eb327d340b9e3` | Từ 2025–2026 (công văn Sở GDĐT, đăng 19/09/2025) | — | Tr. 3–4 (Mục II.1–II.2: hồ sơ/thủ tục chuyển trường THPT đến/đi TP.HCM), Tr. 6–7 (bảo lưu theo từng năm học, nộp trực tuyến `chuyentruong.hcm.edu.vn`) | `include` — Cơ quan ban hành là Sở GDĐT TP.HCM; giải quyết đầy đủ nhóm chuyển trường, học lại, bảo lưu; 19 chunk. |
| `THPT-NTMK-03` | B | THPT Nguyễn Thị Minh Khai | Kế hoạch giáo dục nhà trường năm học 2026–2027 | 18 | 1,006,435 | `dd748d903734997afd838a2a3335e97fb7295359ae83da3660d88d9622179b82` | Năm học 2026–2027 (bản bổ sung lần 3 ngày 16/11/2026; đăng 17/11/2026) | — | Tr. 4–5 (Mục II.1: SGK Kết nối tri thức, 6 môn bắt buộc, kiểm tra/đánh giá theo TT22), Tr. 6 (tư vấn chọn tổ hợp môn khối 10) | `include` — Tài liệu chương trình học trọng tâm 2026–2027; 39 chunk. |
| `THPT-NTMK-04` | B | THPT Nguyễn Thị Minh Khai | Kế hoạch tổ chức dạy học 2 buổi/ngày năm học 2026–2027 | 14 | 1,007,691 | `610d1f2c6bc56d019c2140dc125d4cb3f3f87b12b4a2a2a313b8df487e9d7194` | Năm học 2026–2027 (Kế hoạch 522/KH-NTMK ngày 29/10/2026; đăng 29/10/2026) | — | Tr. 3–4 (cơ sở vật chất 52 phòng học, bán trú ~1.200 HS, nội dung buổi 1–2), Tr. 12–14 (danh sách 68 GV tham gia) | `include` — Bao phủ tổ chức dạy học 2 buổi/ngày; 32 chunk. Không chứa hồ sơ học sinh. |
| `THPT-NTMK-05` | B | THPT Nguyễn Thị Minh Khai | Quy chế chuyên môn năm học 2025–2026 | 21 | 838,691 | `f3d211f746500085c5302522ff161910b66f6892595a6a1d1b082d7e13c84ffb` | Năm học 2025–2026 (`historical`; đăng 22/10/2025) | `Quy chế chuyên môn 2023–2024` | Tr. 2–5 (Chương I–II, hồ sơ quản lý học sinh và GV), Tr. 8 (Điều 6) | `include` — Đánh dấu `historical` cho năm học 2025–2026 vì chưa có bản thay thế 2026–2027; 52 chunk. |
| `THPT-NTMK-06` | B | THPT Nguyễn Thị Minh Khai | Thông báo về xác nhận nhập học trực tuyến của học sinh trúng tuyển lớp 10 theo Đề án 5695 (Tích hợp) và nộp hồ sơ của học sinh được tuyển thẳng năm học 2026–2027 | 1 | 643,763 | `6e78264094f0010c0dc59d4897186682608974ab28ec22d96fe03ce059332f94` | Tuyển sinh lớp 10 năm học 2026–2027 (đăng 20/06/2026) | — | Tr. 1 (điểm chuẩn Đề án 5695 NV1 34,25 / NV2 35,25 / NV3 35,50; xác nhận `ts10.hcm.edu.vn` trước 16g00 23/06/2026; nộp tuyển thẳng 21/06/2026 tại 275 Điện Biên Phủ) | `include` — Bổ sung nguồn tuyển sinh lớp 10 2026–2027 có lớp chữ sạch (2 chunk) thay cho bản scan Lịch tuyển sinh. |
| `THPT-NTMK-07` | B | THPT Nguyễn Thị Minh Khai | Thông báo Lịch tuyển sinh lớp 10 năm học 2026–2027 | 1 | 641,266 | `65321aaf71c0a8e4fb12e35eb1b884c65a4e356d42271ddf5426949283a805e4` | Tuyển sinh lớp 10 năm học 2026–2027 (đăng 01/07/2026) | — | Tr. 1 (PDF ảnh scan 0 ký tự) | `reference_only` — Bản scan 0 ký tự (`NO_TEXT`), không nhập T04/T05 nguyên trạng; giữ URL gốc để đối chiếu. |
| `THPT-NTMK-08` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch tổ chức Chương trình Hướng nghiệp – Tuyển sinh năm học 2026–2027 | 8 | 938,517 | `7acdf25b11c68730d2855d5b40d39c42ad64cb041f5f0acf7ea81ebf9a668fca` | Năm học 2026–2027 (đăng 27/08/2026) | — | Tr. 2–4 (Mục II–IV: đối tượng, nội dung hướng nghiệp và chuẩn bị) | `include` — 17 chunk sạch, bổ sung chủ đề hướng nghiệp. |
| `THPT-NTMK-09` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch triển khai thực hiện chính sách miễn phí sách giáo khoa năm học 2026–2027 | 8 | 758,475 | `65d115a8c176a5a436c6e675a79a51643614beac6838bc9bc62f480db2e84eaf` | Năm học 2026–2027 (đăng 08/09/2026) | — | Tr. 2–3 (Mục II–III: đối tượng, quy trình mượn/thu hồi SGK miễn phí) | `include` — 20 chunk sạch, hỗ trợ chính sách SGK 2026–2027. |
| `THPT-NTMK-10` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch triển khai thực hiện nhiệm vụ công tác học sinh năm học 2026–2027 | 21 | 1,003,842 | `a08841900411bdade35cef218c73c70f4e6417d4655460ce7d5629994bd8dbc8` | Năm học 2026–2027 (đăng 03/11/2026) | — | Tr. 2–4 (Mục II–III: chỉ tiêu, giải pháp công tác học sinh), Tr. 14–16 (tiến độ) | `include` — 56 chunk sạch, mở rộng bao phủ công tác học sinh. |
| `THPT-NTMK-11` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch phối hợp bảo đảm an toàn trường học; phòng, chống bạo lực học đường năm học 2026–2027 | 10 | 804,981 | `229520535348f62954708bb85e687bf2edd15ed95591227c798dba2a4f59ea0f` | Năm học 2026–2027 (đăng 03/11/2026) | — | Tr. 2–7 (Mục II–III: chỉ tiêu, biện pháp an toàn trường học) | `include` — 25 chunk sạch, hỗ trợ an toàn trường học. |
| `THPT-NTMK-12` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch tổ chức hoạt động câu lạc bộ, đội nhóm năm học 2026–2027 | 7 | 772,013 | `633b5537a2485d568395378c7a62740035b0a5a347c71bdba7f2d527e8226eec` | Năm học 2026–2027 (đăng 03/11/2026) | — | Tr. 2–4 (Mục II–III: nguyên tắc tự nguyện, không quy đổi điểm môn học, quy trình phê duyệt CLB) | `include` — 15 chunk sạch, hỗ trợ câu hỏi ngoại khóa/CLB. |
| `THPT-NTMK-13` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch tuyên truyền và thực hiện chính sách bảo hiểm y tế học sinh năm học 2026–2027 | 5 | 805,311 | `e9891099266ca815e1aebb7f72bcddcdeede36f343ffba8f0a84bbc16682ff81` | Năm học 2026–2027 (đăng 09/09/2026) | — | Tr. 2–3 (Mục II–III: chỉ tiêu 100% BHYT, nội dung hỗ trợ HS khó khăn) | `include` — 10 chunk sạch, hỗ trợ câu hỏi BHYT học sinh. |
| `THPT-NTMK-14` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch triển khai Chương trình Sức khỏe học đường giai đoạn 2026–2035 | 10 | 1,878,571 | `a664fce03c5813f471d60ca28fc6b6abfa1f8d2f286604e97089200717d221e6` | Giai đoạn 2026–2035 (đăng 03/11/2026) | — | Tr. 2–6 (Mục II–IV: phạm vi khám sàng lọc, tư vấn sức khỏe học đường) | `include` — 24 chunk sạch, nằm trong ngưỡng 10 MiB. |
| `THPT-NTMK-15` | C | THPT Nguyễn Thị Minh Khai | Kế hoạch kiểm tra, đánh giá cuối học kỳ II năm học 2025–2026 | 10 | 798,618 | `6b29caf40d026fcdf65871588090fb0d737c23916d3258720be7c46bacab98ec` | Học kỳ II năm học 2025–2026 (`historical`; ký dự thảo ngày 08/04/2026; đăng 09/04/2026) | — | Tr. 2 (đề riêng HS hòa nhập theo CV 1473), Tr. 4 (lịch phát bài 07–08/05/2026, phúc khảo từ chiều 08/05/2026), Tr. 5 (Phụ lục 1: thời lượng và cấu trúc đề theo khối/môn) | `include` — Nguồn lịch sử có năm áp dụng rõ (HKII 2025–2026) cho ca kiểm tra phân biệt mốc năm học; 21 chunk. |

### 1.2 Các ứng viên cổng trường bị loại (`exclude`)

| Tài liệu khảo sát | SHA-256 | Lý do loại (`exclude`) |
| --- | --- | --- |
| Hội thao cấp trường năm học 2026–2027 | `263cb27546e2c275ece539fe78a99267fbed7c61a8ac857f4f4d9f22e25d613a` | Thể lệ thi đấu thể thao (bóng rổ, cầu lông, bóng chuyền), ngoài phạm vi tư vấn học vụ. |
| Quy chế chuyên môn 2023–2024 | `b366508dffb8d731d9503c4d327d69ad73a94f964aa39640b35eb4f6b0ceb01f` | 10.680.337 byte (> ngưỡng 10 MiB của T04), đã bị `THPT-NTMK-05` thay thế, bản scan OCR nhiều lỗi chính tả. |
| Quy chế kiểm tra, đánh giá 2023–2024 | `625d17d60c0f2941b386aef55458324f8d1c136ea5a236bc6614b07c47901ba2` | Đã bị `THPT-NTMK-01` thay thế; bản scan OCR nhiễu chữ. |
| Thời lượng môn học 2023–2024 | `99bdb5b1e5aef30e3f19d4e76c55b572d7ef7e60c20f5077a6cd61eb23057ac5` | Bảng scan thời khóa biểu/thời lượng năm cũ, lớp OCR vỡ cột nghiêm trọng. |
| Sổ theo dõi và đánh giá điện tử 2023–2024 | `daf6fad2b1fc3cde82c75d70426ee32a70b85b31413c66ef4fc2c75d9d165871` | Bản scan cũ 2023–2024, OCR sai dấu tiếng Việt nhiều, quy định Vietschool đã có ở `THPT-NTMK-01`/`05`. |
| Số cột điểm trong một học kỳ 2023–2024 | `edf756316180bf385e8f15c238dc01fae4a94d1f3d1f1df9b5cbf05514cc2b7e` | Bảng scan ma trận cột điểm năm 2023–2024, OCR mất cấu trúc bảng. |
| Các bài đăng danh sách học sinh trúng tuyển / xếp lớp / Tích hợp 2026–2027 (`568761`, `568785`, `571455`) | — | Chứa họ tên/thông tin học sinh thật; vi phạm chính sách `realPersonalDataAllowed: false`. |

### 1.3 Văn bản Bộ GDĐT và Quốc hội giữ lại (10 nguồn)

Giữ nguyên 10 nguồn cấp trên trong `manifest.json` với cùng mã, URL chính thức và SHA-256:
- Nhập chỉ mục T05/T12 (7 PDF ≤ 10 MiB, có lớp chữ): `MOET-22-2021`, `MOET-89-2026`, `MOET-13-2026`, `MOET-32-2020`, `MOET-19-2025`, `LAW-EDUCATION-2019`, `MOET-10-2025`.
- Chỉ giữ trong manifest/catalogue (`reference_only`, không nhập T05): `MOET-24-2024` (24,8 MB > 10 MiB), `MOET-GUIDANCE-2025` (HTML hạn chế phân phối lại), `LAW-IP-2025` (căn cứ pháp lý lưu trữ bản gốc).
- Loại `HCM-DIGITAL-2025` và 11 mã `THPT-NTH-01..11` khỏi manifest đang hoạt động vì URL gắn miền trường Nguyễn Thượng Hiền.

## 2. Đối chiếu quy mô với bộ Nguyễn Thượng Hiền

| Chỉ số | Nguyễn Thượng Hiền (05/11/2026) | Nguyễn Thị Minh Khai (10/12/2026) |
| --- | ---: | ---: |
| Tổng số nguồn trong `manifest.json` | 22 | **26** (trong khung 25–30 mục tiêu và 20–40 đặc tả) |
| Nguồn cấp trường | 11 (`THPT-NTH-01..11`) | **15** (`THPT-NTMK-01..15`) |
| Nguồn Sở GDĐT TP.HCM | 1 (`HCM-DIGITAL-2025`) | **1** (`HCM-TRANSFER-2025`) |
| Nguồn Bộ GDĐT / Quốc hội | 10 | **10** |
| Số nguồn trường/Sở có chữ và ≤ 10 MiB để nhập T05 | 11 | **15** (14 NTMK + 1 Sở GDĐT) |
| Chủ đề học vụ có đoạn dẫn trả lời câu hỏi | 2 (nội quy chưa ký + lịch HKI 2025–2026) | **5/5 nhóm ưu tiên** (đánh giá, chuyển môn, chuyển trường/bảo lưu, tuyển sinh 10 Đề án 5695, chương trình & 2 buổi/ngày) |

## 3. Bảng nguồn còn thiếu theo chủ đề

| Chủ đề | Trạng thái nguồn hiện có | Khoảng trống cần ghi nhận | Hướng xử lý trong lab |
| --- | --- | --- | --- |
| Tuyển sinh lớp 10 đại trà 2026–2027 (lịch chi tiết cho toàn bộ thí sinh thường) | Đã có `THPT-NTMK-06` (bản text chính thức cho Đề án 5695 Tích hợp và tuyển thẳng) | `THPT-NTMK-07` (*Thông báo Lịch tuyển sinh lớp 10*) là PDF scan ảnh 0 ký tự (`NO_TEXT`); chưa tìm thấy bản text đại trà trên cổng trường | Giữ `THPT-NTMK-07` ở trạng thái `reference_only`; chỉ trả lời điểm chuẩn/mốc nhập học Tích hợp & tuyển thẳng từ `THPT-NTMK-06`, báo thiếu bằng chứng nếu hỏi lịch nộp hồ sơ đại trà. |
| Nội quy học sinh 2026–2027 | `THPT-NTMK-16` từ [bài đăng ngày 03/09/2026 của trường](https://thptnguyenthiminhkhai.hcm.edu.vn/ban-giam-hieu/noi-quy-hoc-sinh-nam-hoc-2026-2027/ct/74364/576524) | Bản scan gốc 6 trang có dấu trường, thiếu lớp chữ. Bản lập chỉ mục bổ sung OCR tiếng Việt, đã đối chiếu trang và giữ ảnh gốc. | Dẫn `THPT-NTMK-16` cho điều khoản riêng của trường và đúng năm học. |
| Điều lệ chung về nhiệm vụ, ứng xử và trang phục | `MOET-15-2026` từ [Công báo số 244](https://congbao.chinhphu.vn/van-ban/thong-tu-so-15-2026-tt-bgddt-469365/64280.htm) | Thông tư 15/2026 thay thế Thông tư 32/2020 từ 10/05/2026. Bản scan `MOET-32-2020` lỗi `NO_TEXT`, chỉ giữ để đối chiếu lịch sử. | Dẫn `MOET-15-2026`, Điều 32 hoặc 38, cho câu hỏi điều lệ chung. Dẫn nội quy trường khi hỏi lịch mặc đồng phục hoặc yêu cầu riêng của Minh Khai. |
| Quy chế chuyên môn 2026–2027 & Lịch kiểm tra HK 2026–2027 | Có `THPT-NTMK-05` (2025–2026) và `THPT-NTMK-15` (HKII 2025–2026) | Chưa có bản ban hành mới riêng cho năm 2026–2027 | Đánh dấu cả hai là `historical`; chỉ dùng cho câu hỏi mốc 2025–2026, không tự suy diễn sang lịch kiểm tra 2026–2027. |
| Số hiệu văn bản và ngày ký của một số quyết định trường | `THPT-NTMK-01`, `02`, `05`, `08..14`, `HCM-TRANSFER-2025` có bản word xuất PDF để trống số văn bản/ngày ký | Thiếu ngày ký chính thức trong phần đầu văn bản (chỉ rõ năm học áp dụng và ngày đăng cổng trường) | Đặt `effective.status = "unconfirmed"` (hoặc `"historical"` với `05`, `15`) và ghi rõ giới hạn này trong `limitations`. |

## 4. Kiểm tra riêng tư và quyền gửi tới nhà cung cấp embedding (T05)

- **Dữ liệu cá nhân học sinh:** Không có danh sách học sinh, ngày sinh, số điện thoại cá nhân hoặc điểm số học sinh thật trong 16 PDF chọn vào manifest (3 bài đăng danh sách học sinh trúng tuyển/xếp lớp đã bị loại ngay ở bước rà). Lưu ý `THPT-NTMK-04` (trang 12–14) có danh sách 68 giáo viên tham gia dạy 2 buổi/ngày kèm trình độ chuyên môn và `THPT-NTMK-15` (trang 3) có 1 địa chỉ email công vụ phục vụ nộp đề kiểm tra của tổ chuyên môn; cả hai thuộc văn bản công khai hành chính của trường.
- **Quyền sử dụng và gửi tới OpenAI gateway:** Căn cứ quyết định hiện hành ngày 26/11/2026 (OpenAI-compatible `OPENAI_BASE_URL=https://api.shopaikey.com/v1`, embedding `text-embedding-3-small`, 1024 chiều), hệ thống chỉ được phép gửi tài liệu gắn nhãn `accessLevel = "public"` và là văn bản công khai/giả lập. Toàn bộ 15 PDF `include` (14 NTMK + 1 Sở GDĐT) đều được công bố công khai trên cổng thông tin nhà trường/CDN trường và thuộc diện văn bản hành chính theo Điều 15 khoản 2 Luật SHTT (`LAW-IP-2025`), đủ điều kiện lập chỉ mục `public` trong môi trường lab nghiên cứu.
