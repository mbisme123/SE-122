import assert from "node:assert/strict";
import test from "node:test";
import { retrievePublishedCandidates } from "../../src/modules/knowledge/application/retrieval.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TRUSTED_DOC = uuid(900);
const OTHER_DOC = uuid(901);
const CLEAN = uuid(100);
const now = new Date("2026-10-25T00:00:00.000Z");
const ctx: RequestContext = {
  actor: { id: uuid(1), role: "student" },
  sessionBindingHash: "a".repeat(64),
  requestId: "r",
  now,
};

/** `others` unverified chunks, every one nearer than the single trusted one. */
function harness(others: number) {
  const index = [
    ...Array.from({ length: others }, (_, i) => ({
      chunkId: uuid(i + 2),
      documentVersionId: OTHER_DOC,
      distance: 0.1,
    })),
    { chunkId: CLEAN, documentVersionId: TRUSTED_DOC, distance: 0.5 },
  ];
  const queries: {
    ids?: readonly string[];
    documentVersionIds?: readonly string[];
  }[] = [];
  const services = {
    embeddings: {
      modelId: "m",
      dimensions: 1024,
      embed: async () => [[1, ...Array(1023).fill(0)]],
    },
    vectors: {
      async query(input: {
        limit: number;
        ids?: readonly string[];
        documentVersionIds?: readonly string[];
      }) {
        queries.push(input);
        return index
          .filter(
            (item) =>
              (!input.ids || input.ids.includes(item.chunkId)) &&
              (!input.documentVersionIds ||
                input.documentVersionIds.includes(item.documentVersionId)),
          )
          .slice(0, input.limit);
      },
    },
    store: {
      readPublishedChunks: async ({ chunkIds }: { chunkIds: string[] }) =>
        index
          .filter((item) => chunkIds.includes(item.chunkId))
          .map(({ chunkId, documentVersionId }) => ({
            chunkId,
            documentVersionId,
            documentTitle: "Tài liệu",
            accessLevel: "public" as const,
            text: "Nội dung",
            page: null,
          })),
    },
  } as unknown as Parameters<typeof retrievePublishedCandidates>[3];
  return { services, queries };
}

const trustedOnly = {
  externalPublicOnly: true,
  contextFilter: <T extends { documentVersionId: string }>(
    ranked: readonly T[],
  ) => ranked.filter((chunk) => chunk.documentVersionId === TRUSTED_DOC),
  contextFilterDocumentIds: [TRUSTED_DOC],
};

test("unverified chunks filling the candidate limit cannot hide trusted evidence", async () => {
  const { services, queries } = harness(60);
  const result = await retrievePublishedCandidates(
    ctx,
    "Câu hỏi",
    now,
    services,
    trustedOnly,
  );
  assert.deepEqual(
    result.chunks.map((chunk) => chunk.chunkId),
    [CLEAN],
  );
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[1]!.documentVersionIds, [TRUSTED_DOC]);
  // The filter still sees the unverified ones, so the trace records their drop.
  assert.equal(result.candidateChunkIds.length, 61);
});

test("a pinned case keeps its pin on the trusted search", async () => {
  const { services, queries } = harness(60);
  const pin = [CLEAN, ...Array.from({ length: 60 }, (_, i) => uuid(i + 2))];
  await retrievePublishedCandidates(ctx, "Câu hỏi", now, services, {
    ...trustedOnly,
    pinnedChunkIds: pin,
  });
  assert.deepEqual(queries[1]!.ids, pin);
});

test("B0/B1 and searches that already saw everything query once", async () => {
  const unfiltered = harness(60);
  const b0 = await retrievePublishedCandidates(
    ctx,
    "Câu hỏi",
    now,
    unfiltered.services,
    { externalPublicOnly: true },
  );
  assert.equal(unfiltered.queries.length, 1);
  assert.equal(b0.chunks.length, 6);
  assert.ok(!b0.chunks.some((chunk) => chunk.chunkId === CLEAN));

  for (const [others, documents] of [
    [58, [TRUSTED_DOC]],
    [60, []],
  ] as const) {
    const { services, queries } = harness(others);
    await retrievePublishedCandidates(ctx, "Câu hỏi", now, services, {
      ...trustedOnly,
      contextFilterDocumentIds: documents,
    });
    assert.equal(queries.length, 1);
  }
});

test("scoped source ranking reports candidate IDs while excluding other sources and respecting the trust filter", async () => {
  const trusted = harness(70);
  const ranked: string[][] = [];
  const result = await retrievePublishedCandidates(
    ctx,
    "Relevant question",
    now,
    trusted.services,
    {
      ...trustedOnly,
      documentVersionId: TRUSTED_DOC,
      onVectorRank: (ids) => ranked.push([...ids]),
    },
  );
  assert.deepEqual(
    trusted.queries.map((query) => query.documentVersionIds),
    [[TRUSTED_DOC]],
  );
  assert.deepEqual(ranked, [[CLEAN]]);
  assert.deepEqual(
    result.chunks.map((chunk) => chunk.chunkId),
    [CLEAN],
  );

  const untrusted = harness(70);
  const rejected = await retrievePublishedCandidates(
    ctx,
    "Relevant question",
    now,
    untrusted.services,
    {
      ...trustedOnly,
      documentVersionId: OTHER_DOC,
    },
  );
  assert.deepEqual(
    untrusted.queries.map((query) => query.documentVersionIds),
    [[OTHER_DOC]],
  );
  assert.deepEqual(rejected.chunks, []);
});
