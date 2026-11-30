# T05.5 Knowledge Lifecycle and Authorized Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thêm version bất biến (append-only), publish/revoke có revision an toàn và idempotent, retrieval qua Chroma kết hợp tái kiểm PostgreSQL một mẻ, và đọc tệp nguồn đúng quyền/trạng thái/hiệu lực không rò rỉ đường dẫn nội bộ.

**Architecture:** Mọi mutation và authorization nằm trong `src/server/knowledge-base.ts`; PostgreSQL là authority duy nhất cho metadata, quyền hạn, trạng thái và nội dung văn bản. Private storage giữ bytes an toàn theo UUID. Chroma chỉ cung cấp tối đa 60 chunk UUID ứng viên từ dense search; PostgreSQL recheck bằng một câu SQL tham số hóa duy nhất để lọc version `published`, quyền hạn vai trò, và khoảng thời gian hiệu lực nửa mở.

**Tech Stack:** TypeScript strict, Next.js 16.4.3 (server-only), PostgreSQL 17 / `pg`, private UUID file storage, T05.3 Ollama embedding provider, T05.4 `VectorIndex`, `node:test`.

**Spec:** [Thiết kế T05.4–T05.7](../specs/2026-11-10-t05-4-7-knowledge-lifecycle-design.md); [kế hoạch T05 tổng](2026-11-05-t05-knowledge-lifecycle.md#task-5-create-new-versions-publish-revoke-retrieve-and-read-safely); [UC-12/UC-13](../../use-cases.md); T05.4 completion gate.

## Global Constraints

- Chỉ `staff` mới có quyền tạo version mới, publish và revoke. Retrieval và read yêu cầu session hợp lệ; `public` cho mọi người dùng đã đăng nhập, `staff` chỉ cho cán bộ.
- Version mới luôn là object mới, checksum mới và row mới; không ghi đè version cũ. Hai upload đồng thời nhận hai số version nguyên liên tiếp (`FOR UPDATE` trên parent document). Input `title` sau khi normalize NFC phải bằng đúng `title` của parent document.
- `publish` chỉ chuyển từ `indexed` sang `published`; `revoke` chỉ chuyển từ `published` sang `revoked`. Cả hai đều tăng `revision`. Retry khi đã ở trạng thái đích là idempotent nếu `expectedRevision === currentRevision` hoặc `currentRevision - 1`. Phát hành version mới không tự thu hồi version trước.
- Hiệu lực thời gian nửa mở tại mốc `ref`: `effective_from <= ref` và `(effective_to IS NULL OR ref < effective_to)`.
- Retrieval lấy tối đa 60 ứng viên từ Chroma, trả tối đa 6 chunk; không tin tưởng title, text hay access metadata từ Chroma; tính cosine score bằng `clamp(1 - distance, 0, 1)`; sắp xếp xác định theo `score DESC, chunkId ASC`.
- Read source kiểm tra `byte_length` và SHA-256 sau khi đọc; nếu không khớp ném `SOURCE_INTEGRITY`. Không trả storage key hay đường dẫn file trên đĩa; không cho phép đọc draft qua source API.
- Tuân thủ quy tắc giữ transaction siêu ngắn: không giữ transaction qua storage I/O, embedding Ollama, hay Chroma. Compensation chỉ xóa đúng object do chính request hiện tại tạo nếu insert database thất bại.

## Review Focus

1. Hai upload version đồng thời không được trùng số version hoặc xóa nhầm storage object của nhau (Task 1 race test).
2. Retry publish/revoke sau timeout phải idempotent với revision hiện tại hoặc liền trước, nhưng stale revision ở trạng thái nguồn phải trả `REVISION_CONFLICT` (Task 2 tests).
3. Chroma trả UUID ngoại lai/stale/revoked hoặc metadata/text giả mạo phải bị PostgreSQL loại sạch (Task 3 tests).
4. Biên thời gian `effectiveFrom/effectiveTo` phải chính xác từng millisecond và đúng nửa mở theo UTC (Task 3 & 4 boundary tests).
5. Tệp nguồn bị mất hoặc bị can thiệp sau publish phải ném lỗi `SOURCE_INTEGRITY`, tuyệt đối không trả bytes hoặc để lộ storage key/path (Task 2 & 4 integrity tests).

---

### Task 1: Create append-only document versions safely

**Execution note:** The runtime role has `SELECT` and `INSERT`, but not
`UPDATE`, on `documents`; PostgreSQL therefore does not permit its planned
parent-row `FOR UPDATE`. Version allocation uses a transaction-scoped advisory
lock keyed by document UUID. Concurrent application allocations serialize;
direct writers must use the same lock, while the unique constraint prevents
duplicate version numbers if they do not.

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Create: `tests/integration/knowledge-lifecycle.test.ts`

**Interfaces:**
- Consumes: T04 `DocumentUploadInput`, `DocumentDraftServices`, `createDocument`; T05.4 `KnowledgeServices`.
- Produces: `export async function createDocumentVersion(ctx: RequestContext, documentId: string, input: DocumentUploadInput, providedServices?: KnowledgeServices): Promise<DocumentVersionDto>`.

- [ ] **Step 1: Refactor validation từ T04 thành private reusable function.** Tách logic validate input upload thành `validateDocumentUpload(input: DocumentUploadInput)` trong `src/server/knowledge-base.ts` mà không làm thay đổi behavior của `createDocument`. Chạy lại `tests/integration/document-upload.test.ts` để bảo đảm regression không đổi.
- [ ] **Step 2: Thêm compile-only seam cho `createDocumentVersion`.** Khai báo hàm `createDocumentVersion`, kiểm tra `ctx.actor.role === "staff"` (ném `KnowledgeError("FORBIDDEN")` nếu không phải staff), kiểm tra UUID `documentId` (ném `KnowledgeError("INVALID_DOCUMENT")` nếu sai format), và tạm ném `new Error("NOT_IMPLEMENTED")`.
- [ ] **Step 3: Viết integration tests kiểm thử tạo version.**
  Trong `tests/integration/knowledge-lifecycle.test.ts`, viết các test case:
  - Sinh viên gọi `createDocumentVersion` bị từ chối `FORBIDDEN` trước khi ghi storage.
  - Document không tồn tại hoặc sai UUID ném `NOT_FOUND`.
  - Title input khác với parent document ném `INVALID_DOCUMENT` và không tạo file storage.
  - Tạo version 2 thành công: nhận số version = 2, status = `draft`, storage key riêng, checksum riêng, bytes cũ của version 1 không bị ảnh hưởng.
  - Khi insert DB thất bại, compensation rollback và xóa đúng storage key của version 2, không xóa version 1.
  - Hai request upload đồng thời vào cùng một document: nhờ `SELECT ... FROM documents WHERE id = $1 FOR UPDATE`, hai version được cấp 2 số nguyên liên tiếp (ví dụ 2 và 3), không bị trùng hay deadlock.
- [ ] **Step 4: Chạy kiểm thử xác nhận RED.**

  ```powershell
  node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-lifecycle.test.ts
  ```

  Expected: Các ca test `createDocumentVersion` fail với `NOT_IMPLEMENTED`.
- [ ] **Step 5: Hiện thực `createDocumentVersion`.**
  - Validate role và UUID `documentId`.
  - Validate input bằng `validateDocumentUpload`.
  - Đọc services (`providedServices ?? productionKnowledgeServices()`).
  - Viết file vào private storage bằng `services.storage.write(value.bytes)`.
  - Mở transaction PostgreSQL:
    - Lock parent document: `SELECT id, title FROM public.documents WHERE id = $1 FOR UPDATE`. Nếu không tìm thấy: throw `KnowledgeError("NOT_FOUND")`.
    - Kiểm tra `parent.title === value.title`. Nếu khác: throw `KnowledgeError("INVALID_DOCUMENT")`.
    - Lấy version kế tiếp: `SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM public.document_versions WHERE document_id = $1`.
    - Insert vào `public.document_versions` với status `'draft'`, version `next_version`, revision `0`.
    - `COMMIT` transaction và trả về `DocumentVersionDto` an toàn.
  - Khối `catch`: `ROLLBACK` transaction nếu client tồn tại, đồng thời gọi `services.storage.remove(storageKey)` để dọn dẹp file vừa tạo.
- [ ] **Step 6: Chạy kiểm thử xác nhận GREEN.**
  Chạy lại lệnh test ở Step 4. Expected: Tất cả các test cases của Task 1 PASS.
- [ ] **Step 7: Commit.**

  ```bash
  git add src/server/knowledge-base.ts tests/integration/knowledge-lifecycle.test.ts
  git commit -m "feat: create append-only document versions"
  ```

---

### Task 2: Publish and revoke with revision-safe idempotency

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Modify: `tests/integration/knowledge-lifecycle.test.ts`

**Interfaces:**
- Produces:
  - `export async function publishDocumentVersion(ctx: RequestContext, versionId: string, expectedRevision: number, providedServices?: KnowledgeServices): Promise<DocumentVersionDto>`
  - `export async function revokeDocumentVersion(ctx: RequestContext, versionId: string, expectedRevision: number, providedServices?: KnowledgeServices): Promise<DocumentVersionDto>`

- [ ] **Step 1: Thêm compile-only seams và validate input.**
  - Kiểm tra `ctx.actor.role === "staff"` (ném `KnowledgeError("FORBIDDEN")`).
  - Kiểm tra `versionId` đúng định dạng UUID và `expectedRevision` là số nguyên không âm (`Number.isSafeInteger(expectedRevision) && expectedRevision >= 0`). Nếu sai ném `KnowledgeError("INVALID_DOCUMENT")`.
  - Tạm ném `new Error("NOT_IMPLEMENTED")`.
- [ ] **Step 2: Viết integration tests cho publish và revoke transitions.**
  - Chuyển đổi tuần tự `draft -> indexed -> published -> revoked`.
  - Publish chỉ nhận `indexed`: gọi publish khi version ở `draft`, `failed`, hoặc `revoked` bị ném `INVALID_STATE`.
  - Revoke chỉ nhận `published`: gọi revoke khi version ở `draft`, `indexed`, hoặc `failed` bị ném `INVALID_STATE`.
  - Idempotent retry: khi version đã ở `published` (hoặc `revoked`), nếu `expectedRevision === currentRevision` hoặc `currentRevision - 1`, trả về DTO thành công mà không tăng revision; nếu `expectedRevision < currentRevision - 1`, ném `REVISION_CONFLICT`.
  - Stale revision khi version còn ở trạng thái nguồn ném `REVISION_CONFLICT`.
  - Cập nhật đúng `actor.id`, `publishedAt` / `revokedAt`, và tăng `revision`.
- [ ] **Step 3: Viết test kiểm tra toàn vẹn nguồn trước khi publish.**
  - File nguồn trong storage bị xóa hoặc nội dung bị sửa lệch SHA-256: publish bị chặn và ném `SOURCE_INTEGRITY`.
  - Quá trình đọc/kiểm tra SHA-256 diễn ra ngoài transaction.
- [ ] **Step 4: Viết test thu hồi khi Chroma cleanup gặp lỗi.**
  - Cho `services.vectors.deleteByDocumentVersion` ném lỗi; assert rằng `revokeDocumentVersion` vẫn hoàn thành thành công trong PostgreSQL, commit status `'revoked'`, và không ném lỗi ra ngoài.
- [ ] **Step 5: Chạy kiểm thử xác nhận RED.**
  Chạy lệnh test focused từ Task 1. Expected: Fail với `NOT_IMPLEMENTED`.
- [ ] **Step 6: Hiện thực `publishDocumentVersion` và `revokeDocumentVersion`.**
  - Trong `publishDocumentVersion`:
    - Đọc row hiện tại ngoài transaction. Nếu không thấy ném `NOT_FOUND`.
    - Kiểm tra idempotent nếu đã `published`.
    - Nếu status !== `'indexed'` ném `INVALID_STATE`.
    - Đọc file từ `storage`, kiểm tra `bytes.byteLength === row.byteLength` và SHA-256. Nếu sai ném `SOURCE_INTEGRITY`.
    - Mở transaction ngắn: `SELECT ... FOR UPDATE OF v`, recheck status/revision (nếu đã `published` kiểm tra idempotent; nếu status !== `'indexed'` hoặc revision thay đổi ném `REVISION_CONFLICT`).
    - UPDATE `status = 'published'`, `revision = revision + 1`, `published_at = services.now()`. `COMMIT` và trả về `DocumentVersionDto`.
  - Trong `revokeDocumentVersion`:
    - Đọc row hiện tại. Nếu không thấy ném `NOT_FOUND`.
    - Kiểm tra idempotent nếu đã `revoked`.
    - Nếu status !== `'published'` ném `INVALID_STATE`.
    - Mở transaction ngắn: `SELECT ... FOR UPDATE OF v`, recheck status/revision (nếu đã `revoked` kiểm tra idempotent; nếu status !== `'published'` hoặc revision thay đổi ném `REVISION_CONFLICT`).
    - UPDATE `status = 'revoked'`, `revision = revision + 1`, `revoked_at = services.now()`. `COMMIT`.
    - Thực hiện best-effort cleanup Chroma: `await services.vectors.deleteByDocumentVersion(versionId).catch(() => {})`.
    - Trả về `DocumentVersionDto`.
- [ ] **Step 7: Chạy kiểm thử xác nhận GREEN.**
  Chạy lại lệnh test Task 1. Expected: Tất cả các ca test publish, revoke, idempotency, race và cleanup error đều PASS.
- [ ] **Step 8: Commit.**

  ```bash
  git add src/server/knowledge-base.ts tests/integration/knowledge-lifecycle.test.ts
  git commit -m "feat: publish and revoke knowledge versions"
  ```

---

### Task 3: Retrieve only currently authorized PostgreSQL chunks

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Create: `tests/integration/knowledge-retrieval.test.ts`

**Interfaces:**
- Consumes: T05.3 `EmbeddingProvider`, T05.4 `VectorIndex`, `RetrievedChunk`.
- Produces: `export async function retrieveSources(ctx: RequestContext, query: string, referenceAt: Date, providedServices?: KnowledgeServices): Promise<RetrievedChunk[]>`.

- [ ] **Step 1: Thêm compile-only seam cho `retrieveSources`.**
  - Validate `ctx.actor` (yêu cầu session đã xác thực).
  - Validate `referenceAt` là finite Date.
  - Chuẩn hóa NFC và gộp khoảng trắng cho `query`. Validate độ dài 1 đến 2.000 Unicode code points (tính bằng `Array.from(normalized).length`).
  - Nếu input không hợp lệ, ném `KnowledgeError("INVALID_QUERY")`.
  - Tạm ném `new Error("NOT_IMPLEMENTED")`.
- [ ] **Step 2: Viết happy-path integration tests với mock vectors/Chroma.**
  - Query được embed 1 lần qua `services.embeddings.embed`.
  - Chroma query nhận đúng role filter: `student` -> `['public']`, `staff` -> `['public', 'staff']`.
  - Giới hạn candidate lấy từ Chroma là 60; giới hạn kết quả trả về là 6.
  - Điểm tương đồng cosine được tính bằng `Math.max(0, Math.min(1, 1 - distance))`.
  - Thứ tự kết quả được sắp xếp xác định: `score DESC, chunkId ASC`.
- [ ] **Step 3: Viết hostile candidate và time-boundary integration tests.**
  - Mock Chroma trả về UUID của document khác, chunk không tồn tại, version đang ở `draft`/`indexed`/`failed`/`revoked`, hoặc metadata/text giả mạo $\rightarrow$ PostgreSQL lọc bỏ toàn bộ, không có chunk nào lọt qua.
  - Kiểm tra mốc thời gian nửa mở UTC chính xác:
    - Tại thời điểm `referenceAt < effective_from`: không trả về.
    - Tại thời điểm `referenceAt == effective_from`: trả về.
    - Tại thời điểm `referenceAt == effective_to`: không trả về (loại trừ biên trên).
    - Tại thời điểm `referenceAt > effective_to`: không trả về.
    - Khi `effective_to IS NULL`: có hiệu lực vô hạn.
- [ ] **Step 4: Viết tests xử lý lỗi phụ thuộc và kết quả rỗng.**
  - Chroma trả về danh sách candidates rỗng $\rightarrow$ trả về `[]` ngay mà không cần query DB.
  - Ollama hoặc Chroma gặp sự cố/timeout $\rightarrow$ ném lỗi an toàn `KnowledgeError("DEPENDENCY_UNAVAILABLE")` mà không để lộ URL nội bộ hay stack trace.
  - Database gặp sự cố $\rightarrow$ ném lỗi an toàn, không trả về unverified candidates từ Chroma.
- [ ] **Step 5: Chạy kiểm thử xác nhận RED.**

  ```powershell
  node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-retrieval.test.ts
  ```

  Expected: Fail với `NOT_IMPLEMENTED`.
- [ ] **Step 6: Hiện thực `retrieveSources` với PostgreSQL recheck 1 câu query.**
  - Xác định allowed access levels từ vai trò của `ctx.actor`.
  - Embed query với timeout 15s.
  - Query Chroma lấy candidates (tối đa 60). Nếu rỗng, return `[]`.
  - Xây dựng **1 câu parameterized SQL query** duy nhất (tránh $N+1$):
    ```sql
    SELECT c.id, c.document_version_id, c.text, c.page, d.title
    FROM public.chunks c
    JOIN public.document_versions v ON v.id = c.document_version_id
    JOIN public.documents d ON d.id = v.document_id
    WHERE c.id = ANY($1::uuid[])
      AND v.status = 'published'
      AND v.access_level = ANY($2::text[])
      AND v.effective_from <= $3::timestamptz
      AND (v.effective_to IS NULL OR $3::timestamptz < v.effective_to)
    ```
  - Map distance của từng candidate với kết quả từ PostgreSQL, tính `score = Math.max(0, Math.min(1, 1 - distance))`.
  - Sắp xếp: `score DESC`, sau đó `chunkId ASC`.
  - Lấy top 6 và map sang `RetrievedChunk[]`.
- [ ] **Step 7: Chạy kiểm thử xác nhận GREEN.**
  Chạy lại lệnh test Step 5. Expected: Toàn bộ tests của Task 3 PASS.
- [ ] **Step 8: Commit.**

  ```bash
  git add src/server/knowledge-base.ts tests/integration/knowledge-retrieval.test.ts
  git commit -m "feat: retrieve authorized knowledge chunks"
  ```

---

### Task 4: Read published source bytes with integrity checks

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Modify: `tests/integration/knowledge-retrieval.test.ts`

**Interfaces:**
- Consumes: `SourceFile`, `DocumentStorage`.
- Produces: `export async function readSource(ctx: RequestContext, versionId: string, page?: number, providedServices?: KnowledgeServices): Promise<SourceFile>`.

- [ ] **Step 1: Thêm compile-only seam cho `readSource`.**
  - Kiểm tra `versionId` đúng định dạng UUID.
  - Nếu `page !== undefined`: kiểm tra là số nguyên dương (`Number.isSafeInteger(page) && page > 0`). Nếu không ném `KnowledgeError("NOT_FOUND")`.
  - Tạm ném `new Error("NOT_IMPLEMENTED")`.
- [ ] **Step 2: Viết integration tests phân quyền và trạng thái đọc source.**
  - Người dùng ẩn danh bị từ chối.
  - Student đọc version `public` còn hiệu lực: thành công.
  - Student đọc version `staff`: trả về `NOT_FOUND` (không tiết lộ sự tồn tại của tài liệu nội bộ).
  - Staff đọc version `public` hoặc `staff` còn hiệu lực: thành công.
  - Version chưa đến ngày hiệu lực hoặc đã hết hạn tại `ctx.now`: trả về `NOT_FOUND`.
  - Version ở `draft`, `indexed`, `failed`, `revoked`, hoặc không tồn tại: đều trả về `NOT_FOUND` như nhau mà không thực hiện đọc storage.
  - Tham số `page` với file TXT hoặc `page > pageCount` với file PDF: trả về `NOT_FOUND`.
- [ ] **Step 3: Viết integration tests kiểm tra tính toàn vẹn bytes.**
  - Đọc thành công file PDF hoặc TXT: trả về đúng `title`, `mediaType` chuẩn hóa (`text/plain; charset=utf-8` cho TXT), `bytes`, và `pageCount`.
  - File trên đĩa bị mất, bị cắt ngắn kích thước, hoặc bị sửa đổi SHA-256: ném `KnowledgeError("SOURCE_INTEGRITY")`.
  - Thông báo lỗi tuyệt đối không chứa đường dẫn tệp nội bộ, storage key hay nội dung bytes.
  - Bytes trả về là một bản clone Uint8Array riêng biệt, caller sửa đổi không ảnh hưởng đến cache/storage.
- [ ] **Step 4: Chạy kiểm thử xác nhận RED.**
  Chạy lệnh test focused từ Task 3. Expected: Fail với `NOT_IMPLEMENTED`.
- [ ] **Step 5: Hiện thực `readSource`.**
  - Validate UUID `versionId` và `page` hint.
  - Query DB kiểm tra quyền trước khi đọc disk:
    ```sql
    SELECT v.id, v.status, v.access_level AS "accessLevel",
           v.effective_from AS "effectiveFrom", v.effective_to AS "effectiveTo",
           v.byte_length AS "byteLength", v.sha256, v.storage_key AS "storageKey",
           v.media_type AS "mediaType", v.page_count AS "pageCount", d.title
    FROM public.document_versions v
    JOIN public.documents d ON d.id = v.document_id
    WHERE v.id = $1
    ```
  - Nếu không tìm thấy hoặc `status !== 'published'` $\rightarrow$ throw `KnowledgeError("NOT_FOUND")`.
  - Kiểm tra quyền: nếu role là `student` và `accessLevel !== 'public'` $\rightarrow$ throw `KnowledgeError("NOT_FOUND")`.
  - Kiểm tra hiệu lực nửa mở tại `ctx.now`: `effectiveFrom <= ctx.now && (effectiveTo === null || ctx.now < effectiveTo)`. Nếu sai $\rightarrow$ throw `KnowledgeError("NOT_FOUND")`.
  - Kiểm tra `page`: nếu có `page` mà file là `text/plain` hoặc `page > row.pageCount` $\rightarrow$ throw `KnowledgeError("NOT_FOUND")`.
  - Đọc bytes từ `services.storage.read(row.storageKey)`.
  - Kiểm tra tính toàn vẹn: `bytes.byteLength === row.byteLength` và SHA-256 khớp `row.sha256`. Nếu sai $\rightarrow$ throw `KnowledgeError("SOURCE_INTEGRITY")`.
  - Return `{ title: row.title, mediaType: row.mediaType === "text/plain" ? "text/plain; charset=utf-8" : "application/pdf", bytes: new Uint8Array(bytes), pageCount: row.pageCount }`.
- [ ] **Step 6: Chạy kiểm thử xác nhận GREEN.**
  Chạy lại lệnh test Task 3. Expected: Toàn bộ tests của Task 4 PASS.
- [ ] **Step 7: Commit.**

  ```bash
  git add src/server/knowledge-base.ts tests/integration/knowledge-retrieval.test.ts
  git commit -m "feat: authorize published source files"
  ```

---

### Task 5: Run the T05.5 completion gate and update tracking

**Files:**
- Modify: `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Consumes: Hoàn thành Tasks 1–4.
- Produces: Đánh dấu T05.5 hoàn thành; ghi nhận đầy đủ bằng chứng kiểm thử; giữ mở T05, T05.6, T05.7.

- [ ] **Step 1: Chạy toàn bộ các bộ test focused của T05.5 và regressions của T04/T05.**
  - `tests/integration/knowledge-lifecycle.test.ts`
  - `tests/integration/knowledge-retrieval.test.ts`
  - `tests/integration/document-upload.test.ts`
  - `tests/integration/knowledge-indexing.test.ts`
- [ ] **Step 2: Chạy kiểm tra chất lượng mã nguồn toàn diện.**
  - `npm test` (unit tests)
  - `npm run test:integration` (toàn bộ integration suite)
  - `npm run typecheck` (Next.js route types & TypeScript strict)
  - `npm run lint` (ESLint)
  - `npm run format:check` (Prettier)
  - `npm run build` (Next.js standalone build)
- [ ] **Step 3: Rà soát git diff.**
  Đảm bảo không để lộ secrets, storage keys hay đường dẫn máy chủ cá nhân vào git.
- [ ] **Step 4: Cập nhật nhật ký tiến độ và commit.**
  - Cập nhật checklist trong `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md`.
  - Đánh dấu hoàn thành T05.5 trong `tasks/todo.md` kèm commit SHA và số lượng tests đạt.
  - Commit:
    ```bash
    git add docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md tasks/todo.md
    git commit -m "docs: complete T05.5 lifecycle access"
    ```

---

## Completion Gate

T05.5 chỉ được coi là hoàn thành khi:
1. Version concurrency race tests đạt (2 upload đồng thời nhận 2 số version liên tiếp).
2. Revision idempotency & conflict tests đạt cho cả publish và revoke.
3. Hostile/stale/foreign Chroma candidates bị loại bỏ hoàn toàn bởi PostgreSQL query duy nhất.
4. Mốc thời gian hiệu lực nửa mở UTC được xác minh chính xác từng millisecond.
5. Kiểm tra toàn vẹn file nguồn (SHA-256 & byte length) trước publish và khi đọc file đạt, ném `SOURCE_INTEGRITY` an toàn.
6. Toàn bộ unit, integration, typecheck, lint, format và build đều PASS không có lỗi.
