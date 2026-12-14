import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { extractDocument } from "../../src/modules/knowledge/infrastructure/document-extraction.ts";
import { createFileDocumentStorage } from "../../src/modules/knowledge/infrastructure/file-storage.ts";
import { IndexingPermitPool } from "../../src/modules/knowledge/infrastructure/permits.ts";
import {
  createDocument,
  indexDocumentVersion,
  publishDocumentVersion,
  revokeDocumentVersion,
  type KnowledgeServices,
} from "../../src/server/composition/knowledge.ts";
import type { RequestContext } from "../../src/contracts/identity.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});
const route = await import("../../src/app/api/sources/[id]/route.ts");

test("source route serves only published, authorized files with safe headers", async (t) => {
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
  const root = await mkdtemp(join(tmpdir(), "doan2-source-route-"));
  const storage = createFileDocumentStorage(root);
  const issuer = `https://source-route.invalid/${randomUUID()}`;
  const tokens = {
    staff: randomBytes(32).toString("base64url"),
    student: randomBytes(32).toString("base64url"),
  };
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  process.env.DATABASE_URL = runtimeUrl;
  process.env.DOCUMENT_STORAGE_ROOT = root;
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);
  const now = new Date();
  const users = await admin.query<{ id: string; role: "staff" | "student" }>(
    "INSERT INTO public.users (issuer, subject, display_name, role, created_at) VALUES ($1,'staff','Staff','staff',$2),($1,'student','Student','student',$2) RETURNING id, role",
    [issuer, now],
  );
  for (const user of users.rows)
    await admin.query(
      "INSERT INTO public.auth_sessions (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed) VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)",
      [
        digest(tokens[user.role]),
        user.id,
        now,
        new Date(now.getTime() + 3600000),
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
    await pool.end();
    await admin.end();
    await rm(root, { recursive: true, force: true });
  });
  const ctx: RequestContext = {
    actor: {
      id: users.rows.find((user) => user.role === "staff")!.id,
      role: "staff",
    },
    sessionBindingHash: digest(tokens.staff),
    requestId: randomUUID(),
    now,
  };
  const services: KnowledgeServices = {
    pool,
    storage,
    extract: extractDocument,
    permits: new IndexingPermitPool(),
    now: () => new Date(),
    embeddings: {
      modelId: "test",
      dimensions: 1024,
      async embed(input) {
        return input.map(() => [1, ...Array(1023).fill(0)]);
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
  };
  const request = (id: string, role?: "staff" | "student", search = "") =>
    new NextRequest(`http://127.0.0.1:3000/api/sources/${id}${search}`, {
      headers: role ? { cookie: `doan2_session=${tokens[role]}` } : {},
    });
  async function create(
    accessLevel: "public" | "staff",
    effectiveFrom: string | null = null,
  ) {
    const draft = await createDocument(
      ctx,
      {
        title: 'Quy chế /\\"\r\n học vụ',
        sourceUrl: "https://example.edu.vn/doc",
        accessLevel: "public",
        effectiveFrom,
        effectiveTo: null,
        file: {
          name: "doc.txt",
          mediaType: "text/plain",
          bytes: new TextEncoder().encode("Nội dung nguồn"),
        },
      },
      services,
    );
    const indexed = await indexDocumentVersion(ctx, draft.versionId, services);
    const published = await publishDocumentVersion(
      ctx,
      draft.versionId,
      indexed.revision,
      services,
    );
    // Existing staff versions remain subject to access checks after migration.
    if (accessLevel === "staff")
      await admin.query(
        "UPDATE public.document_versions SET access_level='staff' WHERE id=$1",
        [draft.versionId],
      );
    return published;
  }
  const pub = await create("public");
  const staff = await create("staff");
  const future = await create(
    "public",
    new Date(now.getTime() + 86400000).toISOString(),
  );
  const call = (id: string, role?: "staff" | "student", search = "") =>
    route.GET(request(id, role, search), { params: Promise.resolve({ id }) });
  assert.equal((await call(pub.versionId)).status, 401);
  assert.equal((await call("invalid", "staff")).status, 400);
  for (const search of ["?page=0", "?page=x", "?page=1&page=2", "?page=1.5"])
    assert.equal((await call(pub.versionId, "staff", search)).status, 400);
  const hidden = [];
  for (const id of [staff.versionId, future.versionId, randomUUID()]) {
    const res = await call(id, "student");
    assert.equal(res.status, 404);
    hidden.push((await res.json()).error);
  }
  assert.deepEqual(hidden[0], hidden[1]);
  assert.deepEqual(hidden[1], hidden[2]);
  const response = await call(pub.versionId, "student");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "Nội dung nguồn");
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(
    response.headers.get("content-type"),
    "text/plain; charset=utf-8",
  );
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    response.headers.get("cross-origin-resource-policy"),
    "same-origin",
  );
  assert.match(
    response.headers.get("content-security-policy") ?? "",
    /sandbox/,
  );
  assert.match(
    response.headers.get("content-disposition") ?? "",
    /^inline; filename="[^"\\/\r\n]+\.txt"; filename\*=UTF-8''/,
  );
  assert.equal((await call(staff.versionId, "staff")).status, 200);
  const pdfBytes = new Uint8Array(
    await readFile("tests/fixtures/documents/two-page-text.pdf"),
  );
  const pdfDraft = await createDocument(
    ctx,
    {
      title: "Quy chế PDF",
      sourceUrl: "https://example.edu.vn/doc.pdf",
      accessLevel: "public",
      effectiveFrom: null,
      effectiveTo: null,
      file: {
        name: "document.pdf",
        mediaType: "application/pdf",
        bytes: pdfBytes,
      },
    },
    services,
  );
  const pdfIndexed = await indexDocumentVersion(
    ctx,
    pdfDraft.versionId,
    services,
  );
  const pdf = await publishDocumentVersion(
    ctx,
    pdfDraft.versionId,
    pdfIndexed.revision,
    services,
  );
  const pdfResponse = await call(pdf.versionId, "student", "?page=2");
  assert.equal(pdfResponse.status, 200);
  assert.equal(pdfResponse.headers.get("content-type"), "application/pdf");
  assert.match(
    pdfResponse.headers.get("content-disposition") ?? "",
    /\.pdf"; filename\*=UTF-8''/,
  );
  assert.deepEqual(new Uint8Array(await pdfResponse.arrayBuffer()), pdfBytes);
  assert.equal((await call(pdf.versionId, "student", "?page=3")).status, 404);
  await revokeDocumentVersion(ctx, pub.versionId, pub.revision, services);
  assert.equal((await call(pub.versionId, "student")).status, 404);
});
