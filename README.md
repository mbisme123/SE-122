# DoAn2 · Trợ lý học vụ THPT

Khung nghiên cứu Next.js dành cho học sinh và cán bộ THPT Nguyễn Thượng Hiền,
TP.HCM. Trang có tám hồ sơ nguồn công khai cùng ba kiểm tra lên lớp đang đề xuất
cho lớp 10–11. Mọi nguồn/quy tắc chỉ để tham khảo, ghi rõ mức đối chiếu, điều/trang,
phạm vi và giới hạn tại ngày **24/10/2026**; chưa có bộ tính học vụ hoặc RAG.

## Chạy ứng dụng

Cần Node.js 24 LTS (từ 24.15.0, dưới 25) và npm. Tại thư mục dự án:

```powershell
npm ci
npm run dev
```

Mở <http://127.0.0.1:3000>. Trang công khai chạy được khi chưa tạo `.env` và
không cần dịch vụ dữ liệu, khóa API, font tải từ mạng hoặc nhà cung cấp trả phí.

## Lệnh

| Lệnh                   | Công dụng                                               |
| ---------------------- | ------------------------------------------------------- |
| `npm run dev`          | Chạy phát triển tại localhost                           |
| `npm run build`        | Tạo bản production                                      |
| `npm start`            | Chạy bản production đã build tại localhost              |
| `npm run typecheck`    | Sinh route types và kiểm tra TypeScript strict          |
| `npm run lint`         | Kiểm tra ESLint / Next.js                               |
| `npm run format`       | Định dạng các tệp ứng dụng                              |
| `npm run format:check` | Kiểm tra định dạng                                      |
| `npm test`             | Kiểm tra nguồn, phạm vi và trạng thái quy tắc bằng Node |
| `npm run test:e2e`     | Kiểm tra Chromium ở desktop và điện thoại               |

Lần đầu chạy E2E: `npx playwright install chromium`. Playwright tự khởi động
máy chủ phát triển nếu chưa có máy chủ tại cổng 3000. Nên dừng máy chủ khác tại
cổng này để kiểm tra đúng bản mã hiện tại.

## Dịch vụ lab tùy chọn

Docker Compose chỉ cấu hình PostgreSQL và Chroma; ứng dụng chưa kết nối đến
hai dịch vụ. Không có schema, migration, dữ liệu mẫu hoặc mô hình AI.

```powershell
Copy-Item .env.example .env
# Đổi POSTGRES_PASSWORD và mật khẩu trong DATABASE_URL cho khớp.
docker compose config --quiet
docker compose up -d
docker compose down
```

Các biến `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` là cấu hình lab;
`DATABASE_URL` và `CHROMA_URL` được dành cho bước kết nối sau. Không đưa `.env`
lên Git. Mật khẩu mẫu chỉ dùng cho lab riêng trên máy cá nhân.

PostgreSQL `17.11-trixie` mở `127.0.0.1:5432`; Chroma `1.5.3` mở
`127.0.0.1:8000`. Hai cổng chỉ gắn localhost. Dữ liệu lab lưu trong named volumes
`postgres-data` và `chroma-data` thuộc dự án Compose `doan2-lab`, vẫn tồn tại sau
`docker compose down`. Chỉ khi muốn xóa toàn bộ dữ liệu lab có thể dùng
`docker compose down --volumes`; lệnh này không thể khôi phục dữ liệu đã xóa.

## Phạm vi hiện tại

App Router, React server components, TypeScript strict và Tailwind CSS.
Dev/build dùng Webpack được Next.js hỗ trợ vì Turbopack trên môi trường Windows
này gặp lỗi khởi động CSS worker. TypeScript được giữ ở 6.0.3 và ESLint ở 9.39.5
để tương thích các plugin của Next.js; ESLint 9 đã được npm đánh dấu hết hỗ trợ,
cần nâng cấp khi các plugin hỗ trợ ESLint 10.
Kiểu import `@/*` trỏ tới `src/*`; TypeScript bao phủ cả ứng dụng và các test.
Chưa có đăng nhập, hồ sơ học sinh, hỏi đáp, RAG, tích hợp LLM hoặc quyết định
học vụ. Vai trò dự kiến chỉ gồm `student` (học sinh) và `staff` (cán bộ), chưa
triển khai xác thực. Không dùng dữ liệu cá nhân thật. Đây là bản nghiên cứu,
không phải kênh tư vấn chính thức của nhà trường.

## Nền nguồn tham khảo

[Dữ liệu JSON](data/academic-references.json) là nguồn duy nhất cho danh mục và
ba kiểm tra trên trang server; không tải nguồn bên ngoài trong build/runtime.
[Sổ nguồn CSV](docs/research/source-register.csv) là bản chụp để rà soát.
Ba PDF trường có lần đọc nội dung; các thông tư mới xác nhận metadata. PDF
nội quy chưa mở lại được trong lần tích hợp, ngày ký/hiệu lực vẫn chưa xác nhận.
TT89 có hiệu lực 01/12/2026, chưa có hiệu lực tại ngày tham chiếu 24/10/2026.
Tám hồ sơ không phải tám PDF đã nhập; chưa đủ corpus 20–40 tài liệu.

Xem [decision log](docs/research/decisions.md), [quy tắc ứng viên](docs/research/academic-rules.md),
[protocol chưa có kết quả](docs/research/protocol.md) và
[phụ lục THPT](docs/superpowers/specs/2026-10-24-thpt-scope-addendum.md).
Tín chỉ/học phần bắt buộc/chuẩn ngoại ngữ đại học không áp dụng; cần thiết kế lại
mô hình và use case trước T07/T08/T24. Chưa chọn provider/OIDC, ngân sách hoặc
hạn nộp; chưa chọn hay cho phép dịch vụ trả phí bên ngoài.
