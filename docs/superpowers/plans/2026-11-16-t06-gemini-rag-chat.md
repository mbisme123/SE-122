# T06 Gemini RAG Chat Implementation Plan

> **Đối chiếu 01/12/2026:** Kế hoạch Gemini bên dưới là lịch sử. Provider được chuyển sang OpenAI-compatible ngày 26/11, dùng `gpt-6-luna`, `store: false`; giá/ngân sách theo quyết định đã ghi nhận, không còn cổng Gemini free-tier. [Bằng chứng bổ sung](../../research/evidence/2026-12-01-t05-t06-acceptance.md) ghi regression, lỗi provider, live smoke và giới hạn phí chưa quan sát. T06 kỹ thuật và M1 trình diễn trực tiếp được theo dõi riêng tại `tasks/todo.md`; không suy trạng thái hiện tại từ checkbox triển khai lịch sử bên dưới.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xây chat RAG B0 nhiều lượt bằng Gemini free tier, có nguồn mở được, lịch sử riêng từng người dùng và trạng thái lỗi/thiếu căn cứ an toàn.

**Architecture:** PostgreSQL là nguồn chuẩn cho hội thoại, lượt chat, quyền và trích dẫn; T05 tiếp tục quyết định retrieval và quyền tài liệu. `rag-chat.ts` điều phối retrieval public-only, token budget, Gemini stateless `store: false`, validation và persistence; Route Handlers chỉ làm biên HTTP, còn `/chat` là Server Component bọc một Client Component tương tác.

**Tech Stack:** Next.js 16.4.3 App Router, React 19.3.1, TypeScript 6 strict, PostgreSQL 17, Chroma 1.5.3, Gemini Interactions API v1 với `gemini-3.1-flash-lite`, Node test runner và Playwright 1.64.1.

**Spec:** `docs/superpowers/specs/2026-11-16-t06-gemini-rag-chat-design.md`

## Global Constraints

- Không bắt đầu T06 cho tới khi cổng T05.7 đạt: regression xanh, public corpus đã re-index bằng Gemini và live smoke Gemini/Chroma có bằng chứng.
- Gemini generation dùng free tier, stable ID `gemini-3.1-flash-lite`, endpoint Google cố định, `store: false`, không `previous_interaction_id`, tool, grounding, background hoặc explicit cache.
- Chỉ chunk `public` được gửi ra Gemini, kể cả actor là `staff`; câu hỏi và dữ liệu demo phải giả lập, không chứa dữ liệu cá nhân/bí mật.
- Giới hạn cố định B0: câu hỏi 4.000 code point, 10 cặp user/assistant gần nhất, 6 chunk, 8.192 input token, 1.024 output token, generation timeout 60 giây và tối đa 3 generation đồng thời.
- Nội dung model chỉ render bằng JSX text; không HTML, Markdown, URL hoặc action do model sinh.
- Mọi GET/POST chat trả `Cache-Control: private, no-store`; mọi POST kiểm exact Origin và CSRF.
- Không tự retry generation sau timeout/commit không rõ; client phải reload hội thoại.
- Next.js 16.4.3: `cookies()` là async; dynamic Route Handler dùng `RouteContext<"/.../[id]">` và `await ctx.params`; Server Component gọi domain trực tiếp, không fetch vòng qua API.
- Không thêm dependency runtime mới nếu REST + runtime validation hiện có đáp ứng được.

## Review Focus

- Staff hỏi chat nhưng context có tài liệu `staff`: provider chỉ nhận chunk `public`; test ở Task 1 và Task 6.
- Gemini trả `answered` với citation không thuộc context, trùng hoặc rỗng: kết quả phải thành `error`, không hiển thị câu trả lời; test ở Task 3 và Task 6.
- Nguồn bị thu hồi/hết hiệu lực sau khi đã trả lời: toàn assistant message bị che và không quay lại history; test ở Task 5 và Task 8.
- Process chết/timeout giữa pending turn và finalize: lượt quá hạn phục hồi thành `error`, không khóa hội thoại vĩnh viễn; test ở Task 6.
- Hai request đồng thời cùng hội thoại hoặc request thứ tư toàn hệ thống: chỉ một request/hội thoại chạy, request vượt năng lực không gọi provider; test ở Task 6.

---

## File Map

### Create

- `src/contracts/chat.ts` — DTO chat và kiểu trạng thái an toàn cho client.
- `migrations/003-chat.ts` — conversations, turns, messages, citations và constraints/index.
- `src/server/generation-permits.ts` — pool ba permit generation trong một process.
- `src/server/gemini-generation-adapter.ts` — REST Interactions/countTokens, timeout và validation biên provider.
- `src/server/generation-provider.ts` — composition production từ env, endpoint/model allowlist.
- `src/server/chat-errors.ts` — mã lỗi domain hữu hạn.
- `src/server/rag-chat.ts` — create/list/read conversation, revalidate citation và answer pipeline.
- `src/server/chat-next-adapter.ts` — auth, CSRF/Origin, body bound, envelope và error mapping.
- `src/app/api/conversations/route.ts` — GET/POST collection.
- `src/app/api/conversations/[id]/route.ts` — GET detail.
- `src/app/api/conversations/[id]/messages/route.ts` — POST message.
- `src/app/(protected)/chat/page.tsx` — auth/DAL Server Component.
- `src/app/(protected)/chat/chat-workspace.tsx` — interactive Client Component.
- `tests/unit/gemini-generation-adapter.test.ts` — provider contract and failure mapping.
- `tests/unit/chat-smoke-safety.test.ts` — live-smoke refusal and ownership gates.
- `tests/integration/chat-schema.test.ts` — migration, constraints và runtime grants.
- `tests/integration/chat-history.test.ts` — ownership, pagination, redaction.
- `tests/integration/chat-answer.test.ts` — pipeline, concurrency, provider failures.
- `tests/integration/chat-route.test.ts` — HTTP boundary.
- `tests/e2e/chat.spec.ts` — desktop/mobile flow and isolation.
- `scripts/smoke-chat.ts` — opt-in live Gemini smoke with owned lab data.
- `docs/operations/t06-chat.md` — setup, smoke, privacy and recovery runbook.

### Modify

- `src/contracts/knowledge.ts` — add `accessLevel` to `RetrievedChunk`.
- `src/server/knowledge-base.ts` — query limit 4.000 and external-public-only retrieval policy.
- `scripts/migrate.ts` — register migration 003.
- `scripts/provision-lab.ts` — revoke/grant least privilege for chat tables.
- `tests/integration/knowledge-retrieval.test.ts` — regression for 4.000 and staff public-only policy.
- `tests/fixtures/embedding-service.ts` — deterministic countTokens/Interactions fixture.
- `tests/fixtures/embedding-service-cli.ts` — expose generation fixture configuration/counters.
- `tests/unit/embedding-fixture-health.test.ts` — assert split embedding/generation health counters.
- `playwright.config.ts` — generation model env for fixed-host interceptor.
- `src/app/globals.css` — chat responsive/focus styles.
- `src/app/page.tsx` — entry link to chat.
- `.env.example`, `package.json`, `README.md` — generation config, smoke command and operation notes.
- `docs/research/decisions.md`, `docs/research/protocol.md` — Gemini free-tier/model decision and privacy limit.
- `tasks/plan.md`, `tasks/todo.md` — link plan and record T06/M1 evidence only after gates pass.

## Preflight Gate: Close T05.7

- [ ] Run `npm test` and expect all unit tests PASS.
- [ ] Run `npm run test:integration` and expect all integration tests PASS against the dedicated test database.
- [ ] Run `npm run test:e2e` and expect desktop/mobile suites PASS with the fixed-host Gemini fixture.
- [ ] Run `npm run lab:knowledge-smoke -- --confirm-live-gemini` only with the existing explicit live approval; expect create → index → publish → retrieve → revoke cleanup to PASS on owned test data.
- [ ] Confirm public lab documents were re-indexed with current embedding model/dimensions and no `staff` document was sent externally.
- [ ] Không đánh dấu T05.7 hoàn thành hoặc bắt đầu Task 1 nếu bất kỳ mục nào trên đây chưa có bằng chứng.

### Task 1: Make T05 retrieval safe for external generation

**Files:**
- Modify: `src/contracts/knowledge.ts`
- Modify: `src/server/knowledge-base.ts`
- Modify: `tests/integration/knowledge-retrieval.test.ts`

**Interfaces:**
- Produces: `type RetrievalPolicy = { externalPublicOnly?: boolean }`.
- Produces: `retrieveSources(ctx, query, referenceAt, services?, policy?): Promise<RetrievedChunk[]>`.
- Produces: `RetrievedChunk.accessLevel: "public" | "staff"` for a final domain assertion before external calls.

- [ ] **Step 1: Write failing retrieval-policy tests**

Add assertions that a 4.000-code-point query is accepted, 4.001 is `INVALID_QUERY`, normal staff retrieval still sees public+staff, and `externalPublicOnly: true` returns only public chunks for staff.

```ts
assert.equal((await retrieveSources(staff, "x".repeat(4000), now, services)).length, 2);
await assert.rejects(
  retrieveSources(staff, "x".repeat(4001), now, services),
  { code: "INVALID_QUERY" },
);
assert.deepEqual(
  (await retrieveSources(staff, "query", now, services, { externalPublicOnly: true }))
    .map((chunk) => chunk.accessLevel),
  ["public"],
);
```

- [ ] **Step 2: Run the focused test and verify failure**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-retrieval.test.ts`
Expected: FAIL because the limit is 2.000 and no retrieval policy/access level exists.

- [ ] **Step 3: Implement the policy without widening actor authorization**

Raise only query validation to 4.000 code points. Compute vector filters as `externalPublicOnly ? ["public"] : allowedLevels(ctx)`, keep PostgreSQL authoritative recheck, select `v.access_level`, and return it on every `RetrievedChunk`.

- [ ] **Step 4: Run focused and knowledge regression tests**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/knowledge-retrieval.test.ts tests/integration/knowledge-lifecycle.test.ts tests/integration/knowledge-adapter.test.ts`
Expected: PASS; existing staff retrieval semantics remain unchanged without the new policy.

- [ ] **Step 5: Commit**

```bash
git add src/contracts/knowledge.ts src/server/knowledge-base.ts tests/integration/knowledge-retrieval.test.ts
git commit -m "feat: add public-only retrieval policy for chat"
```

### Task 2: Add chat contracts, schema and least-privilege grants

**Files:**
- Create: `src/contracts/chat.ts`
- Create: `migrations/003-chat.ts`
- Create: `tests/integration/chat-schema.test.ts`
- Modify: `scripts/migrate.ts`
- Modify: `scripts/provision-lab.ts`

**Interfaces:**
- Produces: `ChatAnswerStatus`, `ChatCitationDto`, `ChatMessageDto`, `CreateConversationInput`, `ConversationSummaryDto`, `ConversationDto`, `ConversationPageDto`, `SendMessageInput`.
- Produces tables: `chat_conversations`, `chat_turns`, `chat_messages`, `chat_citations`.
- Constraint: unique `(conversation_id, turn_number)`, partial unique pending turn per conversation, unique `(turn_id, role)`, unique `(message_id, ordinal)`, unique `(message_id, chunk_id)`.

```ts
type CreateConversationInput = { title?: string };
type ConversationSummaryDto = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
};
type ConversationDto = ConversationSummaryDto & {
  messages: ChatMessageDto[];
};
type ConversationPageDto = {
  items: ConversationSummaryDto[];
  nextCursor: string | null;
};
type SendMessageInput = { content: string };
```

- [ ] **Step 1: Write the failing schema/grant test**

The test migrates a dedicated DB, creates a conversation/turn/user+assistant pair/citation, then asserts invalid role/status combinations, duplicate turn roles, cross-owner FK misuse and direct runtime updates outside granted chat columns fail.

```ts
assert.equal(turn.status, "pending");
await assert.rejects(insertSecondUserMessageForSameTurn(), /unique/i);
await assert.rejects(insertAnsweredAssistantWithoutModel(), /check/i);
await assert.rejects(runtimePool.query("UPDATE public.users SET role='staff'"));
```

- [ ] **Step 2: Run and verify failure**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-schema.test.ts`
Expected: FAIL because migration 003 and chat tables do not exist.

- [ ] **Step 3: Implement migration and contracts**

Use UUID PKs, `timestamptz`, explicit enums via CHECK constraints, non-negative token/latency checks and `ON DELETE RESTRICT` for users/chunks. Turn status is exactly `pending | completed | error`; only one `pending` row per conversation is allowed by a partial unique index. `chat_citations` stores only `chunk_id`; DTO title/version/page are joined later. Add indexes `(owner_id, updated_at DESC, id DESC)`, `(conversation_id, turn_number)` and citation chunk lookup.

- [ ] **Step 4: Register migration and exact runtime grants**

Import `003-chat.ts` after `002b` in `scripts/migrate.ts`. In provisioning, revoke all first; grant SELECT/INSERT/limited UPDATE on conversation/turn/message tables and SELECT/INSERT on citations. Do not grant runtime DELETE or mutation of owner/turn identity.

- [ ] **Step 5: Run schema and existing identity/knowledge tests**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-schema.test.ts tests/integration/identity.test.ts tests/integration/knowledge-lifecycle.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/contracts/chat.ts migrations/003-chat.ts scripts/migrate.ts scripts/provision-lab.ts tests/integration/chat-schema.test.ts
git commit -m "feat: add private chat persistence schema"
```

### Task 3: Build the Gemini generation adapter

**Files:**
- Create: `src/server/gemini-generation-adapter.ts`
- Create: `src/server/generation-provider.ts`
- Create: `tests/unit/gemini-generation-adapter.test.ts`

**Interfaces:**
- Produces: `RagGenerationInput`, `RagGenerationResult`, `RagGenerationProvider` from the spec.
- Produces: `createGeminiGenerationAdapter(options): RagGenerationProvider`.
- Produces: `getGenerationProvider(): RagGenerationProvider`; production model allowlist contains only `gemini-3.1-flash-lite`.
- Error codes: `GENERATION_BLOCKED`, `GENERATION_RATE_LIMITED`, `GENERATION_UNAVAILABLE`, `GENERATION_INVALID_RESPONSE`.

- [ ] **Step 1: Write failing raw-request and response-validation tests**

Assert the adapter calls fixed-shape REST endpoints, sends `store: false`, omits state/tools/grounding, uses `max_output_tokens: 1024`, and rejects malformed status/citations/usage. Include abort, HTTP 429/5xx, safety block and `incomplete` cases.

```ts
assert.equal(interactionBody.model, "gemini-3.1-flash-lite");
assert.equal(interactionBody.store, false);
assert.equal("previous_interaction_id" in interactionBody, false);
assert.equal(interactionBody.generation_config.max_output_tokens, 1024);
```

- [ ] **Step 2: Run and verify failure**

Run: `node --test tests/unit/gemini-generation-adapter.test.ts`
Expected: FAIL because the adapter does not exist.

- [ ] **Step 3: Implement countTokens and generate against Gemini REST**

Share one request builder so `countTokens()` measures the exact stateless text contents later passed to `generate()`. Use Interactions API v1 for generation with structured JSON schema; cap timeout at 60.000 ms and compose caller signal with adapter timeout. Never include API key in URL, error or returned object.

- [ ] **Step 4: Run adapter tests**

Run: `node --test tests/unit/gemini-generation-adapter.test.ts`
Expected: PASS against a temporary loopback HTTP server created by the test; no outbound network.

- [ ] **Step 5: Commit**

```bash
git add src/server/gemini-generation-adapter.ts src/server/generation-provider.ts tests/unit/gemini-generation-adapter.test.ts
git commit -m "feat: add Gemini chat generation adapter"
```

### Task 4: Extend the fixed-host Gemini fixture for generation

**Files:**
- Modify: `tests/fixtures/embedding-service.ts`
- Modify: `tests/fixtures/embedding-service-cli.ts`
- Modify: `tests/unit/embedding-fixture-health.test.ts`
- Modify: `playwright.config.ts`

**Interfaces:**
- Produces deterministic loopback responses for embedding, countTokens and Interactions API requests.
- Produces `/health` counters: `embeddingRequestCount`, `tokenCountRequestCount`, `generationRequestCount`.

- [ ] **Step 1: Add failing fixture health tests**

Exercise all three endpoint families and assert counters remain separate, malformed fixture requests fail closed, and health never returns prompt/body/key content.

- [ ] **Step 2: Run and verify failure**

Run: `node --test tests/unit/embedding-fixture-health.test.ts tests/unit/gemini-e2e-interceptor.test.ts`
Expected: FAIL because countTokens/Interactions endpoints and counters do not exist.

- [ ] **Step 3: Extend the loopback fixture**

Keep existing embedding behavior. Add deterministic countTokens and Interactions responses selected by safe test markers; expose only aggregate counters at `/health`. The fixed-host interceptor remains the only E2E redirection mechanism.

- [ ] **Step 4: Configure E2E generation env**

In `playwright.config.ts`, add `GEMINI_GENERATION_MODEL=gemini-3.1-flash-lite` and keep the fixture key plus interceptor. Do not add a production base URL override.

- [ ] **Step 5: Run fixture tests**

Run: `node --test tests/unit/embedding-fixture-health.test.ts tests/unit/gemini-e2e-interceptor.test.ts`
Expected: PASS with separate counters and no real Google traffic.

- [ ] **Step 6: Commit**

```bash
git add tests/fixtures/embedding-service.ts tests/fixtures/embedding-service-cli.ts tests/unit/embedding-fixture-health.test.ts playwright.config.ts
git commit -m "test: extend Gemini fixture for chat generation"
```

### Task 5: Implement private conversation history and citation redaction

**Files:**
- Create: `src/server/chat-errors.ts`
- Create: `src/server/rag-chat.ts`
- Create: `tests/integration/chat-history.test.ts`

**Interfaces:**
- Produces: `createConversation(ctx, input, services?): Promise<ConversationSummaryDto>`.
- Produces: `listConversations(ctx, cursor?, services?): Promise<{ items; nextCursor }>` with max 20.
- Produces: `getConversation(ctx, id, services?): Promise<ConversationDto>`.
- Produces internal `revalidateCitationAccess(ctx, chunkIds, now, pool)` using one batch SQL query and no storage reads.

- [ ] **Step 1: Write failing ownership, cursor and redaction tests**

Cover default title `Hội thoại mới`, optional title normalization/max length, stable `(updated_at,id)` cursor, owner-only 404, citation DTO join, revoked/expired/staff source redaction and no file storage access.

```ts
assert.equal(created.title, "Hội thoại mới");
await assert.rejects(getConversation(userB, created.id, services), { code: "NOT_FOUND" });
assert.equal(afterRevoke.messages[1].redacted, true);
assert.deepEqual(afterRevoke.messages[1].citations, []);
```

- [ ] **Step 2: Run and verify failure**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-history.test.ts`
Expected: FAIL because the domain module does not exist.

- [ ] **Step 3: Implement conversation reads/writes**

All SQL starts with owner ID from `RequestContext`. Encode/decode cursor as an opaque validated base64url payload containing ISO time + UUID. Join citation chunk → version → document in bulk and replace the whole assistant content with a fixed Vietnamese redaction notice when any citation is no longer readable.

- [ ] **Step 4: Exclude unsafe history**

Add an internal history query that returns only completed, non-error, non-redacted user/assistant pairs, ordered by `turn_number`, capped to 10 pairs. Do not return model metadata or source text to the client.

- [ ] **Step 5: Run focused tests**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-history.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/server/chat-errors.ts src/server/rag-chat.ts tests/integration/chat-history.test.ts
git commit -m "feat: add private conversation history"
```

### Task 6: Implement the B0 answer pipeline

**Files:**
- Create: `src/server/generation-permits.ts`
- Modify: `src/server/rag-chat.ts`
- Create: `tests/integration/chat-answer.test.ts`

**Interfaces:**
- Produces: `GenerationPermitPool(limit = 3)` and singleton `productionGenerationPermits`.
- Produces: `RagChatServices = { pool; generator; retrieve; permits; now }`.
- Produces: `answerQuestion(ctx, conversationId, input, services?): Promise<ChatMessageDto>`.

- [ ] **Step 1: Write failing happy-path/status tests**

Cover answered with valid citations, no chunks → `insufficient_evidence` without generation, model clarification, safety block, malformed output → `error`, timeout → `error`, and staff retrieval always receives `{ externalPublicOnly: true }`.

```ts
assert.equal(answer.status, "answered");
assert.deepEqual(answer.citations.map((c) => c.chunkId), [publicChunkId]);
assert.equal(providerCalls, 1);
assert.equal(retrievalPolicy.externalPublicOnly, true);
```

- [ ] **Step 2: Write failing budget/concurrency/recovery tests**

Assert history is dropped oldest-first, then lowest-score chunks, until `countTokens <= 8192`; three conversations may generate concurrently; the fourth gets `CHAT_CAPACITY`; two sends to one conversation yield one `CHAT_BUSY`; a non-stale pending row stays busy even if the old DB session vanished; a pending turn older than two minutes becomes persisted `error` before a new turn starts.

- [ ] **Step 3: Run and verify failure**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-answer.test.ts`
Expected: FAIL because `answerQuestion` and generation permits are missing.

- [ ] **Step 4: Implement acquisition and pending persistence**

Validate NFC/whitespace content and 4.000 code points. Acquire a global permit, then a dedicated PG client and `pg_try_advisory_lock(hashtextextended(conversationId, 0))`. Under that lock, finalize stale pending rows; return `CHAT_BUSY` for a non-stale pending row; otherwise create the next `chat_turns.pending` plus user message in a short transaction before external I/O. Release permit, advisory lock and client in `finally`.

- [ ] **Step 5: Implement deterministic retrieval and token budgeting**

Call injected retrieval on the current question with public-only policy. Assert every returned chunk has `accessLevel === "public"`. For nonempty retrieval, build the fixed B0 prompt; call `countTokens` repeatedly while removing oldest history pairs, then lowest-score chunk, never the current question/system instruction. Fail validation if the minimum request still exceeds 8.192.

- [ ] **Step 6: Implement generation validation and finalization**

For `answered`, require nonblank content and 1..6 unique citation IDs all present in the exact sent chunks. Require zero citations for clarification/insufficient states. Normalize provider failures to fixed Vietnamese content/status; persist assistant result and finalize turn in one transaction. Do not retry generation.

- [ ] **Step 7: Run focused and retrieval regression tests**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-answer.test.ts tests/integration/chat-history.test.ts tests/integration/knowledge-retrieval.test.ts`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/server/generation-permits.ts src/server/rag-chat.ts tests/integration/chat-answer.test.ts
git commit -m "feat: deliver validated baseline RAG answers"
```

### Task 7: Expose chat through authenticated Route Handlers

**Files:**
- Create: `src/server/chat-next-adapter.ts`
- Create: `src/app/api/conversations/route.ts`
- Create: `src/app/api/conversations/[id]/route.ts`
- Create: `src/app/api/conversations/[id]/messages/route.ts`
- Create: `tests/integration/chat-route.test.ts`

**Interfaces:**
- `GET /api/conversations?cursor=...` → `{ data: { items, nextCursor }, requestId }`.
- `POST /api/conversations` with `{ title?: string }` → 201 summary.
- `GET /api/conversations/:id` → owner-only detail.
- `POST /api/conversations/:id/messages` with `{ content: string }` → 201 assistant DTO.
- Error map: unauthenticated 401; malformed JSON/UUID/cursor 400; invalid input 422; ownership 404; busy 409; local capacity 429; database/commit dependency 503. Provider safety/rate/format/timeout failures that were persisted return 201 with assistant status `blocked` or `error`.

- [ ] **Step 1: Write failing HTTP contract tests**

Directly invoke adapters with real dedicated DB sessions. Cover body over 8 KiB, duplicate/unknown fields, wrong content type, missing/exact Origin, missing/bad CSRF, owner A/B, no-store on success/error and sanitized provider failures.

- [ ] **Step 2: Run and verify failure**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-route.test.ts`
Expected: FAIL because adapter/routes do not exist.

- [ ] **Step 3: Implement bounded adapter functions**

Reuse current session cookie/auth-config semantics. Export `conversationsGet`, `conversationsPost`, `conversationGet`, `conversationMessagesPost`. Keep domain errors finite and never include provider message, endpoint, key, SQL or stack.

- [ ] **Step 4: Add thin Next.js route files**

Use `NextRequest`; dynamic routes use `RouteContext<"/api/conversations/[id]">` and `const { id } = await ctx.params`. No business logic or database import in route files.

- [ ] **Step 5: Run route and auth regression tests**

Run: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/chat-route.test.ts tests/integration/auth-adapter.test.ts tests/integration/source-route.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/server/chat-next-adapter.ts src/app/api/conversations/route.ts 'src/app/api/conversations/[id]/route.ts' 'src/app/api/conversations/[id]/messages/route.ts' tests/integration/chat-route.test.ts
git commit -m "feat: expose private chat routes"
```

### Task 8: Build the accessible chat UI and E2E flow

**Files:**
- Create: `src/app/(protected)/chat/page.tsx`
- Create: `src/app/(protected)/chat/chat-workspace.tsx`
- Create: `tests/e2e/chat.spec.ts`
- Modify: `src/app/globals.css`
- Modify: `src/app/page.tsx`

**Interfaces:**
- Server Component resolves session with async `cookies()` and calls chat domain directly for initial list/detail.
- Client Component receives serializable DTO + CSRF only; mutations use the chat routes.

- [ ] **Step 1: Write the failing Playwright flow**

For desktop and mobile, seed/publish a public fixture source, create student A/B sessions, then assert A creates a conversation, sends an answered question, opens its source, asks a follow-up, reloads history, and B cannot read A by URL/API. Add no-horizontal-overflow, keyboard labels, text-only XSS and revoked-source redaction checks.

- [ ] **Step 2: Run and verify failure**

Run: `npx playwright test tests/e2e/chat.spec.ts --project=desktop`
Expected: FAIL because `/chat` does not exist.

- [ ] **Step 3: Implement the Server Component boundary**

Set `dynamic = "force-dynamic"`, await cookies, resolve the server session, render signed-out/error states, call `listConversations`/`getConversation` directly and pass only DTOs + CSRF token into the Client Component.

- [ ] **Step 4: Implement the Client Component**

Provide conversation sidebar, new-conversation action, message list, textarea, send state, fixed warnings for free-tier/no-personal-data, citations and reload-after-uncertain-error. Use `<p>`/text nodes only for model content; source links use stored version/page. Focus the result/status after send and disable duplicate submit while pending.

- [ ] **Step 5: Add responsive/focus styles and home navigation**

Use Tailwind utilities where practical and keep only theme/layout rules in `globals.css`. Verify 375px/mobile, 200% equivalent reflow, visible focus, labels/status roles and no color-only state.

- [ ] **Step 6: Run E2E desktop and mobile**

Run: `npx playwright test tests/e2e/chat.spec.ts`
Expected: PASS in both configured projects with generation fixture calls > 0 and no real Gemini traffic.

- [ ] **Step 7: Run type/build gates**

Run: `npm run typecheck`
Expected: PASS with generated `RouteContext` types.
Run: `npm run build`
Expected: PASS using Next.js 16.4.3 Webpack config.

- [ ] **Step 8: Commit**

```bash
git add 'src/app/(protected)/chat/page.tsx' 'src/app/(protected)/chat/chat-workspace.tsx' src/app/globals.css src/app/page.tsx tests/e2e/chat.spec.ts
git commit -m "feat: add cited multi-turn chat workspace"
```

### Task 9: Add a safe opt-in live chat smoke

**Files:**
- Create: `scripts/smoke-chat.ts`
- Create: `tests/unit/chat-smoke-safety.test.ts`
- Modify: `package.json`
- Modify: `.env.example`
- Create: `docs/operations/t06-chat.md`

**Interfaces:**
- Adds `npm run lab:chat-smoke -- --confirm-live-gemini`.
- Refuses non-loopback DB/Chroma, missing explicit flag, missing model/key, non-owned storage/collection or any staff source.

- [ ] **Step 1: Write smoke safety checks before live behavior**

Factor/export validation helpers from `scripts/smoke-chat.ts`; test that no flag, production DB, collection without run marker, wrong model and staff access fail before provider calls.

- [ ] **Step 2: Implement owned end-to-end smoke**

Create a unique actor, storage object/document/version/chunks/collection/conversation; run publish → retrieve → generation → citation read → revoke → redaction; cleanup only IDs and collection bearing the run marker. Log model, API version, embedding/generation request counts, token usage, latency, quota/zero observed free-tier charge and result statuses; never log prompt, chunk text, vector, cookie or key.

- [ ] **Step 3: Document setup and data warning**

Add `GEMINI_GENERATION_MODEL=gemini-3.1-flash-lite` to `.env.example`. The runbook states free-tier data may be used to improve products, only public synthetic content is allowed, `store: false` remains mandatory, and the model must be reapproved before its 07/05/2027 retirement gate.

- [ ] **Step 4: Run dry safety verification**

Run: `node --test tests/unit/chat-smoke-safety.test.ts`
Expected: PASS and prove refusal occurs before any network request.
Run: `npm run lab:chat-smoke`
Expected: FAIL with a message requiring `--confirm-live-gemini`.

- [ ] **Step 5: Run live smoke only at the explicit execution gate**

Run: `npm run lab:chat-smoke -- --confirm-live-gemini`
Expected: PASS on owned test data; output records `gemini-3.1-flash-lite`, `store=false`, token/latency/request counts, zero observed charge, redaction after revoke and successful cleanup. If quota/provider fails, record failure and leave T06 open.

- [ ] **Step 6: Commit**

```bash
git add scripts/smoke-chat.ts tests/unit/chat-smoke-safety.test.ts package.json .env.example docs/operations/t06-chat.md
git commit -m "test: add opt-in Gemini chat smoke"
```

### Task 10: Run complete gates and record M1 evidence

**Files:**
- Modify: `README.md`
- Modify: `docs/research/decisions.md`
- Modify: `docs/research/protocol.md`
- Modify: `tasks/plan.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Documentation records actual, not planned, model/quota/token/latency/test counts.
- T06 and M1 remain unchecked if live smoke or any regression gate is missing.

- [ ] **Step 1: Run all automated gates**

Run in order:

```text
npm test
npm run test:integration
npm run test:e2e
npm run typecheck
npm run lint
npm run format:check
npm run build
```

Expected: every command exits 0; capture exact counts without editing tests to lower the bar.

- [ ] **Step 2: Re-run the opt-in live smoke and M1 demo**

Use only the approved free-tier key and synthetic public data. Demonstrate: valid answer/source, insufficient evidence without generation, provider failure without fabricated answer, staff source excluded, two-user isolation and revoked answer redaction.

- [ ] **Step 3: Update durable project records**

Record stable model ID, free-tier data caveat, `store: false`, observed quota/cost, test counts, smoke timestamp and remaining limitations. Link this plan from `tasks/plan.md` and the T06 item in `tasks/todo.md`; mark T06/M1 only if every acceptance condition above has evidence.

- [ ] **Step 4: Review the diff for secrets and unsafe artifacts**

Run: `git diff --check`
Expected: no whitespace errors.
Run: `git diff -- . ':!package-lock.json' | rg -n "AIza|GEMINI_API_KEY=.+|doan2_session|Bearer "`
Expected: no real key, cookie or bearer secret in tracked changes.

- [ ] **Step 5: Commit**

```bash
git add README.md docs/research/decisions.md docs/research/protocol.md tasks/plan.md tasks/todo.md
git commit -m "docs: record T06 baseline chat evidence"
```

## Final Acceptance

- [ ] T05.7 prerequisite evidence exists and no staff document was sent externally.
- [ ] `gemini-3.1-flash-lite` requests always contain `store: false` and stay inside free-tier/synthetic-data policy.
- [ ] FR-02/FR-03/FR-10 and UC-03–UC-05 have passing ownership, citation, error and redaction tests.
- [ ] Desktop/mobile chat works for valid, insufficient, blocked/error and revoked-source states.
- [ ] Unit, integration, E2E, typecheck, lint, format and build gates all pass.
- [ ] Live smoke and M1 evidence record model, token, latency, request counts, quota/cost and cleanup without secrets or private content.
