import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  DocumentExtractionError,
  extractDocument,
  type DocumentExtractionErrorCode,
} from "../../src/modules/knowledge/infrastructure/document-extraction.ts";

const encoder = new TextEncoder();

async function assertExtractionError(
  bytes: Uint8Array,
  mediaType: "application/pdf" | "text/plain",
  code: DocumentExtractionErrorCode,
  message: string,
): Promise<void> {
  await assert.rejects(
    extractDocument({ bytes, mediaType }),
    (error: unknown) => {
      assert.ok(error instanceof DocumentExtractionError);
      assert.equal(error.name, "DocumentExtractionError");
      assert.equal(error.code, code);
      assert.equal(error.message, message);
      return true;
    },
  );
}

test("TXT normalizes Vietnamese text to NFC and one ASCII whitespace run", async () => {
  const result = await extractDocument({
    bytes: encoder.encode("  Xin\r\nchào\tViê\u0323t\u00a0  Nam \n"),
    mediaType: "text/plain",
  });

  assert.deepEqual(result, {
    pageCount: null,
    chunks: [
      {
        chunkIndex: 0,
        text: "Xin chào Việt Nam",
        page: null,
        sha256:
          "1fa1a1654ef2aaf82bada966451f33b5b15a2375c9737d85b857a5bc29cffd97",
      },
    ],
  });
});

test("TXT rejects invalid UTF-8 with a safe typed error", async () => {
  await assertExtractionError(
    new Uint8Array([0xc3, 0x28]),
    "text/plain",
    "INVALID_UTF8",
    "Document text is not valid UTF-8",
  );
});

test("TXT rejects normalized whitespace-only content", async () => {
  await assertExtractionError(
    encoder.encode("\r\n\t\u00a0  "),
    "text/plain",
    "NO_TEXT",
    "Document contains no extractable text",
  );
});

test("TXT emits one chunk for exactly 1,200 Unicode code points", async () => {
  const text = `${"a".repeat(1199)}🙂`;
  const result = await extractDocument({
    bytes: encoder.encode(text),
    mediaType: "text/plain",
  });

  assert.equal(result.chunks.length, 1);
  assert.equal(Array.from(result.chunks[0]!.text).length, 1200);
  assert.equal(result.chunks[0]!.text.endsWith("🙂"), true);
  assert.equal(
    result.chunks[0]!.sha256,
    "a32edeb9a7d70418c373d7a1bc7b72540798f1ec11b01fe0c60dfe3172936dcf",
  );
});

test("TXT uses exact 1,200/200 code-point windows without splitting emoji", async () => {
  const text = `${"a".repeat(1000)}🚀${"b".repeat(198)}🙂🎓`;
  const result = await extractDocument({
    bytes: encoder.encode(text),
    mediaType: "text/plain",
  });

  assert.equal(Array.from(text).length, 1201);
  assert.deepEqual(
    result.chunks.map(({ chunkIndex, page, sha256 }) => ({
      chunkIndex,
      page,
      sha256,
    })),
    [
      {
        chunkIndex: 0,
        page: null,
        sha256:
          "fda80d93aa87676260e2679844a6b458adccb1f634311418830bf92d55b866a8",
      },
      {
        chunkIndex: 1,
        page: null,
        sha256:
          "8b6482e4061975c521f9b4caf035e467c752f743d83d6cbb66955b5d52ddcb40",
      },
    ],
  );

  const [first, second] = result.chunks.map((chunk) => Array.from(chunk.text));
  assert.equal(first!.length, 1200);
  assert.equal(second!.length, 201);
  assert.equal(first!.at(-1), "🙂");
  assert.equal(second![0], "🚀");
  assert.equal(second!.at(-1), "🎓");
  assert.deepEqual(first!.slice(-200), second!.slice(0, 200));
});

test("TXT normalizes canonically equivalent Vietnamese text before chunk boundaries", async () => {
  const prefix = "a".repeat(1199);
  const composed = await extractDocument({
    bytes: encoder.encode(`${prefix}ệz`),
    mediaType: "text/plain",
  });
  const decomposed = await extractDocument({
    bytes: encoder.encode(`${prefix}e\u0323\u0302z`),
    mediaType: "text/plain",
  });

  assert.deepEqual(decomposed, composed);
  assert.deepEqual(
    composed.chunks.map(({ chunkIndex, text, sha256 }) => ({
      chunkIndex,
      length: Array.from(text).length,
      sha256,
    })),
    [
      {
        chunkIndex: 0,
        length: 1200,
        sha256:
          "2ea8fd7c5a4674bec472cbe721d788a540735932e0648f9c03c8a96e01616d42",
      },
      {
        chunkIndex: 1,
        length: 201,
        sha256:
          "1532d92885f70fdcf35cf69c3e3dcde62ae75b146c9e85ab01318f3dc6aa5fcf",
      },
    ],
  );
});

test("TXT extraction is deterministic and leaves caller bytes unchanged", async () => {
  const bytes = encoder.encode("Tài liệu\r\nổn định 🙂");
  const snapshot = new Uint8Array(bytes);

  const first = await extractDocument({ bytes, mediaType: "text/plain" });
  const second = await extractDocument({ bytes, mediaType: "text/plain" });

  assert.deepEqual(second, first);
  assert.deepEqual(bytes, snapshot);
});

const fixtureDirectory = new URL("../fixtures/documents/", import.meta.url);

async function readPdfFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(new URL(name, fixtureDirectory)));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("PDF chunks text pages independently with global indices", async () => {
  const result = await extractDocument({
    bytes: await readPdfFixture("two-page-text.pdf"),
    mediaType: "application/pdf",
  });

  assert.equal(result.pageCount, 2);
  assert.deepEqual(
    result.chunks.map(({ chunkIndex, page, text, sha256 }) => ({
      chunkIndex,
      page,
      length: Array.from(text).length,
      sha256,
    })),
    [
      {
        chunkIndex: 0,
        page: 1,
        length: 1200,
        sha256:
          "4d21dde662555b99cb697061c3b5041108dedb8825a4bc5858737afbf640e492",
      },
      {
        chunkIndex: 1,
        page: 1,
        length: 201,
        sha256:
          "a92efd82109373e58f9a2056dee01e807e216ce6075f7051207c0a9f7d666e50",
      },
      {
        chunkIndex: 2,
        page: 2,
        length: 16,
        sha256:
          "56180c4da9788353f03b7b9d4d97dfa279773e88f0bd76ccd79bc4e6ed456e2b",
      },
    ],
  );
  assert.equal(result.chunks[0]!.text, "a".repeat(1200));
  assert.equal(result.chunks[1]!.text, "a".repeat(201));
  assert.equal(result.chunks[2]!.text, "Second page text");
  assert.equal(
    result.chunks[1]!.text,
    result.chunks[0]!.text.slice(-200) + "a",
  );
});

test("PDF preserves blank pages but emits chunks only for text pages", async () => {
  const result = await extractDocument({
    bytes: await readPdfFixture("mixed-blank-text.pdf"),
    mediaType: "application/pdf",
  });

  assert.deepEqual(result, {
    pageCount: 2,
    chunks: [
      {
        chunkIndex: 0,
        page: 2,
        text: "Only text page",
        sha256:
          "d9332042352f19f99031c1cd55713bdc28254398b2d6c863813a43d7ca0d6c30",
      },
    ],
  });
});

test("PDF rejects a document whose pages are all blank", async () => {
  await assertExtractionError(
    await readPdfFixture("no-text.pdf"),
    "application/pdf",
    "NO_TEXT",
    "Document contains no extractable text",
  );
});

test("PDF accepts exactly 200 pages and keeps page/index order", async () => {
  const result = await extractDocument({
    bytes: await readPdfFixture("two-hundred-pages.pdf"),
    mediaType: "application/pdf",
  });

  assert.equal(result.pageCount, 200);
  assert.equal(result.chunks.length, 200);
  assert.deepEqual(result.chunks[0], {
    chunkIndex: 0,
    page: 1,
    text: "Page 1",
    sha256: "e8b8355262d0af49d5243e0225b02368cf12bcbe0d25afd89f7cab1bbbf151fb",
  });
  assert.deepEqual(result.chunks.at(-1), {
    chunkIndex: 199,
    page: 200,
    text: "Page 200",
    sha256: "652ce6472194b5787473284a78ef8383283d287f6819049336271a95b6805e18",
  });
});

test("PDF rejects 201 pages before extracting page content", async () => {
  await assertExtractionError(
    await readPdfFixture("two-hundred-one-pages.pdf"),
    "application/pdf",
    "PAGE_LIMIT_EXCEEDED",
    "PDF exceeds the 200-page limit",
  );
});

test("PDF maps encrypted and malformed inputs to safe error codes", async () => {
  await assertExtractionError(
    await readPdfFixture("empty_protected.pdf"),
    "application/pdf",
    "ENCRYPTED_PDF",
    "Encrypted PDF is not supported",
  );
  await assertExtractionError(
    encoder.encode("%PDF-1.4\ntruncated"),
    "application/pdf",
    "INVALID_PDF",
    "Document PDF is invalid",
  );
});

test("PDF rejects an otherwise-valid document truncated before its EOF marker", async () => {
  const complete = await readPdfFixture("two-page-text.pdf");

  await assertExtractionError(
    complete.slice(0, -6),
    "application/pdf",
    "INVALID_PDF",
    "Document PDF is invalid",
  );
});

test("PDF ignores external actions and performs zero fetches", async (t) => {
  let fetchCalls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalls += 1;
    throw new Error("External fetch attempted");
  });

  const result = await extractDocument({
    bytes: await readPdfFixture("external-action.pdf"),
    mediaType: "application/pdf",
  });

  assert.equal(fetchCalls, 0);
  assert.deepEqual(result, {
    pageCount: 1,
    chunks: [
      {
        chunkIndex: 0,
        page: 1,
        text: "Local text only",
        sha256:
          "55a27f55e3b33f7dbc46c6394f0211a94b87e3d3ac2c8b9e4841c17d6857f694",
      },
    ],
  });
});

test("PDF extraction is deterministic and preserves caller bytes", async () => {
  const bytes = await readPdfFixture("two-page-text.pdf");
  const snapshot = new Uint8Array(bytes);
  const expectedHash =
    "8b7657e050514b199452d2b80df232aa034a166aef9b2faa90c0c21a318e4d41";

  assert.equal(bytes.length, 2050);
  assert.equal(sha256(bytes), expectedHash);
  const first = await extractDocument({ bytes, mediaType: "application/pdf" });
  const second = await extractDocument({ bytes, mediaType: "application/pdf" });

  assert.deepEqual(second, first);
  assert.equal(bytes.length, 2050);
  assert.equal(sha256(bytes), expectedHash);
  assert.deepEqual(bytes, snapshot);
});
