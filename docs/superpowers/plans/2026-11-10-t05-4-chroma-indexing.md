# T05.4 Chroma Indexing Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lập chỉ mục một document version từ kho tệp riêng vào PostgreSQL và Chroma thật bằng embedding T05.3, với retry idempotent, tối đa bốn pipeline và timeout hữu hạn.

**Architecture:** PostgreSQL giữ chunks, trạng thái và manifest chuẩn; Chroma chỉ giữ embedding cùng chunk UUID. Pipeline lấy process permit trước I/O, xác minh tệp/trích xuất, giữ advisory lock theo version nhưng không giữ transaction qua network, rồi chỉ chuyển `indexed` sau khi manifest cuối được kiểm lại nguyên tử.

**Tech Stack:** Node.js 24, TypeScript strict, PostgreSQL 17/`pg`, `chromadb@3.4.3`, Chroma server 1.5.3, Ollama adapter T05.3, `node:test`.

**Spec:** [Thiết kế T05.4–T05.7](../specs/2026-11-10-t05-4-7-knowledge-lifecycle-design.md); [kế hoạch T05 tổng](2026-11-05-t05-knowledge-lifecycle.md#task-4-index-into-real-chroma-with-bounded-concurrency); [đặc tả v0.5](../specs/2026-10-22-adversarial-rag-design.md) mục 6.1, 7.1, 8.2–8.4; đầu vào đã đạt là T05.1–T05.3.

## Global Constraints

- Chỉ staff được index; chỉ `draft` và `failed` được retry. `indexed`, `published`, `revoked` trả trạng thái hiện tại mà không ghi thêm.
- `CHROMA_URL` chỉ là HTTP loopback origin; `CHROMA_COLLECTION` mặc định `doan2-knowledge`; không hosted/cloud, credentials, query hoặc fragment.
- Collection dùng HNSW cosine, `embeddingFunction: null`; ID vector chính là PostgreSQL chunk UUID.
- Tối đa bốn pipeline/process; yêu cầu thứ năm trả `INDEX_CAPACITY` trước storage, extractor, DB client, embedding hoặc Chroma.
- Embedding batch 32; mỗi request embedding/Chroma tối đa 15.000 ms; các bước lập chỉ mục sau advisory lock dùng ngân sách 40.000 ms. Nếu xảy ra lỗi hoặc PostgreSQL không phản hồi, ưu tiên cố ghi trạng thái lỗi, dọn vector và giải phóng tài nguyên; các bước này có thể khiến tổng thời gian vượt 40.000 ms.
- Không giữ PostgreSQL transaction khi đọc/parse tệp hoặc gọi network. Dedicated client giữ session advisory lock và luôn unlock/release trong `finally`.
- Test dùng test database riêng, collection ngẫu nhiên riêng và chỉ xóa dữ liệu có ownership của run; không gọi Chroma `reset()`.
- Build/unit test không gọi PostgreSQL, Chroma hoặc Ollama thật.

## Review Focus

1. Yêu cầu thứ năm đồng thời không được chạm storage/extractor/DB/network — test spy tại Task 3.
2. Hai request cùng version phải cho một request `INDEX_BUSY`, không chờ — test advisory-lock contention tại Task 4.
3. Failure sau khi Chroma đã nhận một batch không được thành `indexed` hoặc truy xuất được — test partial upsert tại Task 4.
4. Retry từ `failed` phải giữ chunk UUID và không tăng vector count — chạy focused suite hai lần tại Task 4.
5. Timeout/abort ở embedding hoặc Chroma phải giải phóng permit, advisory lock và DB client — test resource probes tại Task 4.

---

### Task 1: Lock the Chroma client contract and environment boundary

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `.env.example`
- Create: `src/server/vector-index.ts`
- Create: `tests/integration/vector-index.test.ts`

**Interfaces:**
- Consumes: `AccessLevel` from `src/contracts/knowledge.ts` and Chroma 1.5.3 at loopback.
- Produces: `VectorRecord`, `VectorCandidate`, `VectorIndex`, `createChromaVectorIndex(...)`, and `getVectorIndex(env?)` exactly as defined in the design.

- [ ] **Step 1: Add `chromadb@3.4.3` with the existing npm lockfile.** Verify package metadata still reports Node `>=20`, ESM types at `dist/chromadb.d.ts`, and no install-script expansion; do not upgrade Chroma server or its volume.
- [ ] **Step 2: Create the compile-only vector seam.** Export the exact types and factories; methods throw `NOT_IMPLEMENTED`. `getVectorIndex` imports `server-only`, requires `CHROMA_URL`, defaults missing `CHROMA_COLLECTION` to `doan2-knowledge`, and rejects non-loopback/credentials/query/hash or collection names outside `^[a-z0-9][a-z0-9_-]{2,62}$`.
- [ ] **Step 3: Add configuration and health integration tests.** Assert missing/unsafe env fails closed without echoing the URL; valid loopback constructs; `health()` returns a finite heartbeat and the exact API-reported version. Chroma 1.5.3's Rust server currently reports the hard-coded API value `1.0.0`, so verify the pinned `chromadb/chroma:1.5.3` image at the deployment boundary rather than treating `/api/v2/version` as the image tag; an incompatible client/server operation must still abort before application data is written.
- [ ] **Step 4: Run the focused test to verify behavioral RED.**

  Run: `docker compose up -d --wait chroma` then `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/vector-index.test.ts`

  Expected: configuration assertions pass and health behavior fails on `NOT_IMPLEMENTED`, not import/configuration.

- [ ] **Step 5: Commit the dependency and contract.**

  `git commit -m "feat: define Chroma vector index contract"`

### Task 2: Implement and verify the real Chroma adapter

**Files:**
- Modify: `src/server/vector-index.ts`
- Modify: `tests/integration/vector-index.test.ts`

**Interfaces:**
- Consumes: Task 1 contract and precomputed 1024-dimensional vectors.
- Produces: working server-backed `health`, `upsert`, `query`, and `deleteByDocumentVersion` with caller abort support.

- [ ] **Step 1: Extend failing tests against a run-specific collection.** Cover upsert by stable IDs; same-ID retry replaces rather than duplicates; query returns only `{ chunkId, distance }`; access-level `$in` filtering; delete only one document version; wrong dimensions/empty records/invalid limit fail safely; caller abort and 15-second timeout map to `VECTOR_INDEX_UNAVAILABLE` without raw SDK/URL text.
- [ ] **Step 2: Confirm RED against the compile seam.** Run the Task 1 focused command; expect failures from `NOT_IMPLEMENTED`.
- [ ] **Step 3: Implement the minimum adapter.** Construct `ChromaClient({ host, port, ssl: false, fetchOptions: { signal } })` per operation; call `getOrCreateCollection({ name, configuration: { hnsw: { space: "cosine" } }, embeddingFunction: null })`, then reject an existing collection whose `configuration.hnsw.space` is not `cosine`; pass explicit embeddings/documents/metadata; use `where: { documentVersionId }` for delete and access-level `$in` for query. Validate every response and return no Chroma metadata/document text.
- [ ] **Step 4: Clean only the run-specific collection in test teardown.** Never call `reset()` and never delete the production collection name.
- [ ] **Step 5: Run the focused test twice.** Expected: both runs PASS with equal IDs/counts and no leftover run collection.
- [ ] **Step 6: Commit.**

  `git commit -m "feat: add server-backed Chroma vector adapter"`

### Task 3: Add typed indexing errors and the four-slot permit pool

**Files:**
- Create: `src/server/knowledge-errors.ts`
- Create: `src/server/indexing-permits.ts`
- Create: `tests/unit/indexing-permits.test.ts`

**Interfaces:**
- Produces:
  - `type KnowledgeErrorCode = "INVALID_DOCUMENT" | "INVALID_QUERY" | "FORBIDDEN" | "NOT_FOUND" | "INVALID_STATE" | "REVISION_CONFLICT" | "INDEX_BUSY" | "INDEX_CAPACITY" | "DEPENDENCY_UNAVAILABLE" | "SOURCE_INTEGRITY"`.
  - `type IndexFailureCode = DocumentExtractionErrorCode | "SOURCE_INTEGRITY" | "EMBEDDING_UNAVAILABLE" | "VECTOR_INDEX_UNAVAILABLE" | "INDEX_INTEGRITY"`.
  - `class KnowledgeError extends Error { readonly code: KnowledgeErrorCode }` with safe constant messages.
  - `class IndexingPermitPool { constructor(limit?: number); tryAcquire(): (() => void) | null; readonly active: number }` and `productionIndexingPermits` with limit 4.

- [ ] **Step 1: Write failing unit tests.** Acquire four permits, assert the fifth returns null, release in arbitrary order, assert duplicate release is harmless, and assert a new permit becomes available immediately. Assert `KnowledgeError` never accepts/retains a raw cause or arbitrary message.
- [ ] **Step 2: Run RED.**

  Run: `node --test tests/unit/indexing-permits.test.ts`

  Expected: FAIL because modules do not exist.

- [ ] **Step 3: Implement the minimal classes.** No queue/waiting, timers or background worker; `tryAcquire` is synchronous so the capacity decision precedes all I/O.
- [ ] **Step 4: Re-run focused unit tests.** Expected: PASS.
- [ ] **Step 5: Commit.**

  `git commit -m "feat: bound concurrent knowledge indexing"`

### Task 4: Orchestrate the idempotent indexing state machine

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Create: `tests/integration/knowledge-indexing.test.ts`

**Interfaces:**
- Consumes: T04 storage, T05.2 `extractDocument`, T05.3 `EmbeddingProvider`, Tasks 2–3 vector/permit/error contracts.
- Produces:
  - `KnowledgeServices` from the design.
  - `indexDocumentVersion(ctx: RequestContext, versionId: string, services?: KnowledgeServices): Promise<DocumentVersionDto>`.

- [ ] **Step 1: Add a compile-only `indexDocumentVersion` seam and production composition.** Validate UUID/role before services; default services use pool, private storage, provider, vector index, extractor, production permits and `new Date()`.
- [ ] **Step 2: Write failing integration tests with deterministic injected embeddings and real Chroma.** Cover staff success `draft → indexed`, student denial, invalid/nonexistent UUID, storage byte length/SHA mismatch, extraction failure to safe `failed`, stable chunk UUIDs and manifest on retry, no duplicate vector IDs, model/dimension/count evidence, and indexed/published/revoked no-op behavior. Assert failure codes exactly: extraction code as-is, `SOURCE_INTEGRITY`, `EMBEDDING_UNAVAILABLE`, `VECTOR_INDEX_UNAVAILABLE`, or `INDEX_INTEGRITY`; each persisted failure increments revision and the call throws a safe `KnowledgeError`.
- [ ] **Step 3: Add concurrency/resource failure tests.** Cover fifth permit before any I/O; same-version `pg_try_advisory_lock` returns `INDEX_BUSY`; embedding count/dimension/timeout and Chroma partial/upstream failure record `failed`; `INDEX_BUSY`, `INDEX_CAPACITY`, invalid state and concurrent revision changes leave state/revision/failure code untouched; every path proves permit count zero, advisory lock reacquirable and a pool client available afterward.
- [ ] **Step 4: Run RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-indexing.test.ts`

  Expected: module/configuration and fixtures load; behavioral assertions fail on the seam.

- [ ] **Step 5: Implement the pipeline in bounded phases.** Permit → metadata/storage read and checksum → extract → dedicated advisory-lock client → short chunk upsert transaction → batches of 32 embeddings under combined 40s pipeline signal → bounded Chroma upserts → final short transaction that rechecks state/revision/checksum and writes page/model/dimension/count/manifest/indexed timestamp. Map failures to safe codes and best-effort delete partial vectors; do not let cleanup replace the primary error.
- [ ] **Step 6: Run the focused suite twice and all T04/T05 regressions once.** Expected: PASS twice with stable UUID/count; full unit/integration/type/lint/format/build all exit 0.
- [ ] **Step 7: Commit and update tracking.** Check only T05.4; leave T05/T05.5–T05.7 open.

  `git commit -m "feat: index knowledge chunks in Chroma"`

## Completion Gate

Execution decision: the 40-second budget bounds normal indexing work after the
advisory lock. On failure, recording the failure and cleaning up take priority
over a hard end-to-end deadline; they can take longer or fail if a dependency is
unavailable. The caller must not assume a failure was persisted during a
database outage. This decision does not weaken the individual network request
timeouts or the requirement to release resources when dependencies respond.

T05.4 is complete only when the deployment confirms Chroma image 1.5.3 and
client 3.4.3 passes heartbeat plus the API-reported version check (`1.0.0` for
the current Rust server),
focused tests pass twice, the four-slot/lock/timeout probes prove resource cleanup,
and no unit/build command calls real embedding or Chroma.

## Self-review

- Spec coverage: adapter, concurrency, timeout, idempotent chunks, failure state and final manifest each have an owning task/test.
- Type consistency: `VectorIndex` and `KnowledgeServices` exactly match the shared design and are consumed by T05.5.
- Review Focus: all five risks are exercised in Tasks 2–4.
- Proportion: implementation bodies are left to the worker; exact signatures, constants and observable behavior are fixed.
