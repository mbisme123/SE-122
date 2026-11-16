# Gemini Embedding Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Ollama embedding implementation with a server-only Gemini REST adapter while preserving the existing 1,024-dimensional embedding contract.

**Architecture:** The pure adapter continues to implement `EmbeddingProvider` and uses platform `fetch`, timeout signals and response validation. Server composition owns the fixed Google endpoint and API key, so downstream indexing, Chroma and retrieval code remain unchanged.

**Tech Stack:** TypeScript 6, Node.js 24 `fetch`/`AbortSignal`, Next.js 16 server-only composition, `node:test`, Gemini Developer API REST.

**Spec:** [Gemini embedding adapter design](../specs/2026-11-13-gemini-embedding-adapter-design.md)

## Global Constraints

- Keep `EmbeddingProvider = { modelId; dimensions; embed(texts, signal) }` unchanged.
- Default model is `gemini-embedding-2`; dimensions remain exactly 1,024.
- Timeout must be between 1 and 15,000 ms.
- Never expose the API key in a URL, error, response or committed configuration.
- Add no runtime dependency and no provider selector.

## Review Focus

- Missing or blank key fails before any network request.
- API key is sent only in `x-goog-api-key`, while the URL contains no credential.
- Input order and output count remain identical for a multi-text batch.
- HTTP, malformed JSON, count, dimension and non-finite failures map to `EMBEDDING_UNAVAILABLE` without raw provider details.
- Caller abort and the 15-second timeout both terminate the request safely.

---

### Task 1: Pure Gemini REST adapter

**Files:**
- Modify: `tests/unit/embedding-provider.test.ts`
- Modify: `src/server/embedding-adapter.ts`
- Modify: `tests/fixtures/embedding-service.ts`

**Interfaces:**
- Consumes: existing `EmbeddingProvider` and `EmbeddingError`.
- Produces: `createGeminiEmbeddingAdapter(options: GeminiAdapterOptions): EmbeddingProvider`.

- [ ] **Step 1: Write failing adapter tests**

Add tests for default model/dimensions, exact batch request shape, API-key header, empty input, timeout/caller abort, HTTP error, malformed JSON, count mismatch, dimension mismatch and non-finite values.

- [ ] **Step 2: Run the focused unit test and verify RED**

Run: `node --test tests/unit/embedding-provider.test.ts`

Expected: FAIL because `createGeminiEmbeddingAdapter` does not exist or the Ollama request shape is still used.

- [ ] **Step 3: Implement `createGeminiEmbeddingAdapter`**

Use `POST /v1beta/models/{encodedModel}:batchEmbedContents`, `x-goog-api-key`, one content request per text, `outputDimensionality: dimensions`, the existing timeout policy and safe validation errors. Remove the Ollama-specific exported implementation once callers are migrated in Task 2.

- [ ] **Step 4: Run the focused unit test and verify GREEN**

Run: `node --test tests/unit/embedding-provider.test.ts`

Expected: PASS with no external network access.

### Task 2: Server composition and configuration

**Files:**
- Modify: `tests/integration/embedding-provider.test.ts`
- Modify: `src/server/embedding-provider.ts`
- Modify: `.env.example`
- Modify: `docs/research/decisions.md`

**Interfaces:**
- Consumes: `createGeminiEmbeddingAdapter` from Task 1.
- Produces: `getEmbeddingProvider(env?)` configured by `GEMINI_API_KEY` and optional `GEMINI_EMBEDDING_MODEL`.

- [ ] **Step 1: Write failing composition tests**

Assert missing/blank `GEMINI_API_KEY` fails closed, default model is `gemini-embedding-2`, dimensions are 1,024, optional model override works and no `OLLAMA_*` variable is required.

- [ ] **Step 2: Run the focused integration test and verify RED**

Run: `node --conditions=react-server --test tests/integration/embedding-provider.test.ts`

Expected: FAIL because composition still requires `OLLAMA_URL`.

- [ ] **Step 3: Switch server composition to Gemini**

Require a non-blank `GEMINI_API_KEY`, use the fixed Google API origin, accept only the optional model override and create the Gemini adapter. Replace Ollama variables in `.env.example` and record the new external-provider and re-indexing decision.

- [ ] **Step 4: Run focused and full verification**

Run: `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`.

Expected: the new provider tests pass; any unrelated pre-existing failures are reported by name.
