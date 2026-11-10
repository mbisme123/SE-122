# T05.5 Knowledge Lifecycle and Authorized Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thêm version bất biến, publish/revoke có revision, retrieval qua Chroma nhưng tái kiểm PostgreSQL, và đọc tệp nguồn đúng quyền/trạng thái/hiệu lực.

**Architecture:** Mọi mutation và authorization nằm trong `knowledge-base.ts`; PostgreSQL là authority và private storage giữ bytes. Chroma chỉ cung cấp tối đa 60 chunk UUID ứng viên; title/text/quyền/hiệu lực cuối cùng luôn được đọc lại từ PostgreSQL.

**Tech Stack:** TypeScript strict, PostgreSQL 17/`pg`, private UUID storage, T05.3 embedding, T05.4 `VectorIndex`, `node:test`.

**Spec:** [Thiết kế T05.4–T05.7](../specs/2026-11-10-t05-4-7-knowledge-lifecycle-design.md); [kế hoạch T05 tổng](2026-11-05-t05-knowledge-lifecycle.md#task-5-create-new-versions-publish-revoke-retrieve-and-read-safely); [UC-12/UC-13](../../use-cases.md); T05.4 completion gate.

## Global Constraints

- Chỉ staff tạo version, publish và revoke. Retrieval/read yêu cầu session; `public` nghĩa là mọi người đã đăng nhập, `staff` chỉ staff.
- Version mới luôn là object/checksum/row mới; không ghi đè version cũ. Hai upload đồng thời nhận hai số version nguyên liên tiếp. Title input phải bằng title parent đã normalize vì T05 không đổi tên document.
- Publish chỉ từ `indexed`; revoke chỉ từ `published`; trạng thái đích được retry idempotently. Phát hành version mới không tự thu hồi version trước.
- Hiệu lực nửa mở: `effective_from <= referenceAt` và `effective_to IS NULL OR referenceAt < effective_to`.
- Retrieval lấy tối đa 60 ứng viên, trả tối đa 6; không tin title/text/access/page từ Chroma.
- Read source kiểm `byte_length` và SHA-256 sau khi đọc. Không trả storage key/path và không có preview draft qua source API.
- Không giữ transaction qua storage, embedding hoặc Chroma. Compensation chỉ xóa object do chính request hiện tại tạo.

## Review Focus

1. Hai upload version đồng thời không được trùng số hoặc xóa nhầm object — Task 1 race test.
2. Retry publish/revoke sau timeout phải idempotent nhưng stale revision ở trạng thái nguồn phải conflict — Task 2 tests.
3. Chroma trả UUID foreign/stale/revoked hoặc metadata giả phải bị PostgreSQL loại — Task 3 tests.
4. Biên `effectiveFrom/effectiveTo` phải đúng từng millisecond và timezone UTC — Task 3 boundary tests.
5. Tệp bị mất/sửa sau publish phải trả `SOURCE_INTEGRITY`, không bytes hoặc path — Task 4 tests.

---

### Task 1: Create append-only document versions safely

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Create: `tests/integration/knowledge-lifecycle.test.ts`

**Interfaces:**
- Consumes: T04 `DocumentUploadInput`, validation rules and `DocumentStorage`; T05.4 `KnowledgeServices`.
- Produces: `createDocumentVersion(ctx: RequestContext, documentId: string, input: DocumentUploadInput, services?: KnowledgeServices): Promise<DocumentVersionDto>`.

- [ ] **Step 1: Refactor T04 upload validation into one private reusable function without behavior change.** Run existing `document-upload.test.ts` before and after; `createDocument` DTO/error/storage compensation must remain identical.
- [ ] **Step 2: Add a compile-only `createDocumentVersion` seam.** It validates staff and UUID before storage/DB and throws typed `NOT_IMPLEMENTED` only after those boundaries.
- [ ] **Step 3: Write failing integration tests.** Cover student denial before write; nonexistent/foreign document generic `NOT_FOUND`; validation parity with T04; title khác parent bị `INVALID_DOCUMENT` và không write; version 2 gets separate UUID/checksum/object; old row/bytes unchanged; DB failure removes only new object; concurrent uploads allocate distinct consecutive versions under parent `FOR UPDATE`.
- [ ] **Step 4: Run RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-lifecycle.test.ts`

  Expected: T04 regressions pass and new-version behavior fails on `NOT_IMPLEMENTED`.

- [ ] **Step 5: Implement storage-first plus locked allocation.** Validate and hash bytes, write a new object, then in one transaction lock the parent document, compute `COALESCE(MAX(version), 0) + 1`, insert `draft`, commit and return the safe DTO. On failure rollback and remove exactly the new storage key.
- [ ] **Step 6: Re-run the focused test.** Expected: all version/compensation/race cases PASS.
- [ ] **Step 7: Commit.**

  `git commit -m "feat: create append-only document versions"`

### Task 2: Publish and revoke with revision-safe idempotency

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Modify: `tests/integration/knowledge-lifecycle.test.ts`

**Interfaces:**
- Produces:
  - `publishDocumentVersion(ctx: RequestContext, versionId: string, expectedRevision: number, services?: KnowledgeServices): Promise<DocumentVersionDto>`.
  - `revokeDocumentVersion(ctx: RequestContext, versionId: string, expectedRevision: number, services?: KnowledgeServices): Promise<DocumentVersionDto>`.

- [ ] **Step 1: Add compile-only seams and validate UUID/non-negative integer revision before DB access.** Student/invalid input must fail before services.
- [ ] **Step 2: Write failing transition tests.** Cover `indexed → published → revoked`, actor/timestamps/revision increments, publish only indexed, revoke only published, retry when already at target accepts only `expectedRevision === currentRevision` or `currentRevision - 1`, older revisions conflict, stale revision while still at source conflicts, concurrent attempts yield one transition and one idempotent result, and draft/failed/nonexistent use safe errors.
- [ ] **Step 3: Add publish integrity tests.** Missing/tampered source blocks publish with `SOURCE_INTEGRITY`; checksum read happens before the row-lock transaction, and a concurrent revision/state change after the read still conflicts when the row is rechecked.
- [ ] **Step 4: Add revoke cleanup failure test.** Commit revoked in PostgreSQL first; make `deleteByDocumentVersion` fail and assert revoke still succeeds/current retrieval cannot see the source.
- [ ] **Step 5: Run RED.** Use the Task 1 focused command; expect new behavior to fail on seams.
- [ ] **Step 6: Implement integrity read plus conditional updates.** Publish reads/verifies source outside a transaction, then locks and rechecks the version; target-state idempotency precedes revision conflict; transition writes actor/time/revision once and commits. Revoke runs vector cleanup best-effort after commit.
- [ ] **Step 7: Re-run focused tests.** Expected: PASS including races, integrity failure and cleanup outage.
- [ ] **Step 8: Commit.**

  `git commit -m "feat: publish and revoke knowledge versions"`

### Task 3: Retrieve only currently authorized PostgreSQL chunks

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Create: `tests/integration/knowledge-retrieval.test.ts`

**Interfaces:**
- Produces: `retrieveSources(ctx: RequestContext, query: string, referenceAt: Date, services?: KnowledgeServices): Promise<RetrievedChunk[]>`.

- [ ] **Step 1: Add the compile-only retrieval seam.** Validate authenticated context, finite UTC instant and normalized query length 1–2.000 Unicode code points; invalid input throws `INVALID_QUERY` before embedding/vector/DB calls.
- [ ] **Step 2: Write failing happy-path tests with deterministic vectors.** Assert one query embedding call, role-derived Chroma filter (`student → public`, `staff → public|staff`), candidate limit 60, output limit 6, cosine score `clamp(1 - distance, 0, 1)`, and deterministic order score DESC then chunk UUID ASC.
- [ ] **Step 3: Write hostile-candidate and time-boundary tests.** Return Chroma IDs for another run, nonexistent chunk, draft/indexed/failed/revoked version, wrong access, and metadata/text lies; assert none escape. Check exactly before/equal/after both effective bounds and `effectiveTo` exclusion at equality.
- [ ] **Step 4: Add dependency/error tests.** Empty vector candidates returns `[]`; embedding/Chroma outage maps to `DEPENDENCY_UNAVAILABLE` without URL/model/raw cause; PostgreSQL outage does not return unverified candidates.
- [ ] **Step 5: Run RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-retrieval.test.ts`

  Expected: FAIL on `NOT_IMPLEMENTED` while fixtures/services are green.

- [ ] **Step 6: Implement candidate recheck in one parameterized PostgreSQL query.** Preserve candidate distance/order by an input ordinal/VALUES table, join chunks/documents/versions, enforce published/access/effective predicates in SQL, use only PostgreSQL text/title/page, then cap six.
- [ ] **Step 7: Re-run focused tests.** Expected: all stale/foreign/time/access cases PASS.
- [ ] **Step 8: Commit.**

  `git commit -m "feat: retrieve authorized knowledge chunks"`

### Task 4: Read published source bytes with integrity checks

**Files:**
- Modify: `src/server/knowledge-base.ts`
- Modify: `tests/integration/knowledge-retrieval.test.ts`

**Interfaces:**
- Produces: `readSource(ctx: RequestContext, versionId: string, page?: number, services?: KnowledgeServices): Promise<SourceFile>`.

- [ ] **Step 1: Add the compile-only source seam.** Validate UUID and page as a positive integer before I/O; page on TXT or beyond PDF `pageCount` maps to `NOT_FOUND` so it cannot reveal metadata.
- [ ] **Step 2: Write failing access tests.** Anonymous is excluded by caller contract; student reads currently-effective published `public` only; staff reads currently-effective published `public|staff`; future/expired/draft/indexed/failed/revoked/nonexistent/wrong access all return identical `NOT_FOUND` without storage read. Check equality at both half-open time boundaries using `ctx.now`.
- [ ] **Step 3: Write integrity tests.** Exact bytes/media/title/pageCount return; missing file, wrong byte length or changed SHA-256 throws `SOURCE_INTEGRITY` and never includes key/path/bytes in message. Page hint neither changes storage key nor slices PDF bytes.
- [ ] **Step 4: Run RED.** Use the Task 3 focused command; expect source assertions to fail on seam.
- [ ] **Step 5: Implement DB authorization first, storage read second, integrity verification third.** Convert TXT media type to `text/plain; charset=utf-8`; copy bytes before returning.
- [ ] **Step 6: Re-run focused and T04 storage tests.** Expected: PASS without exposing internal fields.
- [ ] **Step 7: Commit.**

  `git commit -m "feat: authorize published source files"`

### Task 5: Run the T05.5 completion gate and update tracking

**Files:**
- Modify: `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: T05.5 checked; T05/T05.6–T05.7 remain open.

- [ ] **Step 1: Run all focused lifecycle/retrieval tests and T04/T05 regressions.**
- [ ] **Step 2: Run `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check`, and `npm run build`.** Build must not call PostgreSQL/Chroma/Ollama.
- [ ] **Step 3: Review staged diff for secrets/storage keys and record actual counts/commits.**
- [ ] **Step 4: Update tracking and commit.**

  `git commit -m "docs: complete T05.5 lifecycle access"`

## Completion Gate

T05.5 is complete only when version races, revision races, stale Chroma candidates,
effective-time boundaries and source-integrity failures all have passing evidence.

## Self-review

- Spec coverage: append-only versions, state transitions, retrieval and file read each have a separate task and gate.
- Type consistency: signatures consume T05.4 `KnowledgeServices`/`VectorIndex` and return T05.1 DTOs unchanged.
- Review Focus: all five high-risk inputs are assigned explicit tests.
- Non-goals: routes/UI/live smoke remain T05.6–T05.7.
