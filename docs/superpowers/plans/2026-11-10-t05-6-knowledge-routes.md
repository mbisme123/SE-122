# T05.6 Protected Knowledge Route Handlers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose T05.4–T05.5 staff mutations through thin Next.js Route Handlers with the existing session, role, exact Origin, CSRF and safe error envelope.

**Architecture:** `knowledge-next-adapter.ts` is the single HTTP boundary: authenticate, authorize, validate headers/body/params, call domain and map typed errors. Route files declare Node runtime, await Next.js 16 dynamic params and delegate; they contain no SQL, storage, Chroma or embedding logic.

**Tech Stack:** Next.js 16.4.3 App Router/Route Handlers, TypeScript strict, `NextRequest`/`NextResponse`, T03 session/CSRF, T05 domain, `node:test`.

**Spec:** [Thiết kế T05.4–T05.7](../specs/2026-11-10-t05-4-7-knowledge-lifecycle-design.md); [Next.js 16.4 Route Handlers](../../../node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md); [data security](../../../node_modules/next/dist/docs/01-app/02-guides/data-security.md); [backend-for-frontend](../../../node_modules/next/dist/docs/01-app/02-guides/backend-for-frontend.md); T05.5 completion gate.

## Global Constraints

- All four endpoints are staff-only POST mutations; session, role, exact Origin and session-bound CSRF are checked before body parsing/domain I/O.
- Dynamic params use `RouteContext<"exact/path">` and `const { id } = await context.params`.
- Version upload is multipart and reuses T04 limits/`DocumentUploadInput`; indexing accepts an empty body only; publish/revoke accept exactly `{ expectedRevision: non-negative integer }` and reject extra keys.
- Every response, including 401/403/404/413/422/429/500/503, has `Cache-Control: private, no-store` and `{ data, requestId }` or `{ error: { code, message }, requestId }`.
- Never accept actor, role, status, storage key, provider/collection/model, timestamps or failure code from the request.
- Never expose raw error message/cause/stack, internal URL/path, cookie or CSRF value.
- Server Components continue calling domain directly; no server-side self-fetch to these routes.

## Review Focus

1. Invalid session/role/Origin/CSRF must stop before reading a 10 MiB multipart body — Task 1/2 spies.
2. Dynamic `params` promise must be awaited before UUID validation — Task 2/3 route-context tests.
3. JSON with extra keys, float/negative revision or wrong content type must be 422/400 without domain call — Task 3 tests.
4. `INDEX_BUSY`, `INDEX_CAPACITY` and dependency outage must map to 409/429/503 without leaking cause — Task 3 tests.
5. Every success and failure must be `private, no-store` with a request ID — shared assertion across all tasks.

---

### Task 1: Extend the shared HTTP adapter contract

**Files:**
- Modify: `src/server/knowledge-next-adapter.ts`
- Create: `tests/integration/knowledge-adapter.test.ts`

**Interfaces:**
- Consumes: `KnowledgeError`, T03 `resolveSession`/`validCsrf`, existing T04 documents GET/POST behavior.
- Produces reusable private helpers for authentication, mutation boundary, JSON/error envelope and domain error mapping; existing `documentsGet`/`documentsPost` exports remain compatible.

- [ ] **Step 1: Freeze existing T04 adapter behavior with focused regressions.** Reuse/import existing route fixtures and assert the current documents GET/POST statuses, messages and no-store headers before refactoring.
- [ ] **Step 2: Add compile-only exports for the four new handlers.** Exact signatures accept `NextRequest` plus already-awaited string ID (the route owns `params`); return HTTP 501 with safe envelope after auth/Origin/CSRF gates.
- [ ] **Step 3: Write shared-boundary failing tests.** For each handler, assert missing/expired cookie 401, student 403, missing/wrong Origin 403, missing/wrong CSRF 403, and spies proving body/domain untouched. Assert request IDs and `private, no-store` on every outcome.
- [ ] **Step 4: Run RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-adapter.test.ts`

  Expected: boundary assertions pass; authenticated behavior remains 501.

- [ ] **Step 5: Refactor only shared boundary/envelope code.** Preserve T04 behavior; add a total switch mapping typed `KnowledgeError` codes to safe HTTP status/code/message and map unexpected errors to `KNOWLEDGE_UNAVAILABLE` 503.
- [ ] **Step 6: Re-run focused adapter plus `document-upload.test.ts`.** Expected: T04 unchanged and new seams still 501 after successful boundary checks.
- [ ] **Step 7: Commit.**

  `git commit -m "refactor: share protected knowledge HTTP boundary"`

### Task 2: Add the append-only document version route

**Files:**
- Modify: `src/server/knowledge-next-adapter.ts`
- Create: `src/app/api/documents/[id]/versions/route.ts`
- Modify: `tests/integration/knowledge-adapter.test.ts`

**Interfaces:**
- Consumes: T05.5 `createDocumentVersion`.
- Produces: `POST /api/documents/:id/versions`, multipart, HTTP 201 on success.

- [ ] **Step 1: Add a thin Node-runtime route.** Export `POST(request, context: RouteContext<"/api/documents/[id]/versions">)`; await `context.params`, then call `documentVersionsPost(request, id)`.
- [ ] **Step 2: Write failing route/adapter tests.** Cover params Promise awaited; malformed UUID 400 before multipart parse; declared/actual multipart over limit 413; malformed form 400; missing fields/file or title differing from parent 422; unknown parent 404; valid version 201 with safe DTO; no storage key/path in body.
- [ ] **Step 3: Run RED.** Use Task 1 focused command; expect valid authenticated requests to remain 501.
- [ ] **Step 4: Implement multipart parsing once.** Extract/reuse the T04 parser helper so both create-document and create-version enforce identical size/media/date/file rules; call domain with server context only.
- [ ] **Step 5: Re-run adapter, document-upload and lifecycle tests.** Expected: PASS with no T04 response regression.
- [ ] **Step 6: Commit.**

  `git commit -m "feat: expose append-only document version route"`

### Task 3: Add index, publish and revoke routes

**Files:**
- Modify: `src/server/knowledge-next-adapter.ts`
- Create: `src/app/api/document-versions/[id]/indexing/route.ts`
- Create: `src/app/api/document-versions/[id]/publications/route.ts`
- Create: `src/app/api/document-versions/[id]/revocations/route.ts`
- Modify: `tests/integration/knowledge-adapter.test.ts`

**Interfaces:**
- Consumes: `indexDocumentVersion`, `publishDocumentVersion`, `revokeDocumentVersion`.
- Produces:
  - `POST /api/document-versions/:id/indexing`, empty body, 200 DTO.
  - `POST /api/document-versions/:id/publications`, JSON revision, 200 DTO.
  - `POST /api/document-versions/:id/revocations`, JSON revision, 200 DTO.

- [ ] **Step 1: Add three thin Node-runtime routes.** Each route awaits its typed `RouteContext` params and delegates exactly once.
- [ ] **Step 2: Write failing parse tests.** Invalid UUID 400; indexing body/content rejected when non-empty; publish/revoke require `application/json`, object with exactly one key, safe integer `expectedRevision >= 0`; malformed/trailing JSON and extra keys 400/422; domain spies remain zero.
- [ ] **Step 3: Write failing domain mapping tests.** Assert `NOT_FOUND → 404`, `INVALID_STATE|REVISION_CONFLICT|INDEX_BUSY|SOURCE_INTEGRITY → 409`, `INDEX_CAPACITY → 429`, extraction/invalid document → 422, embedding/vector dependency → 503, and unknown error → generic 503. No raw cause, model, URL or storage path appears.
- [ ] **Step 4: Write idempotency response tests.** Already indexed/published/revoked returns current DTO 200; repeated calls do not change revision/audit or call cleanup twice.
- [ ] **Step 5: Run RED.** Use Task 1 focused command; expect authenticated behavior to fail on 501.
- [ ] **Step 6: Implement the three adapter functions and total error mapping.** Read each body once, validate before domain call and keep route files logic-free.
- [ ] **Step 7: Re-run focused adapter plus T03/T04/T05 domain regressions.** Expected: PASS.
- [ ] **Step 8: Commit.**

  `git commit -m "feat: expose protected knowledge lifecycle routes"`

### Task 4: Run the T05.6 completion gate and update tracking

**Files:**
- Modify: `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: T05.6 checked; T05/T05.7 remain open.

- [ ] **Step 1: Run the focused adapter suite and all auth/document/lifecycle integration suites.**
- [ ] **Step 2: Run `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check`, and `npm run build`.** Build must not contact lab services.
- [ ] **Step 3: Inspect all route responses for no-store and safe envelopes; inspect staged diff for secrets.**
- [ ] **Step 4: Record actual counts/commits and commit tracking.**

  `git commit -m "docs: complete T05.6 knowledge routes"`

## Completion Gate

T05.6 is complete only when all four staff endpoints enforce boundary checks
before body/domain I/O, dynamic params are awaited, typed errors map exactly,
T03/T04 regressions remain green and build performs no external calls.

## Self-review

- Spec coverage: every T05 mutation has a route, parser and error-mapping test.
- Type consistency: routes consume exact T05.4/T05.5 signatures and return T05.1 DTOs.
- Review Focus: auth-before-body, params, strict JSON, error mapping and no-store each have explicit tests.
- Next.js alignment: Server Components retain direct DAL calls and route files use Node runtime/awaited params.
