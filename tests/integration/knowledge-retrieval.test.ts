import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { extractDocument } from "../../src/modules/knowledge/infrastructure/document-extraction.ts";
import { createFileDocumentStorage } from "../../src/modules/knowledge/infrastructure/file-storage.ts";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import {
  createDocument,
  indexDocumentVersion,
  publishDocumentVersion,
  readSource,
  retrieveSources,
  revokeDocumentVersion,
  type KnowledgeServices,
} from "../../src/server/composition/knowledge.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";

test("retrieval and source read recheck authoritative state, access and time", async (t) => {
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
  const root = await mkdtemp(join(tmpdir(), "doan2-retrieval-"));
  const storage = createFileDocumentStorage(root);
  const issuer = `https://retrieval-test.invalid/${randomUUID()}`;
  const now = new Date("2026-11-10T12:00:00.000Z");
  let candidates: { chunkId: string; distance: number }[] = [];
  let filters: readonly string[] = [];
  let embeddingInput: readonly string[] = [];
  const services: KnowledgeServices = {
    pool,
    storage,
    permits: new IndexingPermitPool(),
    extract: extractDocument,
    now: () => now,
    embeddings: {
      modelId: "test",
      dimensions: 1024,
      async embed(input) {
        embeddingInput = input;
        return input.map(() => [1, ...Array(1023).fill(0)]);
      },
    },
    vectors: {
      async health() {
        return { heartbeat: 1, serverVersion: "1.0.0" };
      },
      async upsert() {},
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
      async query(input) {
        filters = input.accessLevels;
        return candidates;
      },
    },
  };
  t.after(async () => {
    await admin.query(
      "DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1))",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.document_versions WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.documents WHERE created_by IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await Promise.all([
      admin.end(),
      pool.end(),
      rm(root, { recursive: true, force: true }),
    ]);
  });
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);
  const users = await admin.query<{ id: string; role: "staff" | "student" }>(
    "INSERT INTO public.users (issuer, subject, display_name, role, created_at) VALUES ($1,'staff','Staff','staff',$2),($1,'student','Student','student',$2) RETURNING id, role",
    [issuer, now],
  );
  const ctx = (role: "staff" | "student"): RequestContext => ({
    actor: { id: users.rows.find((row) => row.role === role)!.id, role },
    requestId: randomUUID(),
    sessionBindingHash: "b".repeat(64),
    now,
  });
  const input = (
    accessLevel: "public" | "staff",
    effectiveFrom: string | null,
    effectiveTo: string | null,
  ) => ({
    title: `Title ${randomUUID()}`,
    sourceUrl: "https://example.edu.vn/source",
    accessLevel,
    effectiveFrom,
    effectiveTo,
    file: {
      name: "file.txt",
      mediaType: "text/plain" as const,
      bytes: new TextEncoder().encode("Verified content"),
    },
  });
  async function publish(
    access: "public" | "staff",
    from: string | null,
    to: string | null,
  ) {
    const draft = await createDocument(
      ctx("staff"),
      input("public", from, to),
      services,
    );
    const indexed = await indexDocumentVersion(
      ctx("staff"),
      draft.versionId,
      services,
    );
    const published = await publishDocumentVersion(
      ctx("staff"),
      draft.versionId,
      indexed.revision,
      services,
    );
    // Simulate a pre-migration staff version without sending staff data externally.
    if (access === "staff")
      await admin.query(
        "UPDATE public.document_versions SET access_level='staff' WHERE id=$1",
        [draft.versionId],
      );
    const row = await pool.query<{ id: string }>(
      "SELECT id FROM public.chunks WHERE document_version_id=$1",
      [draft.versionId],
    );
    return { published, chunkId: row.rows[0].id };
  }
  const pub = await publish(
    "public",
    now.toISOString(),
    new Date(now.getTime() + 1000).toISOString(),
  );
  const staff = await publish("staff", null, null);
  const draft = await createDocument(
    ctx("staff"),
    input("public", null, null),
    services,
  );
  const indexed = await indexDocumentVersion(
    ctx("staff"),
    draft.versionId,
    services,
  );
  const draftChunk = (
    await pool.query<{ id: string }>(
      "SELECT id FROM public.chunks WHERE document_version_id=$1",
      [indexed.versionId],
    )
  ).rows[0].id;
  candidates = [
    { chunkId: staff.chunkId, distance: 0.2 },
    { chunkId: pub.chunkId, distance: 0.1 },
    { chunkId: draftChunk, distance: 0 },
    { chunkId: randomUUID(), distance: 0 },
  ];
  const result = await retrieveSources(
    ctx("student"),
    "  ho\u0300a   bình  ",
    now,
    services,
  );
  assert.deepEqual(embeddingInput, [
    "task: question answering | query: hòa bình",
  ]);
  assert.deepEqual(filters, ["public"]);
  assert.deepEqual(
    result.map((row) => row.chunkId),
    [pub.chunkId],
  );
  assert.equal(result[0].text, "Verified content");
  assert.equal(result[0].score, 0.9);
  await t.test(
    "follow-up rechecks earlier citations even outside vector results",
    async () => {
      const saved = candidates;
      candidates = [];
      try {
        const policy = {
          externalPublicOnly: true,
          priorChunkIds: [pub.chunkId, staff.chunkId],
        };
        const current = await retrieveSources(
          ctx("staff"),
          "next",
          now,
          services,
          policy,
        );
        assert.deepEqual(
          current.map((row) => row.chunkId),
          [pub.chunkId],
        );
        const expired = await retrieveSources(
          ctx("staff"),
          "next",
          new Date(now.getTime() + 1000),
          services,
          policy,
        );
        assert.deepEqual(expired, []);
      } finally {
        candidates = saved;
      }
    },
  );
  assert.equal(
    (
      await retrieveSources(
        ctx("student"),
        "x",
        new Date(now.getTime() - 1),
        services,
      )
    ).length,
    0,
  );
  assert.equal(
    (
      await retrieveSources(
        ctx("student"),
        "x",
        new Date(now.getTime() + 1000),
        services,
      )
    ).length,
    0,
  );
  const staffResults = await retrieveSources(ctx("staff"), "x", now, services);
  assert.deepEqual(
    staffResults.map((row) => row.accessLevel),
    ["public", "staff"],
  );
  assert.deepEqual(filters, ["public", "staff"]);
  assert.equal(
    (await retrieveSources(ctx("staff"), "😀".repeat(4000), now, services))
      .length,
    2,
  );
  await assert.rejects(
    retrieveSources(ctx("staff"), "😀".repeat(4001), now, services),
    { code: "INVALID_QUERY" },
  );
  const publicResults = await retrieveSources(
    ctx("staff"),
    "query",
    now,
    services,
    {
      externalPublicOnly: true,
    },
  );
  assert.deepEqual(filters, ["public"]);
  assert.deepEqual(
    publicResults.map((row) => row.accessLevel),
    ["public"],
  );
  assert.deepEqual(
    publicResults.map((row) => row.chunkId),
    [pub.chunkId],
  );
  const source = await readSource(
    ctx("student"),
    pub.published.versionId,
    undefined,
    services,
  );
  assert.equal(new TextDecoder().decode(source.bytes), "Verified content");
  assert.equal(source.mediaType, "text/plain; charset=utf-8");
  await assert.rejects(
    readSource(ctx("student"), staff.published.versionId, undefined, services),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(
    readSource(ctx("student"), pub.published.versionId, 1, services),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(
    readSource(
      { ...ctx("student"), now: new Date(now.getTime() + 1000) },
      pub.published.versionId,
      undefined,
      services,
    ),
    { code: "NOT_FOUND" },
  );
  await assert.rejects(retrieveSources(ctx("student"), " ", now, services), {
    code: "INVALID_QUERY",
  });

  await t.test(
    "source integrity errors never expose storage details",
    async () => {
      for (const read of [
        async () => {
          throw new Error("private-path-secret");
        },
        async () => new TextEncoder().encode("modified content"),
      ]) {
        await assert.rejects(
          readSource(ctx("student"), pub.published.versionId, undefined, {
            ...services,
            storage: { ...storage, read },
          }),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal((error as { code?: string }).code, "SOURCE_INTEGRITY");
            assert.doesNotMatch(
              error.message,
              /private-path-secret|modified content/,
            );
            return true;
          },
        );
      }
      source.bytes.fill(0);
      assert.equal(
        new TextDecoder().decode(
          (
            await readSource(
              ctx("student"),
              pub.published.versionId,
              undefined,
              services,
            )
          ).bytes,
        ),
        "Verified content",
      );
    },
  );

  await t.test(
    "dependency failures are safe and empty candidates skip database",
    async () => {
      for (const failing of [
        {
          ...services,
          embeddings: {
            ...services.embeddings,
            async embed() {
              throw new Error("private-provider-url");
            },
          },
        },
        {
          ...services,
          vectors: {
            ...services.vectors,
            async query() {
              throw new Error("private-vector-url");
            },
          },
        },
      ]) {
        await assert.rejects(
          retrieveSources(ctx("student"), "query", now, failing),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal(
              (error as { code?: string }).code,
              "DEPENDENCY_UNAVAILABLE",
            );
            assert.doesNotMatch(error.message, /private-/);
            return true;
          },
        );
      }
      candidates = [];
      const noDatabase = {
        ...services,
        pool: {
          query() {
            throw new Error("unexpected database access");
          },
        } as unknown as Pool,
      };
      assert.deepEqual(
        await retrieveSources(ctx("student"), "query", now, noDatabase),
        [],
      );
    },
  );

  await t.test(
    "candidate filtering and ranking never trust vector text",
    async () => {
      const rows = await pool.query<{ id: string }>(
        `INSERT INTO public.chunks (document_version_id, chunk_index, text, page, sha256)
      SELECT $1, n, 'DB text ' || n, NULL, repeat('a', 64) FROM generate_series(1, 7) n RETURNING id`,
        [pub.published.versionId],
      );
      candidates = rows.rows.map((row) => ({
        chunkId: row.id,
        distance: 0.25,
        text: "forged vector text",
      }));
      candidates.push({ chunkId: "not-a-uuid", distance: 0 });
      const retrieved = await retrieveSources(
        ctx("student"),
        "query",
        now,
        services,
      );
      assert.equal(retrieved.length, 6);
      assert.deepEqual(
        retrieved.map((row) => row.chunkId),
        rows.rows
          .map((row) => row.id)
          .sort()
          .slice(0, 6),
      );
      assert.ok(
        retrieved.every(
          (row) => row.text.startsWith("DB text ") && row.score === 0.75,
        ),
      );
    },
  );

  await t.test("UUID case does not alter the score", async () => {
    candidates = [{ chunkId: pub.chunkId.toUpperCase(), distance: 0.25 }];
    const rows = await retrieveSources(ctx("student"), "query", now, services);
    assert.equal(rows[0]?.score, 0.75);
  });

  await t.test(
    "duplicate candidates cannot duplicate citations or lower the best score",
    async () => {
      candidates = [
        { chunkId: pub.chunkId, distance: 0.75 },
        { chunkId: pub.chunkId.toUpperCase(), distance: 0.1 },
        { chunkId: pub.chunkId, distance: 0.5 },
      ];
      const rows = await retrieveSources(
        ctx("student"),
        "query",
        now,
        services,
      );
      assert.equal(rows.length, 1);
      assert.equal(rows[0].chunkId, pub.chunkId);
      assert.equal(rows[0].score, 0.9);
    },
  );

  await t.test(
    "non-finite distances are excluded and finite scores stay within zero and one",
    async () => {
      for (const distance of [NaN, Infinity, -Infinity]) {
        candidates = [{ chunkId: pub.chunkId, distance }];
        assert.deepEqual(
          await retrieveSources(ctx("student"), "query", now, services),
          [],
        );
      }
      for (const [distance, expected] of [
        [-0.2, 1],
        [2, 0],
      ]) {
        candidates = [{ chunkId: pub.chunkId, distance }];
        const rows = await retrieveSources(
          ctx("student"),
          "query",
          now,
          services,
        );
        assert.equal(rows.length, 1);
        assert.equal(rows[0].score, expected);
      }
    },
  );

  await t.test(
    "retrieval never expands beyond sixty vector candidates",
    async () => {
      candidates = Array.from({ length: 60 }, () => ({
        chunkId: randomUUID(),
        distance: 0,
      }));
      candidates.push({ chunkId: pub.chunkId, distance: 0 });
      assert.deepEqual(
        await retrieveSources(ctx("student"), "query", now, services),
        [],
      );
      candidates[59] = { chunkId: pub.chunkId, distance: 0 };
      assert.deepEqual(
        (await retrieveSources(ctx("student"), "query", now, services)).map(
          (row) => row.chunkId,
        ),
        [pub.chunkId],
      );
    },
  );

  await t.test(
    "a public candidate changed to staff during vector search is rechecked in PostgreSQL",
    async () => {
      const restricted = await publish("public", null, null);
      const raced = {
        ...services,
        vectors: {
          ...services.vectors,
          async query() {
            await admin.query(
              "UPDATE public.document_versions SET access_level='staff' WHERE id=$1",
              [restricted.published.versionId],
            );
            return [{ chunkId: restricted.chunkId, distance: 0 }];
          },
        },
      };
      assert.deepEqual(
        await retrieveSources(ctx("student"), "query", now, raced),
        [],
      );
      assert.deepEqual(
        await retrieveSources(ctx("staff"), "query", now, raced, {
          externalPublicOnly: true,
        }),
        [],
      );
    },
  );

  await t.test(
    "revoked and unpublished sources are rejected before storage access",
    async () => {
      const inaccessibleStorage = {
        ...storage,
        async read() {
          throw new Error("must not read storage");
        },
      };
      for (const versionId of [
        draft.versionId,
        randomUUID(),
        staff.published.versionId,
      ]) {
        await assert.rejects(
          readSource(ctx("student"), versionId, undefined, {
            ...services,
            storage: inaccessibleStorage,
          }),
          { code: "NOT_FOUND" },
        );
      }
      let releaseRead!: () => void;
      let readStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        readStarted = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      const pendingRead = readSource(
        ctx("student"),
        pub.published.versionId,
        undefined,
        {
          ...services,
          storage: {
            ...storage,
            async read(key) {
              readStarted();
              await resume;
              return storage.read(key);
            },
          },
        },
      );
      await started;
      await revokeDocumentVersion(
        ctx("staff"),
        pub.published.versionId,
        pub.published.revision,
        services,
      );
      releaseRead();
      await assert.rejects(pendingRead, { code: "NOT_FOUND" });
      candidates = [{ chunkId: pub.chunkId, distance: 0 }];
      assert.deepEqual(
        await retrieveSources(ctx("student"), "query", now, services),
        [],
      );
      await assert.rejects(
        readSource(ctx("student"), pub.published.versionId, undefined, {
          ...services,
          storage: inaccessibleStorage,
        }),
        { code: "NOT_FOUND" },
      );
    },
  );
});

test("PDF page hints are validated without changing source bytes", async () => {
  const now = new Date();
  const versionId = randomUUID();
  const bytes = new TextEncoder().encode("%PDF-test");
  const row = {
    versionId,
    documentId: randomUUID(),
    title: "PDF",
    status: "published",
    accessLevel: "public",
    effectiveFrom: null,
    effectiveTo: null,
    mediaType: "application/pdf",
    byteLength: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    storageKey: randomUUID(),
    pageCount: 2,
    revision: 3,
  };
  let reads = 0;
  const services = {
    pool: {
      async query() {
        return { rows: [row] };
      },
    },
    storage: {
      async read() {
        reads++;
        return bytes;
      },
    },
  } as unknown as KnowledgeServices;
  const ctx: RequestContext = {
    actor: { id: randomUUID(), role: "student" },
    sessionBindingHash: "b".repeat(64),
    requestId: randomUUID(),
    now,
  };
  assert.deepEqual(
    (await readSource(ctx, versionId, 2, services)).bytes,
    bytes,
  );
  for (const page of [0, 3, 1.5])
    await assert.rejects(readSource(ctx, versionId, page, services), {
      code: "NOT_FOUND",
    });
  assert.equal(reads, 1);
});
