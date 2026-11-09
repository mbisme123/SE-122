# T05.2 Document Extraction and Deterministic Chunking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trích xuất an toàn PDF/TXT đã lưu riêng thành các chunk chuẩn hóa, có trang, thứ tự và SHA-256 tái hiện được để T05.4 lập chỉ mục.

**Architecture:** Một module TypeScript thuần phía máy chủ nhận bytes và media type, dùng PDF.js Node display API chỉ với dữ liệu trong bộ nhớ, chuẩn hóa từng trang rồi chia cửa sổ Unicode cố định. Module không đọc kho tệp, không ghi database và không biết embedding/Chroma; T05.4 sẽ điều phối các dependency đó sau khi kiểm tra checksum nguồn.

**Tech Stack:** Node.js 24, TypeScript 6 strict, `pdfjs-dist@6.3.289` exact, `node:test`, `node:assert/strict`, Node `crypto`/`TextDecoder`.

**Spec:** [Thiết kế T05.2](../specs/2026-11-09-t05-2-document-extraction-design.md); [đặc tả v0.5](../specs/2026-10-22-adversarial-rag-design.md), đặc biệt FR-04, mục 6.1, 7.1, 8.2 và 8.4; [UC-12](../../use-cases.md#uc-12); [kế hoạch T05 tổng](2026-11-05-t05-knowledge-lifecycle.md#task-2-extract-and-chunk-pdftxt-deterministically); đầu vào đã đạt là [T05.1](2026-11-06-t05-1-knowledge-contract-schema.md).

## Global Constraints

- Chỉ nhận `{ bytes: Uint8Array; mediaType: "application/pdf" | "text/plain" }`; không nhận URL, path, filename hoặc storage key.
- Tệp do T04/T05.4 xác minh tối đa 10 MiB; T05.2 vẫn phải từ chối PDF trên 200 trang, PDF mã hóa, không có text hoặc không đọc được.
- Không OCR, không render, không đọc attachment/annotation/action, không chạy JavaScript nhúng và không tải URL/tài nguyên ngoài.
- Pin exact `pdfjs-dist@6.3.289`; import `pdfjs-dist/legacy/build/pdf.mjs`; không dùng CDN hoặc nhãn `latest`.
- Mỗi chunk tối đa 1.200 Unicode code point, overlap chính xác 200 khi còn dữ liệu, không trộn hai trang PDF; TXT có `page: null`.
- Chuẩn hóa NFC và mọi Unicode whitespace run thành một ASCII space trước khi chunk/hash; không trim lại từng cửa sổ.
- `chunkIndex` bắt đầu 0, tăng toàn tài liệu; trang PDF bắt đầu 1; SHA-256 lowercase trên UTF-8 của đúng `chunk.text`.
- Mọi lỗi xuất `DocumentExtractionError` với code an toàn; không lộ lỗi thô PDF.js, bytes, password, URL hoặc path.
- Fixture/test chạy hoàn toàn offline; không thêm PDF generator dependency, không gọi PostgreSQL, embedding, Chroma hay dịch vụ trả phí.
- Không sửa migration, lifecycle DTO, route hoặc UI trong T05.2.

## File Map

| File | Responsibility |
|---|---|
| `src/server/document-extraction.ts` | Contract lỗi/kết quả, chuẩn hóa, chunk/hash, TXT decode và PDF.js extraction |
| `tests/unit/document-extraction.test.ts` | Behavioral contract cho TXT/PDF, boundary, determinism và lỗi an toàn |
| `tests/fixtures/documents/generate.mjs` | Tạo lại các PDF tổng hợp bằng Node standard library; không chạy trong test mặc định |
| `tests/fixtures/documents/*.pdf` | Corpus PDF offline cho page/text/security/error boundaries |
| `tests/fixtures/documents/README.md` | Provenance, license, generation command, byte size và SHA-256 fixture |
| `package.json` / `package-lock.json` | Pin duy nhất `pdfjs-dist@6.3.289` |
| `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md` | Bằng chứng hoàn tất Task 2 sau gate |
| `tasks/todo.md` | Chỉ đánh dấu T05.2 sau khi toàn bộ gate đạt |

## Locked Interfaces

```ts
export type ExtractedChunk = {
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
};

export type ExtractedDocument = {
  pageCount: number | null;
  chunks: ExtractedChunk[];
};

export type DocumentExtractionErrorCode =
  | "INVALID_UTF8"
  | "INVALID_PDF"
  | "ENCRYPTED_PDF"
  | "PAGE_LIMIT_EXCEEDED"
  | "NO_TEXT";

export class DocumentExtractionError extends Error {
  readonly code: DocumentExtractionErrorCode;
}

export function extractDocument(input: {
  bytes: Uint8Array;
  mediaType: "application/pdf" | "text/plain";
}): Promise<ExtractedDocument>;
```

The module may keep normalization/chunk helpers private. Do not add storage, database, provider or vector ports in this task.

## Review Focus

1. Emoji/surrogate pairs, combining marks and canonically equivalent Vietnamese text at the 1.200 boundary: count code points, normalize NFC and never split a surrogate pair.
2. PDF with embedded external URI/action: extraction returns only local text and performs zero `fetch`/HTTP access or action evaluation.
3. PDF with blank pages mixed with a text page versus all pages blank: preserve total `pageCount`, emit only text-page chunks, reject only the all-blank document.
4. Encrypted, truncated or parser-error PDF: return the exact safe code, destroy the loading task and never leak the parser/password detail.
5. PDF.js may transfer an input typed array: copy bytes before parsing so caller bytes/checksum remain readable and repeated extraction is byte-for-byte identical.

---

### Task 1: Pin PDF.js and establish the compile-safe extraction seam

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `src/server/document-extraction.ts`
- Create: `tests/unit/document-extraction.test.ts`

**Interfaces:**
- Consumes: T04 verified bytes/media type; Node 24 ESM.
- Produces: every exact export in **Locked Interfaces**, with `extractDocument` initially rejecting `DocumentExtractionError("NOT_IMPLEMENTED" is not a public code)` through a private placeholder error so imports/types/build are green before behavioral RED.

- [ ] **Step 1: Pin the only runtime dependency.** Run `npm install --save-exact pdfjs-dist@6.3.289`; inspect `package-lock.json` and confirm no unrelated package version changes. Record the upstream release/API links in the module comment or plan evidence, not in runtime output.
- [ ] **Step 2: Add the exact contract seam.** Create the exported types/class/signature above. `DocumentExtractionError` sets `name = "DocumentExtractionError"`, stores only a locked code, and uses a code-to-safe-message map; the temporary function body rejects a private `Error("NOT_IMPLEMENTED")` so no unsupported public code escapes into later failure mapping.
- [ ] **Step 3: Add a compile/import smoke test.** Assert the module exports `extractDocument` and that calling it rejects `NOT_IMPLEMENTED`; do not add behavioral expectations yet.
- [ ] **Step 4: Verify the seam.** Run `node --test tests/unit/document-extraction.test.ts`, `npm run typecheck`, and `npm run build`.

  Expected: smoke test, typecheck and build PASS; build performs no network or PDF parsing.
- [ ] **Step 5: Commit the dependency/contract slice.**

  `git commit -m "feat: define document extraction contract"`

### Task 2: Implement canonical TXT normalization and Unicode chunking

**Files:**
- Modify: `src/server/document-extraction.ts`
- Modify: `tests/unit/document-extraction.test.ts`

**Interfaces:**
- Consumes: Task 1 contract.
- Produces: working TXT branch and private shared normalization/chunk functions that the PDF branch reuses; PDF still rejects the private `NOT_IMPLEMENTED` marker.

- [ ] **Step 1: Replace the smoke assertion with failing TXT behavior tests.** Cover:
  - valid Vietnamese UTF-8 with CRLF, tab, non-breaking/multiple spaces and decomposed accents → one NFC/single-space chunk, `pageCount: null`, `page: null`;
  - invalid UTF-8 → `INVALID_UTF8`; whitespace-only → `NO_TEXT` with safe constant messages;
  - exactly 1.200 code points → one chunk; 1.201 → lengths 1.200 and 201 with the first 200 code points of chunk 2 equal the last 200 of chunk 1;
  - emoji/astral characters at both boundaries are intact and counted once;
  - `chunkIndex` is consecutive and each SHA-256 equals a precomputed lowercase literal for the exact expected UTF-8 text;
  - two identical calls deep-equal and input bytes remain unchanged.
- [ ] **Step 2: Run the focused test and confirm behavioral RED.**

  Run: `node --test tests/unit/document-extraction.test.ts`

  Expected: imports/contract smoke remain green; TXT assertions FAIL on `NOT_IMPLEMENTED`, not decoding or test setup.
- [ ] **Step 3: Implement only TXT plus shared pure helpers.** Decode with fatal `TextDecoder`; NFC-normalize; replace `\r\n?`, `\n` and Unicode `White_Space` runs with one ASCII space; trim the whole normalized source; use `Array.from`; emit fixed `[start, start + 1200)` windows with next `start = end - 200`; hash the exact chunk via Node `createHash("sha256")`.
- [ ] **Step 4: Re-run focused and repository unit tests.**

  Run: `node --test tests/unit/document-extraction.test.ts` then `npm test`.

  Expected: all TXT cases and existing unit tests PASS; PDF is not behavior-tested yet.
- [ ] **Step 5: Commit the deterministic TXT slice.**

  `git commit -m "feat: chunk UTF-8 documents deterministically"`

### Task 3: Add offline PDF fixtures and safe page-aware extraction

**Files:**
- Modify: `src/server/document-extraction.ts`
- Modify: `tests/unit/document-extraction.test.ts`
- Create: `tests/fixtures/documents/generate.mjs`
- Create: `tests/fixtures/documents/README.md`
- Create: `tests/fixtures/documents/*.pdf`

**Interfaces:**
- Consumes: Task 2 normalization/chunk helpers; `pdfjs-dist/legacy/build/pdf.mjs`.
- Produces: complete PDF branch with one-based page metadata, page count and safe error mapping; same deterministic `ExtractedDocument` contract used by T05.4.

- [ ] **Step 1: Create the offline fixture corpus and provenance.** The standard-library generator writes minimal deterministic `two-page-text.pdf`, `mixed-blank-text.pdf`, `two-hundred-pages.pdf`, `two-hundred-one-pages.pdf`, `no-text.pdf` and `external-action.pdf`. Copy `empty_protected.pdf` only once from PDF.js tag `v6.3.289`/blob `60501924d34753738a2db8b41ce81a71fe7975f4`; verify SHA-256 `69556af04215faec7da3e93e823c64f1b74679e52fd10379176f0e0462dd4b6c`. README records the exact generator command, upstream URL/tag/blob/license, byte size and SHA-256 for every committed PDF. Normal tests read committed files and never run/download fixtures.
- [ ] **Step 2: Add failing PDF behavior tests.** Cover:
  - two text pages return `pageCount: 2`, global consecutive indices and chunks whose `page` is 1 or 2 without cross-page overlap;
  - mixed blank/text preserves total pages but emits no blank-page chunk; all no-text returns `NO_TEXT`;
  - exactly 200 pages succeeds; 201 returns `PAGE_LIMIT_EXCEEDED`;
  - protected returns `ENCRYPTED_PDF`; malformed/truncated bytes return `INVALID_PDF`;
  - long PDF page uses the same exact 1.200/200 code-point boundary and literal hash contract as TXT;
  - external-action fixture with a throwing/counting `globalThis.fetch` spy performs zero calls and extracts only page text;
  - repeated extraction deep-equals, and the caller `Uint8Array` length/content/SHA remains unchanged.
- [ ] **Step 3: Run focused tests and confirm PDF-only RED.**

  Run: `node --test tests/unit/document-extraction.test.ts`

  Expected: all Task 2 TXT tests PASS; PDF assertions FAIL only on the private `NOT_IMPLEMENTED` marker.
- [ ] **Step 4: Implement the PDF.js branch.** Import the locked Node legacy entry. Pass a fresh `Uint8Array(input.bytes)` through `data` only with `stopAtErrors: true`, `useWorkerFetch: false`, `useSystemFonts: false`, `useWasm: false`, `enableXfa: false`. Reject `numPages > 200` before page iteration. For each page, concatenate string text items in returned order (`hasEOL` → newline, otherwise a separating space), normalize/chunk that page, then `page.cleanup()`. Destroy the loading task in `finally`. Map `PasswordException` by exported class/name to `ENCRYPTED_PDF`; map all other PDF.js parse failures to `INVALID_PDF`; never include the caught message in the public error.
- [ ] **Step 5: Verify focused determinism twice.**

  Run: `node --test tests/unit/document-extraction.test.ts` twice.

  Expected: both runs PASS with identical literal text/page/hash assertions, zero fetch calls and no unhandled warning/rejection.
- [ ] **Step 6: Run type/lint/format/build checks.**

  Run: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run build`.

  Expected: all PASS; build makes no network, PostgreSQL, Chroma or embedding call.
- [ ] **Step 7: Commit the PDF extraction slice.**

  `git commit -m "feat: extract page-aware PDF chunks"`

### Task 4: Run the T05.2 completion gate and update tracking

**Files:**
- Modify: `docs/superpowers/plans/2026-11-05-t05-knowledge-lifecycle.md`
- Modify: `tasks/todo.md`

**Interfaces:**
- Consumes: Tasks 1–3 and all T03–T05.1 regressions.
- Produces: checked T05.2 only; T05 remains open and T05.3 is the next decision gate.

- [ ] **Step 1: Run the complete regression gate.**

  Run: focused extraction twice, then `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`, `npm run format:check`, and `npm run build`.

  Expected: every command exits 0; no test/build uses network, OCR, PostgreSQL writes outside existing isolated suites, Chroma, embedding or paid calls.
- [ ] **Step 2: Review dependency, fixtures and scope.** Confirm exact `pdfjs-dist@6.3.289`, only intended lockfile changes, fixture README/checksums match bytes, no fixture exceeds the repository's reasonable test size, no source URL/path/network API enters `extractDocument`, and no migration/route/UI/lifecycle behavior changed.
- [ ] **Step 3: Mutation-check the five Review Focus guarantees.** Deliberately and temporarily mutate one boundary at a time (UTF-16 slicing, PDF URL input, blank-page rejection, raw parser error, caller-byte pass-through); confirm the owning test fails, then restore and rerun focused green. Do not commit mutations.
- [ ] **Step 4: Update tracking only after evidence.** Check Task 2 in the T05 master plan and T05.2 in `tasks/todo.md`; record actual focused/unit/integration counts, dependency version and commit IDs. Leave T05 and T05.3–T05.7 unchecked.
- [ ] **Step 5: Commit tracking.**

  `git commit -m "docs: complete T05.2 document extraction"`

## Acceptance Gate

T05.2 is complete only when:

- TXT/PDF extraction accepts only in-memory declared bytes and performs no network/action/attachment/OCR work.
- Exact Unicode normalization, 1.200/200 windows, page isolation, global indices and SHA-256 values are pinned by literal tests and repeat identically.
- PDF at 200 pages succeeds; 201, encrypted, malformed and all-textless inputs return the exact safe typed code.
- Mixed blank/text pages preserve `pageCount`; caller bytes remain unchanged after repeated PDF.js extraction.
- Fixture provenance/checksums are documented; only `pdfjs-dist@6.3.289` is added and the full unit/integration/type/lint/format/build gate passes.
- T05.3 remains the next unchecked task and must enforce its provider decision gate before implementation.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| UTF-16 slicing splits emoji or makes hashes runtime-dependent | High | Count with `Array.from`, test astral characters exactly at both window edges |
| PDF.js detaches/transfers caller bytes | High | Always pass a fresh copy; assert original length/content/SHA after extraction |
| Embedded URI/action triggers an external request | High | `data`-only init, no resource URLs/action APIs, offline fixture plus throwing fetch spy |
| Blank page is confused with textless document | Medium | Track total normalized document text separately; allow empty pages, reject only all-empty PDF |
| Parser/password details leak into failure state | Medium | Map to locked error codes/messages and test that raw fixture/parser strings are absent |
| Opaque binary fixtures become irreproducible | Medium | Standard-library generator for synthetic files; upstream tag/blob/license and SHA for protected fixture |
| PDF.js package changes transitively or import layout drifts | Medium | Exact version, lockfile diff review, official Node legacy import, typecheck/build gate |

## Out of Scope

- Private storage/checksum re-read and lifecycle transition: T05.4.
- Embedding provider: T05.3.
- PostgreSQL chunk persistence, Chroma IDs/vectors, concurrency and retry: T05.4.
- Publish/revoke/retrieve/read source: T05.5.
- HTTP routes/error mapping and management UI: T05.6–T05.7.

## Self-Review Result

- **Spec coverage:** FR-04/6.1 PDF/TXT limits, UC-12 failure cases and 8.2 canonical chunks map to Tasks 2–3; no later lifecycle behavior is pulled forward.
- **Step scan:** every behavioral implementation follows a witnessed RED; dependency/seam setup is compile-green before tests, as required by the T05 master plan.
- **Type consistency:** output names exactly match the T05 master `extractDocument` seam and `chunks` columns; error codes satisfy T05.1 `failure_code` format.
- **Review Focus:** Unicode boundaries, external actions, blank pages, parser/password errors and caller-byte transfer each have an owning test and mutation check.
- **Proportion:** four reviewable slices; production logic stays in one focused module and each behavioral task touches at most five file groups.
- **No open design question:** chunk math, normalization, PDF.js version/import/options, fixture provenance and safe failure codes are locked without selecting embedding or Chroma behavior.
