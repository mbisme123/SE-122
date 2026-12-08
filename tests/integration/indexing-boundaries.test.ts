import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { RequestContext } from "../../src/contracts/identity.ts";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import {
  indexDocumentVersion,
  type KnowledgeServices,
} from "../../src/server/composition/knowledge.ts";

test("indexing rejects unauthorized, invalid and over-capacity requests before I/O", async () => {
  const ctx: RequestContext = {
    actor: { id: randomUUID(), role: "staff" },
    sessionBindingHash: "a".repeat(64),
    requestId: randomUUID(),
    now: new Date(),
  };
  const permits = new IndexingPermitPool();
  let touched = 0;
  const services = {
    permits,
    get pool() {
      touched++;
      throw new Error("unexpected database access");
    },
    get storage() {
      touched++;
      throw new Error("unexpected storage access");
    },
    get embeddings() {
      touched++;
      throw new Error("unexpected embedding access");
    },
    get vectors() {
      touched++;
      throw new Error("unexpected vector access");
    },
    get extract() {
      touched++;
      throw new Error("unexpected extraction access");
    },
    now: () => new Date(),
  } as unknown as KnowledgeServices;
  await assert.rejects(
    indexDocumentVersion(
      { ...ctx, actor: { ...ctx.actor, role: "student" } },
      randomUUID(),
      services,
    ),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(indexDocumentVersion(ctx, "invalid", services), {
    code: "INVALID_DOCUMENT",
  });
  const releases = Array.from({ length: 4 }, () => permits.tryAcquire()!);
  await assert.rejects(indexDocumentVersion(ctx, randomUUID(), services), {
    code: "INDEX_CAPACITY",
  });
  assert.equal(touched, 0);
  releases.forEach((release) => release());
  assert.equal(permits.active, 0);
});

test("finished versions return their DTO without touching indexing dependencies", async () => {
  const id = randomUUID();
  const now = new Date();
  const ctx: RequestContext = {
    actor: { id: randomUUID(), role: "staff" },
    sessionBindingHash: "a".repeat(64),
    requestId: randomUUID(),
    now,
  };
  for (const status of ["indexed", "published", "revoked"] as const) {
    const row = {
      documentId: randomUUID(),
      versionId: id,
      title: "test",
      version: 1,
      status,
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      sourceUrl: "https://example.com",
      originalFilename: "test.txt",
      mediaType: "text/plain",
      byteLength: 1,
      sha256: "a".repeat(64),
      storageKey: randomUUID(),
      revision: 3,
      pageCount: null,
      failureCode: null,
      indexedAt: now,
      publishedAt: status === "indexed" ? null : now,
      revokedAt: status === "revoked" ? now : null,
      createdAt: now,
    };
    const permits = new IndexingPermitPool();
    const services = {
      permits,
      pool: {
        async query() {
          return { rows: [row] };
        },
      },
      get storage() {
        throw new Error("unexpected storage");
      },
      get vectors() {
        throw new Error("unexpected vectors");
      },
      get embeddings() {
        throw new Error("unexpected embeddings");
      },
      get extract() {
        throw new Error("unexpected extraction");
      },
      now: () => now,
    } as unknown as KnowledgeServices;
    const result = await indexDocumentVersion(ctx, id, services);
    assert.equal(result.status, status);
    assert.equal(result.revision, 3);
    assert.equal("storageKey" in result, false);
    assert.equal(permits.active, 0);
  }
});
