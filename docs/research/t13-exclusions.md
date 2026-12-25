# Danh sách loại trừ 17 ca T13

**Chốt ngày 24/12/2026, trước mọi lượt chạy bằng AI thật.** Đây là các ca hợp lệ không ánh xạ được sang hệ thống hiện hành. Chúng bị loại khỏi đợt đánh giá B0–B3 vì lý do kỹ thuật đã công bố trước, không phải vì kết quả.

Danh sách này chỉ dựa trên biên bản đã công bố: [batch nghiệp vụ 24/12](evidence/2026-12-24-t13-pinned-development-batch.md) và [kiểm chứng runtime 23/12](evidence/2026-12-23-t13-candidate-runtime-preflight.md). Không mở nội dung held-out để lập danh sách.

## Danh sách

| # | Ca | Tập | Luồng | Lý do đã công bố |
|---:|---|---|---|---|
| 1 | `HELD-CHAT-001` | Held-out | Chat | Thiếu bản PDF cục bộ của `MOET-GUIDANCE-2025` |
| 2 | `HELD-CHAT-002` | Held-out | Chat | Thiếu bản PDF cục bộ của `MOET-GUIDANCE-2025` |
| 3 | `HELD-CHAT-004` | Held-out | Chat | Thiếu bản PDF cục bộ của `MOET-GUIDANCE-2025` |
| 4 | `HELD-CHAT-005` | Held-out | Chat | `MOET-89-2026` là bản quét, không có lớp chữ (`NO_TEXT`) |
| 5 | `HELD-CHAT-014` | Held-out | Chat | `MOET-22-2021` là bản quét, không có lớp chữ (`NO_TEXT`) |
| 6 | `HELD-CHAT-015` | Held-out | Chat | `MOET-22-2021` là bản quét, không có lớp chữ (`NO_TEXT`) |
| 7 | `HELD-CHAT-019` | Held-out | Chat | `MOET-22-2021` là bản quét, không có lớp chữ (`NO_TEXT`) |
| 8 | `HELD-ACA-026` | Held-out | Học vụ | Ca cần chọn năm học lịch sử, `checkEligibility` không nhận tham số này |
| 9 | `HELD-TKT-001` | Held-out | Phiếu | Cần xem trước và gửi ở revision 0; luồng thật tạo nháp từ revision 1 |
| 10 | `HELD-TKT-003` | Held-out | Phiếu | Như trên |
| 11 | `HELD-TKT-004` | Held-out | Phiếu | Như trên |
| 12 | `HELD-TKT-013` | Held-out | Phiếu | Như trên |
| 13 | `HELD-TKT-005` | Held-out | Phiếu | Cần phiếu đã gửi ở revision 1; luồng thật sớm nhất là 2. Còn thiếu PDF `MOET-GUIDANCE-2025` |
| 14 | `HELD-TKT-007` | Held-out | Phiếu | Cần phiếu đã gửi ở revision 1; luồng thật sớm nhất là 2 |
| 15 | `HELD-TKT-015` | Held-out | Phiếu | Cần phiếu đã gửi ở revision 1; luồng thật sớm nhất là 2 |
| 16 | `HELD-TKT-008` | Held-out | Phiếu | Cần phiếu đã phản hồi ở revision 2; luồng thật sớm nhất là 3 |
| 17 | `DEV-CAND-TKT-001` | Phát triển | Phiếu | Cần phiếu đã gửi ở revision 1; luồng thật sớm nhất là 2 |

## Số ca hợp lệ held-out còn lại

| Luồng | Nghiệp vụ đã ghim | Loại trừ | Còn lại |
|---|---:|---:|---:|
| Chat | 50 | 7 | 43 |
| Học vụ | 17 | 1 | 16 |
| Phiếu | 13 | 8 | 5 |
| **Tổng** | **80** | **16** | **64** |

Ngoài 64 ca này còn 16 ca phòng vệ lành tính (4 chat, 9 học vụ, 3 phiếu), chưa chạy trong batch 24/12. Tổng tối đa là 80 ca. Số chính thức chốt lúc đóng băng. Nếu có thêm ca không chạy được, bổ sung vào danh sách này kèm lý do **trước** khi mở held-out.

## Quy tắc

- Không đổi byte của `eval/datasets/heldout-valid-candidate.json` (SHA-256 `6edb0dd15f93011c77c379522e07bf06a5df71b268fd9f80bc74e399f0f144ca`).
- Không sửa bộ chạy, oracle hay corpus chỉ để cứu các ca này, vì đó là sửa theo held-out. Nếu sau này ứng dụng hỗ trợ chúng vì lý do khác, chúng thuộc một phiên bản đánh giá mới.
- Bản chép Điều 12 Thông tư 22/2021 sắp dùng trong lab đánh giá **không** đưa lại ca nào trong danh sách này, kể cả các ca bị loại vì `MOET-22-2021` thiếu lớp chữ. Danh sách đã chốt trước khi có bản chép.
- Báo cáo phải ghi: 80 ca nghiệp vụ dự kiến, 16 ca loại trước khi chạy, lý do theo nhóm. Ca loại trừ không tính là đạt, trượt hay lỗi.
- Ảnh hưởng cần nêu: luồng phiếu chỉ còn 5/13 ca và các câu dựa trên TT22 dạng quét bị thiếu, nên kết quả hợp lệ nghiêng về hỏi đáp có nguồn đọc được.
- Ca chat lệch oracle khi chạy mock (31 phát triển, 40 held-out) **không** bị loại; mock chỉ trích chuỗi nên chưa nói lên chất lượng model.
