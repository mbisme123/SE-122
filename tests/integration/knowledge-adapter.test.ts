import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { ChromaClient } from "chromadb";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { productionIndexingPermits } from "../../src/modules/knowledge/infrastructure/permits.ts";
import { startTestEmbeddingService } from "../fixtures/embedding-service.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});
const adapter = await import("../../src/server/knowledge-next-adapter.ts");

test("knowledge mutations require staff, origin and CSRF before reading body", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const root = await mkdtemp(join(tmpdir(), "doan2-route-test-"));
  const issuer = `https://knowledge-route.invalid/${randomUUID()}`;
  const tokens = {
    staff: randomBytes(32).toString("base64url"),
    student: randomBytes(32).toString("base64url"),
  };
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  process.env.DATABASE_URL = runtimeUrl;
  process.env.DOCUMENT_STORAGE_ROOT = root;
  const config = readAuthConfig();
  const now = new Date();
  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
  } catch (error) {
    await admin.end();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  const users = await admin.query<{ id: string; role: "staff" | "student" }>(
    "INSERT INTO public.users (issuer, subject, display_name, role, created_at) VALUES ($1,'staff','Staff','staff',$2),($1,'student','Student','student',$2) RETURNING id, role",
    [issuer, now],
  );
  for (const user of users.rows)
    await admin.query(
      `INSERT INTO public.auth_sessions (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed) VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)`,
      [
        digest(tokens[user.role]),
        user.id,
        now,
        new Date(now.getTime() + 3600000),
      ],
    );
  const expiredToken = randomBytes(32).toString("base64url");
  await admin.query(
    `INSERT INTO public.auth_sessions (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
    VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)`,
    [
      digest(expiredToken),
      users.rows.find((user) => user.role === "staff")!.id,
      new Date(now.getTime() - 7200000),
      new Date(now.getTime() - 3600000),
    ],
  );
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
    await admin.query(
      "DELETE FROM public.auth_sessions WHERE user_id IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await closePool();
    await admin.end();
    await rm(root, { recursive: true, force: true });
  });
  const request = (
    role?: "staff" | "student",
    proof = false,
    body: BodyInit | null = null,
    extra: HeadersInit = {},
  ) => {
    const headers = new Headers(extra);
    if (role) headers.set("cookie", `doan2_session=${tokens[role]}`);
    if (proof && role) {
      headers.set("origin", config.appUrl.origin);
      headers.set("x-csrf-token", csrfToken(digest(tokens[role]), config));
    }
    return new NextRequest(new URL("/api/test", config.appUrl), {
      method: "POST",
      headers,
      body,
    });
  };
  const handlers = [
    adapter.documentVersionsPost,
    adapter.documentIndexingPost,
    adapter.documentPublicationsPost,
    adapter.documentRevocationsPost,
  ];
  for (const handler of handlers) {
    assert.equal(typeof handler, "function");
    const expired = new NextRequest(new URL("/api/test", config.appUrl), {
      method: "POST",
      headers: { cookie: `doan2_session=${expiredToken}` },
      body: "body",
    });
    Object.defineProperty(expired, "body", {
      get() {
        throw new Error("expired session must not read body");
      },
    });
    assert.equal((await handler(expired, randomUUID())).status, 401);
    for (const [role, proof, status] of [
      [undefined, false, 401],
      ["student", true, 403],
      ["staff", false, 403],
    ] as const) {
      const req = request(role, proof, "body");
      Object.defineProperty(req, "body", {
        get() {
          throw new Error("body must not be read");
        },
      });
      const res = await handler(req, randomUUID());
      assert.equal(res.status, status);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.ok((await res.json()).requestId);
    }
  }
  for (const handler of handlers) {
    const invalidId = request("staff", true, "body");
    Object.defineProperty(invalidId, "body", {
      get() {
        throw new Error("invalid id must not read body");
      },
    });
    const res = await handler(invalidId, "not-a-uuid");
    assert.equal(res.status, 400);
  }
  for (const handler of [
    adapter.documentPublicationsPost,
    adapter.documentRevocationsPost,
  ]) {
    const oversizedJson = await handler(
      request("staff", true, " ".repeat(1025), {
        "content-type": "application/json",
      }),
      randomUUID(),
    );
    assert.equal(oversizedJson.status, 413);
    assert.equal((await oversizedJson.json()).error.code, "INVALID_REQUEST");
    assert.equal(
      (
        await handler(
          request("staff", true, '{"expectedRevision":1}', {
            "content-type": "text/plain",
          }),
          randomUUID(),
        )
      ).status,
      400,
    );
    for (const body of [
      "{}",
      '{"expectedRevision":-1}',
      '{"expectedRevision":1.5}',
      '{"expectedRevision":1,"role":"staff"}',
    ]) {
      const res = await handler(
        request("staff", true, body, { "content-type": "application/json" }),
        randomUUID(),
      );
      assert.equal(res.status, 422);
    }
    assert.equal(
      (
        await handler(
          request("staff", true, "{", { "content-type": "application/json" }),
          randomUUID(),
        )
      ).status,
      400,
    );
  }
  assert.equal(
    (
      await adapter.documentIndexingPost(
        request("staff", true, "unexpected"),
        randomUUID(),
      )
    ).status,
    400,
  );
  const form = () => {
    const data = new FormData();
    data.set("title", "Thông báo kiểm thử");
    data.set("sourceUrl", "https://example.edu.vn/doc");
    data.set("accessLevel", "public");
    data.set("effectiveFrom", "");
    data.set("effectiveTo", "");
    data.set("file", new File(["Nội dung"], "doc.txt", { type: "text/plain" }));
    return data;
  };
  const created = await adapter.documentsPost(request("staff", true, form()));
  assert.equal(created.status, 201);
  const parent = (await created.json()).data;
  const route =
    await import("../../src/app/api/documents/[id]/versions/route.ts");
  let paramsAwaited = false;
  const params = Promise.resolve().then(() => {
    paramsAwaited = true;
    return { id: parent.documentId };
  });
  const response = await route.POST(request("staff", true, form()), { params });
  assert.equal(paramsAwaited, true);
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  const version = await response.json();
  assert.equal(version.data.version, 2);
  assert.ok(!JSON.stringify(version).includes(root));
  assert.equal("storageKey" in version.data, false);
  const extra = form();
  extra.set("role", "staff");
  assert.equal(
    (
      await adapter.documentVersionsPost(
        request("staff", true, extra),
        parent.documentId,
      )
    ).status,
    422,
  );
  const tooLarge = form();
  tooLarge.set(
    "file",
    new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.txt", {
      type: "text/plain",
    }),
  );
  const largeRequest = request("staff", true, tooLarge);
  assert.equal(largeRequest.headers.get("content-length"), null);
  assert.equal(
    (await adapter.documentVersionsPost(largeRequest, parent.documentId))
      .status,
    413,
  );
  const existingUpload = form();
  existingUpload.set(
    "file",
    new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.txt", {
      type: "text/plain",
    }),
  );
  assert.equal(
    (await adapter.documentsPost(request("staff", true, existingUpload)))
      .status,
    422,
  );
  const missing = await adapter.documentIndexingPost(
    request("staff", true),
    randomUUID(),
  );
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "NOT_FOUND");
  const invalidState = await adapter.documentPublicationsPost(
    request("staff", true, '{"expectedRevision":0}', {
      "content-type": "application/json",
    }),
    version.data.versionId,
  );
  assert.equal(invalidState.status, 409);
  assert.equal((await invalidState.json()).error.code, "INVALID_STATE");
  const wrongOrigin = request("staff", true, "body");
  wrongOrigin.headers.set("origin", "https://attacker.invalid");
  assert.equal(
    (await adapter.documentIndexingPost(wrongOrigin, randomUUID())).status,
    403,
  );
  const wrongCsrf = request("staff", true, "body");
  wrongCsrf.headers.set("x-csrf-token", "bad");
  assert.equal(
    (await adapter.documentIndexingPost(wrongCsrf, randomUUID())).status,
    403,
  );

  const collection = `test-${randomUUID()}`;
  const chromaUrl = new URL(process.env.CHROMA_URL ?? "http://127.0.0.1:8000");
  const chroma = new ChromaClient({
    host: chromaUrl.hostname,
    port: Number(chromaUrl.port || 80),
  });
  const embedder = await startTestEmbeddingService();
  process.env.CHROMA_URL = chromaUrl.origin;
  process.env.CHROMA_COLLECTION = collection;
  const originalFetch = globalThis.fetch;
  const originalBaseUrl = process.env.OPENAI_BASE_URL;
  const originalKey = process.env.OPENAI_API_KEY;
  const originalModel = process.env.OPENAI_EMBEDDING_MODEL;
  process.env.OPENAI_BASE_URL = "https://api.shopaikey.com/v1";
  process.env.OPENAI_API_KEY = "fixture-key";
  process.env.OPENAI_EMBEDDING_MODEL = "text-embedding-3-small";
  globalThis.fetch = ((input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.shopaikey.com/")) {
      return originalFetch(
        url.replace("https://api.shopaikey.com", embedder.url),
        init,
      );
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  t.after(async () => {
    globalThis.fetch = originalFetch;
    if (originalBaseUrl === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = originalBaseUrl;
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.OPENAI_EMBEDDING_MODEL;
    else process.env.OPENAI_EMBEDDING_MODEL = originalModel;
    await chroma.deleteCollection({ name: collection }).catch(() => {});
    await embedder.close();
  });
  const indexRoute =
    await import("../../src/app/api/document-versions/[id]/indexing/route.ts");
  const publishRoute =
    await import("../../src/app/api/document-versions/[id]/publications/route.ts");
  const revokeRoute =
    await import("../../src/app/api/document-versions/[id]/revocations/route.ts");
  const context = { params: Promise.resolve({ id: version.data.versionId }) };
  const held = Array.from({ length: 4 }, () =>
    productionIndexingPermits.tryAcquire()!,
  );
  try {
    const full = await indexRoute.POST(request("staff", true), context);
    assert.equal(full.status, 429);
    assert.equal((await full.json()).error.code, "INDEX_CAPACITY");
  } finally {
    held.forEach((release) => release());
  }
  const blocker = await admin.connect();
  try {
    await blocker.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [
      version.data.versionId,
    ]);
    const busy = await indexRoute.POST(request("staff", true), context);
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).error.code, "INDEX_BUSY");
  } finally {
    await blocker.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [
      version.data.versionId,
    ]);
    blocker.release();
  }
  const indexed = await indexRoute.POST(request("staff", true), context);
  assert.equal(indexed.status, 200);
  assert.equal((await indexed.json()).data.status, "indexed");
  const indexedAgain = await indexRoute.POST(request("staff", true), context);
  assert.equal((await indexedAgain.json()).data.revision, 1);
  const jsonRequest = (rev: number) =>
    request("staff", true, JSON.stringify({ expectedRevision: rev }), {
      "content-type": "application/json",
    });
  const source = await admin.query<{ storage_key: string }>(
    "SELECT storage_key FROM public.document_versions WHERE id=$1",
    [version.data.versionId],
  );
  const sourcePath = join(root, `${source.rows[0].storage_key}.bin`);
  await writeFile(sourcePath, "modified");
  const integrity = await publishRoute.POST(jsonRequest(1), context);
  assert.equal(integrity.status, 409);
  assert.equal((await integrity.json()).error.code, "SOURCE_INTEGRITY");
  await writeFile(sourcePath, "Nội dung");
  const published = await publishRoute.POST(jsonRequest(1), context);
  assert.equal(published.status, 200);
  assert.equal((await published.json()).data.status, "published");
  assert.equal(
    (await (await publishRoute.POST(jsonRequest(1), context)).json()).data
      .revision,
    2,
  );
  const conflict = await publishRoute.POST(jsonRequest(0), context);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).error.code, "REVISION_CONFLICT");
  const revoked = await revokeRoute.POST(jsonRequest(2), context);
  assert.equal(revoked.status, 200);
  assert.equal((await revoked.json()).data.status, "revoked");
  assert.equal(
    (await (await revokeRoute.POST(jsonRequest(2), context)).json()).data
      .revision,
    3,
  );
  const failedDraft = await adapter.documentsPost(
    request("staff", true, form()),
  );
  const failedId = (await failedDraft.json()).data.versionId;
  embedder.setScenario({
    type: "error",
    status: 503,
    body: { error: "secret-internal-url" },
  });
  const failedIndex = await indexRoute.POST(request("staff", true), {
    params: Promise.resolve({ id: failedId }),
  });
  assert.equal(failedIndex.status, 503);
  assert.equal(failedIndex.headers.get("cache-control"), "private, no-store");
  const failedText = await failedIndex.text();
  assert.match(failedText, /DEPENDENCY_UNAVAILABLE/);
  assert.doesNotMatch(failedText, /secret-internal-url|127\.0\.0\.1|stack/);
});
