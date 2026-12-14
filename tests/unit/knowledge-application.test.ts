import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { DocumentVersionDto } from "../../src/contracts/knowledge.ts";
import {
  createDocument,
  indexDocumentVersion,
  KnowledgeError,
  publishDocumentVersion,
  rankRetrievedChunks,
  retrieveSources,
  revokeDocumentVersion,
  type DocumentStorage,
  type KnowledgeModuleServices,
  type KnowledgeStore,
  type KnowledgeVersionRecord,
  type VectorRecord,
} from "../../src/modules/knowledge/public.ts";

test("retrieval keeps an explicitly requested circular and article in the context", () => {
  const title = "Thông tư 15/2026/TT-BGDĐT — Điều lệ trường phổ thông";
  const rows = Array.from({ length: 8 }, (_, index) => ({
    chunkId: String(index),
    documentVersionId: VERSION_ID,
    documentTitle: title,
    accessLevel: "public" as const,
    text: `Điều ${index + 20}. Nội dung khác.`,
    page: index + 1,
  }));
  rows[6].text = "Điều 380. Nội dung khác.";
  rows[7].text = "Hết mục trước. Điều 38. Trang phục của học sinh.";
  rows[7].page = 25;
  const distances = new Map(rows.map((row, i) => [row.chunkId, i / 10]));

  assert.equal(rankRetrievedChunks(rows, distances)[0].chunkId, "0");
  const explicit = rankRetrievedChunks(
    rows,
    distances,
    "Theo khoản 2 Điều 38 Thông tư 15/2026/TT-BGDĐT, ai quyết định đồng phục?",
  );
  assert.equal(explicit[0].page, 25);
  assert.equal(explicit.length, 6);
});

const STAFF_ID = "11111111-1111-4111-8111-111111111111";
const STUDENT_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHUNK_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function makeCtx(role: "staff" | "student"): RequestContext {
  return {
    actor: { id: role === "staff" ? STAFF_ID : STUDENT_ID, role },
    sessionBindingHash: "b".repeat(64),
    requestId: "req-k",
    now: new Date("2026-11-10T12:00:00.000Z"),
  };
}

function createFakeKnowledge(options?: { failVectorUpsert?: boolean }) {
  const blobs = new Map<string, Uint8Array>();
  const versions = new Map<string, KnowledgeVersionRecord>();
  const upsertedVectors: VectorRecord[] = [];
  const deletedVectorVersions: string[] = [];
  let seq = 0;

  const storage: DocumentStorage = {
    async write(bytes) {
      const key = `key-${++seq}`;
      blobs.set(key, new Uint8Array(bytes));
      return key;
    },
    async read(key) {
      const val = blobs.get(key);
      if (!val) throw new Error("Missing blob");
      return new Uint8Array(val);
    },
    async remove(key) {
      blobs.delete(key);
    },
  };

  const store: KnowledgeStore = {
    async createDocument(input) {
      const docId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
      const rec: KnowledgeVersionRecord = {
        documentId: docId,
        versionId: VERSION_ID,
        title: input.title,
        version: 1,
        status: "draft",
        accessLevel: input.accessLevel,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo,
        sourceUrl: input.sourceUrl,
        originalFilename: input.originalFilename,
        mediaType: input.mediaType,
        byteLength: input.byteLength,
        sha256: input.sha256,
        storageKey: input.storageKey,
        revision: 0,
        pageCount: null,
        failureCode: null,
        indexedAt: null,
        publishedAt: null,
        revokedAt: null,
        createdAt: input.now,
      };
      versions.set(VERSION_ID, rec);
      return {
        ...rec,
        effectiveFrom: rec.effectiveFrom?.toISOString() ?? null,
        effectiveTo: rec.effectiveTo?.toISOString() ?? null,
        indexedAt: null,
        publishedAt: null,
        revokedAt: null,
        createdAt: rec.createdAt.toISOString(),
      } satisfies DocumentVersionDto;
    },
    async createDocumentVersion() {
      throw new Error("unused");
    },
    async transitionVersion(params) {
      const rec = versions.get(params.versionId);
      if (!rec) throw new KnowledgeError("NOT_FOUND");
      if (params.verifyBeforeLock) await params.verifyBeforeLock(rec);
      const next: KnowledgeVersionRecord = {
        ...rec,
        status: params.target,
        revision: rec.revision + 1,
        publishedAt:
          params.target === "published" ? params.now() : rec.publishedAt,
        revokedAt: params.target === "revoked" ? params.now() : rec.revokedAt,
      };
      versions.set(params.versionId, next);
      return { record: next, transitioned: true };
    },
    async findVersionById(versionId) {
      return versions.get(versionId);
    },
    async listDocumentVersions() {
      return [];
    },
    async readPublishedChunks({ levels }) {
      const rec = versions.get(VERSION_ID);
      if (
        !rec ||
        rec.status !== "published" ||
        !levels.includes(rec.accessLevel)
      )
        return [];
      return [
        {
          chunkId: CHUNK_ID,
          documentVersionId: VERSION_ID,
          documentTitle: rec.title,
          accessLevel: rec.accessLevel,
          text: "Nội dung quy chế",
          page: 1,
        },
      ];
    },
    async withIndexingSession(versionId, work) {
      return work({
        async readCurrentVersion() {
          return versions.get(versionId);
        },
        async upsertChunksAndPrune(chunks) {
          return chunks.map((c) => ({ ...c, id: CHUNK_ID }));
        },
        async finalizeIndexedVersion(params) {
          const rec = versions.get(versionId)!;
          const next: KnowledgeVersionRecord = {
            ...rec,
            status: "indexed",
            revision: rec.revision + 1,
            pageCount: params.pageCount,
            indexedAt: params.now,
            failureCode: null,
          };
          versions.set(versionId, next);
          return next;
        },
        async markFailed({ failure }) {
          const rec = versions.get(versionId)!;
          versions.set(versionId, {
            ...rec,
            status: "failed",
            revision: rec.revision + 1,
            failureCode: failure,
          });
          return true;
        },
      });
    },
    async markVersionFailedWithoutLock() {
      throw new Error(
        "markFailed must execute inside the advisory lock session",
      );
    },
  };

  const services: KnowledgeModuleServices = {
    store,
    storage,
    embeddings: {
      modelId: "text-embedding-3-small",
      dimensions: 1024,
      async embed(texts) {
        return texts.map(() => Array(1024).fill(0.1));
      },
    },
    vectors: {
      async health() {
        return { heartbeat: 1, serverVersion: "1.0.0" };
      },
      async upsert(records) {
        if (options?.failVectorUpsert) {
          throw new Error("Chroma down");
        }
        upsertedVectors.push(...records);
      },
      async query() {
        return [{ chunkId: CHUNK_ID, distance: 0.1 }];
      },
      async deleteByDocumentVersion(docVerId) {
        deletedVectorVersions.push(docVerId);
      },
      async inspectCollection() {
        return { collection: "test", space: "cosine" };
      },
      async getByIds() {
        return new Map();
      },
      async listIdsByDocumentVersion() {
        return [];
      },
    },
    async extract({ bytes }) {
      const text = new TextDecoder().decode(bytes);
      return {
        pageCount: null,
        chunks: [
          {
            chunkIndex: 0,
            text,
            page: null,
            sha256: createHash("sha256").update(text, "utf8").digest("hex"),
          },
        ],
      };
    },
    permits: { tryAcquire: () => () => {} },
    now: () => new Date("2026-11-10T12:00:00.000Z"),
  };

  return { services, versions, upsertedVectors, deletedVectorVersions };
}

test("knowledge application handles upload, index, publish, retrieve and revoke cleanup with fakes", async () => {
  const { services, upsertedVectors, deletedVectorVersions } =
    createFakeKnowledge();
  const staff = makeCtx("staff");
  const student = makeCtx("student");

  const created = await createDocument(
    staff,
    {
      title: "Quy chế 2026",
      sourceUrl: "https://moet.gov.vn/qc2026",
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      file: {
        name: "qc.txt",
        mediaType: "text/plain",
        bytes: new TextEncoder().encode("Nội dung quy chế"),
      },
    },
    services,
  );
  assert.equal(created.status, "draft");

  const indexed = await indexDocumentVersion(
    staff,
    created.versionId.toUpperCase(),
    services,
  );
  assert.equal(indexed.status, "indexed");
  assert.equal(upsertedVectors.length, 1);

  const published = await publishDocumentVersion(
    staff,
    created.versionId,
    indexed.revision,
    services,
  );
  assert.equal(published.status, "published");

  const hits = await retrieveSources(
    student,
    "quy chế",
    new Date("2026-11-10T12:00:00.000Z"),
    services,
    { externalPublicOnly: true },
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.chunkId, CHUNK_ID);

  const revoked = await revokeDocumentVersion(
    staff,
    created.versionId,
    published.revision,
    services,
  );
  assert.equal(revoked.status, "revoked");
  assert.deepEqual(deletedVectorVersions, [created.versionId]);
});

test("knowledge indexing marks failed and cleans up vectors when vector upsert fails", async () => {
  const { services, versions, deletedVectorVersions } = createFakeKnowledge({
    failVectorUpsert: true,
  });
  const staff = makeCtx("staff");
  const created = await createDocument(
    staff,
    {
      title: "Quy chế lỗi",
      sourceUrl: "https://moet.gov.vn/qc-err",
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      file: {
        name: "qc.txt",
        mediaType: "text/plain",
        bytes: new TextEncoder().encode("Nội dung quy chế"),
      },
    },
    services,
  );

  await assert.rejects(
    indexDocumentVersion(staff, created.versionId, services),
    (err: unknown) =>
      err instanceof KnowledgeError && err.code === "DEPENDENCY_UNAVAILABLE",
  );
  assert.equal(versions.get(created.versionId)?.status, "failed");
  assert.equal(
    versions.get(created.versionId)?.failureCode,
    "VECTOR_INDEX_UNAVAILABLE",
  );
  assert.deepEqual(deletedVectorVersions, [created.versionId]);
});
