import assert from "node:assert/strict";
import test from "node:test";
import { extractDocument } from "../../src/server/document-extraction.ts";

test("document extraction contract is importable before behavior is implemented", async () => {
  assert.equal(typeof extractDocument, "function");
  await assert.rejects(
    extractDocument({
      bytes: new Uint8Array(),
      mediaType: "text/plain",
    }),
    /NOT_IMPLEMENTED/,
  );
});
