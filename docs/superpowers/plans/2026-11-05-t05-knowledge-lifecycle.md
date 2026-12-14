# T05 Knowledge Lifecycle Implementation Plan

> **Trạng thái hiện hành 01/12/2026:** T05/T05.7 đạt nghiệm thu kỹ thuật lab với provider OpenAI-compatible theo quyết định 26/11; xem [bằng chứng bổ sung](../../research/evidence/2026-12-01-t05-t06-acceptance.md) và `tasks/todo.md`. Các mô tả provider/cổng chi phí và checkbox triển khai bên dưới được giữ làm lịch sử, không thay thế kết quả kiểm chứng hiện hành. Phí/quota dashboard mới chưa quan sát; M1 trình diễn trực tiếp theo dõi riêng.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cho can bo trich xuat va lap chi muc tai lieu nhap o T04, phat hanh/thu hoi co kiem soat, va cho nguoi dung da dang nhap truy xuat/xem dung nguon theo quyen hien tai.

**Architecture:** PostgreSQL la nguon chuan cho phien ban, doan van, trang thai, hieu luc va quyen; Chroma chi giu vector va dinh danh doan de tim ung vien. Moi ket qua tu Chroma phai duoc doi chieu lai PostgreSQL truoc khi tra ve, nen thu hoi co hieu luc ngay ca khi vector cu chua duoc don. Tep goc tiep tuc nam trong kho rieng cua T04 va chi duoc doc qua handler da xac thuc.

**Tech Stack:** Next.js 16.4 App Router/Route Handlers tren Node.js, TypeScript strict, PostgreSQL 17/`pg`, Chroma server 1.5.3 voi `chromadb@3.4.3`, `pdfjs-dist@6.3.289`, `node:test`, Playwright. Giu server Chroma hien tai; Task 4 phai xac minh client/server qua `heartbeat()` va `version()` truoc khi viet du lieu.

**Spec:** [Dac ta v0.5](../specs/2026-10-22-adversarial-rag-design.md), dac biet FR-04/FR-05 va muc 6.1, 7.1-7.3, 8.2-8.4; [UC-12/UC-13](../../use-cases.md); [ke hoach tong T04-T05](2026-10-23-doan2-work-plan.md#t05--chi-muc-phat-hanh-thu-hoi-va-xem-nguon-tuan-3).

## Dependency gates

- T03 da hoan thanh va la nen xac thuc/quyen.
- Khong bat dau Task 1 cho toi khi T04 dat nghiem thu: upload/list phien ban `draft`, migration `002-knowledge.ts`, kho tep rieng ngoai `public/`, va `createDocument(...)` da co test tich hop.
- Task 3 la decision gate: truoc khi dispatch, T01 phai ghi provider/model/protocol, bien secret, timeout va ngan sach duoc phep vao `docs/research/decisions.md`; cap nhat danh sach tep/package provider-cu-the cua Task 3. Neu chua co quyet dinh, dung tai Task 2 thay vi tu chon provider hoac giao thuc.
- T05 co the dung embedding gia lap trong unit/integration va Chroma that tai lab. Chi danh dau T05 hoan thanh sau khi adapter provider that cua Task 3 va smoke Task 7 da ghi model ID/chi phi. Khong tu chon dich vu tra phi.

## Global Constraints

- Chi `staff` duoc index, phat hanh, thu hoi va xem ban nhap trong man quan ly; `student` khong goi duoc cac mutation nay.
- `public` nghia la moi nguoi **da dang nhap**; `staff` chi can bo. Khong tao URL tep cong khai.
- Chu trinh nghiep vu giu `draft -> indexed -> published -> revoked`; loi index chuyen `failed`. Retry `indexed`/`published`/`revoked` tra trang thai hien tai, khong nhan tac dung phu.
- Tep toi da 10 MiB; PDF toi da 200 trang; tu choi PDF ma hoa, khong co text hoac khong doc duoc. Khong OCR, khong chay JavaScript trong PDF, khong tai URL nguon/URL nhung.
- Moi chunk gioi han 1.200 ky tu Unicode, overlap 200 ky tu, khong tron hai trang PDF; TXT co `page: null`. Chuan hoa line ending va khoang trang truoc khi SHA-256.
- Moc hieu luc dung khoang nua mo: `effectiveFrom <= referenceAt` va `effectiveTo IS NULL OR referenceAt < effectiveTo`; moi thoi gian la UTC trong DB.
- Moi mutation kiem session, role, exact Origin va CSRF gan phien. Moi response du lieu/tep dat `Cache-Control: private, no-store` va khong tra storage key, duong dan, stack trace hay metadata trai quyen.
- Khong giu transaction PostgreSQL trong luc doc PDF, goi embedding hoac Chroma. Lay process permit truoc khi trich xuat, trich xuat xong moi lay DB lock; index dung `pg_try_advisory_lock` de tra `409 INDEX_BUSY` ngay neu trung phien ban, khong cho. Luon unlock/release client/permit trong `finally`.
- Toi da bon pipeline index dong thoi trong mot tien trinh; yeu cau thu nam tra 429 truoc khi doc kho tep hay parse PDF. Embedding va tung request Chroma co timeout 15 giay, cong viec index sau khi lay DB lock co ngan sach 40 giay va dung `AbortSignal` khi adapter ho tro. Khi loi, uu tien co gang ghi trang thai va don du lieu nen tong thoi gian co the vuot 40 giay; khong dam bao ghi duoc trang thai khi DB khong san sang.
- Chroma collection test co ten rieng tung lan chay va chi xoa collection do; khong goi `reset()`. Test PostgreSQL chi xoa cac hang do chinh lan chay tao.
- Route dynamic cua Next 16 phai `await params`; Server Component goi nghiep vu truc tiep thay vi fetch vong qua API.
- Khong goi embedding/LLM that trong unit test, build hoac test mac dinh.
- Moi lat tao signature/seam toi thieu tra loi `NOT_IMPLEMENTED`/HTTP 501 truoc khi viet test; RED chi duoc chap nhan khi assertion hanh vi sai, khong phai do loi import, migration chua chay hoac dich vu chua khoi dong.

## File map

| Tep | Trach nhiem |
|---|---|
| `src/contracts/knowledge.ts` | DTO va union trang thai/quyen an toan de chia se |
| `migrations/002b-knowledge-indexing.ts` | Revision/audit/index metadata bo sung sau migration T04 |
| `src/server/document-extraction.ts` | Xac minh PDF/TXT, trich text va chunk xac dinh |
| `src/server/embedding-adapter.ts` | Adapter thuan TypeScript cho protocol provider da duoc T01 chot |
| `src/server/embedding-provider.ts` | Composition `server-only`; doc config/secret va khong co fallback gia |
| `src/server/vector-index.ts` | Cong Chroma va `EmbeddingProvider`; khong quyet dinh quyen |
| `src/server/knowledge-base.ts` | Dieu phoi index, state transition, retrieval va doc tep |
| `src/server/knowledge-next-adapter.ts` | Bien Request/cookie/CSRF thanh loi goi nghiep vu va response an toan |
| `src/app/api/**/route.ts` | Route mong, Node runtime, khong chua nghiep vu |
| `src/app/(protected)/documents/page.tsx` | Man staff quan ly phien ban va cac action T05 |

## Review Focus

1. Chroma tra chunk cua ban vua thu hoi hoac da sua metadata: PostgreSQL loai bo truoc khi noi dung/ten nguon ra khoi server.
2. Hai yeu cau index cung luc, provider treo hoac retry sau loi giua chung: yeu cau trung tra 409 co gioi han, session DB duoc giai phong, ID chunk khong doi va khong co ban `indexed` mot phan.
3. Nguoi dung doan UUID cua nguon `staff`, `draft`, `failed` hoac khong ton tai: cung nhan 404 chung, khong lo title/trang thai.
4. PDF 201 trang, ma hoa, chi co anh/khong text, hoac parser loi: thanh `failed`, khong tao ban phat hanh hay vector co the truy xuat.
5. Tep bi thay doi/mat sau index hoac revision cu phat hanh dong thoi: checksum/revision chan thao tac va khong phuc vu tep sai.

---

### Task 1: Lock the T05 contract and forward schema

Detailed execution plan: [T05.1 knowledge contract/schema](2026-11-06-t05-1-knowledge-contract-schema.md).

**Completed 09/11/2026:** forward schema/runtime grants in `a4c4a4d` and safe lifecycle contract/DTO compatibility in `655bd1c`; focused suites 6/6 and 20/20, full integration 47/47, unit 11/11, typecheck/lint/format/build all passed. T05.2 is the next task.

**Files:**
- Modify: `src/contracts/knowledge.ts`
- Modify: `src/server/knowledge-base.ts`
- Create: `migrations/002b-knowledge-indexing.ts`
- Modify: `scripts/migrate.ts`
- Modify: `scripts/provision-lab.ts`
- Create: `tests/integration/source-access.test.ts`

**Interfaces:**
- Consumes: T04 `DocumentVersionDto`, `DocumentUploadInput`, `documents`, `document_versions`, `chunks`, and private-storage contract.
- Produces:
  - `type AccessLevel = "public" | "staff"`
  - `type DocumentVersionStatus = "draft" | "indexed" | "published" | "revoked" | "failed"`
  - `type RetrievedChunk = { chunkId: string; documentVersionId: string; documentTitle: string; text: string; page: number | null; score: number }`
  - `type SourceFile = { title: string; mediaType: "application/pdf" | "text/plain; charset=utf-8"; bytes: Uint8Array; pageCount: number | null }`
  - `document_versions.revision`, `page_count`, `index_model`, `index_dimensions`, `index_chunk_count`, `index_manifest_sha256`, `indexed_at`, `published_by`, `published_at`, `revoked_by`, `revoked_at`, `failure_code`; runtime role chi duoc ghi dung cot lifecycle/chunk, khong DDL.
  - Seam hanh vi duoc task so huu them ngay truoc test do, sau khi port phu thuoc da ton tai; Task 1 khong tao interface `unknown`/gia cho embedding hay Chroma.

- [x] **Step 1: Write the failing schema/permission tests.** Assert status/revision/audit constraints, `effectiveTo > effectiveFrom`, one stable chunk per `(documentVersionId, chunkIndex)`, runtime role cannot run DDL/read migration records/change `users.role`, and migration reruns cleanly.
- [x] **Step 2: Run the focused test and confirm RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/source-access.test.ts`

  Expected: FAIL because migration `002b` and the T05 fields do not exist.
- [x] **Step 3: Add the DTOs and forward migration.** Import `002b` after `002-knowledge` in `scripts/migrate.ts`; grant only required table/sequence privileges in `provision-lab.ts`. Do not edit the already-applied T04 migration after T04 ships.
- [x] **Step 4: Re-run the focused test.** Expected: schema and least-privilege subtests PASS.
- [x] **Step 5: Commit.**

  Implemented as `a4c4a4d feat: migrate knowledge lifecycle schema` and `655bd1c feat: define knowledge lifecycle contract`.

### Task 2: Extract and chunk PDF/TXT deterministically

Detailed execution plan: [T05.2 document extraction and deterministic chunking](2026-11-09-t05-2-document-extraction.md).

**Completed 10/11/2026:** exact `pdfjs-dist@6.3.289` contract in `7ec5d67`, deterministic TXT normalization/chunking in `b955fe1`, page-aware offline PDF extraction/fixtures in `cff8d3b`, binary fixture preservation in `ef96a93`, and final-review strict truncation/NFC-boundary coverage in `50f6b0d`; focused extraction 16/16, unit 27/27, integration 47/47, typecheck/lint/format/build all passed. T05.3 is the next decision gate; T05 remains open.

**Files:**
- Create: `src/server/document-extraction.ts`
- Create: `tests/unit/document-extraction.test.ts`
- Create: `tests/fixtures/documents/` (small synthetic valid, encrypted, 201-page, and no-text PDFs)
- Modify: `package.json`
- Modify: `package-lock.json`

**Interfaces:**
- Consumes: a verified private-storage file from T04 and its declared media type.
- Produces: `extractDocument(input: { bytes: Uint8Array; mediaType: "application/pdf" | "text/plain" }): Promise<{ pageCount: number | null; chunks: Array<{ chunkIndex: number; text: string; page: number | null; sha256: string }> }>`.

- [x] **Step 1: Add the compile-only extraction seam.** Create the exact exported signature above with a typed `NOT_IMPLEMENTED` result, then run `npm run typecheck` so imports/configuration are green.
- [x] **Step 2: Write failing extraction tests.** Cover UTF-8 TXT, a two-page text PDF, exact 200-page acceptance, 201-page rejection, encrypted rejection, image/no-text rejection, malformed PDF, stable chunk hashes/order, 1.200/200 boundaries, and no cross-page chunk.
- [x] **Step 3: Run and confirm behavioral RED.**

  Run: `node --test tests/unit/document-extraction.test.ts`

  Expected: module loads and tests FAIL on `NOT_IMPLEMENTED`, not import/configuration.
- [x] **Step 4: Pin `pdfjs-dist@6.3.289` and implement extraction.** Use the PDF.js display API in Node with network/external resource loading disabled; treat password prompts, parser failures and empty normalized text as typed validation failures. No OCR or URL input.
- [x] **Step 5: Re-run the focused test.** Expected: all extraction cases PASS without network.
- [x] **Step 6: Commit.**

  Implemented as `7ec5d67 feat: define document extraction contract`, `b955fe1 feat: chunk UTF-8 documents deterministically`, `cff8d3b feat: extract page-aware PDF chunks`, `ef96a93 fix: preserve PDF fixture bytes`, and `50f6b0d fix: reject truncated PDF documents`.

### Task 3: Compose the approved embedding provider without a fake production fallback

Detailed execution plan: [T05.3 approved embedding provider](2026-11-10-t05-3-embedding-provider.md).

**Completed 10/11/2026:** Ollama loopback adapter and server-only composition in
`87a8d75`, `63d9880`, `2b9b5ed`, `f10a329`, `bb6fea4`, and `b900bc5`; focused
provider 15/15, full unit 42/42, integration 55/55, typecheck/lint/format/build
all passed. T05.4 is now complete; T05.5 is the next task and T05 remains open.

**Files:**
- Create: `src/server/embedding-adapter.ts`
- Create: `src/server/embedding-provider.ts`
- Create: `tests/unit/embedding-provider.test.ts`
- Create: `tests/integration/embedding-provider.test.ts`
- Create: `tests/fixtures/embedding-service.ts`
- Modify: `.env.example`
- Modify: `docs/research/decisions.md`

**Interfaces:**
- Consumes: provider/model/protocol/secret-name/timeout/budget decision from T01. This task may not choose them.
- Produces:
  - `type EmbeddingProvider = { readonly modelId: string; readonly dimensions: number; embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]> }`
  - `getEmbeddingProvider(): EmbeddingProvider`, server-only, with no `NEXT_PUBLIC_*` values and no fake/local fallback in application code.
  - Test fixture runs as a separate loopback service speaking the exact approved provider protocol; E2E points normal server configuration at it, so production code is unchanged.

- [x] **Step 1: Verify the T01 decision gate.** Confirm the exact provider contract and allowed budget are recorded. If absent, mark Task 3 blocked and stop T05 execution; do not add a generic arbitrary-URL adapter.
- [x] **Step 2: Add compile-only adapter/factory seams and the provider-specific test service.** Pure adapter and server-only factory initially throw typed `NOT_IMPLEMENTED`; start the fixture independently and prove its health endpoint before running behavioral tests.
- [x] **Step 3: Write failing provider tests.** Unit-test only the pure adapter: request/response mapping for the approved protocol, model/dimension validation, batches, 15-second abort, and 429/5xx/network/invalid-vector mapping to `EMBEDDING_UNAVAILABLE`. Integration-test the `server-only` composition: secret absent from errors/logs and missing config fails closed.
- [x] **Step 4: Run and confirm behavioral RED.**

  Run: `node --test tests/unit/embedding-provider.test.ts` then `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/embedding-provider.test.ts`

  Expected: module/config load and fixture health PASS under their correct runners; behavioral assertions FAIL on `NOT_IMPLEMENTED`, not the `server-only` marker.
- [x] **Step 5: Implement only the approved adapter and server-only composition.** Pin its SDK only if smaller/safer than the documented HTTPS contract; record the exact package/version and environment variable names in the decision log.
- [x] **Step 6: Re-run focused tests.** Expected: PASS without paid/external calls.
- [x] **Step 7: Commit.**

  `git commit -m "feat: configure approved embedding provider"`

### Task 4: Index into real Chroma with bounded concurrency

Detailed execution plan: [T05.4 Chroma indexing pipeline](2026-11-10-t05-4-chroma-indexing.md).

**Files:**
- Create: `src/server/vector-index.ts`
- Modify: `src/server/knowledge-base.ts`
- Modify: `package.json`
- Modify: `package-lock.json`
- Test: `tests/integration/source-access.test.ts`

**Interfaces:**
- Consumes: Task 2 chunks; Task 3 `EmbeddingProvider`; T04 private storage; `CHROMA_URL`.
- Produces:
  - `indexDocumentVersion(ctx: RequestContext, versionId: string, services?: KnowledgeServices): Promise<DocumentVersionDto>`
  - `type KnowledgeServices = { pool: Pool; storage: DocumentStorage; embeddings: EmbeddingProvider; vectors: VectorIndex; extract: typeof extractDocument; permits: IndexingPermitPool; now(): Date }`; production composition uses T04/T05.2/T05.3/T05.4, tests inject explicitly.
  - `VectorIndex.upsert`, `query`, and best-effort `deleteByDocumentVersion`; Chroma IDs are the stable PostgreSQL chunk UUIDs.

- [ ] **Step 1: Add a compile-only vector seam.** Create the exact interfaces with methods returning typed `NOT_IMPLEMENTED`; confirm Chroma `heartbeat()`/`version()` and migrations are green first.
- [ ] **Step 2: Add failing index tests.** With Chroma that and deterministic injected embeddings, assert student denial, draft-to-indexed, chunk UUID stability on retry, same-version contention returns 409 immediately, fifth concurrent pipeline returns 429 without reading storage/calling extractor/taking a DB client, parser failure releases its permit, dimension/count mismatch fails, provider timeout releases advisory lock/client, Chroma/embedding failure records `failed`, and no partial failure becomes retrievable.
- [ ] **Step 3: Run and confirm behavioral RED.**

  Run: `docker compose up -d chroma` then the focused integration command from Task 1.

  Expected: services/imports are green and assertions FAIL on `NOT_IMPLEMENTED`, 409/429 or timeout behavior.
- [ ] **Step 4: Pin `chromadb@3.4.3`, verify it against the existing Chroma 1.5.3 service, and implement the minimum pipeline.** Acquire one of four process permits before reading/extracting. After extraction, call `pg_try_advisory_lock`; on success, upsert canonical chunks in a short DB transaction, embed outside transactions with a 15-second abort, upsert vectors with a 15-second abort, and atomically verify chunk count/hash/model/dimensions before setting `indexed`. Release lock, client and permit in `finally`, including extraction failure. Retry from `failed`; never index `published`/`revoked`. If `heartbeat()`/`version()` shows incompatibility, stop and record the mismatch; do not silently upgrade the persisted server volume inside this task.
- [ ] **Step 5: Re-run focused tests twice.** Expected: PASS both times with the same chunk IDs, no duplicate vectors, no leaked locks/connections.
- [ ] **Step 6: Commit.**

  `git commit -m "feat: index knowledge chunks in Chroma"`

### Task 5: Create new versions, publish, revoke, retrieve, and read safely

Detailed execution plan: [T05.5 lifecycle and authorized access](2026-11-10-t05-5-lifecycle-access.md).

Completion: focused lifecycle/retrieval 26/26, unit 44/44 and integration
117/117; typecheck, lint, format and build passed on 11/11/2026. T05 remains
open; T05.6 is next. Version allocation uses a transaction-scoped advisory lock
as documented in the detailed plan.

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Test: `tests/integration/source-access.test.ts`

**Interfaces:**
- Consumes: Task 1 lifecycle fields and Task 4 vector candidates.
- Produces:
  - `createDocumentVersion(ctx: RequestContext, documentId: string, input: DocumentUploadInput): Promise<DocumentVersionDto>`; locks the parent document, allocates the next integer version, writes a new private object/checksum and never overwrites an older version.
  - `publishDocumentVersion(ctx: RequestContext, versionId: string, expectedRevision: number): Promise<DocumentVersionDto>`
  - `revokeDocumentVersion(ctx: RequestContext, versionId: string, expectedRevision: number): Promise<DocumentVersionDto>`
  - `retrieveSources(ctx: RequestContext, query: string, referenceAt: Date, services?: KnowledgeServices): Promise<RetrievedChunk[]>`
  - `readSource(ctx: RequestContext, versionId: string, page?: number): Promise<SourceFile>`

- [ ] **Step 1: Write failing lifecycle/access tests against Task 1 seams.** Cover student/unknown-document denial for new versions; two concurrent uploads allocate distinct consecutive versions; each has an independent storage key/checksum; a published predecessor remains byte-for-byte unchanged; storage write is removed if DB insert fails. Also cover indexed-only publish; stale revision/concurrent publish 409-equivalent domain error; idempotent retry; `public` versus `staff`; date boundaries; draft/indexed/failed/revoked/nonexistent all absent; Chroma stale/foreign IDs rejected; revoke wins immediately even when vector deletion fails; missing/tampered file rejected by checksum; page must be positive and within PDF bounds.
- [ ] **Step 2: Run and confirm behavioral RED.** Use the focused integration command; imports/migrations/services must be green and assertions fail on the typed Task 1 seams.
- [ ] **Step 3: Implement append-only version allocation, state transitions and PostgreSQL recheck.** Reuse T04 upload validation/storage and lock the parent row while allocating the next version; compensate a private object only when this request wrote it and DB insertion fails. Query at most 60 allowed-metadata candidates for a six-chunk result, then join by chunk UUID and require current `published`, access and effective window in PostgreSQL. Commit `revoked` before best-effort Chroma cleanup. `readSource` serves only currently published, currently authorized versions; staff preview remains a separate T04 management operation.
- [ ] **Step 4: Re-run focused tests.** Expected: all lifecycle, race, stale-vector and file-integrity cases PASS.
- [ ] **Step 5: Commit.**

  `git commit -m "feat: publish revoke and authorize knowledge sources"`

### Task 6: Expose authenticated Route Handlers

Detailed execution plan: [T05.6 protected knowledge routes](2026-11-10-t05-6-knowledge-routes.md).

Completion: staff mutation routes and shared HTTP boundary verified; focused
T04/route/lifecycle 40/40, unit 44/44, integration 118/118, typecheck, lint,
format and build passed on 11/11/2026. T05 remains open; T05.7 is next.

**Files:**
- Create: `src/server/knowledge-next-adapter.ts`
- Create: `src/app/api/document-versions/[id]/indexing/route.ts`
- Create: `src/app/api/document-versions/[id]/publications/route.ts`
- Create: `src/app/api/document-versions/[id]/revocations/route.ts`
- Create: `src/app/api/documents/[id]/versions/route.ts`
- Test: `tests/integration/knowledge-adapter.test.ts`

**Interfaces:**
- Consumes: T03 cookie/CSRF/Origin semantics and Tasks 4-5 domain functions.
- Produces: four staff-only POST handlers; multipart version upload reuses exact T04 `DocumentUploadInput`, body empty for indexing, and exact `{ expectedRevision: integer }` for publish/revoke; success/error envelopes from spec section 7.3.

- [ ] **Step 1: Add thin route seams returning HTTP 501.** Await `params` and export the correct methods so typecheck/import/configuration are green before behavioral tests.
- [ ] **Step 2: Write failing handler tests.** Cover missing/expired cookie 401, student 403, bad/missing Origin or CSRF 403, malformed UUID/body 400/422, repeat-version upload limits, stale state/index busy 409, process saturation 429, dependency outage 503, no secret/internal path in response, and `private, no-store` on every outcome.
- [ ] **Step 3: Run and confirm behavioral RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-adapter.test.ts`

  Expected: handlers load and assertions FAIL against HTTP 501, not import/configuration.
- [ ] **Step 4: Implement one shared server-only adapter and thin Node-runtime routes.** Await dynamic `params`; map typed domain errors to the spec status codes; do not accept role, actor, storage key, provider config or model ID from the request.
- [ ] **Step 5: Re-run focused adapter plus T03 auth regressions.** Expected: both suites PASS.
- [ ] **Step 6: Commit.**

  `git commit -m "feat: expose protected knowledge lifecycle routes"`

### Task 7: Add source delivery, management UI, and end-to-end proof

Detailed execution plan: [T05.7 management UI and live smoke](2026-11-10-t05-7-management-ui-smoke.md).

**Files:**
- Create: `src/app/api/sources/[id]/route.ts`
- Modify: `src/app/(protected)/documents/page.tsx`
- Create: `tests/e2e/knowledge-lifecycle.spec.ts`
- Modify: `playwright.config.ts`
- Create: `docs/operations/t05-knowledge.md`

**Interfaces:**
- Consumes: Task 5 `readSource`, Task 6 version route, and T04 document-management page.
- Produces: authenticated source response and staff controls for index/publish/revoke; no public file path.

- [ ] **Step 1: Add a source route seam returning HTTP 501 and configure the separate Task 3 loopback embedding fixture for E2E.** No test-only branch or fake fallback is imported by application code.
- [ ] **Step 2: Write failing HTTP/E2E tests.** Staff creates a second append-only version, indexes and publishes a synthetic source; student can open `public` but not `staff`; source response has checked media type, safe filename, `X-Content-Type-Options: nosniff`, sandbox CSP and `private, no-store`; after staff revokes, the same URL and retrieval return no content. Run desktop and mobile.
- [ ] **Step 3: Run and confirm behavioral RED.**

  Run: `npm run test:e2e -- tests/e2e/knowledge-lifecycle.spec.ts`

  Expected: route imports/configuration and embedding fixture health PASS; source/UI assertions FAIL against HTTP 501 or missing behavior.
- [ ] **Step 4: Implement source delivery and the smallest management UI.** Render status/revision/error as text, disable impossible actions, refresh from server after each mutation, and never expose `storageKey`. Use `Content-Disposition: inline` with a sanitized server-generated filename; page is a validated hint only, not a path or alternate file selector.
- [ ] **Step 5: Document and run the live-lab smoke with the approved real provider.** Record Chroma server/client versions, collection name, embedding provider/model ID/dimensions, one publish/retrieve/revoke sequence, elapsed time and actual cost. If T01 provider/budget is still open, leave this checkbox and T05 unchecked; do not substitute the loopback fixture result.
- [ ] **Step 6: Run the complete verification gate.**

  Run: focused unit/integration/E2E tests, then `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check`, and `npm run build`.

  Expected: all exit 0; build does not connect to PostgreSQL, Chroma or embedding services.
- [ ] **Step 7: Commit and update tracking.** Check T05 in `tasks/todo.md` only when the live smoke and all gates above have evidence.

  `git commit -m "feat: complete knowledge source lifecycle"`

## Out of scope for T05

- Chat, prompt construction, LLM generation and citation validation belong to T06.
- Frozen corpus manifests/index versions belong to T12.
- OCR, Office files, URL ingestion, background job queues, hosted Chroma and public deployment are not added.
- T05 does not activate the three THPT academic rules or complete the 20-40-document T01 corpus.

## Implementation references

- [Chroma TypeScript client reference](https://docs.trychroma.com/reference/typescript/index): client/server connection, collection and version/heartbeat APIs.
- [Chroma official client/server guide](https://github.com/chroma-core/docs/blob/main/docs/usage-guide.md): explicit embeddings and server-backed JavaScript client behavior.
- [PDF.js official getting started](https://mozilla.github.io/pdf.js/getting_started/): supported display-layer package and current distribution layout.
- Installed Next.js guides: `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md`, `02-guides/data-security.md`, and `02-guides/backend-for-frontend.md`.

## Self-review result

- Spec coverage: FR-04 PDF/version completion and FR-05 lifecycle/source access map to Tasks 2-7; UC-12 retry/partial failure maps to Tasks 4-5; UC-13 immediate revoke maps to Task 5.
- Type consistency: all route/UI tasks consume the exact Task 1/3/4/5 names above; HTTP DTOs never expose internal Chroma/storage objects.
- Review Focus: all five cases have an owning behavioral failing test in Tasks 2-7.
- Remaining external gate: real embedding provider/model/budget from T01 and completed T04. These are explicit blockers, not hidden implementation choices.

