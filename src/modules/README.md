# Kiến trúc module (`src/modules`)

`manifest.ts` là danh mục module và quan hệ phụ thuộc được `scripts/check-architecture.ts` kiểm chứng. Toàn bộ 5 module nghiệp vụ (`identity`, `knowledge`, `chat`, `academic`, `tickets`) đã được tách theo Ports & Adapters:

```text
<module>/
  public.ts              API application công khai, chỉ export
  application/           Điều phối ca sử dụng, phụ thuộc port/domain
  domain/                Quy tắc thuần, không I/O
  ports/                 Hợp đồng phụ thuộc, không SQL/driver
  infrastructure/        Adapter triển khai port (PostgreSQL, OpenAI, Chroma, OIDC, FS)
    public.ts            API đọc/khóa hạ tầng dùng chung transaction nếu cần
```

`domain` không phụ thuộc `application` hoặc `ports`; `ports` không phụ thuộc `application`. Các tầng trong (`domain`, `ports`, `application`, `public.ts`) không import Next.js, `pg`, SDK, `src/server`, `src/app` hoặc adapter cụ thể; không đọc `process.env` hay chứa SQL. Cross-module ở tầng ứng dụng đi qua `public.ts` theo manifest, còn adapter hạ tầng phối hợp cùng snapshot/transaction qua `infrastructure/public.ts`.

Composition root mặc định đặt tại `src/server/composition/{identity,knowledge,chat,academic,tickets}.ts`, với zero ngoại lệ legacy còn lại trong `scripts/check-architecture.ts`. Chạy `npm run architecture:check` (hoặc `npm run lint`) để kiểm chứng ranh giới. Đọc [quyết định kiến trúc](../../docs/architecture/modular-monolith.md) để biết quy tắc transaction và lịch sử thực hiện.
