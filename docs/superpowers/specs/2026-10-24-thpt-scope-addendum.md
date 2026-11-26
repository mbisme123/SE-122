# Phụ lục có thẩm quyền: chuyển phạm vi sang THPT

**Ngày 24/10/2026; ưu tiên hơn các phần nghiệp vụ đại học trong đặc tả v0.5,
kế hoạch 14 tuần, use case và sơ đồ cũ khi có mâu thuẫn.** Người dùng xác nhận
cấp học THPT. Người triển khai chọn **THPT Nguyễn Thượng Hiền, TP.HCM** làm
trường tham khảo; không có xác nhận hoặc hợp tác của trường.

## Phần thay thế và phần giữ lại

Tín chỉ tích lũy, học phần bắt buộc theo ngành/khóa, chuẩn ngoại ngữ đầu ra và
phép suy “điểm ≥5 → qua học phần → cộng tín chỉ” **bị thay thế, không triển khai**.
Các đoạn nghiệp vụ đại học trong phần 4, FR/schema/fixture/use case liên quan và
T07/T08/T24 chỉ còn là lịch sử thiết kế, không là tiêu chí có thể thực thi.
Thuật ngữ “sinh viên/học phần/ngành/khóa” ở những phần cũ mô tả mô hình đại học
đã bị thay thế; nội dung mới dùng “học sinh/môn học/khối/năm học”. Không thay
toàn bộ từ ngữ để giả rằng schema cũ đã phù hợp THPT.

Giữ kiến trúc Next.js/TypeScript strict/PostgreSQL/Chroma, hai vai trò
`student`/`staff`, dữ liệu giả lập, quyền sở hữu, riêng tư, phiên bản, revision,
giao dịch, idempotency, cô lập phiên, xác nhận gửi/công bố và giới hạn LLM.
Giữ mục tiêu thực nghiệm B0–B3, chia development/held-out, oracle và ghi chi phí;
điều chỉnh nội dung fixture/rubric khi mô hình THPT được chốt.

> **Cập nhật 26/11/2026 (đồng bộ T01/T07):** Mô tả `reference_only` bên dưới ghi nhận trạng thái ban đầu ngày 24/10/2026. Từ T01 (06/11/2026), ba quy tắc lớp 10–11 trong `data/academic-references.json` và `docs/research/academic-rules.md` đã được xác minh cho mô phỏng (`verified_for_simulation`) theo TT22/2021 và hướng dẫn Bộ GDĐT 11/11/2025 (hiệu lực nền 05/09/2021, chỉ áp dụng cho hồ sơ giả lập, không phải phê duyệt của trường). TT89/2026 có hiệu lực từ 01/12/2026 chưa được xác minh đầy đủ mọi ngoại lệ nên trong T07/T08 đóng vai trò cổng chặn `requires_staff_review = true`.

## Phạm vi tham khảo hiện tại

[JSON nguồn/quy tắc](../../../data/academic-references.json) giữ tám hồ sơ khởi
đầu; [quy tắc ứng viên](../../research/academic-rules.md) giới hạn lớp 10–11:
kết quả học tập cả năm từ Đạt, rèn luyện cả năm từ Đạt và nghỉ không quá 45 buổi.
Căn cứ là hướng dẫn Bộ dẫn khoản 1 Điều 12 TT22/2021. Chưa xác nhận toàn văn,
sửa đổi/ngoại lệ hoặc được cán bộ phê duyệt; cả ba là `reference_only`.
Không tự phân loại từ điểm môn học và không làm kết luận tốt nghiệp lớp 12.
TT89 hiệu lực 01/12/2026 còn tương lai tại ngày tham chiếu.

## Thiết kế lại bắt buộc trước T07/T08/T24

- Xác định trường, học sinh giả lập, lớp/khối, năm học, học kỳ, môn, thời điểm
  chốt, kết quả học tập/rèn luyện cả năm và số buổi nghỉ trong mô hình có phiên bản.
- Phân biệt điểm số, nhận xét, mức kết quả năm, kết quả trước/sau đánh giá lại
  và rèn luyện hè. Xác minh cách tính/đếm, làm tròn và ngoại lệ từ toàn văn;
  chưa chọn schema/kiểu cột/migration ở đây. Thiếu dữ liệu không mặc định 0.
- Rà toàn bộ callers/hợp đồng, schema/fixtures, oracle, FR nghiệp vụ, UC quản lý
  học sinh/điểm/bảng điểm/kiểm tra học vụ và sơ đồ liên quan. Chốt tiêu chí THPT
  trước viết nghiệp vụ; không tái dùng engine tín chỉ của mô hình đại học.
- Phạm vi staff nhập/sửa và học sinh chỉ đọc dữ liệu của mình vẫn giữ; AI không
  được sửa hồ sơ/điểm hay tự đưa dữ liệu riêng vào corpus/phiếu.

T23/T25 và các use case nối với T24 cũng phải nhận mô hình mới đã rà trước tích
hợp. Đây là công việc còn mở, không được đánh dấu xong chỉ vì có phụ lục.

## Mức hoàn thành

T02 là khung Next.js chạy được, kiểm tra bằng build/typecheck/lint/unit/E2E;
chưa triển khai xác thực, DB/schema, RAG, LLM, hồ sơ, phiếu hay engine học vụ.
T01 chỉ hoàn thành phần chọn nguồn và nền tham khảo: chưa đủ corpus 20–40 tài
liệu, chưa bản gốc/checksum/quyền tái sử dụng, provider/OIDC/ngân sách/hạn nộp.
Không chọn hoặc cho phép dịch vụ trả phí ở bước này. Theo dõi tại
[tasks/todo.md](../../../tasks/todo.md) và [decision log](../../research/decisions.md).
