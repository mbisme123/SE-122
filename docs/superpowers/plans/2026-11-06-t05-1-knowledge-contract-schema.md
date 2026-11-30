# T05.1 Knowledge Lifecycle Contract and Schema Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Khóa hợp đồng TypeScript và migration tiến cho vòng đời `draft → indexed → published → revoked`, trạng thái `failed`, revision/audit và bằng chứng toàn vẹn chỉ mục mà T05.2–T05.7 sẽ dùng.

**Architecture:** PostgreSQL tiếp tục là nguồn chuẩn cho trạng thái, revision, metadata lập chỉ mục và actor/thời điểm phát hành–thu hồi; Chroma về sau chỉ giữ vector ứng viên. T05.1 thêm migration `002b` thay vì sửa migration T04 đã phát hành, mở rộng DTO an toàn nhưng không lộ storage key/model nội bộ, và giữ mọi thao tác vòng đời ở trạng thái chưa triển khai cho các task sở hữu hành vi đó.

**Tech Stack:** TypeScript 6 strict, Node.js 24, PostgreSQL 17/`pg`, migration transaction hiện có, `node:test` integration trên database loopback riêng.

**Spec:** [Đặc tả v0.5](../specs/2026-10-22-adversarial-rag-design.md), đặc biệt FR-05 và mục 6.1, 7.1, 8.2, 8.4; [UC-12/UC-13](../../use-cases.md); [kế hoạch T05 tổng](2026-11-05-t05-knowledge-lifecycle.md#task-1-lock-the-t05-contract-and-forward-schema); đầu vào đã đạt là [T04](2026-11-06-t04-document-drafts.md).

## Global Constraints

- Không sửa `migrations/002-knowledge.ts`; mọi thay đổi dùng `migrations/002b-knowledge-indexing.ts` và chạy sau `002-knowledge`.
- Trạng thái hợp lệ là `draft | indexed | published | revoked | failed`; hướng chuyển trạng thái do hàm nghiệp vụ T05.4/T05.5 kiểm soát, còn database khóa tính nhất quán của từng trạng thái.
- Bản T04 hiện có được nâng cấp tại chỗ thành `draft`, `revision = 0`, không đổi checksum, storage key, metadata hoặc bytes.
- `revision` bắt đầu từ `0` và tăng đúng một ở mỗi chuyển trạng thái thành công; T05.1 chỉ tạo trường/ràng buộc, chưa thực hiện chuyển trạng thái.
- PDF tối đa 200 trang; `page_count` là null cho TXT. `indexed/published/revoked` bắt buộc PDF có page count hợp lệ.
- Một bản đã index phải lưu model, dimensions, chunk count, checksum manifest chunk và `indexed_at`; không coi riêng việc Chroma có vector là bằng chứng nhất quán.
- `failed` ghi mã lỗi đã lọc, không stack trace/bí mật; retry và mapping HTTP thuộc task sau.
- Runtime role không có DDL, không đọc `schema_migrations`, không sửa `users.role`, không xóa document/version; chỉ được cập nhật đúng cột lifecycle và CRUD chunk.
- Không thêm PDF parser, Chroma client, embedding provider, route, UI hoặc thao tác phát hành/thu hồi trong T05.1.

## File Map

| File | Responsibility |
|---|---|
| `migrations/002b-knowledge-indexing.ts` | Forward-only lifecycle/index/audit columns, checks and indexes |
| `scripts/migrate.ts` | Apply `002b` after T04 migration |
| `scripts/provision-lab.ts` | Grant exact runtime lifecycle/chunk privileges |
| `src/contracts/knowledge.ts` | Safe DTO/status/source/retrieval types shared by later tasks |
| `src/server/knowledge-base.ts` | Keep T04 create/list compatible with the expanded DTO |
| `tests/integration/source-access.test.ts` | Schema, migration, state invariants and least-privilege proof |
| `tests/integration/document-upload.test.ts` | Regression that T04 drafts still create/list with new fields |

## Locked Contract

- `type DocumentVersionStatus = "draft" | "indexed" | "published" | "revoked" | "failed"`.
- `DocumentVersionDto` keeps all T04 fields and adds:
  - `revision: number`
  - `pageCount: number | null`
  - `failureCode: string | null`
  - `indexedAt: string | null`
  - `publishedAt: string | null`
  - `revokedAt: string | null`
- `type RetrievedChunk = { chunkId: string; documentVersionId: string; documentTitle: string; text: string; page: number | null; score: number }`.
- `type SourceFile = { title: string; mediaType: "application/pdf" | "text/plain; charset=utf-8"; bytes: Uint8Array; pageCount: number | null }`.
- DTO không chứa `storageKey`, `indexModel`, `indexDimensions`, `indexChunkCount`, `indexManifestSha256`, actor ID hoặc đường dẫn filesystem.
- Các hàm `indexDocumentVersion`, `createDocumentVersion`, `publishDocumentVersion`, `revokeDocumentVersion`, `retrieveSources` và `readSource` được task sở hữu hành vi tương ứng thêm seam ngay trước test đỏ; T05.1 không tạo port giả hoặc chữ ký `unknown` cho dependency chưa tồn tại.

## Locked Forward Schema

`document_versions` thêm:

- `revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0)`.
- `page_count integer NULL CHECK (page_count BETWEEN 1 AND 200)`.
- `index_model text NULL CHECK (length(index_model) BETWEEN 1 AND 255)`.
- `index_dimensions integer NULL CHECK (index_dimensions > 0)`.
- `index_chunk_count integer NULL CHECK (index_chunk_count > 0)`.
- `index_manifest_sha256 text NULL CHECK (index_manifest_sha256 ~ '^[0-9a-f]{64}$')`.
- `indexed_at timestamptz NULL`.
- `published_by uuid NULL REFERENCES users(id) ON DELETE RESTRICT`, `published_at timestamptz NULL`.
- `revoked_by uuid NULL REFERENCES users(id) ON DELETE RESTRICT`, `revoked_at timestamptz NULL`.
- `failure_code text NULL CHECK (failure_code ~ '^[A-Z][A-Z0-9_]{0,63}$')`.

State consistency constraint:

- `draft`: toàn bộ page/index/audit/failure mới là null.
- `indexed`: đủ năm bằng chứng index (`model`, `dimensions`, `chunk_count`, `manifest_sha256`, `indexed_at`), `indexed_at >= created_at`, chưa publish/revoke/fail; PDF có `page_count 1..200`, TXT có null.
- `published`: giữ đủ bằng chứng indexed và có `published_by/published_at`, `published_at >= indexed_at`, chưa revoke/fail.
- `revoked`: giữ đủ bằng chứng indexed/published và có `revoked_by/revoked_at`, `revoked_at >= published_at`, không failure.
- `failed`: có `failure_code`, chưa có bằng chứng indexed/publish/revoke; `page_count` có thể null hoặc là số trang PDF hợp lệ vì extraction có thể thành công trước khi embedding/index thất bại.

Indexes mới:

- Partial indexes cho `published_by` và `revoked_by` để FK/audit không quét toàn bảng.
- Partial retrieval index trên `(access_level, effective_from, effective_to)` với `WHERE status = 'published'`.

## Review Focus

1. Database đã có draft T04 trước migration: mọi ID/checksum/storage key giữ nguyên và DTO mới trả defaults đúng.
2. Trạng thái nói `published` nhưng thiếu model, manifest, actor hoặc thời điểm: database phải từ chối, không để task sau phục vụ nguồn nửa vời.
3. `failed` sau khi đã trích PDF nhưng embedding lỗi: cho phép giữ `page_count`, nhưng không được mang metadata index/publish cũ.
4. Runtime role cố sửa checksum/storage key/access/version hoặc xóa version: bị từ chối; CRUD chunk và các cột lifecycle cần thiết vẫn hoạt động.
5. Migration chạy lại hoặc chạy trên database đã có dữ liệu: đúng một hàng `002b`, không nhân constraint/index và mọi regression T03/T04 vẫn xanh.

---

### Task 1: Prove the forward schema and privilege requirements in RED

**Files:**
- Create: `tests/integration/source-access.test.ts`

**Interfaces:**
- Consumes: T04 tables and `migrate(pool)`/`provisionLab(adminUrl, runtimeUrl)`.
- Produces: one focused integration suite that later T05 tasks extend instead of creating a competing schema fixture.

- [ ] **Step 1: Create isolated fixtures.** Insert a unique staff user, one T04 document/version and private identifiers using the migration connection; cleanup only rows owned by that unique issuer.
- [ ] **Step 2: Write failing migration assertions.** Assert `002b-knowledge-indexing` occurs exactly once after two `migrate` calls; all locked columns, status values, FKs and three indexes exist; the pre-existing draft keeps its IDs/checksum/storage key and has revision 0/new nullable fields.
- [ ] **Step 3: Write failing state-invariant assertions.** Assert PostgreSQL rejects negative revision/page count 0 or 201, malformed manifest/failure code, indexed missing any evidence or timestamp before creation, published missing actor/time or preceding `indexed_at`, revoked missing prior audit or preceding `published_at`, draft with lifecycle data and failed without failure code; assert one valid row shape for every status.
- [ ] **Step 4: Write failing privilege assertions.** Runtime may select/insert documents and versions, update only lifecycle columns, and select/insert/update/delete chunks; it may not DDL, read migration records, change roles, update immutable version/storage/checksum/access fields or delete documents/versions.
- [ ] **Step 5: Run the focused suite and confirm behavioral RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/source-access.test.ts`

  Expected: imports and T04 migration succeed; assertions fail because `002b`/columns/privileges do not exist, not because PostgreSQL is unavailable.

### Task 2: Add the immutable forward migration and exact runtime grants

**Files:**
- Create: `migrations/002b-knowledge-indexing.ts`
- Modify: `scripts/migrate.ts`
- Modify: `scripts/provision-lab.ts`
- Test: `tests/integration/source-access.test.ts`

**Interfaces:**
- Consumes: exact schema and permission assertions from Task 1.
- Produces: version `002b-knowledge-indexing`, applied after `002-knowledge`, with the locked columns/checks/indexes and no change to T04 migration history.

- [ ] **Step 1: Implement the migration.** Add nullable columns/default revision, replace only `document_versions_status_check`, add one named lifecycle consistency check and the three indexes. Existing drafts must satisfy the new checks without a data rewrite.
- [ ] **Step 2: Register migration order.** Import `002b` in `scripts/migrate.ts` immediately after `002-knowledge`; retain the advisory-lock transaction and migration ledger.
- [ ] **Step 3: Grant the minimum runtime permissions.** Keep SELECT/INSERT on documents/versions; grant column-level UPDATE only for `status`, `revision`, `page_count`, index evidence, lifecycle timestamps/actors and `failure_code`; grant SELECT/INSERT/UPDATE/DELETE on chunks; retain all existing identity/schema denials.
- [ ] **Step 4: Run the focused suite twice.**

  Run: the Task 1 command twice.

  Expected: both runs PASS; migration count remains one and fixture cleanup leaves unrelated rows untouched.

- [ ] **Step 5: Commit the schema slice.**

  `git commit -m "feat: migrate knowledge lifecycle schema"`

### Task 3: Expand safe DTOs while preserving T04 behavior

**Files:**
- Modify: `src/contracts/knowledge.ts`
- Modify: `src/server/knowledge-base.ts`
- Modify: `tests/integration/document-upload.test.ts`
- Test: `tests/integration/source-access.test.ts`

**Interfaces:**
- Consumes: Task 2 columns and T04 `createDocument`/`listDocumentVersions`.
- Produces: the exact status/DTO/retrieval/source types in **Locked Contract**; T04 drafts return revision 0 and null lifecycle fields.

- [ ] **Step 1: Add failing T04 compatibility assertions.** For both `createDocument` and list results, assert `revision: 0`, `pageCount/failureCode/indexedAt/publishedAt/revokedAt: null`; assert no storage/index internals appear in serialized DTOs.
- [ ] **Step 2: Run the focused T04 test and confirm RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/document-upload.test.ts`

  Expected: existing upload/list behavior passes but new DTO field assertions fail, not imports or database setup.

- [ ] **Step 3: Extend the contract and row mapping.** Add the locked unions/types; select/map the six safe lifecycle fields in `listDocumentVersions`; return their draft defaults from `createDocument`. Do not expose internal evidence/actor/storage fields.
- [ ] **Step 4: Run both focused suites and typecheck.**

  Run: the Task 1 command, the Task 3 command, then `npm run typecheck`.

  Expected: all PASS and later tasks can import the new types without casts.

- [ ] **Step 5: Commit the contract slice.**

  `git commit -m "feat: define knowledge lifecycle contract"`

### Task 4: Run the T05.1 completion gate and update tracking

**Files:**
- Modify: `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Consumes: Tasks 1–3 and the T03/T04 regression suites.
- Produces: checked T05.1 only; T05 remains open and T05.2 becomes the next task.

- [ ] **Step 1: Run the complete regression gate.**

  Run: both focused suites, then `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check`, and `npm run build`.

  Expected: every command exits 0; build does not connect to PostgreSQL/Chroma/embedding; no external paid calls occur.

- [ ] **Step 2: Review schema immutability and diff.** Confirm `002-knowledge.ts` is byte-for-byte unchanged, no secrets/paths appear, runtime grants remain column-scoped, and `.agents/` is untouched.
- [ ] **Step 3: Update tracking only after evidence.** Check T05.1 in the master plan and `tasks/todo.md`, add the actual test counts/commit IDs, leave T05.2–T05.7 unchecked.
- [ ] **Step 4: Commit tracking.**

  `git commit -m "docs: complete T05.1 lifecycle foundation"`

## Acceptance Gate

T05.1 is complete only when:

- Migration `002b` is forward-only, repeatable and preserves every T04 draft/object reference.
- All five state shapes and invalid partial shapes are enforced in PostgreSQL.
- Runtime can perform only the future lifecycle/chunk writes it needs and cannot mutate immutable source identity/content metadata.
- Safe DTOs compile and T04 upload/list regressions return the new defaults without exposing internals.
- Full unit/integration/type/lint/format/build gate passes; T05.2 remains the next unchecked task.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Over-constrained `failed` state blocks retry | High | Allow PDF `page_count` after successful extraction, but require all verified index/audit fields null until a complete index succeeds |
| Under-constrained published rows leak partial sources | High | One named lifecycle CHECK requires complete index evidence plus publication actor/time before `published` |
| Broad grants let runtime rewrite immutable source metadata | High | Column-level UPDATE grants and explicit denial tests for storage/checksum/access/version |
| Missing index manifest fields forces trust in stale Chroma | High | Store chunk count + deterministic manifest SHA-256 with model/dimensions at index completion |
| Migration edit damages installed T04 environments | High | New `002b` only; regression asserts `002-knowledge.ts` unchanged and existing drafts preserved |

## Out of Scope

- PDF/TXT extraction and chunk algorithm: T05.2.
- Embedding provider/protocol: T05.3.
- Chroma adapter, concurrency, locks and actual `draft/failed → indexed`: T05.4.
- New versions, publish/revoke/retrieve/read behavior: T05.5.
- Route handlers and HTTP error mapping: T05.6.
- Management controls, source delivery and live smoke: T05.7.

## Self-Review Result

- **Spec coverage:** FR-05/6.1 state lifecycle, UC-12 failure evidence, UC-13 audit/revision, 8.2 table fields and 8.4 PostgreSQL recheck foundation map to Tasks 1–3; behavior remains explicitly assigned to T05.2–T05.7.
- **Type consistency:** DTO names match the existing T04 contract and the T05 master plan; `pageCount`/manifest evidence close later Task 4–5 requirements without exposing storage/index internals.
- **Review Focus:** all five listed failure classes have owning assertions in Task 1 or Task 3.
- **Proportion:** four independently reviewable slices; no task modifies more than four implementation/test files.
- **No open design question:** T05.1 can execute without choosing an embedding provider, Chroma client behavior or PDF library.
