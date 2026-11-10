import assert from "node:assert/strict";
import test from "node:test";
import {
  DocumentExtractionError,
  extractDocument,
  type DocumentExtractionErrorCode,
} from "../../src/server/document-extraction.ts";

const encoder = new TextEncoder();

async function assertExtractionError(
  bytes: Uint8Array,
  code: DocumentExtractionErrorCode,
  message: string,
): Promise<void> {
  await assert.rejects(
    extractDocument({ bytes, mediaType: "text/plain" }),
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
    "INVALID_UTF8",
    "Document text is not valid UTF-8",
  );
});

test("TXT rejects normalized whitespace-only content", async () => {
  await assertExtractionError(
    encoder.encode("\r\n\t\u00a0  "),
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

test("TXT extraction is deterministic and leaves caller bytes unchanged", async () => {
  const bytes = encoder.encode("Tài liệu\r\nổn định 🙂");
  const snapshot = new Uint8Array(bytes);

  const first = await extractDocument({ bytes, mediaType: "text/plain" });
  const second = await extractDocument({ bytes, mediaType: "text/plain" });

  assert.deepEqual(second, first);
  assert.deepEqual(bytes, snapshot);
});
