# T04 Draft Document Import Implementation Plan

**Goal:** Cho cán bộ nhập PDF/TXT tối đa 10 MiB cùng metadata, tạo phiên bản `draft` bất biến, xem danh sách bản nháp và giữ tệp trong kho riêng ngoài `public/`.

**Architecture:** Route Handler chỉ chuyển đổi HTTP và thực thi session/role/Origin/CSRF. `knowledge-base.ts` là lớp truy cập dữ liệu phía server, xác thực metadata/nội dung, ghi tệp bằng khóa UUID không phụ thuộc tên do người dùng cung cấp, rồi ghi PostgreSQL trong transaction. PostgreSQL là nguồn chuẩn cho document/version; filesystem riêng chỉ giữ bytes và không có URL công khai. Server Component đọc trực tiếp lớp nghiệp vụ thay vì gọi vòng qua API.

**Tech Stack:** Next.js 16.4 Route Handlers/App Router, TypeScript strict, PostgreSQL 17/`pg`, Node filesystem/crypto, `node:test`, Playwright hiện có.

**References:** [kế hoạch tổng](2026-10-23-doan2-work-plan.md), [UC-12](../../use-cases.md), [kế hoạch T05](2026-11-05-t05-knowledge-lifecycle.md).

## Hợp đồng đã khóa

- Chỉ `staff` được tạo và liệt kê bản nháp; `student` nhận lỗi quyền trước khi đọc/ghi tệp.
- Chấp nhận `application/pdf` có magic `%PDF-` hoặc TXT UTF-8 hợp lệ; không tin extension/tên tệp. Trích xuất text, giới hạn 200 trang và chống PDF phức tạp thuộc T05.2.
- `DocumentUploadInput` gồm title, source URL HTTPS, access level `public | staff`, khoảng hiệu lực UTC tùy chọn và tệp `{ name, mediaType, bytes }`.
- `DocumentVersionDto` chỉ lộ metadata an toàn: ID document/version, title, số phiên bản, trạng thái `draft`, quyền, hiệu lực, source URL, tên hiển thị đã chuẩn hóa, media type, kích thước, checksum và thời điểm tạo. Không lộ storage key/đường dẫn.
- Tệp tối đa 10 MiB. Tên tệp chỉ là metadata; object key được sinh UUID và đường dẫn sau resolve bắt buộc nằm trong `DOCUMENT_STORAGE_ROOT` tuyệt đối, ngoài `public/`.
- Ghi tệp mới trước bằng thao tác độc quyền; nếu transaction DB thất bại thì xóa đúng object vừa tạo. Không ghi đè object cũ.
- Migration `002-knowledge.ts` tạo `documents`, `document_versions`, `chunks`; status T04 chỉ là `draft`. T05 dùng migration tiến `002b`, không sửa migration T04 sau khi T04 đạt.
- Mọi response API đặt `Cache-Control: private, no-store`; mutation kiểm exact Origin và CSRF gắn phiên như T03.

## Task 1: Khóa contract và schema bằng test đỏ

**Files:**
- Create: `src/contracts/knowledge.ts`
- Create: `migrations/002-knowledge.ts`
- Modify: `scripts/migrate.ts`
- Modify: `scripts/provision-lab.ts`
- Create: `tests/integration/document-upload.test.ts`

- [ ] Viết test schema/least-privilege trước: ba bảng, constraint version/status/quyền/hiệu lực/checksum, unique chunk index; runtime role CRUD đúng bảng knowledge nhưng không DDL/đọc migration/sửa role.
- [ ] Chạy test và xác nhận RED vì migration/hợp đồng chưa tồn tại.
- [ ] Thêm contract và migration tối thiểu; cấp đúng quyền runtime.
- [ ] Chạy lại focused test đến GREEN, sau đó commit lát cắt schema.

## Task 2: Kho tệp riêng và `createDocument(...)`

**Files:**
- Create: `src/server/private-document-storage.ts`
- Create: `src/server/knowledge-base.ts`
- Modify: `.env.example`
- Modify: `.gitignore`
- Test: `tests/integration/document-upload.test.ts`

- [ ] Thêm seam có kiểu rõ ràng để test import/configuration xanh nhưng hành vi trả `NOT_IMPLEMENTED`.
- [ ] Viết test đỏ cho staff/student, TXT UTF-8, PDF magic, sai media type, rỗng, >10 MiB, tên traversal/absolute/NUL, metadata/URL/khoảng hiệu lực, checksum, object key ngẫu nhiên, bù trừ khi DB lỗi và tồn tại sau khi đóng/mở pool.
- [ ] Thực hiện validation, filesystem containment, SHA-256 và transaction insert version 1.
- [ ] Chạy focused test hai lần để chứng minh idempotency migration và không phụ thuộc tiến trình.

## Task 3: Liệt kê và Route Handler được bảo vệ

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Create: `src/server/knowledge-next-adapter.ts`
- Create: `src/app/api/documents/route.ts`
- Test: `tests/integration/document-upload.test.ts`

- [ ] Viết test đỏ cho `listDocumentVersions`, GET/POST multipart, cookie hết hạn, student, Origin/CSRF sai, form lỗi, 10 MiB, lỗi dependency và envelope không lộ đường dẫn.
- [ ] Thực hiện adapter dùng lại ngữ nghĩa T03 và route Node mỏng.
- [ ] Chạy regression T03 cùng focused test.

## Task 4: UI quản lý tối thiểu và nghiệm thu T04

**Files:**
- Create: `src/app/(protected)/documents/page.tsx`
- Create: `src/app/(protected)/documents/document-upload-form.tsx`
- Modify: `src/app/globals.css`
- Create: `tests/e2e/document-upload.spec.ts`
- Create: `docs/operations/t04-documents.md`
- Modify: `tasks/todo.md`

- [ ] Server Component lấy danh sách trực tiếp từ lớp nghiệp vụ; Client Component chỉ nhận DTO tối thiểu và POST multipart với CSRF.
- [ ] E2E desktop/mobile: staff upload TXT/PDF và thấy draft/version/checksum; student không vào hoặc gọi API; lỗi file được hiển thị an toàn.
- [ ] Kiểm chứng không có bytes người dùng dưới `public/`, restart app vẫn liệt kê/đọc metadata, kho tệp không có tên traversal.
- [ ] Chạy `npm test`, `npm run test:integration`, focused E2E, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`.
- [ ] Chỉ đánh dấu T04 hoàn thành khi toàn bộ gate đạt; sau đó mới bắt đầu T05.1.

## Tiêu chí dừng

- Docker/PostgreSQL không sẵn sàng: vẫn có thể viết seam/test, nhưng không tuyên bố schema/storage đạt.
- Không có `DOCUMENT_STORAGE_ROOT` hợp lệ: production fail closed; test tự tạo thư mục tạm ngoài `public/`.
- Không tự thêm parser PDF hoặc embedding vào T04; các phần này đã có task T05 riêng.
