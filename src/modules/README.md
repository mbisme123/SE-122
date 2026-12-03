# Nền tảng module

`manifest.ts` là danh mục module và quan hệ phụ thuộc được `scripts/check-architecture.ts` kiểm chứng. Hiện nghiệp vụ vẫn ở `src/server`; các thư mục module sẽ được thêm khi chuyển nghiệp vụ thật, không tạo các tầng rỗng.

Module đích: `identity`, `knowledge`, `chat`, `academic`, `tickets`. Khi chuyển một module:

```text
<module>/
  public.ts              API application công khai, chỉ export
  application/           Điều phối ca sử dụng, phụ thuộc port/domain
  domain/                Quy tắc thuần, không I/O
  ports/                 Hợp đồng phụ thuộc, không SQL/driver
  infrastructure/        Adapter triển khai port
    public.ts            API đọc hạ tầng dùng chung transaction nếu cần
```

Chỉ thêm tầng có trách nhiệm thực tế. `domain` không phụ thuộc `application` hoặc `ports`; `ports` không phụ thuộc `application`. Các tầng trong không import Next.js, `pg`, SDK, `src/server`, `src/app` hoặc adapter cụ thể; không đọc `process.env` hay chứa SQL. Cross-module đi qua `public.ts`/`index.ts` theo manifest. Riêng adapter hạ tầng có thể dùng `infrastructure/public.ts` của module được phép để bảo toàn snapshot/transaction.

Nơi nối phụ thuộc mặc định hiện tại: `src/server/composition`. Chạy `npm run architecture:check`; `npm run lint` cũng chạy kiểm tra này. Đọc [quyết định kiến trúc](../../docs/architecture/modular-monolith.md) để biết phạm vi thực tế và quy tắc transaction.
