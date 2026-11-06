# Quyết định nghiên cứu THPT

Ngày tham chiếu: **24/10/2026**. Bản nền có thể tái sử dụng:
[academic-references.json](../../data/academic-references.json). Danh mục chỉ để
tham khảo; chưa phải corpus nhập vào RAG hoặc quy tắc hoạt động.

| Nội dung | Căn cứ/quyết định | Trạng thái |
|---|---|---|
| Cấp học THPT | Người dùng yêu cầu chuyển sang một trường THPT | Đã xác nhận cấp học |
| Trường THPT Nguyễn Thượng Hiền, TP.HCM | Người triển khai chọn vì có tài liệu công khai truy vết được | Quyết định tác giả; không có xác nhận/hợp tác của trường |
| Next.js App Router, TypeScript strict, React, Tailwind; PostgreSQL | Lựa chọn đã được người dùng xác nhận trong đặc tả | Khung chạy được; chưa có schema/kết nối dữ liệu |
| Hai vai trò `student` và `staff` | Giữ ranh giới quyền trong đặc tả; thuật ngữ mới là học sinh/cán bộ | Chưa có đăng nhập |
| Ba phép kiểm tra lên lớp, lớp 10–11 | Kết quả học tập, rèn luyện cả năm từ Đạt; nghỉ không quá 45 buổi | Ứng viên từ hướng dẫn Bộ; chưa xác minh đủ văn bản, chưa kích hoạt |
| Điều kiện đại học | Tín chỉ, học phần bắt buộc, chuẩn ngoại ngữ đầu ra không phù hợp THPT | Bị thay thế; không chuyển tên trường dữ liệu cũ |
| LLM và embedding | Ollama chỉ chạy loopback; LLM `qwen3:1.7b`, embedding `qwen3-embedding:0.6b`, fallback lab `qwen3:0.6b`; không gọi trong build/test | Đã khóa cấu hình lab ngày 05/11/2026; chưa smoke model thật |
| OIDC | Người dùng chọn Keycloak cục bộ ngày 24/10/2026 vì chưa có SSO trường; realm `doan2-lab`, client `doan2-web` | Lab đã đăng nhập thật; không xác nhận tích hợp SSO trường hoặc dịch vụ trả phí |
| Ngân sách, ngày nộp, nhân lực, triển khai | Chưa có số tiền, hạn nộp hoặc môi trường công khai được xác nhận | Kế hoạch 14 tuần là đề xuất, không là cam kết |

Ngân sách dịch vụ AI bên ngoài là **0 VND** và cloud bị tắt. Lab chỉ được gọi
Ollama tại `http://127.0.0.1:11434`; embedding dùng `POST /api/embed` với trường
`model` và `input`, không có secret/API key. Adapter phải timeout sau 15 giây,
không tự chuyển sang cloud hoặc model giả. Model embedding đã khóa là
`qwen3-embedding:0.6b` (1024 chiều); kích thước thực tế vẫn phải được smoke và
đối chiếu trước khi ghi Chroma. Cấu hình này đủ làm decision gate cho T05.3,
nhưng chưa chứng minh Ollama/model đã được cài và chạy trên máy lab.

Không chọn hoặc cho phép sử dụng dịch vụ trả phí bên ngoài trong bước này.
Không đưa hồ sơ, điểm hoặc dữ liệu cá nhân thật vào Git, corpus, log hay ảnh chụp.

## Chứng cứ và giới hạn

Khảo sát gốc: [báo cáo nguồn](university-research-report.md) (giữ tên tệp lịch sử,
nội dung THPT). [Sổ nguồn CSV](source-register.csv) là bản chụp từ JSON để rà soát;
JSON là dữ liệu duy nhất được giao diện đọc. Cập nhật JSON rồi xuất lại CSV khi đổi
nguồn, giữ URL chính xác và chứng cứ gắn trường, không tin mọi tệp trên CDN.

Đã đối chiếu lại phần trả lời Bộ GDĐT, metadata TT22/TT89/TT24/TT13 và hai PDF
THPT-NTH-02/03. Ngày 26/03/2026 của THPT-NTH-03 được xác nhận trực tiếp từ trang 1;
báo cáo gốc trước đó chủ động để mở ngày này. THPT-NTH-01 từng đọc được lớp văn bản
trong khảo sát gốc; công cụ web không mở lại PDF trong lần tích hợp. Giữ hạn chế
đó, không nâng thành bản ký/đã xác nhận hiệu lực. Trang đăng nội quy vẫn mở được.

Ngày 05/11/2026 đã lập snapshot corpus gồm 22 hồ sơ tại
[`data/corpus/manifest.json`](../../data/corpus/manifest.json), giữ 20 bản gốc
có checksum SHA-256 và ghi căn cứ quyền sử dụng. Kiểm tra tự động xác nhận số
lượng 20–40, URL chính thức, tính duy nhất, checksum, đường dẫn an toàn và cấu
hình AI chỉ loopback. Đây vẫn là corpus ứng viên: mới 3 tài liệu có trạng thái
`text_read`, 1 tài liệu được ghi nhận đang có hiệu lực, 15 tài liệu còn chưa xác
nhận hiệu lực. Hai bản gốc `MOET-24-2024` và `THPT-NTH-04` lớn hơn giới hạn nhập
10 MiB của T04/T05 nên chưa thể đưa vào pipeline nguyên trạng.

## Việc phải làm trước nghiệp vụ

Đọc bản ký nội quy, quy chế kiểm tra QĐ58 gốc, toàn văn TT22 và chuỗi sửa đổi,
đặc biệt TT89 từ 01/12/2026; xác nhận ngoại lệ và nhóm áp dụng. Quyết định loại,
thay thế hoặc xử lý hai PDF vượt 10 MiB mà không làm sai bản gốc. Thiết kế lại mô
hình THPT/use case trước T07/T08/T24 theo [phụ lục đặc tả](../superpowers/specs/2026-10-24-thpt-scope-addendum.md).
T01 còn một phần; các chức năng và kết quả thực nghiệm tương lai chưa hoàn thành.
