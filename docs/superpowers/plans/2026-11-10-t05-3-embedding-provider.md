# T05.3 Approved Embedding Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Triển khai adapter TypeScript thuần và composition `server-only` cho provider embedding Ollama cục bộ (`qwen3-embedding:0.6b`, 1024 chiều) theo đúng quyết định T01 đã khóa, không có mock/fallback giả trong mã nguồn ứng dụng.

**Architecture:** Tách biệt rõ ràng thành hai lớp: (1) `embedding-adapter.ts` thuần túy xử lý giao thức HTTP `POST /api/embed` của Ollama, kiểm soát timeout 15 giây, kiểm tra tính toàn vẹn của vector kích thước 1024 và chuẩn hóa mọi lỗi thành `EmbeddingError("EMBEDDING_UNAVAILABLE")`; (2) `embedding-provider.ts` đánh dấu `server-only`, đọc cấu hình từ môi trường (`OLLAMA_URL`), bắt buộc loopback (0 VND ngân sách cloud) và fail-closed khi thiếu cấu hình. Không bao giờ kích hoạt fallback giả trong runtime ứng dụng.

**Tech Stack:** Node.js 24, TypeScript 6 strict, Node native `fetch` và `AbortController`, `node:http` cho test fixture, `node:test`, `node:assert/strict`.

**Spec:** [Kế hoạch T05 tổng](2026-11-05-t05-knowledge-lifecycle.md#task-3-compose-the-approved-embedding-provider-without-a-fake-production-fallback); [Quyết định nghiên cứu T01](../../research/decisions.md#qwen3-embedding); [Đặc tả v0.5](../specs/2026-10-22-adversarial-rag-design.md) mục 6.1, 7.1, 8.2; đầu vào đã đạt là [T05.1](2026-11-06-t05-1-knowledge-contract-schema.md) và [T05.2](2026-11-09-t05-2-document-extraction.md).

**Completed 10/11/2026:** commits `87a8d75`, `63d9880`, `2b9b5ed`,
`f10a329`, `bb6fea4`, and `b900bc5`; focused provider 15/15, full unit
42/42, integration 55/55, typecheck/lint/format/build all passed. T05.4 is the
next task and T05 remains open.

## Global Constraints

- Chỉ hỗ trợ giao thức Ollama `POST /api/embed` cho model đã khóa `qwen3-embedding:0.6b` với 1024 chiều vector; không tự ý đổi model, không thêm OpenAI hay cloud provider.
- Ngân sách cloud là **0 VND**: `OLLAMA_URL` bắt buộc trỏ tới loopback (`127.0.0.1`, `localhost`, `[::1]`); từ chối mọi URL ngoại mạng.
- Timeout mỗi lượt gọi embedding tối đa 15 giây (`timeoutMs: 15_000`); hỗ trợ kết hợp với `AbortSignal` của caller qua `AbortSignal.any()`.
- Tuyệt đối **không** tạo fallback giả lập (fake / mock) trong mã nguồn ứng dụng (`src/`). Khi Ollama không phản hồi, ứng dụng phải báo lỗi `EMBEDDING_UNAVAILABLE`. Mock fixture chỉ nằm trong thư mục kiểm thử (`tests/fixtures/`).
- Mọi lỗi mạng, 4xx, 5xx, timeout, vector rỗng, số chiều sai lệch hoặc số lượng vector trả về không khớp số văn bản đầu vào đều được bắt và ném thành `EmbeddingError` với mã lỗi an toàn `EMBEDDING_UNAVAILABLE`.
- Không đưa secret, API key hay thông tin nhạy cảm vào error message, log hay URL.
- Composition `embedding-provider.ts` phải có `import "server-only"`; unit test kiểm tra adapter thuần, integration test kiểm tra composition và biến môi trường với `--conditions=react-server`.

## Review Focus

1. **Ollama không khả dụng hoặc bị ngắt kết nối (Network / Connection Refused):** Trả về `EmbeddingError` có `code: "EMBEDDING_UNAVAILABLE"`, không để lộ raw socket error hay stack trace nhạy cảm.
2. **Timeout hoặc caller hủy (Abort / Timeout):** Nếu Ollama phản hồi quá 15 giây hoặc caller kích hoạt `AbortSignal`, request bị hủy ngay lập tức và ném lỗi `EMBEDDING_UNAVAILABLE`.
3. **Số chiều hoặc số lượng vector sai lệch (Dimension / Count Mismatch):** Nếu Ollama trả về vector không đủ/vượt 1024 chiều, hoặc số phần tử embedding khác với số texts đầu vào, adapter từ chối ngay lập tức để tránh làm sai lệch index Chroma.
4. **Cấu hình môi trường không an toàn (Security / Host Boundary):** Nếu `OLLAMA_URL` trỏ ra ngoài loopback (IP công cộng, domain lạ) hoặc thiếu cấu hình, `getEmbeddingProvider()` từ chối khởi tạo (fail-closed) để tuân thủ ngân sách 0 VND.
5. **Đầu vào rỗng (Empty Inputs):** Gọi `embed([])` trả về `[]` ngay lập tức mà không thực hiện gọi HTTP tới Ollama.

---

## File Map

| Tệp | Trách nhiệm |
|---|---|
| `tests/fixtures/embedding-service.ts` | Server loopback mô phỏng giao thức `POST /api/embed` của Ollama phục vụ kiểm thử đơn vị và tích hợp |
| `src/server/embedding-adapter.ts` | Interface `EmbeddingProvider`, adapter HTTP thuần cho Ollama `/api/embed`, xử lý timeout 15s và validation vector |
| `tests/unit/embedding-provider.test.ts` | Kiểm thử đơn vị toàn diện cho adapter thuần: batching, vector dimension, timeout, lỗi mạng, lỗi giao thức |
| `src/server/embedding-provider.ts` | Module `server-only` đọc cấu hình môi trường `OLLAMA_URL`, kiểm tra loopback và cung cấp instance production |
| `tests/integration/embedding-provider.test.ts` | Kiểm thử tích hợp cho composition `server-only`, fail-closed khi thiếu env, từ chối host ngoài loopback |
| `.env.example` | Bổ sung biến mẫu `OLLAMA_URL` và `OLLAMA_EMBEDDING_MODEL` cho môi trường lab |
| `docs/research/decisions.md` | Ghi nhận chi tiết kỹ thuật adapter và cổng hoàn tất T05.3 |

---

## Task Decomposition

### Task 1: Create the Ollama loopback test fixture

**Files:**
- Create: `tests/fixtures/embedding-service.ts`

**Interfaces:**
- Consumes: `node:http`, Node native modules.
- Produces:
  ```ts
  export type EmbeddingServiceScenario =
    | { type: "success"; dimensions?: number }
    | { type: "error"; status: number; body?: unknown }
    | { type: "delay"; delayMs: number }
    | { type: "count-mismatch" }
    | { type: "dimension-mismatch"; actualDimensions: number }
    | { type: "invalid-json" };

  export type TestEmbeddingService = {
    readonly url: string;
    readonly port: number;
    setScenario(scenario: EmbeddingServiceScenario): void;
    getRequestCount(): number;
    getLastRequestBody(): unknown;
    close(): Promise<void>;
  };

  export function startTestEmbeddingService(): Promise<TestEmbeddingService>;
  ```

- [x] **Step 1: Write the test fixture implementation in `tests/fixtures/embedding-service.ts`**
  Tạo HTTP server bằng `node:http` lắng nghe tại `127.0.0.1:0`. Xử lý route `POST /api/embed`:
  - Đọc và parse JSON body (`model`, `input`).
  - Hỗ trợ `scenario`:
    - `success`: sinh vector xác định 1024 chiều cho mỗi chuỗi trong `input` (dựa trên hash hoặc giá trị số thực hữu hạn).
    - `error`: trả về status code (vd: 404, 500, 503) và JSON lỗi tương ứng.
    - `delay`: trì hoãn phản hồi để kiểm thử timeout.
    - `count-mismatch`: trả về mảng embeddings có số lượng khác với `input.length`.
    - `dimension-mismatch`: trả về vector có kích thước khác 1024 (vd: 512).
    - `invalid-json`: trả về nội dung lỗi cú pháp JSON.

- [x] **Step 2: Add compile verification for the fixture**
  Chạy: `npm run typecheck`
  Kỳ vọng: Không có lỗi TypeScript.

---

### Task 2: Implement the pure Ollama embedding adapter & unit tests

**Files:**
- Create: `src/server/embedding-adapter.ts`
- Create: `tests/unit/embedding-provider.test.ts`

**Interfaces:**
- Consumes: `tests/fixtures/embedding-service.ts`
- Produces:
  ```ts
  export type EmbeddingErrorCode = "EMBEDDING_UNAVAILABLE";

  export class EmbeddingError extends Error {
    readonly code: EmbeddingErrorCode;
    constructor(message: string, code?: EmbeddingErrorCode, options?: ErrorOptions);
  }

  export type EmbeddingProvider = {
    readonly modelId: string;
    readonly dimensions: number;
    embed(texts: readonly string[], signal?: AbortSignal): Promise<number[][]>;
  };

  export type OllamaAdapterOptions = {
    readonly endpoint: string;
    readonly modelId?: string;
    readonly dimensions?: number;
    readonly timeoutMs?: number;
  };

  export function createOllamaEmbeddingAdapter(
    options: OllamaAdapterOptions,
  ): EmbeddingProvider;
  ```

- [x] **Step 1: Create compile-only seam in `src/server/embedding-adapter.ts`**
  Khai báo các type `EmbeddingProvider`, `EmbeddingError` và hàm `createOllamaEmbeddingAdapter` trả về stub ném lỗi `"NOT_IMPLEMENTED"`.

- [x] **Step 2: Write failing unit tests in `tests/unit/embedding-provider.test.ts`**
  Khởi động `startTestEmbeddingService()` trong hook test và kiểm thử các ca:
  - Khởi tạo adapter với endpoint hợp lệ.
  - `embed([])` trả về `[]` ngay lập tức, request count = 0.
  - `embed(["Xin chào", "Học sinh"])` gửi đúng payload `{ model: "qwen3-embedding:0.6b", input: ["Xin chào", "Học sinh"] }`, nhận về mảng 2 vector, mỗi vector đúng 1024 số thực.
  - Xử lý Ollama trả lỗi HTTP 404/500/503: ném `EmbeddingError` có mã `EMBEDDING_UNAVAILABLE`.
  - Xử lý network error (server đóng kết nối): ném `EmbeddingError` có mã `EMBEDDING_UNAVAILABLE`.
  - Xử lý timeout 15s hoặc caller signal abort: ném `EmbeddingError` có mã `EMBEDDING_UNAVAILABLE`.
  - Xử lý dimension mismatch (Ollama trả vector 512 thay vì 1024): ném `EmbeddingError`.
  - Xử lý count mismatch (Ollama trả 1 vector cho 2 chuỗi): ném `EmbeddingError`.
  - Xử lý vector chứa giá trị không hợp lệ (`NaN`, `Infinity`): ném `EmbeddingError`.

- [x] **Step 3: Run unit tests to verify RED**
  Chạy: `node --test tests/unit/embedding-provider.test.ts`
  Kỳ vọng: FAIL với lý do `"NOT_IMPLEMENTED"`.

- [x] **Step 4: Implement `createOllamaEmbeddingAdapter` in `src/server/embedding-adapter.ts`**
  - Mặc định `modelId = "qwen3-embedding:0.6b"`, `dimensions = 1024`, `timeoutMs = 15_000`.
  - Kiểm tra đầu vào `texts`: nếu rỗng, return `[]`.
  - Chuẩn bị `AbortController`: kết hợp `timeoutMs` và `signal` truyền vào qua `AbortSignal.any([timeoutSignal, signal])`.
  - Gửi `fetch(`${endpoint}/api/embed`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: modelId, input: texts }), signal })`.
  - Bắt lỗi mạng / abort / HTTP non-200 -> ném `EmbeddingError("EMBEDDING_UNAVAILABLE")`.
  - Parse response, kiểm tra `Array.isArray(data.embeddings)`, kiểm tra độ dài bằng `texts.length`.
  - Duyệt từng vector: kiểm tra `vector.length === dimensions` và mọi phần tử là `Number.isFinite(v)`.
  - Trả về `number[][]`.

- [x] **Step 5: Run unit tests to verify PASS**
  Chạy: `node --test tests/unit/embedding-provider.test.ts`
  Kỳ vọng: Toàn bộ test unit PASS.

- [x] **Step 6: Commit unit implementation**
  `git add src/server/embedding-adapter.ts tests/fixtures/embedding-service.ts tests/unit/embedding-provider.test.ts`
  `git commit -m "feat: implement pure Ollama embedding adapter"`

---

### Task 3: Implement server-only composition & integration tests

**Files:**
- Create: `src/server/embedding-provider.ts`
- Create: `tests/integration/embedding-provider.test.ts`

**Interfaces:**
- Consumes: `src/server/embedding-adapter.ts`, `process.env`.
- Produces:
  ```ts
  import "server-only";
  import type { EmbeddingProvider } from "./embedding-adapter.ts";

  export function getEmbeddingProvider(
    env?: Record<string, string | undefined>,
  ): EmbeddingProvider;
  ```

- [x] **Step 1: Create compile-only seam in `src/server/embedding-provider.ts`**
  Thêm `import "server-only"`; export `getEmbeddingProvider` trả về stub ném lỗi `"NOT_IMPLEMENTED"`.

- [x] **Step 2: Write failing integration tests in `tests/integration/embedding-provider.test.ts`**
  Kiểm thử các ràng buộc cấu hình và an ninh hệ thống:
  - Thiếu `OLLAMA_URL`: ném lỗi cấu hình rõ ràng, fail-closed.
  - `OLLAMA_URL` không phải loopback (ví dụ `https://api.openai.com` hoặc `http://192.168.1.5:11434`): bị từ chối với lỗi an toàn `Unsafe embedding URL`.
  - `OLLAMA_URL` có query param, hash hoặc credentials: bị từ chối.
  - `OLLAMA_URL` hợp lệ (`http://127.0.0.1:11434`): trả về instance `EmbeddingProvider` với đúng `modelId: "qwen3-embedding:0.6b"` và `dimensions: 1024`.
  - Tích hợp gọi thực tế tới loopback test fixture: tạo vector thành công qua provider nhận được từ `getEmbeddingProvider`.
  - Không để lộ secret hay đường dẫn nội bộ khi có lỗi.

- [x] **Step 3: Run integration tests to verify RED**
  Chạy: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/embedding-provider.test.ts`
  Kỳ vọng: FAIL vì `"NOT_IMPLEMENTED"`.

- [x] **Step 4: Implement `getEmbeddingProvider` in `src/server/embedding-provider.ts`**
  - Đọc `env ?? process.env`.
  - Lấy `rawUrl = env.OLLAMA_URL`. Nếu thiếu -> ném `Error("OLLAMA_URL is required")`.
  - Parse `new URL(rawUrl)`.
  - Kiểm tra an toàn:
    - `url.protocol === "http:"`
    - `["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)`
    - Không có `username`, `password`, `search`, `hash`.
  - Model: lấy `env.OLLAMA_EMBEDDING_MODEL || "qwen3-embedding:0.6b"`.
  - Gọi `createOllamaEmbeddingAdapter({ endpoint: url.origin, modelId, dimensions: 1024 })`.

- [x] **Step 5: Run integration tests to verify PASS**
  Chạy: `node --conditions=react-server --env-file-if-exists=.env --test --test-concurrency=1 tests/integration/embedding-provider.test.ts`
  Kỳ vọng: Toàn bộ test integration PASS.

- [x] **Step 6: Commit server-only composition**
  `git add src/server/embedding-provider.ts tests/integration/embedding-provider.test.ts`
  `git commit -m "feat: compose server-only Ollama embedding provider"`

---

### Task 4: Documentation, environment variables & verification gate

**Files:**
- Modify: `.env.example`
- Modify: `docs/research/decisions.md`

- [x] **Step 1: Update `.env.example`**
  Thêm các biến cấu hình cho embedding lab:
  ```ini
  # Ollama loopback embedding provider (0 VND cloud budget)
  OLLAMA_URL=http://127.0.0.1:11434
  OLLAMA_EMBEDDING_MODEL=qwen3-embedding:0.6b
  ```

- [x] **Step 2: Update `docs/research/decisions.md`**
  Ghi nhận trạng thái hoàn thành Task 3 (T05.3):
  - Khóa interface `EmbeddingProvider` và adapter `createOllamaEmbeddingAdapter`.
  - Khóa model `qwen3-embedding:0.6b`, 1024 dimensions, endpoint `/api/embed`.
  - Xác nhận fail-closed và loopback enforcement.

- [x] **Step 3: Run the full regression verification suite**
  Thực hiện lần lượt các lệnh kiểm tra tiêu chuẩn:
  1. `npm test` (Unit tests)
  2. `npm run test:integration` (Integration tests)
  3. `npm run typecheck` (TypeScript strict check)
  4. `npm run lint` (ESLint)
  5. `npm run format:check` (Prettier format check)
  6. `npm run build` (Next.js production build)
  Kỳ vọng: Tất cả lệnh đều thoát với mã 0 (exit code 0). Build không kết nối mạng ra ngoài.

- [x] **Step 4: Commit documentation & gate verification**
  `git add .env.example docs/research/decisions.md`
  `git commit -m "docs: record T05.3 embedding provider completion"`
