import assert from "node:assert/strict";
import test from "node:test";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import { indexDocumentVersion } from "../../src/server/composition/knowledge.ts";

test("staff policy blocks indexing before storage or external calls", async () => {
  let externalCalls = 0;
  const services = {
    pool: {
      query: async () => ({
        rows: [{ accessLevel: "staff", status: "draft" }],
      }),
    },
    permits: new IndexingPermitPool(),
    get storage() {
      externalCalls++;
      throw new Error("storage accessed");
    },
    get embeddings() {
      externalCalls++;
      throw new Error("embedding accessed");
    },
    get vectors() {
      externalCalls++;
      throw new Error("vectors accessed");
    },
  };
  await assert.rejects(
    indexDocumentVersion(
      { actor: { role: "staff" } } as never,
      "11111111-1111-1111-1111-111111111111",
      services as never,
    ),
    (err: Error) => err.message === "Access denied",
  );
  assert.equal(externalCalls, 0);
});
