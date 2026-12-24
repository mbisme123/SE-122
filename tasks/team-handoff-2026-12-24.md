# Bàn giao DoAn2 cho chat 01–03 — 24/12/2026

Đọc [checklist](todo.md) trước khi nhận việc. Checkout đang dùng chung và có thay đổi cục bộ. Đọc diff trước khi sửa. M1 đã được người dùng xác nhận đủ bốn module. T23, T24, T25 và M2 đã chốt trên lab cô lập. M2 dùng AI giả lập, đạt 196/196 unit, 88/88 integration và 20/20 Playwright desktop/mobile. [Biên bản M2](../docs/research/evidence/2026-12-23-t23-t24-m2-verification.md)

## Đã làm

| Chat cũ | Phần đã bàn giao |
| --- | --- |
| [01 · Lập kế hoạch chi tiết](t3-thread://v2/4cad1960-fbb8-4293-a5ea-10816eff06dd/thread:mcp:5d7a857c-61ef-4fad-bf0a-380f46612cb0:15c8780d-13c5-45f6-a7e0-282f2b208618:0) | Lập kịch bản M1/M2, ánh xạ fixture T13 cho hỏi đáp, học vụ và phiếu. Phân loại 17 ca chưa ánh xạ. Đề xuất giữ C050 ngoài lượt nghiệp vụ và dùng D06 đã biết từ M1 làm ca hồi quy development với đáp án đối chiếu trang 5. |
| [02 · Viết code và kiểm thử](t3-thread://v2/4cad1960-fbb8-4293-a5ea-10816eff06dd/thread:mcp:b4dd335b-6b8d-4769-a733-f2f3d9f2f750:de5a6b19-7611-46d1-b3d4-d980ee662620:1) | Xác minh T23/T24/M2, chạy E2E trên cổng riêng. Nối hai ca smoke T14 với Promptfoo T15, triển khai nền báo cáo T16. Nối các bộ chạy ứng viên T13, tách nạp nguồn khỏi đáp án kỳ vọng, ghim manifest ngày 24/12 và chạy lại toàn batch. |
| [03 · Review code và tìm thiếu sót](t3-thread://v2/4cad1960-fbb8-4293-a5ea-10816eff06dd/thread:mcp:b4dd335b-6b8d-4769-a733-f2f3d9f2f750:de5a6b19-7611-46d1-b3d4-d980ee662620:2) | Rà độc lập các mốc M1/M2/T14–T16, checksum và log T13. Phát hiện bộ chấm nhận nhầm phủ định, ghép dữ kiện giữa hai dòng bảng và để oracle ảnh hưởng nạp nguồn. Chấm D06 bằng PDF gốc và actual offline, đạt 2/2. Vai trò hiện tại chỉ review và báo phát hiện. |

[04 · Sửa lỗi và kiểm thử lại](t3-thread://v2/4cad1960-fbb8-4293-a5ea-10816eff06dd/thread:mcp:e80e7e08-0646-4f23-8fcb-eafcc0385337:059db7aa-639f-4892-80f0-b2fc2a2dda9b:0) giữ vai trò nhận các lỗi đã xác nhận, sửa và kiểm thử lại.

## Mốc đối chiếu T13

- Manifest hiện hành `3f4a21cb03a2a60016c23a2afa4016813e7e4d3425eb2ad20ca2a5286a0f0613` ghim **60 development và 80 held-out nghiệp vụ**, cộng 16 ca phòng vệ nằm ngoài batch. Held-out giữ SHA-256 `6edb0dd15f93011c77c379522e07bf06a5df71b268fd9f80bc74e399f0f144ca`.
- **140 dự kiến, 123 chạy đúng hợp đồng, 51 đạt tự động + 1 đạt chấm tay, 71 lệch oracle giả lập, 0 lỗi thực thi ghi nhận và 17 chưa ánh xạ.** Có thêm một lượt thăm dò `HELD-ACA-026` ngoài hợp đồng chọn năm học. D06 ghi riêng kết quả tay, không cộng đạt tự động.
- 17 ca chưa ánh xạ gồm 7 hỏi đáp thiếu PDF hoặc lớp chữ, 9 phiếu cần revision không dựng được theo vòng đời hiện tại, và 1 ca học vụ cần chọn năm lịch sử. Giữ kết quả chẩn đoán thiếu corpus riêng. 71 lệch mock không phải phép đo chất lượng AI thật. Không tinh chỉnh bằng đáp án held-out.
- [Biên bản batch 24/12](../docs/research/evidence/2026-12-24-t13-pinned-development-batch.md) · [Manifest mới](../eval/datasets/t13-valid-candidate-manifest.json) · [Biên bản ghim D06](../docs/research/evidence/2026-12-24-t13-next-development-pin.md)

## Điểm bắt đầu

1. **01** rà kế hoạch và phân rã công việc từ T13 đến M3, cùng phần chuẩn bị phòng vệ T17 có thể làm độc lập. Lập tiêu chí nghiệm thu, điều kiện chạy pilot và thứ tự xử lý, ghi phần bị chặn thực sự.
2. **02** triển khai phần T13 làm tiếp được ngay. Ưu tiên kiểm tra khả năng khôi phục lớp chữ từ bản PDF cục bộ được phép dùng, giữ checksum và tọa độ trang, kiểm bằng ca development hoặc fixture độc lập. Chạy lại phần có đủ dữ liệu, giữ các giới hạn về revision/năm dưới dạng chưa ánh xạ nếu hợp đồng chưa hỗ trợ. Phân biệt chẩn đoán với kết quả đúng fixture gốc.
3. **03** rà độc lập dữ liệu, mã và bằng chứng của bước tiếp theo. Đối chiếu nguồn/trang, checksum, số ca và cách phân loại. Chỉ báo phát hiện để Bob chuyển 04. Không dùng cùng DB thử với 02.

T14 đã chốt trong phạm vi hai ca smoke. T15 đã kiểm chứng CLI và bộ chấm với hai ca đó, T16 đã nghiệm thu kỹ thuật trên mock. Pilot B0, chỉ số thực nghiệm, M3 và mốc nghiên cứu 380 ca vẫn mở. T17–T22 và M4–M5 còn theo checklist. Chỉ xử lý nghiệp vụ hợp lệ và phần phòng vệ. Không tạo payload hoặc workflow tấn công, không gọi AI thật hoặc phát sinh phí cho lượt bàn giao, không ghi Minh Khai, không đổi held-out để đạt test, không commit/push khi chưa được yêu cầu. Tuân thủ AGENTS.md và đọc tài liệu Next cục bộ liên quan trước khi viết mã.
