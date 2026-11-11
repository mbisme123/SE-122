import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { validateLabUrls, provisionLab } from "../../scripts/provision-lab.ts";
import { migrate } from "../../scripts/migrate.ts";
import {
  createDocument,
  createDocumentVersion,
} from "../../src/server/knowledge-base.ts";
import { createFileDocumentStorage } from "../../src/server/private-document-storage.ts";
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
        createDocumentVersion(
          context("student"),
          randomUUID(),
          makeInput(),
          { pool: runtime, storage },
        ),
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
        createDocumentVersion(
          context("staff"),
          "not-a-uuid",
          makeInput(),
          { pool: runtime, storage },
        ),
        { code: "INVALID_DOCUMENT" },
      );
      await assert.rejects(
        createDocumentVersion(
          context("staff"),
          randomUUID(),
          makeInput(),
          { pool: runtime, storage },
        ),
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
          createDocumentVersion(
            context("staff"),
            parentDoc.documentId,
            input,
            { pool: runtime, storage },
          ),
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
              if (typeof sql === "string" && sql.includes("INSERT INTO public.document_versions")) {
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
        /Simulated database failure/,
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
            bytes: new TextEncoder().encode(`Nội dung concurrent upload ${num}`),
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
});
