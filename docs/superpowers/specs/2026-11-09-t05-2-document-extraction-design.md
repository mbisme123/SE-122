# T05.2 Document Extraction and Deterministic Chunking Design

## Intent

T05.2 turns the verified private PDF/TXT bytes created by T04 into canonical, page-aware chunks that later indexing tasks can persist, embed and place in Chroma. The result must be reproducible: the same bytes and declared media type always produce the same ordered text, page metadata and SHA-256 values.

## Goals

- Extract UTF-8 TXT and text-layer PDF content in Node.js without accepting paths or URLs.
- Reject encrypted, malformed, over-200-page and textless PDFs with stable, safe error codes.
- Normalize Unicode and whitespace before deterministic chunking and hashing.
- Limit every chunk to 1,200 Unicode code points with a fixed 200-code-point overlap.
- Keep PDF chunks inside one page and use one-based page numbers; TXT chunks use `page: null`.
- Keep tests fully offline and use local fixtures with provenance and checksums.

## Non-goals

- No OCR, PDF rendering, attachment extraction, JavaScript execution or external resource loading.
- No private-storage read, PostgreSQL write, lifecycle transition, embedding or Chroma call.
- No route, UI, concurrency control, retry or HTTP error mapping; those remain in T05.4–T05.7.
- No semantic, sentence or token-aware chunking and no tokenizer dependency.

## Constraints

- Input is the already-verified `Uint8Array` plus declared media type from T04/T05.4; source URLs remain metadata and are never fetched.
- PDF.js is pinned exactly to `pdfjs-dist@6.3.289` and imported from `pdfjs-dist/legacy/build/pdf.mjs`, the Node entry used by the upstream example.
- PDF.js receives a copy of the caller bytes through the `data` field only. No `url`, `docBaseUrl`, `cMapUrl`, `standardFontDataUrl`, `wasmUrl` or network transport is supplied.
- Parsing uses `stopAtErrors: true`, `useWorkerFetch: false`, `useSystemFonts: false`, `useWasm: false` and `enableXfa: false`. Only `getPage()` and `getTextContent()` are used; annotations, actions, attachments and rendering are not evaluated.
- The loading task is destroyed in `finally`; each loaded page is cleaned after its text is copied.

## Approaches Considered

### Chosen: in-memory PDF.js extraction plus fixed code-point windows

One pure server module accepts bytes, normalizes text, splits it into fixed Unicode-code-point windows and hashes the exact emitted UTF-8 chunk. It is deterministic, has no tokenizer/model coupling and matches the limits already locked by the T05 master plan.

### Rejected: token- or sentence-aware chunks

This may improve semantic boundaries, but it adds tokenizer/version coupling and makes corpus reproduction depend on another package or model-specific behavior. T05 requires character limits and stable hashes first.

### Rejected: separate streaming/worker extraction service

The current 10 MiB/200-page limit does not justify another process or protocol. T05.4 already owns process-level pipeline concurrency; adding a second queue here would duplicate responsibility.

## Public Contract

`src/server/document-extraction.ts` exports:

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

Errors use safe constant messages and never include PDF.js parser text, passwords, bytes, paths or source URLs. The codes already satisfy the T05.1 `failure_code` database format.

## Canonical Text and Chunk Algorithm

1. TXT is decoded by `TextDecoder("utf-8", { fatal: true })`. PDF text items with a string `str` are read in PDF.js order; `hasEOL` contributes a newline and other item boundaries contribute one space.
2. Normalize the full TXT or each PDF page to Unicode NFC.
3. Convert CRLF/CR/LF and every Unicode `White_Space` run to one ASCII space, then trim both ends.
4. A document with no normalized characters is `NO_TEXT`. Empty PDF pages are allowed when at least one other page contains text and produce no chunks.
5. Convert normalized text with `Array.from(text)` so limits count Unicode code points rather than UTF-16 code units.
6. Emit `[start, start + 1200)` windows. If characters remain, the next window starts at `end - 200`; do not trim individual windows.
7. PDF pages are chunked independently in page order. `chunkIndex` is zero-based and increases globally across the document; `page` is one-based. TXT uses the same window rule with `page: null`.
8. SHA-256 is lowercase hexadecimal over the UTF-8 bytes of the exact emitted chunk text.

## Fixture Strategy

- `tests/fixtures/documents/generate.mjs` uses only Node.js standard APIs to produce minimal deterministic PDFs for two-page text, mixed blank/text, 200 pages, 201 pages, no text and an embedded external URI/action.
- Generated PDFs are committed so normal tests never run a generator or access the network.
- `empty_protected.pdf` is copied once from Mozilla PDF.js tag `v6.3.289`, path `test/pdfs/empty_protected.pdf`, upstream blob `60501924d34753738a2db8b41ce81a71fe7975f4`, SHA-256 `69556af04215faec7da3e93e823c64f1b74679e52fd10379176f0e0462dd4b6c`.
- `tests/fixtures/documents/README.md` records generation commands, upstream provenance, license, byte sizes and SHA-256 for every fixture.
- Malformed PDF and invalid UTF-8 cases use short inline byte literals where a committed binary adds no value.

## Verification

- Focused `node:test` covers exact normalization, astral Unicode, 1,200/1,201 boundaries, overlap, hashes, page isolation and stable repeated output.
- PDF cases cover two-page extraction, blank pages, exactly 200 pages, 201 pages, encrypted, malformed, no-text and an embedded external URI while a fetch spy proves zero network calls.
- The caller byte array remains readable and unchanged after PDF extraction despite PDF.js transferable behavior.
- Full unit/integration/type/lint/format/build gates run without PostgreSQL writes, Chroma, embedding, OCR or paid/external calls.

## References

- [PDF.js v6.3.289 release](https://github.com/mozilla/pdf.js/releases/tag/v6.3.289)
- [PDF.js Node text extraction example](https://github.com/mozilla/pdf.js/blob/v6.3.289/examples/node/getinfo.mjs)
- [PDF.js `DocumentInitParameters`](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib.html#~DocumentInitParameters)
