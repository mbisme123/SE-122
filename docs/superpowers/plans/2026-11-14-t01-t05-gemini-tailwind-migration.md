# T01–T05 Gemini and Tailwind Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cập nhật và kiểm chứng lại T01–T05 sau khi dùng Tailwind CSS 4 cho giao diện và thay toàn bộ đường embedding Ollama bằng Gemini Developer API.

**Architecture:** Giữ nguyên ranh giới `EmbeddingProvider`, PostgreSQL, Chroma và các route nghiệp vụ. Thay implementation Ollama bằng adapter REST Gemini chỉ chạy ở server; chuẩn hóa đầu vào tài liệu và truy vấn theo `gemini-embedding-2`, lưu model/kích thước để không trộn không gian vector. Tailwind tiếp tục qua PostCSS; các thay đổi giao diện được kiểm tra ở desktop, mobile và bàn phím.

**Tech Stack:** Next.js 16.4.3, React 19.3.1, TypeScript 6.0.3, Tailwind CSS 4.3.3, Node.js 24, PostgreSQL, ChromaDB 3.4.3, Gemini Developer API REST, Node test runner, Playwright 1.64.1.

**Spec:** `docs/SRS-chuyen-doi-gemini-tailwind.md`; `docs/superpowers/specs/2026-11-13-gemini-embedding-adapter-design.md`; `docs/thay-doi-ollama-sang-gemini-t01-t05.md`.

## Global Constraints

- Giữ nguyên các thay đổi chưa commit đang có; không reset, xóa hoặc ghi đè công việc ngoài phạm vi.
- Đọc hướng dẫn Next.js liên quan trong `node_modules/next/dist/docs/` trước khi sửa mã Next.js.
- `GEMINI_API_KEY` chỉ tồn tại ở server; không đặt trong URL, bundle client, log, lỗi, fixture, ảnh hoặc báo cáo.
- Production chỉ gọi `https://generativelanguage.googleapis.com`; test adapter được phép inject endpoint loopback.
- Model mặc định là `gemini-embedding-2`, `outputDimensionality` là `1024`, timeout không quá `15_000` ms.
- Dùng REST và `fetch` có sẵn; không thêm Google SDK và không duy trì runtime switch Ollama/Gemini.
- Với `gemini-embedding-2`, tài liệu dùng `title: {title} | text: {content}` và truy vấn hỏi đáp dùng `task: question answering | query: {content}`; không gửi trường `taskType`.
- Không trộn vector Ollama và Gemini; không tự động xóa collection hay dữ liệu thật.
- Build, unit, integration và E2E mặc định không gọi Gemini thật. Live smoke chỉ chạy khi có key, dữ liệu thử nghiệm riêng và xác nhận vận hành.
- Tailwind dùng `@tailwindcss/postcss` và `@import "tailwindcss"`; không dùng CDN.
- Bản migration đầu tiên chỉ index tài liệu `public`; tài liệu `staff` fail-closed trước network call cho tới khi có quyết định riêng về xử lý dữ liệu bên ngoài.

## Review Focus

- API key chứa ký tự đặc biệt hoặc xuất hiện trong lỗi upstream: phải gửi nguyên vẹn trong header và không lộ qua lỗi/log; khóa bằng test ở Task 4.
- Batch rỗng, quá lớn hoặc phản hồi thiếu/sai thứ tự: không gọi mạng khi rỗng và fail-closed khi phản hồi không khớp; khóa bằng test ở Task 3.
- Gemini trả `401`, `403`, `429`, `5xx`, timeout hoặc JSON sai: route trả lỗi ứng dụng an toàn và không ghi trạng thái thành công; khóa bằng test ở Task 5.
- Collection mang model Ollama hoặc Gemini khác model query: từ chối truy xuất thay vì so sánh vector cùng 1.024 chiều; khóa bằng test ở Task 5.
- Giao diện ở 375 px, zoom 200% hoặc chỉ dùng bàn phím: không tràn ngang, không mất nhãn/focus và vẫn thao tác được; khóa bằng E2E ở Task 2 và Task 6.

---

## Bản đồ phạm vi và trạng thái cần sửa

| Giai đoạn | Trạng thái sau khi mở migration | Kết quả cần đạt |
| --- | --- | --- |
| T01 | Mở lại phần provider, ngân sách và riêng tư | Quyết định Gemini, quota/chi phí, chính sách dữ liệu và testcase mới |
| T02 | Tailwind đã có; mở kiểm tra cấu hình Gemini và giao diện | Tailwind build được; key chỉ ở server; build không gọi cloud |
| T03 | Không đổi chức năng; chạy hồi quy | Auth, CSRF, Origin và role vẫn fail-closed khi Gemini lỗi |
| T04 | Mở lại thông báo/chính sách index | Upload không gọi Gemini; index chỉ gửi dữ liệu được phép |
| T05 | Mở lại T05.3–T05.7; T05.1–T05.2 chỉ hồi quy | Adapter, index/retrieve, fixture, E2E, re-index và smoke Gemini đạt |

### Task 1: Chốt lại quyết định T01 và ma trận yêu cầu

**Files:**
- Modify: `docs/research/decisions.md`
- Modify: `docs/research/protocol.md`
- Modify: `docs/SRS-chuyen-doi-gemini-tailwind.md`
- Modify: `docs/test-cases/t01-t05.md`

**Interfaces:**
- Consumes: SRS hiện tại và tài liệu tổng hợp migration.
- Produces: quyết định có thẩm quyền về model, định dạng retrieval, dữ liệu được phép gửi, quota/chi phí và bằng chứng T01.

- [ ] **Step 1: Ghi quyết định provider mới**

Thay phần Ollama hiện hành bằng Gemini cho embedding T05; giữ các ghi chép Ollama cũ như lịch sử có ngày. Chốt `gemini-embedding-2`, REST `batchEmbedContents`, 1.024 chiều, endpoint cố định và không mở rộng sang LLM T06.

- [ ] **Step 2: Ghi quyết định chất lượng truy xuất**

Thêm định dạng chính xác cho document/query trong Global Constraints, quy định title lấy từ metadata tài liệu và dùng `none` khi thiếu. Ghi rõ mọi dữ liệu đã index bằng định dạng/model khác phải index lại. Ghi nhận 1.024 nằm trong dải được model hỗ trợ nhưng không thuộc ba kích thước Google khuyến nghị; dự án giữ 1.024 để tương thích schema hiện tại và phải đo chất lượng retrieval trước nghiệm thu.

- [ ] **Step 3: Chốt cổng riêng tư và chi phí**

Quy định tài liệu `public` được phép index trong lab; tài liệu `staff` chỉ được index sau khi có phê duyệt được ghi nhận. Ghi cách đo số request, quota, chi phí quan sát được và điều kiện dừng live smoke.

- [ ] **Step 4: Viết lại testcase T01**

Cập nhật `TC-T01-07`, `TC-T01-08`, `TC-T01-11` để kiểm Gemini, quota/chi phí và bí mật. Thêm ca kiểm định dạng document/query và quyết định tài liệu `staff`.

- [ ] **Step 5: Rà liên kết và nội dung mâu thuẫn**

Run: `rg -n "Ollama|OLLAMA_|qwen3-embedding|0 VND" docs/research docs/test-cases docs/SRS-chuyen-doi-gemini-tailwind.md`

Expected: mọi kết quả còn lại được đánh dấu rõ là lịch sử, dữ liệu cũ hoặc nội dung cần migration; không còn quyết định hiện hành yêu cầu Ollama.

- [ ] **Step 6: Commit tài liệu T01**

```bash
git add docs/research/decisions.md docs/research/protocol.md docs/SRS-chuyen-doi-gemini-tailwind.md docs/test-cases/t01-t05.md
git commit -m "docs: revise T01 for Gemini embedding"
```

### Task 2: Xác nhận và hoàn thiện Tailwind trong T02

**Files:**
- Modify if needed: `package.json`
- Modify if needed: `package-lock.json`
- Verify: `postcss.config.mjs`
- Modify: `src/app/globals.css`
- Modify: `src/app/(protected)/documents/document-upload-form.tsx`
- Test: `tests/e2e/app-shell.spec.ts`
- Test: `tests/e2e/document-upload.spec.ts`

**Interfaces:**
- Consumes: Tailwind 4.3.3 hiện đã được cài qua PostCSS.
- Produces: UI responsive, semantic và có trạng thái focus dùng lại cho T04/T05.7.

- [ ] **Step 1: Đọc hướng dẫn Next.js và kiểm cấu hình Tailwind**

Đọc mục CSS/PostCSS phù hợp trong `node_modules/next/dist/docs/`; xác nhận `@tailwindcss/postcss` trong `postcss.config.mjs`, `@import "tailwindcss"` trong `globals.css` và không có CDN/config v3 dư thừa.

- [ ] **Step 2: Viết E2E thất bại cho responsive và bàn phím**

Trong `app-shell.spec.ts` và `document-upload.spec.ts`, thêm test xác nhận ở viewport 375 px không có tràn ngang; mọi input có accessible name; focus đi tới nút submit và trạng thái focus hiển thị.

- [ ] **Step 3: Chạy test để xác nhận thất bại đúng lý do**

Run: `npx playwright test tests/e2e/app-shell.spec.ts tests/e2e/document-upload.spec.ts --project=mobile`

Expected: FAIL ở assertion responsive/accessibility mới, không thất bại do dịch vụ ngoài.

- [ ] **Step 4: Hoàn thiện utility class và CSS toàn cục tối thiểu**

Giữ token/theme và reset dùng chung trong `globals.css`; đặt layout, spacing, state và responsive bằng utility class trong component. Không đưa chi tiết Gemini API/key vào UI.

- [ ] **Step 5: Kiểm chứng T02**

Run: `npm run typecheck`

Run: `npm run lint`

Run: `npm run build`

Run: `npx playwright test tests/e2e/app-shell.spec.ts tests/e2e/document-upload.spec.ts`

Expected: tất cả PASS; build không phát sinh request Gemini.

- [ ] **Step 6: Commit Tailwind/UI**

```bash
git add package.json package-lock.json postcss.config.mjs src/app/globals.css "src/app/(protected)/documents/document-upload-form.tsx" tests/e2e/app-shell.spec.ts tests/e2e/document-upload.spec.ts
git commit -m "feat: verify Tailwind UI for T02"
```

### Task 3: Thay adapter Ollama bằng adapter Gemini theo TDD

**Files:**
- Modify: `src/server/embedding-adapter.ts`
- Modify: `tests/unit/embedding-provider.test.ts`
- Modify: `tests/fixtures/embedding-service.ts`
- Test: `tests/unit/embedding-fixture-health.test.ts`

**Interfaces:**
- Consumes: `EmbeddingProvider.embed(texts, signal)` hiện có.
- Produces: `createGeminiEmbeddingAdapter(options: GeminiAdapterOptions): EmbeddingProvider`.

- [ ] **Step 1: Viết test request Gemini thất bại**

Test phải khẳng định URL kết thúc bằng `/v1beta/models/gemini-embedding-2:batchEmbedContents`, header `x-goog-api-key` bằng key giả, body có `requests[]`, mỗi request dùng `model: "models/gemini-embedding-2"`, `content.parts[0].text` và `outputDimensionality: 1024`.

- [ ] **Step 2: Viết test validation và lỗi thất bại**

Bao phủ input rỗng, nhiều input giữ thứ tự, timeout ngoài 1–15.000 ms, signal hủy, HTTP `401/403/429/500/503`, network error, JSON sai, thiếu `embeddings`, sai số lượng, thiếu `values`, sai chiều và giá trị không hữu hạn.

- [ ] **Step 3: Chạy unit test để xác nhận thất bại**

Run: `node --test tests/unit/embedding-provider.test.ts tests/unit/embedding-fixture-health.test.ts`

Expected: FAIL vì chưa có `createGeminiEmbeddingAdapter` hoặc fixture chưa hiểu giao thức Gemini.

- [ ] **Step 4: Chuyển fixture sang giao thức Gemini**

Fixture chỉ bind loopback, kiểm method/path/header/body và trả `{ embeddings: [{ values: number[] }] }`. Health endpoint báo model `gemini-embedding-2`, dimensions 1024; không chứa key thật.

- [ ] **Step 5: Cài adapter tối thiểu**

Định nghĩa `GeminiAdapterOptions` gồm `endpoint`, `apiKey`, `modelId?`, `dimensions?`, `timeoutMs?`; giữ `EmbeddingError` và hợp đồng `EmbeddingProvider`. Giữ tạm adapter Ollama trong commit này nếu integration caller cũ còn import; Task 4 phải xóa sau khi chuyển toàn bộ caller.

- [ ] **Step 6: Chạy focused tests**

Run: `node --test tests/unit/embedding-provider.test.ts tests/unit/embedding-fixture-health.test.ts`

Expected: PASS và không có request Internet.

- [ ] **Step 7: Commit adapter và fixture**

```bash
git add src/server/embedding-adapter.ts tests/unit/embedding-provider.test.ts tests/fixtures/embedding-service.ts tests/unit/embedding-fixture-health.test.ts
git commit -m "feat: replace Ollama adapter with Gemini"
```

### Task 4: Chuyển composition, cấu hình và caller sang Gemini

**Files:**
- Modify: `src/server/embedding-provider.ts`
- Modify: `.env.example`
- Modify: `tests/integration/embedding-provider.test.ts`
- Modify: `tests/integration/knowledge-adapter.test.ts`
- Modify: `tests/integration/knowledge-indexing.test.ts`
- Modify: `tests/fixtures/embedding-service-cli.ts`
- Modify: `playwright.config.ts`

**Interfaces:**
- Consumes: `createGeminiEmbeddingAdapter` từ Task 3.
- Produces: `getEmbeddingProvider(env)` dùng `GEMINI_API_KEY`, model tùy chọn và production endpoint cố định.

- [ ] **Step 1: Viết test composition thất bại**

Test tên `fails closed when GEMINI_API_KEY is missing or blank`, `uses fixed production endpoint`, `does not read OLLAMA variables`, `supports GEMINI_EMBEDDING_MODEL override` và `does not expose the API key in errors`.

- [ ] **Step 2: Chạy integration test để xác nhận thất bại**

Run: `node --conditions=react-server --test tests/integration/embedding-provider.test.ts`

Expected: FAIL vì composition vẫn yêu cầu `OLLAMA_URL`.

- [ ] **Step 3: Cài composition Gemini**

`getEmbeddingProvider()` trim và yêu cầu key khác rỗng, dùng model mặc định, truyền endpoint hằng số vào adapter và không chấp nhận env override cho host. `.env.example` chỉ có `GEMINI_API_KEY=` và `GEMINI_EMBEDDING_MODEL=gemini-embedding-2`.

- [ ] **Step 4: Chuyển toàn bộ caller/fixture**

Thay `OLLAMA_*` trong integration tests, Playwright và CLI fixture bằng biến Gemini giả. Cấu hình E2E chỉ trỏ adapter test tới loopback qua đường inject dành riêng cho test, không tạo biến production endpoint công khai. Sau khi caller cuối cùng đã chuyển, xóa `OllamaAdapterOptions`, `createOllamaEmbeddingAdapter` và implementation `/api/embed`.

- [ ] **Step 5: Kiểm tra không lộ key**

Dùng key giả có marker độc nhất trong test, kích hoạt lỗi fixture rồi assert marker không xuất hiện trong error, response hoặc output được lưu. Không in toàn bộ environment.

- [ ] **Step 6: Chạy focused integration**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 --test-name-pattern="embedding|indexing|knowledge adapter" tests/integration/*.test.ts`

Expected: PASS; fixture nhận request Gemini, không có request Internet.

- [ ] **Step 7: Xác nhận không còn caller Ollama**

Run: `rg -n "createOllama|OLLAMA_|/api/embed|qwen3-embedding" src tests scripts playwright.config.ts .env.example`

Expected: không có kết quả trong đường chạy hiện hành; nếu còn, chỉ là fixture lịch sử được ghi rõ và không được import.

- [ ] **Step 8: Commit composition**

```bash
git add src/server/embedding-provider.ts .env.example tests/integration/embedding-provider.test.ts tests/integration/knowledge-adapter.test.ts tests/integration/knowledge-indexing.test.ts tests/fixtures/embedding-service-cli.ts playwright.config.ts
git commit -m "feat: compose Gemini embedding provider"
```

### Task 5: Giữ đúng ranh giới T03/T04 và tính nhất quán T05

**Files:**
- Create: `src/server/embedding-input.ts`
- Create: `tests/unit/embedding-input.test.ts`
- Modify: `src/server/knowledge-base.ts`
- Modify: `src/server/vector-index.ts`
- Modify: `src/server/knowledge-next-adapter.ts`
- Modify: `src/app/(protected)/documents/document-upload-form.tsx`
- Test: `tests/integration/knowledge-indexing.test.ts`
- Test: `tests/integration/knowledge-retrieval.test.ts`
- Test: `tests/integration/knowledge-lifecycle.test.ts`
- Test: `tests/integration/source-access.test.ts`
- Test: `tests/integration/auth-adapter.test.ts`

**Interfaces:**
- Consumes: Gemini provider từ Task 4 và metadata document/version hiện có.
- Produces: `formatGeminiDocumentInput(title: string | null, content: string): string`, `formatGeminiQuestionInput(query: string): string`; `VectorRecord` có `modelId`/`dimensions`; `VectorIndex.query()` yêu cầu cùng `modelId`/`dimensions`; policy gate và lỗi route an toàn.

- [ ] **Step 1: Viết test định dạng retrieval**

Trong `tests/unit/embedding-input.test.ts`, assert chunk gửi embedding theo `title: {title} | text: {content}` và query theo `task: question answering | query: {content}`; title thiếu dùng `none`. Chuỗi gốc trong PostgreSQL không bị thay đổi bởi prefix.

- [ ] **Step 2: Viết test model/collection guard**

Thêm `modelId` và `dimensions` vào metadata mỗi vector. Query Chroma phải lọc đồng thời `accessLevel`, `modelId` và `dimensions`; record Ollama, record Gemini khác model hoặc record cũ thiếu metadata không được trả về. Cùng model và 1.024 chiều tiếp tục hoạt động.

- [ ] **Step 3: Viết test lỗi provider không tạo thành công giả**

Với `401`, `403`, `429`, `5xx`, timeout và response sai, assert version không chuyển sang `indexed`, không publish, không để vector dùng được và lỗi client không chứa key/upstream body.

- [ ] **Step 4: Viết test ranh giới T03/T04**

Assert upload draft không gọi embedding; student không được index; CSRF/Origin sai bị chặn trước provider; tài liệu `staff` bị chặn nếu chưa có quyết định cho phép. Public lab document được index khi policy cho phép.

- [ ] **Step 5: Chạy test để xác nhận thất bại**

Run: `node --test tests/unit/embedding-input.test.ts`

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 --test-name-pattern="Gemini|model mismatch|upload does not embed|staff policy" tests/integration/*.test.ts`

Expected: FAIL ở prefix/model/policy mới.

- [ ] **Step 6: Cài thay đổi tối thiểu**

Cài hai helper thuần với đúng signature trong Interfaces; truyền model/dimensions hiện hành vào vector upsert/query; giữ kiểm quyền hiện tại trước mọi network call. Chặn index `staff` trước embedding. UI chỉ giải thích rằng thao tác index gửi nội dung tới nhà cung cấp AI bên ngoài, không hiển thị provider secret.

- [ ] **Step 7: Chạy hồi quy T03–T05.6**

Run: `npm run test:integration`

Run: `npm test`

Expected: tất cả PASS; auth, upload, publish/revoke, source access và retrieval không hồi quy.

- [ ] **Step 8: Commit lifecycle guards**

```bash
git add src/server/embedding-input.ts src/server/knowledge-base.ts src/server/vector-index.ts src/server/knowledge-next-adapter.ts "src/app/(protected)/documents/document-upload-form.tsx" tests/unit/embedding-input.test.ts tests/integration
git commit -m "feat: enforce Gemini knowledge boundaries"
```

### Task 6: Chuyển T05.7 sang E2E và smoke Gemini

**Files:**
- Modify: `tests/e2e/knowledge-lifecycle.spec.ts`
- Modify: `tests/e2e/global-teardown.ts`
- Modify: `scripts/smoke-knowledge.ts`
- Modify: `tests/unit/knowledge-smoke-safety.test.ts`
- Modify: `docs/superpowers/plans/2026-11-10-t05-7-management-ui-smoke.md`

**Interfaces:**
- Consumes: fixture Gemini, UI Tailwind và lifecycle đã bảo vệ.
- Produces: E2E không cloud, live smoke có cổng an toàn và quy trình re-index/rollback.

- [ ] **Step 1: Viết E2E fixture Gemini**

Desktop/mobile chạy create → upload → index → publish → retrieve/source → revoke. Assert upload chưa tăng request count, index mới gọi fixture, quyền student/staff giữ nguyên và UI không tràn ngang.

- [ ] **Step 2: Viết test an toàn smoke**

Assert script từ chối chạy khi thiếu cờ xác nhận, thiếu `GEMINI_API_KEY`, database/Chroma ngoài allowlist test hoặc collection không có run ID. Assert mọi cleanup chỉ nhắm dữ liệu do run tạo.

- [ ] **Step 3: Chuyển script live smoke**

Ghi provider/model/dimensions, timestamps, latency, số request và chi phí/quota quan sát được; không ghi key, vector, nội dung riêng, cookie hoặc token. Không retry mù với `429`; báo lỗi rõ và giữ bằng chứng an toàn.

- [ ] **Step 4: Viết runbook re-index/rollback**

Trong kế hoạch T05.7, mô tả tạo collection Gemini mới, index lại dữ liệu lab, kiểm toàn bộ metadata model rồi mới chuyển query; rollback quay về collection Ollama cũ. Không có bước xóa tự động.

- [ ] **Step 5: Chạy E2E bằng fixture**

Run: `npm run test:e2e -- tests/e2e/knowledge-lifecycle.spec.ts`

Expected: PASS ở desktop/mobile, không tiêu thụ quota Gemini thật.

- [ ] **Step 6: Chạy smoke thật khi đủ điều kiện**

Run: `npm run lab:knowledge-smoke -- --confirm-live-gemini`

Expected: PASS create/index/publish/retrieve/revoke/cleanup trên collection test; nếu chưa có phê duyệt/key thì ghi `NOT RUN`, không đánh dấu T05.7 hoàn tất.

- [ ] **Step 7: Commit T05.7**

```bash
git add tests/e2e/knowledge-lifecycle.spec.ts tests/e2e/global-teardown.ts scripts/smoke-knowledge.ts tests/unit/knowledge-smoke-safety.test.ts docs/superpowers/plans/2026-11-10-t05-7-management-ui-smoke.md
git commit -m "test: validate Gemini knowledge lifecycle"
```

### Task 7: Chạy cổng chất lượng và cập nhật bằng chứng T01–T05

**Files:**
- Modify: `README.md`
- Modify: `tasks/todo.md`
- Modify: `tasks/plan.md`
- Modify: `docs/test-cases/t01-t05.md`
- Modify only after actual execution: `docs/test-cases/ket-qua-t01-t05.xlsx`

**Interfaces:**
- Consumes: kết quả thật từ Tasks 1–6.
- Produces: hướng dẫn chạy và trạng thái T01–T05 có thể kiểm toán.

- [ ] **Step 1: Chạy toàn bộ cổng chất lượng**

Run: `npm run typecheck`

Run: `npm run lint`

Run: `npm run format:check`

Run: `npm test`

Run: `npm run test:integration`

Run: `npm run build`

Run: `npm run test:e2e`

Expected: tất cả PASS; build/test thường không gọi Gemini thật.

- [ ] **Step 2: Rà bí mật và dấu vết Ollama hiện hành**

Run: `rg -n "NEXT_PUBLIC_GEMINI|GEMINI_API_KEY=.+|OLLAMA_|createOllama|/api/embed|qwen3-embedding" . -g '!node_modules' -g '!.git' -g '!docs/superpowers/plans/*'`

Expected: không có key thật; Ollama chỉ còn trong lịch sử/bằng chứng migration được ghi rõ, không còn trong source/config/test hiện hành.

- [ ] **Step 3: Cập nhật README**

Mô tả biến môi trường Gemini, phụ thuộc Internet, fixture test, live smoke, chính sách dữ liệu và Tailwind. Không chép key thật hoặc tuyên bố smoke đạt nếu chưa chạy.

- [ ] **Step 4: Cập nhật testcase và bảng kết quả**

Ghi lại các ca T01/T02/T03/T04/T05 bị ảnh hưởng. Chỉ cập nhật Excel bằng kết quả vừa chạy; ca live smoke chưa chạy phải là `NOT RUN` hoặc tương đương, không tái dùng kết quả Ollama.

- [ ] **Step 5: Cập nhật trạng thái công việc**

T01 chỉ đóng lại sau quyết định privacy/quota; T02 đóng sau build/E2E Tailwind; T03 đóng sau auth regression; T04 đóng sau upload/policy tests; T05.3–T05.7 đóng sau test tương ứng. T05.7 và migration tổng thể chỉ hoàn tất sau live smoke và re-index được chứng minh.

- [ ] **Step 6: Commit tài liệu và bằng chứng**

```bash
git add README.md tasks/todo.md tasks/plan.md docs/test-cases/t01-t05.md docs/test-cases/ket-qua-t01-t05.xlsx
git commit -m "docs: record T01 to T05 Gemini migration evidence"
```

## Definition of Done

- T01 có quyết định Gemini, retrieval format, privacy, quota/chi phí và testcase được duyệt.
- T02 chứng minh Tailwind 4 build đúng, responsive/keyboard đạt và Gemini key không vào client.
- T03 chứng minh auth/role/CSRF/Origin không hồi quy và lỗi Gemini không bỏ qua quyền.
- T04 chứng minh upload không gọi Gemini và chỉ index dữ liệu được phép.
- T05 không còn dependency Ollama trong đường chạy; adapter, fixture, index, retrieve, route, UI và E2E dùng Gemini đúng hợp đồng.
- Dữ liệu lab cần dùng đã re-index bằng cùng model/format; không trộn collection Ollama và Gemini.
- Full quality gate đạt; live smoke có bằng chứng an toàn. Nếu live smoke hoặc phê duyệt tài liệu `staff` chưa có, trạng thái phải thể hiện rõ phần còn mở.

## Tài liệu kỹ thuật đối chiếu

- Google Gemini Embeddings: `https://ai.google.dev/gemini-api/docs/embeddings` — model, dải kích thước, prefix retrieval và yêu cầu re-embed khi đổi không gian vector.
- Google Generative Language v1beta service definition: `https://github.com/googleapis/googleapis/blob/master/google/ai/generativelanguage/v1beta/generative_service.proto` — hợp đồng `batchEmbedContents` và thứ tự response.
- Tailwind CSS với Next.js: `https://tailwindcss.com/docs/installation/framework-guides/nextjs` — `@tailwindcss/postcss` và `@import "tailwindcss"`.
