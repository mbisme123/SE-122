# T05.7 Knowledge Management UI, Source Delivery and Live Smoke Plan

> **Đối chiếu 01/12/2026:** Provider hiện hành là OpenAI-compatible từ quyết định 26/11; mô tả Ollama/Gemini và checkbox triển khai bên dưới là lịch sử. [Bổ sung nghiệm thu](2026-12-01-t05-t06-acceptance-closure.md) và [bằng chứng mới](../../research/evidence/2026-12-01-t05-t06-acceptance.md) là nguồn trạng thái hiện hành: E2E bấm lặp/mất phản hồi/lỗi phụ thuộc, cleanup sau lỗi sau-index và smoke live trên tài nguyên test riêng. Không khẳng định chi phí bằng 0; phí/quota dashboard mới chưa được quan sát.

> **Cập nhật 14/11/2026:** Kế hoạch Ollama bên dưới là lịch sử. Migration
> Gemini hiện hành được mô tả trong [kế hoạch T01–T05](2026-11-14-t01-t05-gemini-tailwind-migration.md).
> Live Gemini smoke và re-index chưa có bằng chứng; không coi T05.7 đã đóng.

## Re-index và rollback Gemini

Tạo collection Gemini mới, tách khỏi collection Ollama hiện có. Index lại
chỉ tài liệu public lab được phép, xác minh toàn bộ metadata model và 1.024
chiều cùng chất lượng retrieval trước khi chuyển query sang collection mới.
Giữ collection cũ nguyên vẹn. Nếu rollback, triển khai lại phiên bản ứng dụng
Ollama đã lưu cùng collection tương ứng theo quy trình vận hành đã phê duyệt;
phiên bản Gemini không có runtime switch. Không trộn vector và
không tự động xóa collection hoặc dữ liệu thật.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hoàn thiện nguồn tải đúng quyền, UI cán bộ cho toàn bộ lifecycle, E2E desktop/mobile bằng fixture loopback và smoke thật Ollama/Chroma để đóng T05.

**Architecture:** Source GET xác thực rồi gọi trực tiếp `readSource`; tệp vẫn ở private storage và response có header chống cache/sniff/embedding. Trang staff dùng DTO server-side ban đầu và các Route Handlers T05.6 cho mutation; E2E dùng một Ollama-protocol fixture tách process, còn smoke thật là script explicit chỉ chạy local lab/test database/collection riêng.

**Tech Stack:** Next.js 16.4.3, React 19, Tailwind/CSS hiện có, Playwright 1.64, PostgreSQL/Chroma lab, Ollama `qwen3-embedding:0.6b`.

**Spec:** [Thiết kế T05.4–T05.7](../specs/2026-11-10-t05-4-7-knowledge-lifecycle-design.md); [kế hoạch T05 tổng](2026-11-05-t05-knowledge-lifecycle.md#task-7-add-source-delivery-management-ui-and-end-to-end-proof); [UC-12/UC-13](../../use-cases.md); T05.6 completion gate.

## Global Constraints

- Source route yêu cầu session và dùng `readSource`; không có URL public, storage key/path hoặc preview draft.
- Source access áp dụng `published`, role/access và effective window tại thời điểm request; revoked/future/expired/foreign đều 404 chung.
- Tệp trả `private, no-store`, đúng media type, `nosniff`, same-origin resource policy, CSP sandbox và Content-Disposition inline với filename server-generated.
- UI chỉ staff; không truyền pool/storage/provider/vector object hoặc trường nội bộ vào Client Component.
- E2E fixture là process loopback riêng; application code chỉ đọc `OLLAMA_URL` như production và không import fixture/fallback.
- Smoke thật phải có cờ xác nhận, chỉ dùng test DB + storage/collection riêng có ownership, không xóa dữ liệu/volume chung và không chạy trong build/test mặc định.
- T05 chỉ hoàn thành khi real smoke ghi model ID, 1024 chiều, Chroma client/server version, sequence publish/retrieve/revoke, elapsed time và cost 0 VND.

## Review Focus

1. Đoán UUID của source staff/draft/revoked/future/expired phải cùng 404 và không storage read — Task 1 tests.
2. Filename chứa dấu, quote, slash hoặc control không được tạo header injection/path — Task 1 tests.
3. UI retry/double-click không được tăng revision hai lần hoặc cho action sai trạng thái — Task 3 E2E.
4. E2E phải chứng minh request thật đi từ Next process tới fixture process, không injected fetch — Task 2 health/request-count proof.
5. Smoke cleanup chỉ xóa test user/document/storage/collection của chính run kể cả khi giữa pipeline lỗi — Task 4 failure probe.

---

### Task 1: Deliver published source bytes through an authenticated route

**Files:**
- Modify: `src/server/knowledge-next-adapter.ts`
- Create: `src/app/api/sources/[id]/route.ts`
- Create: `tests/integration/source-route.test.ts`

**Interfaces:**
- Consumes: T05.5 `readSource` and T03 session resolution.
- Produces: `GET /api/sources/:id?page=<positive integer>` and `sourceGet(request, id)`.

- [ ] **Step 1: Add a compile-only source handler and thin route.** Route declares Node runtime, awaits `RouteContext<"/api/sources/[id]">`, delegates; handler authenticates before parsing ID/page and returns HTTP 501 only after the boundary.
- [ ] **Step 2: Write failing auth/access tests.** Missing/expired session 401; invalid UUID/page 400; unpublished/unauthorized/future/expired/revoked/nonexistent all 404 with identical body; authorized public/student and staff/staff reach domain; no Origin/CSRF is required for GET.
- [ ] **Step 3: Write failing header/filename tests.** PDF/TXT body bytes exact; Content-Type exact; `Cache-Control: private, no-store`; `X-Content-Type-Options: nosniff`; `Cross-Origin-Resource-Policy: same-origin`; CSP includes `sandbox`; Content-Disposition is inline with ASCII fallback plus RFC 5987 UTF-8 filename. Titles with `/\\\"\r\n`, controls, dots and Vietnamese cannot inject headers or create paths; extensions come only from media type.
- [ ] **Step 4: Run RED.**

  Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/source-route.test.ts`

  Expected: route/boundary loads and authorized behavior fails on 501.

- [ ] **Step 5: Implement source response construction.** Call `readSource`, copy bytes into response body, generate at most 100-character normalized basename, and map `NOT_FOUND` identically. Unexpected/integrity errors return generic safe 503/409 without bytes/path.
- [ ] **Step 6: Re-run focused source and T05.5 access tests.** Expected: PASS.
- [ ] **Step 7: Commit.**

  `git commit -m "feat: serve authorized knowledge sources"`

### Task 2: Run the E2E embedding fixture as a separate loopback service

**Files:**
- Modify: `tests/fixtures/embedding-service.ts`
- Create: `tests/fixtures/embedding-service-cli.ts`
- Modify: `playwright.config.ts`
- Create: `tests/e2e/knowledge-lifecycle.spec.ts`

**Interfaces:**
- Consumes: exact Ollama `/api/embed` fixture protocol from T05.3.
- Produces: fixed E2E fixture URL `http://127.0.0.1:11435`, `GET /health`, and Playwright app environment `OLLAMA_URL=http://127.0.0.1:11435`.

- [ ] **Step 1: Extend the fixture constructor without changing T05.3 tests.** Accept optional `{ port?: number }`, add `/health` with protocol/model metadata and expose request count only from fixture process logs/health; default remains ephemeral port.
- [ ] **Step 2: Add a CLI that binds exactly `127.0.0.1:11435`.** Fail if port is occupied, shut down on SIGINT/SIGTERM and print no input text/vector/secret.
- [ ] **Step 3: Configure Playwright with two ordered web servers.** First fixture health URL, then `npm run dev` with inherited environment plus E2E Ollama URL; do not change production defaults. Keep desktop/mobile projects.
- [ ] **Step 4: Create an E2E seam test.** Health endpoint reports expected model; Next app indexes one synthetic TXT through actual HTTP; fixture request count increases. The first UI assertion may still fail because lifecycle controls are absent.
- [ ] **Step 5: Run RED.**

  Run: `docker compose up -d --wait postgres chroma` then `npm run test:e2e -- tests/e2e/knowledge-lifecycle.spec.ts --project=desktop`

  Expected: fixture/app health and real network request PASS; missing management UI/source flow FAIL.

- [ ] **Step 6: Commit fixture orchestration separately.**

  `git commit -m "test: run embedding fixture for knowledge E2E"`

### Task 3: Add the smallest complete staff lifecycle UI

**Files:**
- Modify: `src/app/(protected)/documents/page.tsx`
- Modify: `src/app/(protected)/documents/document-upload-form.tsx`
- Modify: `src/app/globals.css`
- Modify: `tests/e2e/knowledge-lifecycle.spec.ts`

**Interfaces:**
- Consumes: initial `DocumentVersionDto[]`, CSRF token, T04/T05.6 routes and source GET.
- Produces: grouped document/version list; forms/actions for new version, index, publish, revoke and source link.

- [ ] **Step 1: Define UI state and labels from the existing DTO only.** Group by `documentId`, order version descending, render status Vietnamese text, revision, page count when present and safe failure code. Never accept/render storage key or provider URL.
- [ ] **Step 2: Add failing desktop/mobile E2E flow.** Staff creates document, uploads version 2, indexes, publishes, opens source, refreshes and revokes; student can open published public source but not staff source; after revoke same URL is 404 and retrieval returns none. Assert no horizontal overflow and usable buttons/status messages on both projects.
- [ ] **Step 3: Add race/retry E2E assertions.** Double-click/pending disables each mutation; retry after simulated response loss uses current revision safely; impossible actions are absent/disabled for each status; dependency error displays generic text and reload shows persisted `failed` state.
- [ ] **Step 4: Implement one client request helper and refresh after every mutation.** Send CSRF on POST, use strict routes/bodies, replace local list from `GET /api/documents` after success/failure, keep form values only when a request fails, and expose source via a normal authenticated link.
- [ ] **Step 5: Preserve server-side page authorization.** `page.tsx` calls DAL directly and passes only DTO/CSRF; do not fetch its own API from the Server Component.
- [ ] **Step 6: Run E2E desktop and mobile plus existing T04 upload E2E.** Expected: both lifecycle projects and upload regression PASS.
- [ ] **Step 7: Commit.**

  `git commit -m "feat: manage the knowledge lifecycle in the staff UI"`

### Task 4: Add and run the explicit real-lab smoke

**Files:**
- Create: `scripts/smoke-knowledge.ts`
- Modify: `package.json`
- Create: `docs/operations/t05-knowledge.md`

**Interfaces:**
- Produces: `npm run lab:knowledge-smoke -- --confirm-local-lab` and a sanitized JSON summary printed to stdout.

- [ ] **Step 1: Implement fail-closed preflight only.** Require exact confirmation flag; require loopback `OLLAMA_URL`, `CHROMA_URL`, test DB URLs and private temporary storage; run migrations/health, verify embedding model/dimensions, Chroma client `3.4.3`, the deployment-pinned server image `1.5.3`, and record the API-reported version (`1.0.0` for the current Rust server) before mutation. Do not infer the image tag from `/api/v2/version`. Refuse production/default collection and non-test database names.
- [ ] **Step 2: Add ownership-safe setup/cleanup.** Generate run UUID; create a test staff identity, temp storage root and collection `doan2-smoke-<uuid>`; every DB row/source title carries the run marker. In `finally`, delete only rows owned by that identity, the exact temp directory after resolved-path ownership checks, and the exact prefixed collection; never call reset/drop database/volume.
- [ ] **Step 3: Run the real sequence.** Create synthetic TXT → index with real Ollama → publish → retrieve expected chunk → read exact bytes → revoke → assert retrieval/source unavailable. Record elapsed milliseconds and request outcomes, never text/vector/cookie/secret.
- [ ] **Step 4: Print and document evidence.** Summary fields: date, run ID, Chroma client/server version, collection name, provider/model, dimensions, chunk count, publish/retrieve/revoke checks, elapsed time and `costVnd: 0`. Copy the successful sanitized summary into operations docs with machine-specific paths removed.
- [ ] **Step 5: Exercise one controlled failure before the successful run.** Stop/point to an unavailable loopback dependency, verify cleanup leaves no owned row/file/collection, restore it, then run the successful smoke. Do not weaken timeout or use fixture results as real evidence.
- [ ] **Step 6: Commit script and runbook only after evidence exists.**

  `git commit -m "chore: add real knowledge lifecycle smoke"`

### Task 5: Close T05 only after the complete gate

**Files:**
- Modify: `README.md`
- Modify: `docs/research/decisions.md`
- Modify: `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md`
- Modify: `tasks/plan.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Consumes: Tasks 1–4 and T05.1–T05.6 evidence.
- Produces: T05 checked and T06 named as the next task.

- [ ] **Step 1: Run all focused unit/integration/source/E2E suites.** Run lifecycle E2E on desktop and mobile and retain only failure artifacts according to current Playwright settings.
- [ ] **Step 2: Run the full gate:** `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`. Build must make zero DB/Chroma/Ollama calls.
- [ ] **Step 3: Re-run the successful real smoke once on the final code.** Record exact sanitized output/model/version/cost and confirm cleanup.
- [ ] **Step 4: Perform final security/review checks.** Search staged files for credentials, storage keys, absolute machine paths and vector/text dumps; verify source headers and all revoked/stale candidate tests.
- [ ] **Step 5: Update docs/tracking with actual counts and commit IDs.** Check T05.7 and T05 only now; state that T06 chat remains unimplemented.
- [ ] **Step 6: Commit.**

  `git commit -m "docs: complete T05 knowledge lifecycle"`

## Completion Gate

T05.7 and T05 are complete only when authenticated source delivery, staff UI,
desktop/mobile E2E, full regression/build and the real Ollama/Chroma smoke all
pass on the final tree with sanitized evidence and ownership-safe cleanup.

## Self-review

- Spec coverage: source route, UI, network-separated E2E, real smoke and tracking closure each have an independent task.
- Type consistency: UI/routes consume T05.1 DTOs and T05.5 domain behavior; no new lifecycle contract is invented.
- Review Focus: UUID probing, filename injection, double action, fake-vs-real network and cleanup ownership all have explicit tests.
- Non-goals: no chat/LLM answer generation, public file URL, hosted service or default-test live model call.
