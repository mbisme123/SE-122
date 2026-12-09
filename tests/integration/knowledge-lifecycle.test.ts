import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { validateLabUrls, provisionLab } from "../../scripts/provision-lab.ts";
import { migrate } from "../../scripts/migrate.ts";
import { extractDocument } from "../../src/modules/knowledge/infrastructure/document-extraction.ts";
import { createFileDocumentStorage } from "../../src/modules/knowledge/infrastructure/file-storage.ts";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import {
  createDocument,
  createDocumentVersion,
  indexDocumentVersion,
  publishDocumentVersion,
  revokeDocumentVersion,
  type KnowledgeServices,
} from "../../src/server/composition/knowledge.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { DocumentUploadInput } from "../../src/contracts/knowledge.ts";

test("knowledge lifecycle: append-only document version allocation", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl, "Test database URLs are required");
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtime = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  const storageRoot = await mkdtemp(join(tmpdir(), "doan2-lifecycle-test-"));
  const storage = createFileDocumentStorage(storageRoot);

  const issuer = `https://lifecycle-test.invalid/${randomUUID()}`;
  const now = new Date("2026-11-10T12:00:00.000Z");

  const userRows = await admin.query<{ id: string; role: "student" | "staff" }>(
    `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
     VALUES ($1, 'staff', 'Lifecycle Staff', 'staff', $2),
            ($1, 'student', 'Lifecycle Student', 'student', $2)
     RETURNING id, role`,
    [issuer, now],
  );

  const context = (role: "student" | "staff"): RequestContext => ({
    actor: { id: userRows.rows.find((row) => row.role === role)!.id, role },
    sessionBindingHash: "b".repeat(64),
    requestId: randomUUID(),
    now,
  });

  t.after(async () => {
    await admin.query(
      "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
    await Promise.all([
      admin.end(),
      runtime.end(),
      rm(storageRoot, { recursive: true, force: true }),
    ]);
  });

  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);

  const v1Bytes = new TextEncoder().encode("Nội dung phiên bản 1 học vụ");
  const makeInput = (
    overrides: Partial<DocumentUploadInput> = {},
  ): DocumentUploadInput => ({
    title: "Quy chế học vụ THPT",
    sourceUrl: "https://example.edu.vn/quy-che-thpt",
    accessLevel: "public",
    effectiveFrom: "2026-09-01T00:00:00.000Z",
    effectiveTo: null,
    file: {
      name: "quy-che-v1.txt",
      mediaType: "text/plain",
      bytes: v1Bytes,
    },
    ...overrides,
  });

  await t.test(
    "student is denied before any private object is written",
    async () => {
      const storageCountBefore = (await readdir(storageRoot)).length;
      await assert.rejects(
        createDocumentVersion(context("student"), randomUUID(), makeInput(), {
          pool: runtime,
          storage,
        }),
        { code: "FORBIDDEN" },
      );
      assert.equal((await readdir(storageRoot)).length, storageCountBefore);
    },
  );

  await t.test(
    "rejects invalid documentId format or nonexistent document without writing",
    async () => {
      const storageCountBefore = (await readdir(storageRoot)).length;
      await assert.rejects(
        createDocumentVersion(context("staff"), "not-a-uuid", makeInput(), {
          pool: runtime,
          storage,
        }),
        { code: "INVALID_DOCUMENT" },
      );
      await assert.rejects(
        createDocumentVersion(context("staff"), randomUUID(), makeInput(), {
          pool: runtime,
          storage,
        }),
        { code: "NOT_FOUND" },
      );
      assert.equal((await readdir(storageRoot)).length, storageCountBefore);
    },
  );

  await t.test(
    "rejects invalid upload input with validation parity before writing",
    async () => {
      const parentDoc = await createDocument(
        context("staff"),
        makeInput({ title: "Tài liệu kiểm tra validation" }),
        { pool: runtime, storage },
      );

      const invalidInputs: Array<[string, DocumentUploadInput]> = [
        ["empty title", makeInput({ title: "   " })],
        [
          "non-HTTPS source",
          makeInput({
            title: "Tài liệu kiểm tra validation",
            sourceUrl: "http://example.edu.vn",
          }),
        ],
        [
          "backwards dates",
          makeInput({
            title: "Tài liệu kiểm tra validation",
            effectiveFrom: "2026-09-02T00:00:00.000Z",
            effectiveTo: "2026-09-01T00:00:00.000Z",
          }),
        ],
        [
          "traversal filename",
          makeInput({
            title: "Tài liệu kiểm tra validation",
            file: {
              name: "../../escape.txt",
              mediaType: "text/plain",
              bytes: v1Bytes,
            },
          }),
        ],
      ];

      for (const [desc, input] of invalidInputs) {
        await assert.rejects(
          createDocumentVersion(context("staff"), parentDoc.documentId, input, {
            pool: runtime,
            storage,
          }),
          { code: "INVALID_DOCUMENT" },
          `Expected invalid input '${desc}' to reject with INVALID_DOCUMENT`,
        );
      }
    },
  );

  await t.test(
    "rejects when input title differs from parent document title and does not write",
    async () => {
      const parentDoc = await createDocument(
        context("staff"),
        makeInput({ title: "Quy chế chuẩn THPT ban đầu" }),
        { pool: runtime, storage },
      );

      const filesBefore = await readdir(storageRoot);
      await assert.rejects(
        createDocumentVersion(
          context("staff"),
          parentDoc.documentId,
          makeInput({ title: "Quy chế sửa đổi tên khác" }),
          { pool: runtime, storage },
        ),
        { code: "INVALID_DOCUMENT" },
      );
      const filesAfter = await readdir(storageRoot);
      assert.deepEqual(filesAfter, filesBefore);
    },
  );

  await t.test(
    "creates version 2 with separate UUID, checksum and storage object while keeping version 1 intact",
    async () => {
      const v1 = await createDocument(
        context("staff"),
        makeInput({ title: "Quy chế cập nhật version" }),
        { pool: runtime, storage },
      );

      const v2Bytes = new TextEncoder().encode(
        "Nội dung phiên bản 2 bổ sung điều lệ mới",
      );
      const v2Sha256 = createHash("sha256").update(v2Bytes).digest("hex");

      const v2 = await createDocumentVersion(
        context("staff"),
        v1.documentId,
        makeInput({
          title: "Quy chế cập nhật version",
          file: {
            name: "quy-che-v2.txt",
            mediaType: "text/plain",
            bytes: v2Bytes,
          },
        }),
        { pool: runtime, storage },
      );

      assert.equal(v2.documentId, v1.documentId);
      assert.equal(v2.version, 2);
      assert.notEqual(v2.versionId, v1.versionId);
      assert.equal(v2.status, "draft");
      assert.equal(v2.sha256, v2Sha256);
      assert.equal(v2.byteLength, v2Bytes.byteLength);
      assert.equal(v2.revision, 0);

      // Verify v1 row in DB remains untouched
      const { rows: dbRows } = await runtime.query<{
        version: number;
        status: string;
        sha256: string;
      }>(
        "SELECT version, status, sha256 FROM public.document_versions WHERE id = $1",
        [v1.versionId],
      );
      assert.equal(dbRows[0]?.version, 1);
      assert.equal(dbRows[0]?.status, "draft");
      assert.equal(dbRows[0]?.sha256, v1.sha256);
    },
  );

  await t.test(
    "removes new storage object when database insertion fails without touching version 1 object",
    async () => {
      const v1 = await createDocument(
        context("staff"),
        makeInput({ title: "Quy chế kiểm tra rollback storage" }),
        { pool: runtime, storage },
      );

      const storageFilesAfterV1 = await readdir(storageRoot);
      assert.ok(storageFilesAfterV1.length >= 1);

      // Create a pool that fails inside BEGIN/transaction
      const failingPool = {
        async connect() {
          const realClient = await runtime.connect();
          return {
            async query(sql: string, params?: unknown[]) {
              if (
                typeof sql === "string" &&
                sql.includes("INSERT INTO public.document_versions")
              ) {
                throw new Error("Simulated database failure on version insert");
              }
              return realClient.query(sql, params);
            },
            release() {
              realClient.release();
            },
          };
        },
        query: runtime.query.bind(runtime),
      } as unknown as Pool;

      const v2Bytes = new TextEncoder().encode("Dữ liệu version lỗi DB");
      await assert.rejects(
        createDocumentVersion(
          context("staff"),
          v1.documentId,
          makeInput({
            title: "Quy chế kiểm tra rollback storage",
            file: {
              name: "quy-che-v2-fail.txt",
              mediaType: "text/plain",
              bytes: v2Bytes,
            },
          }),
          { pool: failingPool, storage },
        ),
        { code: "DEPENDENCY_UNAVAILABLE" },
      );

      // Verify storage was compensated: only original v1 files remain
      const storageFilesAfterFailure = await readdir(storageRoot);
      assert.deepEqual(storageFilesAfterFailure, storageFilesAfterV1);
    },
  );

  await t.test(
    "concurrent uploads allocate distinct consecutive versions under parent FOR UPDATE",
    async () => {
      const parentDoc = await createDocument(
        context("staff"),
        makeInput({ title: "Quy chế thử nghiệm race condition" }),
        { pool: runtime, storage },
      );

      const makeV = (num: number): DocumentUploadInput =>
        makeInput({
          title: "Quy chế thử nghiệm race condition",
          file: {
            name: `quy-che-concurrent-${num}.txt`,
            mediaType: "text/plain",
            bytes: new TextEncoder().encode(
              `Nội dung concurrent upload ${num}`,
            ),
          },
        });

      // Run two concurrent version creation requests
      const [resA, resB] = await Promise.all([
        createDocumentVersion(
          context("staff"),
          parentDoc.documentId,
          makeV(1),
          { pool: runtime, storage },
        ),
        createDocumentVersion(
          context("staff"),
          parentDoc.documentId,
          makeV(2),
          { pool: runtime, storage },
        ),
      ]);

      assert.equal(resA.documentId, parentDoc.documentId);
      assert.equal(resB.documentId, parentDoc.documentId);
      assert.notEqual(resA.versionId, resB.versionId);

      const versions = [resA.version, resB.version].sort((a, b) => a - b);
      assert.deepEqual(versions, [2, 3]);

      const { rows } = await runtime.query<{ version: number }>(
        "SELECT version FROM public.document_versions WHERE document_id = $1 ORDER BY version",
        [parentDoc.documentId],
      );
      assert.deepEqual(
        rows.map((r) => r.version),
        [1, 2, 3],
      );
    },
  );

  await t.test(
    "preserves the new source when commit acknowledgement is lost",
    async () => {
      const title = "Lost commit acknowledgement";
      const parent = await createDocument(
        context("staff"),
        makeInput({ title }),
        { pool: runtime, storage },
      );
      const failingPool = {
        async connect() {
          const real = await runtime.connect();
          return {
            async query(sql: string, params?: unknown[]) {
              const result = await real.query(sql, params);
              if (sql === "COMMIT")
                throw new Error("connection lost after commit");
              return result;
            },
            release(destroy?: boolean) {
              real.release(destroy);
            },
          };
        },
      } as unknown as Pool;
      await assert.rejects(
        createDocumentVersion(
          context("staff"),
          parent.documentId,
          makeInput({ title }),
          { pool: failingPool, storage },
        ),
      );
      const row = await runtime.query<{ storage_key: string }>(
        "SELECT storage_key FROM public.document_versions WHERE document_id=$1 AND version=2",
        [parent.documentId],
      );
      assert.equal(row.rowCount, 1);
      assert.deepEqual(
        await storage.read(row.rows[0].storage_key),
        makeInput({ title }).file.bytes,
      );
    },
  );

  const makeServices = (
    overrides: Partial<KnowledgeServices> = {},
  ): KnowledgeServices => ({
    pool: runtime,
    storage,
    embeddings: {
      modelId: "gemini-embedding-2",
      dimensions: 1024,
      async embed(texts) {
        return texts.map(() => new Array(1024).fill(0.1));
      },
    },
    vectors: {
      async health() {
        return { heartbeat: 1, serverVersion: "1.0.0" };
      },
      async upsert() {},
      async query() {
        return [];
      },
      async deleteByDocumentVersion() {},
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
    extract: extractDocument,
    permits: new IndexingPermitPool(),
    now: () => now,
    ...overrides,
  });

  await t.test(
    "student is denied publish and revoke before DB access",
    async () => {
      const services = makeServices();
      await assert.rejects(
        publishDocumentVersion(context("student"), randomUUID(), 1, services),
        { code: "FORBIDDEN" },
      );
      await assert.rejects(
        revokeDocumentVersion(context("student"), randomUUID(), 1, services),
        { code: "FORBIDDEN" },
      );
    },
  );

  await t.test(
    "publish rejects non-indexed versions and nonexistent",
    async () => {
      const services = makeServices();
      const draft = await createDocument(
        context("staff"),
        makeInput({ title: "Tài liệu kiểm tra publish invalid state" }),
        services,
      );

      await assert.rejects(
        publishDocumentVersion(context("staff"), draft.versionId, 0, services),
        { code: "INVALID_STATE" },
      );

      await assert.rejects(
        publishDocumentVersion(context("staff"), randomUUID(), 0, services),
        { code: "NOT_FOUND" },
      );

      await assert.rejects(
        publishDocumentVersion(context("staff"), draft.versionId, -1, services),
        { code: "INVALID_DOCUMENT" },
      );
    },
  );

  await t.test(
    "revoke rejects non-published versions and nonexistent",
    async () => {
      const services = makeServices();
      const draft = await createDocument(
        context("staff"),
        makeInput({ title: "Tài liệu kiểm tra revoke invalid state" }),
        services,
      );

      await assert.rejects(
        revokeDocumentVersion(context("staff"), draft.versionId, 0, services),
        { code: "INVALID_STATE" },
      );

      const indexed = await indexDocumentVersion(
        context("staff"),
        draft.versionId,
        services,
      );
      assert.equal(indexed.status, "indexed");

      await assert.rejects(
        revokeDocumentVersion(context("staff"), indexed.versionId, 1, services),
        { code: "INVALID_STATE" },
      );

      await assert.rejects(
        revokeDocumentVersion(context("staff"), randomUUID(), 1, services),
        { code: "NOT_FOUND" },
      );
    },
  );

  await t.test(
    "happy path and idempotency: indexed -> published -> revoked",
    async () => {
      const services = makeServices();
      const deletedVectorVersions: string[] = [];
      services.vectors.deleteByDocumentVersion = async (versionId) => {
        deletedVectorVersions.push(versionId);
      };
      const draft = await createDocument(
        context("staff"),
        makeInput({ title: "Tài liệu vòng đời publish revoke chuẩn" }),
        services,
      );
      assert.equal(draft.revision, 0);

      const indexed = await indexDocumentVersion(
        context("staff"),
        draft.versionId,
        services,
      );
      assert.equal(indexed.status, "indexed");
      assert.equal(indexed.revision, 1);

      // Publish transition
      const published = await publishDocumentVersion(
        context("staff"),
        indexed.versionId,
        1,
        services,
      );
      assert.equal(published.status, "published");
      assert.equal(published.revision, 2);
      assert.ok(published.publishedAt);
      assert.equal(published.revokedAt, null);

      // Verify DB row
      const { rows: pubRows } = await runtime.query<{
        status: string;
        revision: number;
        published_by: string;
      }>(
        "SELECT status, revision, published_by FROM public.document_versions WHERE id = $1",
        [indexed.versionId],
      );
      assert.equal(pubRows[0]?.status, "published");
      assert.equal(pubRows[0]?.revision, 2);
      assert.equal(
        pubRows[0]?.published_by,
        userRows.rows.find((r) => r.role === "staff")!.id,
      );

      // Idempotent publish retry with current revision (2) or previous revision (1)
      const pubRetryCurrent = await publishDocumentVersion(
        context("staff"),
        indexed.versionId,
        2,
        services,
      );
      assert.equal(pubRetryCurrent.status, "published");
      assert.equal(pubRetryCurrent.revision, 2);

      const pubRetryPrev = await publishDocumentVersion(
        context("staff"),
        indexed.versionId,
        1,
        services,
      );
      assert.equal(pubRetryPrev.status, "published");
      assert.equal(pubRetryPrev.revision, 2);

      // Stale revision retry on published rejects with REVISION_CONFLICT
      await assert.rejects(
        publishDocumentVersion(
          context("staff"),
          indexed.versionId,
          0,
          services,
        ),
        { code: "REVISION_CONFLICT" },
      );

      // Revoke transition
      const revoked = await revokeDocumentVersion(
        context("staff"),
        indexed.versionId.toUpperCase(),
        2,
        services,
      );
      assert.equal(revoked.status, "revoked");
      assert.equal(revoked.revision, 3);
      assert.ok(revoked.revokedAt);
      assert.deepEqual(deletedVectorVersions, [indexed.versionId]);

      // Verify DB row
      const { rows: revRows } = await runtime.query<{
        status: string;
        revision: number;
        revoked_by: string;
      }>(
        "SELECT status, revision, revoked_by FROM public.document_versions WHERE id = $1",
        [indexed.versionId],
      );
      assert.equal(revRows[0]?.status, "revoked");
      assert.equal(revRows[0]?.revision, 3);
      assert.equal(
        revRows[0]?.revoked_by,
        userRows.rows.find((r) => r.role === "staff")!.id,
      );

      // Idempotent revoke retry with current revision (3) or previous revision (2)
      const revRetryCurrent = await revokeDocumentVersion(
        context("staff"),
        indexed.versionId,
        3,
        services,
      );
      assert.equal(revRetryCurrent.status, "revoked");
      assert.equal(revRetryCurrent.revision, 3);

      const revRetryPrev = await revokeDocumentVersion(
        context("staff"),
        indexed.versionId,
        2,
        services,
      );
      assert.equal(revRetryPrev.status, "revoked");
      assert.equal(revRetryPrev.revision, 3);

      // Stale revision retry on revoked rejects with REVISION_CONFLICT
      await assert.rejects(
        revokeDocumentVersion(context("staff"), indexed.versionId, 1, services),
        { code: "REVISION_CONFLICT" },
      );
    },
  );

  await t.test(
    "stale revision while still at source status conflicts",
    async () => {
      const services = makeServices();
      const draft = await createDocument(
        context("staff"),
        makeInput({ title: "Tài liệu kiểm tra stale revision conflict" }),
        services,
      );

      const indexed = await indexDocumentVersion(
        context("staff"),
        draft.versionId,
        services,
      );
      assert.equal(indexed.revision, 1);

      // Providing stale revision 0 instead of 1
      await assert.rejects(
        publishDocumentVersion(
          context("staff"),
          indexed.versionId,
          0,
          services,
        ),
        { code: "REVISION_CONFLICT" },
      );

      // Status remains indexed, revision remains 1
      const { rows } = await runtime.query<{
        status: string;
        revision: number;
      }>(
        "SELECT status, revision FROM public.document_versions WHERE id = $1",
        [indexed.versionId],
      );
      assert.equal(rows[0]?.status, "indexed");
      assert.equal(rows[0]?.revision, 1);
    },
  );

  await t.test(
    "publish integrity checks: corrupted or missing storage file rejects with SOURCE_INTEGRITY",
    async () => {
      const services = makeServices();
      const draft = await createDocument(
        context("staff"),
        makeInput({ title: "Tài liệu kiểm tra source integrity publish" }),
        services,
      );

      const indexed = await indexDocumentVersion(
        context("staff"),
        draft.versionId,
        services,
      );

      const { rows } = await runtime.query<{ storage_key: string }>(
        "SELECT storage_key FROM public.document_versions WHERE id = $1",
        [indexed.versionId],
      );
      const storageKey = rows[0]?.storage_key;
      assert.ok(storageKey);

      // Corrupt file in storage
      const corruptedBytes = new TextEncoder().encode(
        "Tệp đã bị sửa đổi nội dung",
      );
      const filePath = join(storageRoot, `${storageKey}.bin`);
      const { writeFile } = await import("node:fs/promises");
      await writeFile(filePath, corruptedBytes);

      await assert.rejects(
        publishDocumentVersion(
          context("staff"),
          indexed.versionId,
          1,
          services,
        ),
        { code: "SOURCE_INTEGRITY" },
      );

      // Status remains indexed
      const check = await runtime.query<{ status: string }>(
        "SELECT status FROM public.document_versions WHERE id = $1",
        [indexed.versionId],
      );
      assert.equal(check.rows[0]?.status, "indexed");
    },
  );

  await t.test("revoke succeeds even when Chroma cleanup fails", async () => {
    const failingVectorsServices = makeServices({
      vectors: {
        async health() {
          return { heartbeat: 1, serverVersion: "1.0.0" };
        },
        async upsert() {},
        async query() {
          return [];
        },
        async deleteByDocumentVersion() {
          throw new Error("Chroma cluster network outage during delete");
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
    });

    const draft = await createDocument(
      context("staff"),
      makeInput({ title: "Tài liệu kiểm tra revoke cleanup outage" }),
      failingVectorsServices,
    );

    const indexed = await indexDocumentVersion(
      context("staff"),
      draft.versionId,
      failingVectorsServices,
    );

    const published = await publishDocumentVersion(
      context("staff"),
      indexed.versionId,
      1,
      failingVectorsServices,
    );
    assert.equal(published.status, "published");

    // Revoke with failing Chroma cleanup
    const revoked = await revokeDocumentVersion(
      context("staff"),
      indexed.versionId,
      2,
      failingVectorsServices,
    );

    assert.equal(revoked.status, "revoked");
    assert.equal(revoked.revision, 3);

    const { rows } = await runtime.query<{ status: string }>(
      "SELECT status FROM public.document_versions WHERE id = $1",
      [indexed.versionId],
    );
    assert.equal(rows[0]?.status, "revoked");
  });

  await t.test(
    "publish reports revision conflict when version changes during source read",
    async () => {
      const services = makeServices();
      const draft = await createDocument(
        context("staff"),
        makeInput({ title: "Concurrent lifecycle" }),
        services,
      );
      const indexed = await indexDocumentVersion(
        context("staff"),
        draft.versionId,
        services,
      );
      let releaseRead!: () => void;
      let notifyRead!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyRead = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const first = publishDocumentVersion(
        context("staff"),
        draft.versionId,
        indexed.revision,
        {
          ...services,
          storage: {
            ...storage,
            async read(key) {
              notifyRead();
              await resume;
              return storage.read(key);
            },
          },
        },
      );
      await started;
      const published = await publishDocumentVersion(
        context("staff"),
        draft.versionId,
        indexed.revision,
        services,
      );
      await revokeDocumentVersion(
        context("staff"),
        draft.versionId,
        published.revision,
        services,
      );
      releaseRead();
      await assert.rejects(first, { code: "REVISION_CONFLICT" });
    },
  );
  await t.test(
    "revoke releases its database client before vector cleanup",
    async () => {
      const single = new Pool({
        connectionString: runtimeUrl,
        max: 1,
        connectionTimeoutMillis: 300,
      });
      try {
        let cleanupConnected = false;
        const base = makeServices({ pool: single });
        const services = {
          ...base,
          vectors: {
            ...base.vectors,
            async deleteByDocumentVersion() {
              await single.query("SELECT 1");
              cleanupConnected = true;
            },
          },
        };
        const draft = await createDocument(
          context("staff"),
          makeInput({ title: "Revoke pool release" }),
          services,
        );
        const indexed = await indexDocumentVersion(
          context("staff"),
          draft.versionId,
          services,
        );
        const published = await publishDocumentVersion(
          context("staff"),
          draft.versionId,
          indexed.revision,
          services,
        );
        await revokeDocumentVersion(
          context("staff"),
          draft.versionId,
          published.revision,
          services,
        );
        assert.equal(cleanupConnected, true);
      } finally {
        await single.end();
      }
    },
  );
  await t.test(
    "new version copies caller bytes before storage I/O",
    async () => {
      const title = "Immutable caller bytes";
      const parent = await createDocument(
        context("staff"),
        makeInput({ title }),
        { pool: runtime, storage },
      );
      const bytes = new TextEncoder().encode("Original bytes");
      const original = new Uint8Array(bytes);
      let releaseWrite!: () => void;
      let notifyWrite!: () => void;
      const started = new Promise<void>((resolve) => {
        notifyWrite = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      const pending = createDocumentVersion(
        context("staff"),
        parent.documentId,
        makeInput({
          title,
          file: { name: "file.txt", mediaType: "text/plain", bytes },
        }),
        {
          pool: runtime,
          storage: {
            ...storage,
            async write(value) {
              notifyWrite();
              await resume;
              return storage.write(value);
            },
          },
        },
      );
      await started;
      bytes.fill(65);
      releaseWrite();
      const result = await pending;
      assert.equal(
        result.sha256,
        createHash("sha256").update(original).digest("hex"),
      );
      const row = await runtime.query<{ storage_key: string }>(
        "SELECT storage_key FROM public.document_versions WHERE id=$1",
        [result.versionId],
      );
      assert.deepEqual(await storage.read(row.rows[0].storage_key), original);
    },
  );
});
