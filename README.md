# DoAn2 · Trợ lý học vụ THPT

Khung nghiên cứu Next.js dành cho học sinh và cán bộ THPT Nguyễn Thượng Hiền,
TP.HCM. Trang hiện thể hiện trạng thái chuẩn bị tài liệu và có liên kết đến khu
vực nguồn. Danh mục nguồn được bổ sung ở bước nghiên cứu tiếp theo.

## Chạy ứng dụng

Cần Node.js 24 LTS (từ 24.15.0, dưới 25) và npm. Tại thư mục dự án:

```powershell
npm ci
npm run dev
```

Mở <http://127.0.0.1:3000>. Trang công khai chạy được khi chưa tạo `.env` và
không cần dịch vụ dữ liệu, khóa API, font tải từ mạng hoặc nhà cung cấp trả phí.

## Lệnh

| Lệnh                   | Công dụng                                                |
| ---------------------- | -------------------------------------------------------- |
| `npm run dev`          | Chạy phát triển tại localhost                            |
| `npm run build`        | Tạo bản production                                       |
| `npm start`            | Chạy bản production đã build tại localhost               |
| `npm run typecheck`    | Sinh route types và kiểm tra TypeScript strict           |
| `npm run lint`         | Kiểm tra ESLint / Next.js                                |
| `npm run format`       | Định dạng các tệp ứng dụng                               |
| `npm run format:check` | Kiểm tra định dạng                                       |
| `npm test`             | Chạy kiểm tra hợp đồng khung trang bằng Node test runner |
| `npm run test:e2e`     | Kiểm tra Chromium ở desktop và điện thoại                |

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
