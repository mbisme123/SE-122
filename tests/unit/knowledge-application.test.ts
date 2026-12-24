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

test("exam duration ranks a matching subject table above similar pages of other terms and years", () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    chunkId: String(i),
    documentVersionId: String(i),
    documentTitle:
      "Kiểm tra cuối học kỳ II năm học " +
      (i === 8 ? "2025–2026" : "2024–2025"),
    text: "Ngữ văn 12 Tự luận 30-40-30 90 phút",
    page: 5,
    accessLevel: "public" as const,
  }));
  rows[0].documentTitle = "Kiểm tra học kỳ I 2025 - 2026";
  rows[1].documentTitle = rows[8].documentTitle;
  rows[1].text = "Toán 12 90 phút";
  const distances = new Map(rows.map((r, i) => [r.chunkId, 0.2 + i / 25]));
  for (const term of ["HKII", "HK2", "học kỳ 2"]) {
    const result = rankRetrievedChunks(
      rows,
      distances,
      `Môn Ngữ văn ${term} 2025–2026 thi bao lâu?`,
    );
    assert.equal(result[0].chunkId, "8");
  }
});

test("exam ranking handles grade digits between subject and term without letting generic duration chunks override cosine", () => {
  const title = "Kế hoạch kiểm tra, đánh giá cuối học kỳ II năm học 2025–2026";
  const rows = [
    {
      chunkId: "0111b70c-7c01-4c9b-96a1-596fd6911bc0",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 6,
      text: "5 Sinh 12 Trắc nghiệm (phần I và II) + Tự luận 45 phút 6 Lịch sử 12 45 phút",
    },
    {
      chunkId: "06021e68-755b-4099-a12c-951d66e589fa",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 7,
      text: "8 Tiếng Anh 12 Trắc nghiệm 45 phút 9 Tin học 12 45 phút",
    },
    {
      chunkId: "130975cd-74e1-4068-8faf-d3ae45786b84",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 2,
      text: "Thời gian tổ chức kiểm tra tập trung cho các môn 45 phút và 90 phút theo lịch nhà trường.",
    },
    {
      chunkId: "335e47ec-6d6a-4a53-9cc0-03b94d5fdda9",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 5,
      text: "nghiệm (phần I và II) + Tự luận mức điểm giữa 3 phần 45 phút 3.1 Công nghệ CN 12 45 phút 4 Hóa 12 45 phút",
    },
    {
      chunkId: "350b5d35-ea9b-42d9-a9ef-b90a828b3738",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 9,
      text: "Phụ lục 2 lịch coi kiểm tra môn 45 phút khối 12.",
    },
    {
      chunkId: "5539eb0e-7c73-49b1-8f37-9dd8a2550d91",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 3,
      text: "1 Ngữ văn 12 Tự luận 90 phút quy định chung toàn trường.",
    },
    {
      chunkId: "77777777-7777-4777-8777-777777777777",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 10,
      text: "Phụ lục 3 phân công chấm bài 45 phút cuối kỳ.",
    },
    {
      chunkId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      documentVersionId: VERSION_ID,
      documentTitle: title,
      accessLevel: "public" as const,
      page: 5,
      text: "Lưu ý: Trắc nghiệm gồm 3 phần: Phần I 4 phương án lựa chọn; Phần II đúng sai; Phần III trả lời ngắn. 3 Vật lý 12 Trắc nghiệm (phần I, II và III) mức điểm 6,0-2,0-2,0 45 phút",
    },
  ];
  const distances = new Map([
    [rows[0].chunkId, 0.3],
    [rows[1].chunkId, 0.25],
    [rows[2].chunkId, 0.2],
    [rows[3].chunkId, 0.22],
    [rows[4].chunkId, 0.35],
    [rows[5].chunkId, 0.18],
    [rows[6].chunkId, 0.4],
    [rows[7].chunkId, 0.42],
  ]);

  const physicsQuery =
    "Bài kiểm tra Vật lý khối 12 học kỳ II năm 2025–2026 tại THPT Nguyễn Thị Minh Khai có những phần nào và kéo dài bao lâu?";
  const result = rankRetrievedChunks(rows, distances, physicsQuery);
  assert.equal(result.length, 6);
  assert.equal(result[0].chunkId, rows[7].chunkId);
  assert.equal(result[0].page, 5);
  assert.equal(result[0].score, 1);
  // Non-matching generic "45 phút" chunks must keep true cosine scores and order.
  assert.deepEqual(
    result.slice(1).map((r) => r.chunkId),
    [
      rows[5].chunkId,
      rows[2].chunkId,
      rows[3].chunkId,
      rows[1].chunkId,
      rows[0].chunkId,
    ],
  );
  assert.ok(result.slice(1).every((r) => r.score < 1));

  // Query with subject after term & framing words still locates the right row.
  const afterTerm = rankRetrievedChunks(
    rows,
    distances,
    "Đề kiểm tra đánh giá cuối học kỳ II môn Vật lý khối 12 năm 2025–2026 kéo dài bao lâu?",
  );
  assert.equal(afterTerm[0].chunkId, rows[7].chunkId);
  assert.ok(afterTerm.slice(1).every((r) => r.score < 1));
});

test("exam ranking preserves cosine order when subject is missing, mismatched, or year mismatches, and breaks subject ties by grade then cosine", () => {
  const title2025 =
    "Kế hoạch kiểm tra, đánh giá cuối học kỳ II năm học 2025–2026";
  const rows = [
    {
      chunkId: "00000001-0000-4000-8000-000000000001",
      documentVersionId: VERSION_ID,
      documentTitle: title2025,
      accessLevel: "public" as const,
      page: 2,
      text: "Lịch kiểm tra tập trung tại THPT Nguyễn Thị Minh Khai: 45 phút cho các môn.",
    },
    {
      chunkId: "00000002-0000-4000-8000-000000000002",
      documentVersionId: VERSION_ID,
      documentTitle: title2025,
      accessLevel: "public" as const,
      page: 5,
      text: "3 Vật lý 10 Trắc nghiệm + Tự luận (12 câu hỏi) 45 phút",
    },
    {
      chunkId: "00000003-0000-4000-8000-000000000003",
      documentVersionId: VERSION_ID,
      documentTitle: title2025,
      accessLevel: "public" as const,
      page: 5,
      text: "3 Vật lý 12 Trắc nghiệm (phần I, II và III) 45 phút (bản tóm tắt)",
    },
    {
      chunkId: "ffffffff-0000-4000-8000-000000000004",
      documentVersionId: VERSION_ID,
      documentTitle: title2025,
      accessLevel: "public" as const,
      page: 5,
      text: "3 Vật lý 12 Trắc nghiệm (phần I, II và III) 45 phút (bản đầy đủ)",
    },
    {
      chunkId: "ffffffff-0000-4000-8000-000000000005",
      documentVersionId: VERSION_ID,
      documentTitle: title2025,
      accessLevel: "public" as const,
      page: 5,
      text: "1 Ngữ văn 12 Tự luận 90 phút",
    },
  ];
  const distances = new Map([
    [rows[0].chunkId, 0.5],
    [rows[1].chunkId, 0.1],
    [rows[2].chunkId, 0.4],
    [rows[3].chunkId, 0.2],
    [rows[4].chunkId, 0.05],
  ]);

  // Missing subject, exam-mode/school-name phrases, wrong subject, or wrong year must NOT force score=1.
  for (const nonMatchingQuery of [
    "Bài kiểm tra học kỳ II năm 2025–2026 kéo dài bao lâu?",
    "Bài kiểm tra tập trung học kỳ II năm 2025–2026 kéo dài bao lâu?",
    "Bài kiểm tra THPT Nguyễn Thị Minh Khai học kỳ II năm 2025–2026 kéo dài bao lâu?",
    "Đề kiểm tra đánh giá khối 12 học kỳ II năm 2025–2026 thời lượng bao nhiêu phút?",
    "Tại trường THPT Nguyễn Thị Minh Khai học kỳ II năm 2025–2026 thi bao lâu?",
    "Bài kiểm tra Địa lý khối 12 học kỳ II năm 2025–2026 kéo dài bao lâu?",
    "Bài kiểm tra Vật lý khối 12 học kỳ II năm 2024–2025 kéo dài bao lâu?",
  ]) {
    const ranked = rankRetrievedChunks(rows, distances, nonMatchingQuery);
    assert.deepEqual(
      ranked.map((r) => r.chunkId),
      [
        rows[4].chunkId,
        rows[1].chunkId,
        rows[3].chunkId,
        rows[2].chunkId,
        rows[0].chunkId,
      ],
      `Expected pure cosine order for query: ${nonMatchingQuery}`,
    );
    assert.ok(ranked.every((r) => r.score < 1));
  }

  // Matching grade 12 beats grade 10 (even when grade-10 chunk contains "12 câu hỏi"),
  // whether grade appears after subject or before "môn ...".
  for (const grade12Query of [
    "Bài kiểm tra Vật lý khối 12 học kỳ II năm 2025–2026 kéo dài bao lâu?",
    "Đề kiểm tra khối 12 môn Vật lý học kỳ II năm 2025–2026 kéo dài bao lâu?",
  ]) {
    const grade12 = rankRetrievedChunks(rows, distances, grade12Query);
    assert.deepEqual(
      grade12.slice(0, 3).map((r) => r.chunkId),
      [rows[3].chunkId, rows[2].chunkId, rows[1].chunkId],
    );
    assert.equal(grade12[3].chunkId, rows[4].chunkId);
    assert.ok(grade12[3].score < 1);
  }

  // Ngữ văn regression with grade digits between subject and term.
  const literature = rankRetrievedChunks(
    rows,
    distances,
    "Bài kiểm tra Ngữ văn khối 12 học kỳ II năm 2025–2026 thi bao lâu?",
  );
  assert.equal(literature[0].chunkId, rows[4].chunkId);
  assert.equal(literature[0].score, 1);
  assert.ok(literature.slice(1).every((r) => r.score < 1));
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
