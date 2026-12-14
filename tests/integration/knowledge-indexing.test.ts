import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { ChromaClient } from "chromadb";
import { validateLabUrls, provisionLab } from "../../scripts/provision-lab.ts";
import { migrate } from "../../scripts/migrate.ts";
import { getVectorIndex } from "../../src/modules/knowledge/infrastructure/chroma-vector-index.ts";
import {
  DocumentExtractionError,
  extractDocument,
} from "../../src/modules/knowledge/infrastructure/document-extraction.ts";
import { createFileDocumentStorage } from "../../src/modules/knowledge/infrastructure/file-storage.ts";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import {
  createDocument,
  indexDocumentVersion,
} from "../../src/server/composition/knowledge.ts";
import { closePool } from "../../src/server/db/pool.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";

test("indexes a draft with stable chunk IDs and bounded capacity", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  const root = await mkdtemp(join(tmpdir(), "doan2-t05-index-"));
  const issuer = `https://index-test.invalid/${randomUUID()}`;
  const name = `test-${randomUUID()}`;
  const url = new URL(process.env.CHROMA_URL ?? "http://127.0.0.1:8000");
  const chroma = new ChromaClient({
    host: url.hostname,
    port: Number(url.port || 80),
  });
  const storage = createFileDocumentStorage(root);
  const permits = new IndexingPermitPool();
  t.after(async () => {
    await chroma.deleteCollection({ name }).catch(() => {});
    await admin.query(
      "DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1))",
      [issuer],
    );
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
      pool.end(),
      rm(root, { recursive: true, force: true }),
    ]);
  });
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);
  const now = new Date();
  const user = await admin.query<{ id: string }>(
    "INSERT INTO public.users (issuer, subject, display_name, role, created_at) VALUES ($1, 'staff', 'Index staff', 'staff', $2) RETURNING id",
    [issuer, now],
  );
  const ctx: RequestContext = {
    actor: { id: user.rows[0].id, role: "staff" },
    sessionBindingHash: "a".repeat(64),
    requestId: randomUUID(),
    now,
  };
  const services = {
    pool,
    storage,
    extract: extractDocument,
    permits,
    vectors: getVectorIndex({
      CHROMA_URL: url.origin,
      CHROMA_COLLECTION: name,
    }),
    embeddings: {
      modelId: "test-model",
      dimensions: 1024,
      async embed(texts: readonly string[]) {
        return texts.map(() => [1, ...Array(1023).fill(0)]);
      },
    },
    now: () => new Date(),
  };
  const draft = await createDocument(
    ctx,
    {
      title: "Index test",
      sourceUrl: "https://example.edu.vn/doc",
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      file: {
        name: "doc.txt",
        mediaType: "text/plain",
        bytes: new TextEncoder().encode("Nội dung học vụ"),
      },
    },
    { pool, storage },
  );
  await assert.rejects(
    indexDocumentVersion(
      { ...ctx, actor: { ...ctx.actor, role: "student" } },
      draft.versionId,
      services,
    ),
    { code: "FORBIDDEN" },
  );
  const held = Array.from({ length: 4 }, () => permits.tryAcquire()!);
  await assert.rejects(indexDocumentVersion(ctx, draft.versionId, services), {
    code: "INDEX_CAPACITY",
  });
  held.forEach((release) => release());
  await t.test(
    "UUID case does not bypass the index lock even when source extraction fails",
    async () => {
      const blocker = await admin.connect();
      try {
        await blocker.query(
          "SELECT pg_advisory_lock(hashtextextended($1, 0))",
          [draft.versionId],
        );
        await assert.rejects(
          indexDocumentVersion(ctx, draft.versionId.toUpperCase(), {
            ...services,
            storage: {
              ...storage,
              async read() {
                throw new Error("source unavailable");
              },
            },
          }),
          { code: "INDEX_BUSY" },
        );
        const row = await pool.query(
          "SELECT status, revision, failure_code FROM public.document_versions WHERE id=$1",
          [draft.versionId],
        );
        assert.deepEqual(row.rows[0], {
          status: "draft",
          revision: 0,
          failure_code: null,
        });
        assert.equal(permits.active, 0);
      } finally {
        await blocker.query(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
          [draft.versionId],
        );
        blocker.release();
      }
    },
  );
  await t.test(
    "an uncooperative embedding request is bounded and releases resources",
    async () => {
      const singlePool = new Pool({
        connectionString: runtimeUrl,
        max: 1,
        connectionTimeoutMillis: 1000,
      });
      const savedTimeout = AbortSignal.timeout;
      try {
        AbortSignal.timeout = (milliseconds: number) =>
          savedTimeout(milliseconds >= 15_000 ? 80 : milliseconds);
        const started = Date.now();
        await assert.rejects(
          indexDocumentVersion(ctx, draft.versionId, {
            ...services,
            pool: singlePool,
            embeddings: {
              ...services.embeddings,
              async embed() {
                await new Promise((resolve) => setTimeout(resolve, 650));
                return [[1, ...Array(1023).fill(0)]];
              },
            },
          }),
          { code: "DEPENDENCY_UNAVAILABLE" },
        );
        assert.ok(
          Date.now() - started < 550,
          "embedding timeout and failure persistence must not wait for the provider or another pool connection",
        );
        assert.equal(permits.active, 0);
        const check = await singlePool.query<{ locked: boolean }>(
          "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
          [draft.versionId],
        );
        assert.equal(check.rows[0].locked, true);
        await singlePool.query(
          "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
          [draft.versionId],
        );
      } finally {
        AbortSignal.timeout = savedTimeout;
        await singlePool.end();
      }
    },
  );
  await t.test(
    "rejects embedding providers declaring the wrong dimension",
    async () => {
      await assert.rejects(
        indexDocumentVersion(ctx, draft.versionId, {
          ...services,
          embeddings: { ...services.embeddings, dimensions: 768 },
        }),
        { code: "DEPENDENCY_UNAVAILABLE" },
      );
      const row = await pool.query(
        "SELECT status, failure_code FROM public.document_versions WHERE id=$1",
        [draft.versionId],
      );
      assert.deepEqual(row.rows[0], {
        status: "failed",
        failure_code: "EMBEDDING_UNAVAILABLE",
      });
    },
  );
  let failedChunkIds: unknown[] = [];
  await t.test(
    "partial upsert marks failure and removes partial vectors",
    async () => {
      const before = await pool.query(
        "SELECT revision FROM public.document_versions WHERE id=$1",
        [draft.versionId],
      );
      await assert.rejects(
        indexDocumentVersion(ctx, draft.versionId, {
          ...services,
          vectors: {
            ...services.vectors,
            async upsert(records, signal) {
              await services.vectors.upsert(records, signal);
              throw new Error("simulated failure after upsert");
            },
          },
        }),
        { code: "DEPENDENCY_UNAVAILABLE" },
      );
      const row = await pool.query(
        "SELECT status, revision, failure_code FROM public.document_versions WHERE id=$1",
        [draft.versionId],
      );
      assert.deepEqual(row.rows[0], {
        status: "failed",
        revision: before.rows[0].revision + 1,
        failure_code: "VECTOR_INDEX_UNAVAILABLE",
      });
      failedChunkIds = (
        await pool.query(
          "SELECT id FROM public.chunks WHERE document_version_id=$1 ORDER BY chunk_index",
          [draft.versionId],
        )
      ).rows;
      assert.equal(failedChunkIds.length, 1);
      assert.equal(await (await chroma.getCollection({ name })).count(), 0);
    },
  );
  const indexed = await indexDocumentVersion(ctx, draft.versionId, services);
  assert.equal(indexed.status, "indexed");
  const rows = await pool.query(
    "SELECT id FROM public.chunks WHERE document_version_id = $1 ORDER BY chunk_index",
    [draft.versionId],
  );
  assert.equal(rows.rowCount, 1);
  assert.deepEqual(rows.rows, failedChunkIds);
  assert.equal(await (await chroma.getCollection({ name })).count(), 1);
  assert.equal(
    (await indexDocumentVersion(ctx, draft.versionId, services)).revision,
    indexed.revision,
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT id FROM public.chunks WHERE document_version_id = $1 ORDER BY chunk_index",
        [draft.versionId],
      )
    ).rows,
    rows.rows,
  );
  assert.equal(permits.active, 0);
  await t.test(
    "production no-op does not require indexing configuration",
    async () => {
      const oldEnv = {
        DATABASE_URL: process.env.DATABASE_URL,
        DOCUMENT_STORAGE_ROOT: process.env.DOCUMENT_STORAGE_ROOT,
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
        CHROMA_URL: process.env.CHROMA_URL,
      };
      try {
        process.env.DATABASE_URL = runtimeUrl;
        delete process.env.DOCUMENT_STORAGE_ROOT;
        delete process.env.OPENAI_API_KEY;
        delete process.env.CHROMA_URL;
        await closePool();
        assert.equal(
          (await indexDocumentVersion(ctx, draft.versionId)).status,
          "indexed",
        );
      } finally {
        await closePool();
        for (const [key, value] of Object.entries(oldEnv)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    },
  );
  for (const failureMode of ["error", "false"] as const) {
    await t.test(
      `destroys the database connection when unlock returns ${failureMode}`,
      async () => {
        const pending = await createDocument(
          ctx,
          {
            title: "Unlock failure",
            sourceUrl: "https://example.edu.vn/doc",
            accessLevel: "public",
            effectiveFrom: null,
            effectiveTo: null,
            file: {
              name: "unlock.txt",
              mediaType: "text/plain",
              bytes: new TextEncoder().encode("Unlock test"),
            },
          },
          { pool, storage },
        );
        let destroyed = false;
        const wrappedPool = new Proxy(pool, {
          get(target, property) {
            if (property === "connect")
              return async () => {
                const connection = await target.connect();
                const query = connection.query;
                const release = connection.release.bind(connection);
                connection.query = ((sql: string, ...args: unknown[]) => {
                  if (
                    typeof sql === "string" &&
                    sql.includes("pg_advisory_unlock")
                  ) {
                    return failureMode === "error"
                      ? Promise.reject(new Error("simulated unlock error"))
                      : Promise.resolve({ rows: [{ unlocked: false }] });
                  }
                  return Reflect.apply(query, connection, [sql, ...args]);
                }) as typeof connection.query;
                connection.release = (error?: Error | boolean) => {
                  destroyed = error === true;
                  release(error);
                };
                return connection;
              };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        await indexDocumentVersion(ctx, pending.versionId, {
          ...services,
          pool: wrappedPool,
        });
        assert.equal(
          destroyed,
          true,
          "a connection with an uncertain lock must be destroyed",
        );
        const probe = await admin.connect();
        try {
          const attempt = await probe.query<{ locked: boolean }>(
            "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
            [pending.versionId],
          );
          assert.equal(attempt.rows[0].locked, true);
          await probe.query(
            "SELECT pg_advisory_unlock(hashtextextended($1, 0))",
            [pending.versionId],
          );
        } finally {
          probe.release();
        }
      },
    );
  }
  const newDraft = async () =>
    createDocument(
      ctx,
      {
        title: "Failure probe",
        sourceUrl: "https://example.edu.vn/probe",
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        file: {
          name: "probe.txt",
          mediaType: "text/plain",
          bytes: new TextEncoder().encode("Failure probe data"),
        },
      },
      { pool, storage },
    );
  const assertReleased = async (versionId: string) => {
    assert.equal(permits.active, 0);
    const probe = await pool.connect();
    try {
      const result = await probe.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
        [versionId],
      );
      assert.equal(result.rows[0].locked, true);
      await probe.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
        versionId,
      ]);
    } finally {
      probe.release();
    }
  };
  const assertFailure = async (versionId: string, code: string) => {
    const result = await pool.query(
      "SELECT status, revision, failure_code FROM public.document_versions WHERE id=$1",
      [versionId],
    );
    assert.deepEqual(result.rows[0], {
      status: "failed",
      revision: 1,
      failure_code: code,
    });
    await assertReleased(versionId);
  };
  for (const mode of ["length", "checksum"] as const) {
    await t.test(
      `source ${mode} mismatch persists only SOURCE_INTEGRITY`,
      async () => {
        const pending = await newDraft();
        await assert.rejects(
          indexDocumentVersion(ctx, pending.versionId, {
            ...services,
            storage: {
              ...storage,
              async read(key) {
                const bytes = await storage.read(key);
                if (mode === "length") return bytes.subarray(1);
                const copy = new Uint8Array(bytes);
                copy[0] ^= 1;
                return copy;
              },
            },
          }),
          { code: "SOURCE_INTEGRITY" },
        );
        await assertFailure(pending.versionId, "SOURCE_INTEGRITY");
      },
    );
  }
  await t.test("extraction failure records the safe parser code", async () => {
    const pending = await newDraft();
    await assert.rejects(
      indexDocumentVersion(ctx, pending.versionId, {
        ...services,
        async extract() {
          throw new DocumentExtractionError("NO_TEXT");
        },
      }),
      { code: "INVALID_DOCUMENT" },
    );
    await assertFailure(pending.versionId, "NO_TEXT");
  });
  for (const mode of ["count", "dimensions"] as const) {
    await t.test(`embedding ${mode} mismatch records failure`, async () => {
      const pending = await newDraft();
      await assert.rejects(
        indexDocumentVersion(ctx, pending.versionId, {
          ...services,
          embeddings: {
            ...services.embeddings,
            async embed() {
              return mode === "count" ? [] : [[1]];
            },
          },
        }),
        { code: "DEPENDENCY_UNAVAILABLE" },
      );
      await assertFailure(pending.versionId, "EMBEDDING_UNAVAILABLE");
    });
  }
  await t.test(
    "concurrent revision change is not overwritten by indexing",
    async () => {
      const pending = await newDraft();
      await assert.rejects(
        indexDocumentVersion(ctx, pending.versionId, {
          ...services,
          embeddings: {
            ...services.embeddings,
            async embed(texts) {
              await admin.query(
                "UPDATE public.document_versions SET revision=revision+1 WHERE id=$1",
                [pending.versionId],
              );
              return services.embeddings.embed(texts);
            },
          },
        }),
        { code: "REVISION_CONFLICT" },
      );
      const state = await pool.query(
        "SELECT status, revision, failure_code FROM public.document_versions WHERE id=$1",
        [pending.versionId],
      );
      assert.deepEqual(state.rows[0], {
        status: "draft",
        revision: 1,
        failure_code: null,
      });
      const collection = await chroma.getCollection({ name });
      assert.equal(
        (
          await collection.get({
            where: { documentVersionId: pending.versionId },
          })
        ).ids.length,
        0,
      );
      await assertReleased(pending.versionId);
    },
  );
  await t.test(
    "vector abort records failure and releases resources",
    async () => {
      const pending = await newDraft();
      const savedTimeout = AbortSignal.timeout;
      try {
        AbortSignal.timeout = (milliseconds: number) =>
          savedTimeout(milliseconds >= 40_000 ? 100 : milliseconds);
        await assert.rejects(
          indexDocumentVersion(ctx, pending.versionId, {
            ...services,
            vectors: {
              ...services.vectors,
              async upsert(_records, signal) {
                await new Promise<never>((_resolve, reject) => {
                  if (signal?.aborted) return reject(new Error("aborted"));
                  signal?.addEventListener(
                    "abort",
                    () => reject(new Error("aborted")),
                    { once: true },
                  );
                });
              },
            },
          }),
          { code: "DEPENDENCY_UNAVAILABLE" },
        );
        await assertFailure(pending.versionId, "VECTOR_INDEX_UNAVAILABLE");
      } finally {
        AbortSignal.timeout = savedTimeout;
      }
    },
  );
  await t.test(
    "failure persistence database error never leaks raw details",
    async () => {
      const pending = await newDraft();
      const isolatedPool = new Pool({ connectionString: runtimeUrl });
      t.after(() => isolatedPool.end());
      const wrappedPool = new Proxy(isolatedPool, {
        get(target, property) {
          if (property === "connect")
            return async () => {
              const connection = await target.connect();
              const query = connection.query;
              connection.query = ((sql: string, ...args: unknown[]) => {
                if (
                  typeof sql === "string" &&
                  sql.includes("SET status='failed'")
                )
                  return Promise.reject(new Error("private database details"));
                return Reflect.apply(query, connection, [sql, ...args]);
              }) as typeof connection.query;
              return connection;
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await assert.rejects(
        indexDocumentVersion(ctx, pending.versionId, {
          ...services,
          pool: wrappedPool,
          async extract() {
            throw new DocumentExtractionError("NO_TEXT");
          },
        }),
        { code: "DEPENDENCY_UNAVAILABLE", message: "Dependency unavailable" },
      );
      await assertReleased(pending.versionId);
    },
  );
  await t.test(
    "uncertain successful commit retains vectors and reports a safe error",
    async () => {
      const pending = await newDraft();
      const isolatedPool = new Pool({ connectionString: runtimeUrl });
      t.after(() => isolatedPool.end());
      const wrappedPool = new Proxy(isolatedPool, {
        get(target, property) {
          if (property === "connect")
            return async () => {
              const connection = await target.connect();
              const query = connection.query;
              let finalUpdate = false;
              connection.query = (async (sql: string, ...args: unknown[]) => {
                if (
                  typeof sql === "string" &&
                  sql.includes("SET status='indexed'")
                )
                  finalUpdate = true;
                const result = await Reflect.apply(query, connection, [
                  sql,
                  ...args,
                ]);
                if (sql === "COMMIT" && finalUpdate)
                  throw new Error("commit acknowledgement lost");
                return result;
              }) as typeof connection.query;
              return connection;
            };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      await assert.rejects(
        indexDocumentVersion(ctx, pending.versionId, {
          ...services,
          pool: wrappedPool,
        }),
        { code: "DEPENDENCY_UNAVAILABLE", message: "Dependency unavailable" },
      );
      const state = await pool.query(
        "SELECT status, revision FROM public.document_versions WHERE id=$1",
        [pending.versionId],
      );
      assert.deepEqual(state.rows[0], { status: "indexed", revision: 1 });
      const collection = await chroma.getCollection({ name });
      assert.equal(
        (
          await collection.get({
            where: { documentVersionId: pending.versionId },
          })
        ).ids.length,
        1,
      );
      await assertReleased(pending.versionId);
    },
  );
  for (const changed of ["text", "page"] as const) {
    await t.test(
      `manifest detects concurrent ${changed} modification`,
      async () => {
        const pending = await newDraft();
        await assert.rejects(
          indexDocumentVersion(ctx, pending.versionId, {
            ...services,
            embeddings: {
              ...services.embeddings,
              async embed(texts) {
                await admin.query(
                  changed === "text"
                    ? "UPDATE public.chunks SET text='tampered' WHERE document_version_id=$1"
                    : "UPDATE public.chunks SET page=1 WHERE document_version_id=$1",
                  [pending.versionId],
                );
                return services.embeddings.embed(texts);
              },
            },
          }),
          { code: "DEPENDENCY_UNAVAILABLE" },
        );
        await assertFailure(pending.versionId, "INDEX_INTEGRITY");
      },
    );
  }
  await t.test("already aborted embedding is never invoked", async () => {
    const pending = await newDraft();
    const savedTimeout = AbortSignal.timeout;
    let invoked = false;
    try {
      AbortSignal.timeout = (milliseconds: number) =>
        milliseconds === 15_000
          ? AbortSignal.abort()
          : savedTimeout(milliseconds);
      await assert.rejects(
        indexDocumentVersion(ctx, pending.versionId, {
          ...services,
          embeddings: {
            ...services.embeddings,
            async embed() {
              invoked = true;
              throw new Error("late rejection");
            },
          },
        }),
        { code: "DEPENDENCY_UNAVAILABLE" },
      );
      assert.equal(invoked, false);
      await assertFailure(pending.versionId, "EMBEDDING_UNAVAILABLE");
    } finally {
      AbortSignal.timeout = savedTimeout;
    }
  });
  await t.test(
    "embedding abort during invocation is observed immediately",
    async () => {
      const pending = await newDraft();
      const savedTimeout = AbortSignal.timeout;
      const controller = new AbortController();
      try {
        AbortSignal.timeout = (milliseconds: number) =>
          milliseconds === 15_000
            ? controller.signal
            : savedTimeout(milliseconds);
        const started = Date.now();
        await assert.rejects(
          indexDocumentVersion(ctx, pending.versionId, {
            ...services,
            embeddings: {
              ...services.embeddings,
              async embed() {
                controller.abort();
                await new Promise((resolve) => setTimeout(resolve, 500));
                return [[1, ...Array(1023).fill(0)]];
              },
            },
          }),
          { code: "DEPENDENCY_UNAVAILABLE" },
        );
        assert.ok(Date.now() - started < 400);
        await assertFailure(pending.versionId, "EMBEDDING_UNAVAILABLE");
      } finally {
        AbortSignal.timeout = savedTimeout;
      }
    },
  );
  await t.test(
    "vector configuration failure records a safe failure",
    async () => {
      const pending = await newDraft();
      await assert.rejects(
        indexDocumentVersion(ctx, pending.versionId, {
          ...services,
          get vectors(): typeof services.vectors {
            throw new Error("private vector URL");
          },
        }),
        { code: "DEPENDENCY_UNAVAILABLE", message: "Dependency unavailable" },
      );
      await assertFailure(pending.versionId, "VECTOR_INDEX_UNAVAILABLE");
    },
  );
  for (const operation of ["update", "delete", "insert"] as const) {
    await t.test(
      `final manifest blocks concurrent chunk ${operation} until commit`,
      async (subtest) => {
        const pending = await newDraft();
        const isolated = new Pool({ connectionString: runtimeUrl });
        subtest.after(() => isolated.end());
        let writer: Promise<unknown> | undefined;
        let finishedBeforeCommit = false;
        const wrappedPool = new Proxy(isolated, {
          get(target, property) {
            if (property === "connect")
              return async () => {
                const connection = await target.connect();
                const query = connection.query;
                connection.query = (async (sql: string, ...args: unknown[]) => {
                  const result = await Reflect.apply(query, connection, [
                    sql,
                    ...args,
                  ]);
                  if (
                    typeof sql === "string" &&
                    sql.includes(
                      'chunk_index AS "chunkIndex", sha256, text, page',
                    )
                  ) {
                    const mutation =
                      operation === "update"
                        ? "UPDATE public.chunks SET text='concurrent change' WHERE document_version_id=$1"
                        : operation === "delete"
                          ? "DELETE FROM public.chunks WHERE document_version_id=$1"
                          : "INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256) VALUES ($1,1,'inserted',NULL,repeat('a',64))";
                    let finished = false;
                    writer = pool
                      .query(mutation, [pending.versionId])
                      .then(() => {
                        finished = true;
                      });
                    await new Promise((resolve) => setTimeout(resolve, 150));
                    finishedBeforeCommit = finished;
                  }
                  return result;
                }) as typeof connection.query;
                return connection;
              };
            const value = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        assert.equal(
          (
            await indexDocumentVersion(ctx, pending.versionId, {
              ...services,
              pool: wrappedPool,
            })
          ).status,
          "indexed",
        );
        assert.ok(writer);
        await writer;
        assert.equal(finishedBeforeCommit, false);
        await assertReleased(pending.versionId);
      },
    );
  }
  await t.test("database waits respect the indexing deadline", async () => {
    const pending = await createDocument(
      ctx,
      {
        title: "Blocked index",
        sourceUrl: "https://example.edu.vn/doc",
        accessLevel: "public",
        effectiveFrom: null,
        effectiveTo: null,
        file: {
          name: "blocked.txt",
          mediaType: "text/plain",
          bytes: new TextEncoder().encode("Blocked text"),
        },
      },
      { pool, storage },
    );
    const blocker = await admin.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query(
        "SELECT id FROM public.document_versions WHERE id=$1 FOR UPDATE",
        [pending.versionId],
      );
      const unblock = setTimeout(() => {
        void blocker.query("ROLLBACK");
      }, 43_000);
      const started = Date.now();
      try {
        await assert.rejects(
          indexDocumentVersion(ctx, pending.versionId, services),
        );
        assert.ok(
          Date.now() - started < 42_000,
          "database statement timeout must end the blocked transaction",
        );
      } finally {
        clearTimeout(unblock);
      }
    } finally {
      await blocker.query("ROLLBACK").catch(() => {});
      blocker.release();
    }
  });
});
