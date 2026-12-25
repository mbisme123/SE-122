import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { ChromaClient } from "chromadb";
import { getVectorIndex } from "../../src/modules/knowledge/infrastructure/chroma-vector-index.ts";

test("vector configuration rejects missing and unsafe origins", () => {
  assert.throws(() => getVectorIndex({}), /CHROMA_URL is required/);
  for (const url of [
    "https://localhost:8000",
    "http://example.com:8000",
    "http://user:password@127.0.0.1:8000",
    "http://127.0.0.1:8000/path",
    "http://127.0.0.1:8000?secret=value",
    "http://127.0.0.1:8000#secret",
  ]) {
    assert.throws(
      () => getVectorIndex({ CHROMA_URL: url }),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(error.message, "Unsafe Chroma URL");
        return true;
      },
    );
  }
});

test("incompatible Chroma API is rejected before collection creation", async (t) => {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    paths.push(path);
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        path.includes("heartbeat") ? { "nanosecond heartbeat": 123 } : "0.2.0",
      ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const index = getVectorIndex({
    CHROMA_URL: `http://127.0.0.1:${address.port}`,
    CHROMA_COLLECTION: `test-${randomUUID()}`,
  });
  await assert.rejects(
    index.upsert([
      {
        chunkId: randomUUID(),
        documentVersionId: randomUUID(),
        accessLevel: "public",
        modelId: "gemini-embedding-2",
        dimensions: 1024,
        chunkIndex: 0,
        text: "test",
        page: null,
        sha256: "a".repeat(64),
        embedding: [1, ...Array(1023).fill(0)],
      },
    ]),
    { message: "VECTOR_INDEX_UNAVAILABLE" },
  );
  assert.ok(paths.some((path) => path.includes("version")));
  assert.ok(
    paths.every(
      (path) => path.includes("heartbeat") || path.includes("version"),
    ),
    `unexpected requests: ${paths.join(", ")}`,
  );
});

test("Chroma health aborts an unresponsive request without exposing URL", async (t) => {
  const server = createServer(() => {});
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const index = getVectorIndex({
    CHROMA_URL: `http://127.0.0.1:${address.port}`,
  });
  await assert.rejects(index.health(AbortSignal.timeout(50)), {
    message: "VECTOR_INDEX_UNAVAILABLE",
  });
  const start = Date.now();
  await assert.rejects(index.health(), { message: "VECTOR_INDEX_UNAVAILABLE" });
  assert.ok(Date.now() - start < 17_000);
});

test("existing non-cosine Chroma collection is never modified", async (t) => {
  const url = new URL(process.env.CHROMA_URL ?? "http://127.0.0.1:8000");
  const name = `test-${randomUUID()}`;
  const client = new ChromaClient({
    host: url.hostname,
    port: Number(url.port || 80),
  });
  t.after(async () => {
    await client.deleteCollection({ name }).catch(() => {});
  });
  const existing = await client.createCollection({
    name,
    configuration: { hnsw: { space: "l2" } },
    embeddingFunction: null,
  });
  const index = getVectorIndex({
    CHROMA_URL: url.origin,
    CHROMA_COLLECTION: name,
  });
  await assert.rejects(
    index.upsert([
      {
        chunkId: randomUUID(),
        documentVersionId: randomUUID(),
        accessLevel: "public",
        modelId: "gemini-embedding-2",
        dimensions: 1024,
        chunkIndex: 0,
        text: "test",
        page: null,
        sha256: "a".repeat(64),
        embedding: [1, ...Array(1023).fill(0)],
      },
    ]),
    { message: "VECTOR_INDEX_UNAVAILABLE" },
  );
  assert.equal(await existing.count(), 0);
});

test("vector configuration validates collection names and accepts loopback", () => {
  for (const name of ["ab", "UPPERCASE", "bad.name", "a".repeat(64)]) {
    assert.throws(() =>
      getVectorIndex({
        CHROMA_URL: "http://127.0.0.1:8000",
        CHROMA_COLLECTION: name,
      }),
    );
  }
  for (const url of [
    "http://127.0.0.1:8000",
    "http://localhost:8000",
    "http://[::1]:8000",
  ]) {
    assert.ok(getVectorIndex({ CHROMA_URL: url }));
  }
});

test("Chroma health reports the server API version", async () => {
  const index = getVectorIndex({
    CHROMA_URL: process.env.CHROMA_URL ?? "http://127.0.0.1:8000",
  });
  const health = await index.health();
  assert.ok(Number.isFinite(health.heartbeat));
  // Chroma 1.5.3's Rust server currently hard-codes /api/v2/version to 1.0.0.
  // The deployed image tag is verified at the deployment boundary, not here.
  assert.equal(health.serverVersion, "1.0.0");
});

test("Chroma health connects over IPv6 loopback", async (t) => {
  const paths: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    paths.push(path);
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify(
        path.includes("heartbeat") ? { "nanosecond heartbeat": 123 } : "1.0.0",
      ),
    );
  });
  server.listen(0, "::1");
  try {
    await once(server, "listening");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      ["EAFNOSUPPORT", "EADDRNOTAVAIL"].includes(String(error.code))
    ) {
      t.skip("IPv6 loopback is unavailable on this host");
      return;
    }
    throw error;
  }
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const index = getVectorIndex({ CHROMA_URL: `http://[::1]:${address.port}` });
  assert.deepEqual(await index.health(), {
    heartbeat: 123,
    serverVersion: "1.0.0",
  });
  assert.equal(paths.length, 2);
});

test("vector operations use stable IDs, filters, and version-scoped deletion", async (t) => {
  const url = new URL(process.env.CHROMA_URL ?? "http://127.0.0.1:8000");
  const name = `test-${randomUUID()}`;
  const client = new ChromaClient({
    host: url.hostname,
    port: Number(url.port || 80),
  });
  const index = getVectorIndex({
    CHROMA_URL: url.origin,
    CHROMA_COLLECTION: name,
  });
  t.after(async () => {
    await client.deleteCollection({ name }).catch(() => {});
  });
  const embedding = Array.from({ length: 1024 }, (_, i) => (i === 0 ? 1 : 0));
  const version = randomUUID();
  const first = {
    chunkId: randomUUID(),
    documentVersionId: version,
    accessLevel: "public" as const,
    modelId: "gemini-embedding-2",
    dimensions: 1024,
    chunkIndex: 0,
    text: "one",
    page: null,
    sha256: "a".repeat(64),
    embedding,
  };
  const second = {
    ...first,
    chunkId: randomUUID(),
    documentVersionId: randomUUID(),
    accessLevel: "staff" as const,
  };
  await index.upsert([first, second]);
  await index.upsert([{ ...first, text: "updated" }]);
  const collection = await client.getCollection({ name });
  assert.equal(await collection.count(), 2);
  const legacyId = randomUUID();
  const otherModelId = randomUUID();
  await collection.upsert({
    ids: [legacyId, otherModelId],
    embeddings: [embedding, embedding],
    metadatas: [
      { accessLevel: "public" },
      { accessLevel: "public", modelId: "other-model", dimensions: 1024 },
    ],
  });
  const result = await index.query({
    embedding,
    limit: 10,
    modelId: "gemini-embedding-2",
    dimensions: 1024,
    accessLevels: ["public"],
  });
  assert.deepEqual(
    result.map((item) => item.chunkId),
    [first.chunkId],
  );
  assert.deepEqual(Object.keys(result[0]).sort(), ["chunkId", "distance"]);
  await collection.delete({ ids: [legacyId, otherModelId] });
  assert.deepEqual(
    await index.query({
      embedding,
      limit: 10,
      accessLevels: ["public"],
      modelId: "ollama-old",
      dimensions: 1024,
    }),
    [],
  );
  await index.deleteByDocumentVersion(version);
  assert.equal(await collection.count(), 1);
  assert.equal(
    (
      await index.query({
        embedding,
        limit: 10,
        modelId: "gemini-embedding-2",
        dimensions: 1024,
        accessLevels: ["staff"],
      })
    )[0].chunkId,
    second.chunkId,
  );
  await assert.rejects(index.upsert([]));
  await assert.rejects(index.upsert([{ ...first, embedding: [1] }]));
  await assert.rejects(
    index.query({
      embedding,
      limit: 0,
      modelId: "gemini-embedding-2",
      dimensions: 1024,
      accessLevels: ["public"],
    }),
  );
  await assert.rejects(
    index.query(
      {
        embedding,
        limit: 1,
        modelId: "gemini-embedding-2",
        dimensions: 1024,
        accessLevels: ["public"],
      },
      AbortSignal.abort(),
    ),
    /VECTOR_INDEX_UNAVAILABLE/,
  );
});

test("a query can be limited to named document versions", async (t) => {
  const url = new URL(process.env.CHROMA_URL ?? "http://127.0.0.1:8000");
  const name = `test-${randomUUID()}`;
  const client = new ChromaClient({
    host: url.hostname,
    port: Number(url.port || 80),
  });
  t.after(async () => {
    await client.deleteCollection({ name }).catch(() => {});
  });
  await client.createCollection({
    name,
    configuration: { hnsw: { space: "cosine" } },
    embeddingFunction: null,
  });
  const index = getVectorIndex({
    CHROMA_URL: url.origin,
    CHROMA_COLLECTION: name,
  });
  const embedding = [1, ...Array(1023).fill(0)];
  const [kept, other] = [randomUUID(), randomUUID()];
  const records = [kept, other, other].map((documentVersionId, chunkIndex) => ({
    chunkId: randomUUID(),
    documentVersionId,
    accessLevel: "public" as const,
    modelId: "m",
    dimensions: 1024,
    chunkIndex,
    text: "test",
    page: null,
    sha256: "a".repeat(64),
    embedding,
  }));
  await index.upsert(records);
  const query = async (documentVersionIds?: string[], ids?: string[]) =>
    (
      await index.query({
        embedding,
        limit: 60,
        accessLevels: ["public"],
        modelId: "m",
        dimensions: 1024,
        ...(documentVersionIds ? { documentVersionIds } : {}),
        ...(ids ? { ids } : {}),
      })
    ).map((item) => item.chunkId);
  assert.equal((await query()).length, 3);
  assert.deepEqual(await query([kept]), [records[0]!.chunkId]);
  // A version that is no longer in the index is not an error.
  assert.deepEqual(await query([randomUUID()]), []);
  assert.deepEqual(await query([kept, randomUUID()]), [records[0]!.chunkId]);
  assert.deepEqual(await query([kept], [records[1]!.chunkId]), []);
});
