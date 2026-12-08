import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";
import type { DocumentUploadInput } from "../../src/contracts/knowledge.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { createFileDocumentStorage } from "../../src/modules/knowledge/infrastructure/file-storage.ts";
import { createDocument } from "../../src/server/composition/knowledge.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});
const { GET: documentsGet, POST: documentsPost } =
  await import("../../src/app/api/documents/route.ts");

test("knowledge draft schema and runtime boundary", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(
    adminUrl && runtimeUrl,
    "Set the dedicated loopback PostgreSQL test URLs; integration tests never skip",
  );
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtime = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
    await migrate(admin);

    await t.test(
      "migration creates the T04 tables and remains repeatable",
      async () => {
        const { rows } = await admin.query(`SELECT
        to_regclass('public.documents')::text AS documents,
        to_regclass('public.document_versions')::text AS versions,
        to_regclass('public.chunks')::text AS chunks`);
        assert.deepEqual(rows[0], {
          documents: "documents",
          versions: "document_versions",
          chunks: "chunks",
        });
        assert.equal(
          (
            await admin.query(
              "SELECT count(*)::int AS count FROM public.schema_migrations WHERE version = '002-knowledge'",
            )
          ).rows[0].count,
          1,
        );
      },
    );

    await t.test(
      "runtime can use knowledge rows but not schema or identity authority",
      async () => {
        await assert.rejects(
          runtime.query("CREATE TABLE public.knowledge_forbidden (id integer)"),
          { code: "42501" },
        );
        await assert.rejects(
          runtime.query("UPDATE public.users SET role = 'staff'"),
          {
            code: "42501",
          },
        );
        await assert.rejects(
          runtime.query("SELECT * FROM public.schema_migrations"),
          {
            code: "42501",
          },
        );
        await runtime.query("SELECT 1 FROM public.documents LIMIT 0");
        await runtime.query("SELECT 1 FROM public.document_versions LIMIT 0");
        await runtime.query("SELECT 1 FROM public.chunks LIMIT 0");
      },
    );
  } finally {
    await Promise.all([admin.end(), runtime.end()]);
  }
});

test("staff imports an immutable private draft", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtime = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  const storageRoot = await mkdtemp(join(tmpdir(), "doan2-t04-"));
  const storage = createFileDocumentStorage(storageRoot);
  const issuer = `https://document-test.invalid/${randomUUID()}`;
  const now = new Date("2026-11-06T09:00:00.000Z");
  const userRows = await admin.query<{ id: string; role: "student" | "staff" }>(
    `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
     VALUES ($1, 'staff', 'Draft staff', 'staff', $2),
            ($1, 'student', 'Draft student', 'student', $2)
     RETURNING id, role`,
    [issuer, now],
  );
  const context = (role: "student" | "staff"): RequestContext => ({
    actor: { id: userRows.rows.find((row) => row.role === role)!.id, role },
    sessionBindingHash: "a".repeat(64),
    requestId: randomUUID(),
    now,
  });
  const bytes = new TextEncoder().encode(
    "Quy chế học vụ thử nghiệm\r\nDòng hai.",
  );
  const valid = (
    overrides: Partial<DocumentUploadInput> = {},
  ): DocumentUploadInput => ({
    title: "Quy chế học vụ thử nghiệm",
    sourceUrl: "https://example.edu.vn/quy-che",
    accessLevel: "public",
    effectiveFrom: "2026-09-01T00:00:00.000Z",
    effectiveTo: null,
    file: { name: "quy-che.txt", mediaType: "text/plain", bytes },
    ...overrides,
  });
  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);

    await t.test(
      "student is denied before any private object is written",
      async () => {
        await assert.rejects(
          createDocument(context("student"), valid(), {
            pool: runtime,
            storage,
          }),
          /Forbidden/,
        );
        assert.deepEqual(await readdir(storageRoot), []);
      },
    );

    const invalid: Array<[string, DocumentUploadInput]> = [
      ["empty title", valid({ title: "  " })],
      [
        "non-HTTPS source",
        valid({ sourceUrl: "http://example.edu.vn/quy-che" }),
      ],
      [
        "backwards dates",
        valid({
          effectiveFrom: "2026-09-02T00:00:00.000Z",
          effectiveTo: "2026-09-01T00:00:00.000Z",
        }),
      ],
      [
        "traversal filename",
        valid({
          file: { name: "../quy-che.txt", mediaType: "text/plain", bytes },
        }),
      ],
      [
        "invalid UTF-8",
        valid({
          file: {
            name: "bad.txt",
            mediaType: "text/plain",
            bytes: Uint8Array.of(0xc3, 0x28),
          },
        }),
      ],
      [
        "PDF content mismatch",
        valid({
          file: { name: "fake.pdf", mediaType: "application/pdf", bytes },
        }),
      ],
      [
        "over 10 MiB",
        valid({
          file: {
            name: "large.txt",
            mediaType: "text/plain",
            bytes: new Uint8Array(10 * 1024 * 1024 + 1),
          },
        }),
      ],
    ];
    for (const [name, input] of invalid)
      await t.test(`rejects ${name} without writing`, async () => {
        await assert.rejects(
          createDocument(context("staff"), input, { pool: runtime, storage }),
          /Invalid document/,
        );
        assert.deepEqual(await readdir(storageRoot), []);
      });

    await t.test(
      "removes the private object when the database write cannot start",
      async () => {
        const failingPool = {
          async connect() {
            throw new Error("database unavailable");
          },
        } as unknown as Pool;
        await assert.rejects(
          createDocument(context("staff"), valid(), {
            pool: failingPool,
            storage,
          }),
          /database unavailable/,
        );
        assert.deepEqual(await readdir(storageRoot), []);
      },
    );

    await t.test(
      "writes UUID-named bytes and version-one metadata with checksum",
      async () => {
        const result = await createDocument(context("staff"), valid(), {
          pool: runtime,
          storage,
        });
        assert.equal(result.version, 1);
        assert.equal(result.status, "draft");
        assert.deepEqual(
          {
            revision: result.revision,
            pageCount: result.pageCount,
            failureCode: result.failureCode,
            indexedAt: result.indexedAt,
            publishedAt: result.publishedAt,
            revokedAt: result.revokedAt,
          },
          {
            revision: 0,
            pageCount: null,
            failureCode: null,
            indexedAt: null,
            publishedAt: null,
            revokedAt: null,
          },
        );
        assert.equal(
          result.sha256,
          createHash("sha256").update(bytes).digest("hex"),
        );
        assert.equal(result.byteLength, bytes.byteLength);
        assert.equal(result.createdAt, now.toISOString());
        assert.ok(!JSON.stringify(result).includes(storageRoot));
        for (const internal of [
          "storageKey",
          "indexModel",
          "indexDimensions",
          "indexChunkCount",
          "indexManifestSha256",
          "publishedBy",
          "revokedBy",
        ])
          assert.ok(!(internal in result));
        const objects = await readdir(storageRoot);
        assert.equal(objects.length, 1);
        assert.match(objects[0], /^[0-9a-f-]{36}\.bin$/);
        assert.deepEqual(
          new Uint8Array(await readFile(join(storageRoot, objects[0]))),
          bytes,
        );
        const persisted = await admin.query(
          `SELECT d.title, v.version, v.status, v.storage_key::text, v.sha256
         FROM public.documents d JOIN public.document_versions v ON v.document_id = d.id
         WHERE d.id = $1`,
          [result.documentId],
        );
        assert.deepEqual(persisted.rows[0], {
          title: result.title,
          version: 1,
          status: "draft",
          storage_key: objects[0].slice(0, -4),
          sha256: result.sha256,
        });
      },
    );

    await t.test(
      "retains the file when a committed upload loses its acknowledgement",
      async () => {
        const title = "Upload with lost commit acknowledgement";
        const failingPool = {
          async connect() {
            const client = await runtime.connect();
            return {
              async query(sql: string, params?: unknown[]) {
                const result = await client.query(sql, params);
                if (sql === "COMMIT")
                  throw new Error("Lost commit acknowledgement");
                return result;
              },
              release(destroy?: boolean) {
                client.release(destroy);
              },
            };
          },
        } as unknown as Pool;
        await assert.rejects(
          createDocument(context("staff"), valid({ title }), {
            pool: failingPool,
            storage,
          }),
          /Lost commit acknowledgement/,
        );
        const saved = await runtime.query<{ key: string }>(
          `SELECT v.storage_key AS key
         FROM public.document_versions v JOIN public.documents d ON d.id = v.document_id
         WHERE d.title = $1 AND d.created_by = $2`,
          [title, context("staff").actor.id],
        );
        assert.equal(saved.rowCount, 1);
        assert.deepEqual(await storage.read(saved.rows[0].key), bytes);
      },
    );

    await t.test("storage rejects caller-controlled object paths", async () => {
      await assert.rejects(storage.read("../outside"), /Invalid storage key/);
      await assert.rejects(
        storage.remove("C:\\outside"),
        /Invalid storage key/,
      );
    });
  } finally {
    try {
      await admin.query(
        "DELETE FROM public.chunks WHERE document_version_id IN (SELECT id FROM public.document_versions WHERE created_by = ANY($1::uuid[]))",
        [userRows.rows.map((row) => row.id)],
      );
      await admin.query(
        "DELETE FROM public.document_versions WHERE created_by = ANY($1::uuid[])",
        [userRows.rows.map((row) => row.id)],
      );
      await admin.query(
        "DELETE FROM public.documents WHERE created_by = ANY($1::uuid[])",
        [userRows.rows.map((row) => row.id)],
      );
      await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
    } finally {
      await Promise.all([admin.end(), runtime.end()]);
      await rm(storageRoot, { recursive: true, force: true });
    }
  }
});

test("documents route enforces the T03 session boundary", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const storageRoot = await mkdtemp(join(tmpdir(), "doan2-t04-route-"));
  const issuer = `https://document-route-test.invalid/${randomUUID()}`;
  const now = new Date();
  const createdAt = new Date(now.getTime() - 60_000);
  const expiresAt = new Date(now.getTime() + 60 * 60_000);
  const tokens: Record<"student" | "staff", string> = {
    student: randomBytes(32).toString("base64url"),
    staff: randomBytes(32).toString("base64url"),
  };
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  process.env.DATABASE_URL = runtimeUrl;
  process.env.DOCUMENT_STORAGE_ROOT = storageRoot;
  const appUrl = process.env.APP_URL ?? "http://127.0.0.1:3000";
  const config = readAuthConfig();

  function request(
    path: string,
    role?: "student" | "staff",
    init: {
      method?: string;
      body?: BodyInit | null;
      headers?: HeadersInit;
    } = {},
    withMutationProof = false,
  ) {
    const headers = new Headers(init.headers);
    if (role) headers.set("cookie", `doan2_session=${tokens[role]}`);
    if (withMutationProof && role) {
      headers.set("origin", config.appUrl.origin);
      headers.set("x-csrf-token", csrfToken(digest(tokens[role]), config));
    }
    return new NextRequest(new URL(path, appUrl), {
      method: init.method,
      body: init.body,
      headers,
    });
  }

  function form() {
    const value = new FormData();
    value.set("title", "Thông báo thử nghiệm");
    value.set("sourceUrl", "https://example.edu.vn/thong-bao");
    value.set("accessLevel", "staff");
    value.set("effectiveFrom", "2026-11-01T00:00:00.000Z");
    value.set("effectiveTo", "");
    value.set(
      "file",
      new File(["Nội dung thông báo"], "thong-bao.txt", { type: "text/plain" }),
    );
    return value;
  }

  try {
    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
    const users = await admin.query<{ id: string; role: "student" | "staff" }>(
      `INSERT INTO public.users (issuer, subject, display_name, role, created_at)
       VALUES ($1, 'student', 'Route student', 'student', $2),
              ($1, 'staff', 'Route staff', 'staff', $2)
       RETURNING id, role`,
      [issuer, createdAt],
    );
    for (const user of users.rows)
      await admin.query(
        `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at,
          handshake_hash, auth_claimed)
         VALUES ($1, 'authenticated', $2, NULL, $3, $4, $5, NULL, false)`,
        [digest(tokens[user.role]), user.id, createdAt, now, expiresAt],
      );

    await t.test(
      "anonymous and student requests cannot list drafts",
      async () => {
        const anonymous = await documentsGet(request("/api/documents"));
        assert.equal(anonymous.status, 401);
        assert.equal(
          anonymous.headers.get("cache-control"),
          "private, no-store",
        );
        const student = await documentsGet(
          request("/api/documents", "student"),
        );
        assert.equal(student.status, 403);
        assert.equal(student.headers.get("cache-control"), "private, no-store");
      },
    );

    await t.test(
      "mutation requires exact Origin and session-bound CSRF",
      async () => {
        const missing = await documentsPost(
          request("/api/documents", "staff", { method: "POST", body: form() }),
        );
        assert.equal(missing.status, 403);
        const wrongOrigin = request(
          "/api/documents",
          "staff",
          { method: "POST", body: form() },
          true,
        );
        wrongOrigin.headers.set("origin", "https://attacker.invalid");
        assert.equal((await documentsPost(wrongOrigin)).status, 403);

        const oversized = request(
          "/api/documents",
          "staff",
          {
            method: "POST",
            headers: { "content-length": String(11 * 1024 * 1024) },
          },
          true,
        );
        const tooLarge = await documentsPost(oversized);
        assert.equal(tooLarge.status, 413);
        assert.equal((await tooLarge.json()).error.code, "FILE_TOO_LARGE");
      },
    );

    await t.test("staff creates and lists a safe draft DTO", async () => {
      const created = await documentsPost(
        request(
          "/api/documents",
          "staff",
          { method: "POST", body: form() },
          true,
        ),
      );
      assert.equal(created.status, 201);
      assert.equal(created.headers.get("cache-control"), "private, no-store");
      const createdBody = await created.json();
      assert.equal(createdBody.data.status, "draft");
      assert.deepEqual(
        {
          revision: createdBody.data.revision,
          pageCount: createdBody.data.pageCount,
          failureCode: createdBody.data.failureCode,
          indexedAt: createdBody.data.indexedAt,
          publishedAt: createdBody.data.publishedAt,
          revokedAt: createdBody.data.revokedAt,
        },
        {
          revision: 0,
          pageCount: null,
          failureCode: null,
          indexedAt: null,
          publishedAt: null,
          revokedAt: null,
        },
      );
      assert.ok(!JSON.stringify(createdBody).includes(storageRoot));
      for (const internal of [
        "storageKey",
        "indexModel",
        "indexDimensions",
        "indexChunkCount",
        "indexManifestSha256",
        "publishedBy",
        "revokedBy",
      ])
        assert.ok(!(internal in createdBody.data));

      const listed = await documentsGet(request("/api/documents", "staff"));
      assert.equal(listed.status, 200);
      const listBody = await listed.json();
      assert.deepEqual(
        listBody.data.find(
          (item: { versionId: string }) =>
            item.versionId === createdBody.data.versionId,
        ),
        createdBody.data,
      );
    });

    await t.test(
      "malformed multipart returns a safe validation error",
      async () => {
        const bad = form();
        bad.set("sourceUrl", "file:///etc/passwd");
        const response = await documentsPost(
          request(
            "/api/documents",
            "staff",
            { method: "POST", body: bad },
            true,
          ),
        );
        assert.equal(response.status, 422);
        const body = await response.json();
        assert.equal(body.error.code, "INVALID_DOCUMENT");
        assert.ok(!JSON.stringify(body).includes("file:///"));
      },
    );
  } finally {
    try {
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
    } finally {
      await closePool();
      await admin.end();
      await rm(storageRoot, { recursive: true, force: true });
    }
  }
});
