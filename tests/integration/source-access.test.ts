import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import * as identity from "../../migrations/001-identity.ts";
import * as claims from "../../migrations/001b-identity-claims.ts";
import * as knowledge from "../../migrations/002-knowledge.ts";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";

type VersionShape = {
  status: "draft" | "indexed" | "published" | "revoked" | "failed";
  revision?: number;
  mediaType?: "application/pdf" | "text/plain";
  pageCount?: number | null;
  indexModel?: string | null;
  indexDimensions?: number | null;
  indexChunkCount?: number | null;
  indexManifestSha256?: string | null;
  indexedAt?: Date | null;
  publishedBy?: string | null;
  publishedAt?: Date | null;
  revokedBy?: string | null;
  revokedAt?: Date | null;
  failureCode?: string | null;
};

test("knowledge lifecycle schema and runtime boundary", async (t) => {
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
  const issuer = `https://source-access-test.invalid/${randomUUID()}`;
  const createdAt = new Date("2026-11-06T08:00:00.000Z");
  const sha256 = "a".repeat(64);
  const storageKey = randomUUID();
  let actorId = "";
  let documentId = "";
  let draftId = "";
  let nextVersion = 2;

  async function insertVersion(shape: VersionShape): Promise<string> {
    const version = nextVersion++;
    const result = await admin.query<{ id: string }>(
      `INSERT INTO public.document_versions
       (document_id, version, status, access_level, effective_from, effective_to,
        source_url, original_filename, media_type, byte_length, sha256, storage_key,
        created_by, created_at, revision, page_count, index_model, index_dimensions,
        index_chunk_count, index_manifest_sha256, indexed_at, published_by,
        published_at, revoked_by, revoked_at, failure_code)
       VALUES ($1, $2, $3, 'public', NULL, NULL, $4, $5, $6, 10, $7, $8,
               $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
               $21, $22)
       RETURNING id`,
      [
        documentId,
        version,
        shape.status,
        `https://example.edu.vn/source-${version}`,
        shape.mediaType === "application/pdf"
          ? `source-${version}.pdf`
          : `source-${version}.txt`,
        shape.mediaType ?? "text/plain",
        version.toString(16).padStart(64, "0"),
        randomUUID(),
        actorId,
        createdAt,
        shape.revision ?? 0,
        shape.pageCount ?? null,
        shape.indexModel ?? null,
        shape.indexDimensions ?? null,
        shape.indexChunkCount ?? null,
        shape.indexManifestSha256 ?? null,
        shape.indexedAt ?? null,
        shape.publishedBy ?? null,
        shape.publishedAt ?? null,
        shape.revokedBy ?? null,
        shape.revokedAt ?? null,
        shape.failureCode ?? null,
      ],
    );
    return result.rows[0].id;
  }

  const indexedAt = new Date("2026-11-06T08:01:00.000Z");
  const publishedAt = new Date("2026-11-06T08:02:00.000Z");
  const revokedAt = new Date("2026-11-06T08:03:00.000Z");
  const indexed = {
    status: "indexed" as const,
    revision: 1,
    indexModel: "text-embedding-test",
    indexDimensions: 3,
    indexChunkCount: 1,
    indexManifestSha256: "b".repeat(64),
    indexedAt,
  };

  try {
    await t.test(
      "forward migration upgrades a real T04 draft without rewriting metadata",
      async () => {
        const databaseName = `doan2_t05_upgrade_${randomUUID().replaceAll("-", "")}`;
        assert.match(databaseName, /^[a-z0-9_]+$/);
        await admin.query(`CREATE DATABASE ${databaseName}`);
        const legacyUrl = new URL(adminUrl);
        legacyUrl.pathname = `/${databaseName}`;
        const legacy = new Pool({
          connectionString: legacyUrl.toString(),
          connectionTimeoutMillis: 5000,
        });
        try {
          const client = await legacy.connect();
          try {
            await client.query("BEGIN");
            await client.query(`CREATE TABLE public.schema_migrations (
              version text PRIMARY KEY,
              applied_at timestamptz NOT NULL DEFAULT now()
            )`);
            for (const migration of [identity, claims, knowledge]) {
              await client.query(migration.sql);
              await client.query(
                "INSERT INTO public.schema_migrations(version) VALUES ($1)",
                [migration.version],
              );
            }
            await client.query("COMMIT");
          } catch (error) {
            await client.query("ROLLBACK");
            throw error;
          } finally {
            client.release();
          }

          const legacyUser = await legacy.query<{ id: string }>(
            `INSERT INTO public.users
             (issuer, subject, display_name, role, created_at)
             VALUES ('https://legacy.invalid', 'staff', 'Legacy staff', 'staff', $1)
             RETURNING id`,
            [createdAt],
          );
          const legacyDocument = await legacy.query<{ id: string }>(
            `INSERT INTO public.documents (title, created_by, created_at)
             VALUES ('Legacy document', $1, $2) RETURNING id`,
            [legacyUser.rows[0].id, createdAt],
          );
          const legacyVersion = await legacy.query<{ id: string }>(
            `INSERT INTO public.document_versions
             (document_id, version, status, access_level, effective_from,
              effective_to, source_url, original_filename, media_type,
              byte_length, sha256, storage_key, created_by, created_at)
             VALUES ($1, 1, 'draft', 'staff', $2, $3,
                     'https://example.edu.vn/legacy', 'legacy.txt', 'text/plain',
                     10, $4, $5, $6, $7)
             RETURNING id`,
            [
              legacyDocument.rows[0].id,
              new Date("2026-09-01T00:00:00.000Z"),
              new Date("2027-09-01T00:00:00.000Z"),
              sha256,
              storageKey,
              legacyUser.rows[0].id,
              createdAt,
            ],
          );
          const legacyColumns = `id::text, document_id::text, version, status,
            access_level, effective_from, effective_to, source_url,
            original_filename, media_type, byte_length, sha256,
            storage_key::text, created_by::text, created_at`;
          const before = await legacy.query(
            `SELECT ${legacyColumns} FROM public.document_versions WHERE id = $1`,
            [legacyVersion.rows[0].id],
          );

          await migrate(legacy);
          await migrate(legacy);

          const after = await legacy.query(
            `SELECT ${legacyColumns}, revision, page_count, index_model,
                    index_dimensions, index_chunk_count, index_manifest_sha256,
                    indexed_at, published_by, published_at, revoked_by,
                    revoked_at, failure_code
             FROM public.document_versions WHERE id = $1`,
            [legacyVersion.rows[0].id],
          );
          const {
            revision,
            page_count,
            index_model,
            index_dimensions,
            index_chunk_count,
            index_manifest_sha256,
            indexed_at,
            published_by,
            published_at,
            revoked_by,
            revoked_at,
            failure_code,
            ...preserved
          } = after.rows[0];
          assert.deepEqual(preserved, before.rows[0]);
          assert.deepEqual(
            {
              revision,
              page_count,
              index_model,
              index_dimensions,
              index_chunk_count,
              index_manifest_sha256,
              indexed_at,
              published_by,
              published_at,
              revoked_by,
              revoked_at,
              failure_code,
            },
            {
              revision: 0,
              page_count: null,
              index_model: null,
              index_dimensions: null,
              index_chunk_count: null,
              index_manifest_sha256: null,
              indexed_at: null,
              published_by: null,
              published_at: null,
              revoked_by: null,
              revoked_at: null,
              failure_code: null,
            },
          );
          assert.equal(
            (
              await legacy.query<{ count: number }>(
                `SELECT count(*)::int AS count
                 FROM public.schema_migrations
                 WHERE version = '002b-knowledge-indexing'`,
              )
            ).rows[0].count,
            1,
          );
        } finally {
          await legacy.end();
          await admin.query(`DROP DATABASE ${databaseName} WITH (FORCE)`);
        }
      },
    );

    await migrate(admin);
    await provisionLab(adminUrl, runtimeUrl);
    const user = await admin.query<{ id: string }>(
      `INSERT INTO public.users
       (issuer, subject, display_name, role, created_at)
       VALUES ($1, 'staff', 'Source access staff', 'staff', $2)
       RETURNING id`,
      [issuer, createdAt],
    );
    actorId = user.rows[0].id;
    const document = await admin.query<{ id: string }>(
      `INSERT INTO public.documents (title, created_by, created_at)
       VALUES ('Lifecycle fixture', $1, $2)
       RETURNING id`,
      [actorId, createdAt],
    );
    documentId = document.rows[0].id;
    const draft = await admin.query<{ id: string }>(
      `INSERT INTO public.document_versions
       (document_id, version, status, access_level, effective_from, effective_to,
        source_url, original_filename, media_type, byte_length, sha256, storage_key,
        created_by, created_at)
       VALUES ($1, 1, 'draft', 'staff', NULL, NULL, 'https://example.edu.vn/draft',
               'draft.txt', 'text/plain', 10, $2, $3, $4, $5)
       RETURNING id`,
      [documentId, sha256, storageKey, actorId, createdAt],
    );
    draftId = draft.rows[0].id;

    await t.test(
      "forward migration is repeatable and preserves an existing draft",
      async () => {
        await migrate(admin);
        await migrate(admin);
        const migration = await admin.query<{ count: number }>(
          `SELECT count(*)::int AS count
           FROM public.schema_migrations
           WHERE version = '002b-knowledge-indexing'`,
        );
        assert.equal(migration.rows[0].count, 1);

        const columns = await admin.query<{
          column_name: string;
          data_type: string;
          is_nullable: "YES" | "NO";
          column_default: string | null;
        }>(
          `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name = 'document_versions'
             AND column_name = ANY($1::text[])
           ORDER BY column_name`,
          [
            [
              "revision",
              "page_count",
              "index_model",
              "index_dimensions",
              "index_chunk_count",
              "index_manifest_sha256",
              "indexed_at",
              "published_by",
              "published_at",
              "revoked_by",
              "revoked_at",
              "failure_code",
            ],
          ],
        );
        assert.equal(columns.rowCount, 12);
        assert.deepEqual(
          columns.rows.find((column) => column.column_name === "revision"),
          {
            column_name: "revision",
            data_type: "integer",
            is_nullable: "NO",
            column_default: "0",
          },
        );

        const constraints = await admin.query<{
          conname: string;
          definition: string;
          confdeltype: string;
        }>(
          `SELECT c.conname, pg_get_constraintdef(c.oid) AS definition,
                  c.confdeltype::text
           FROM pg_constraint c
           WHERE c.conrelid = 'public.document_versions'::regclass`,
        );
        const definitions = new Map(
          constraints.rows.map((row) => [row.conname, row]),
        );
        for (const name of [
          "document_versions_status_check",
          "document_versions_revision_check",
          "document_versions_page_count_check",
          "document_versions_index_model_check",
          "document_versions_index_dimensions_check",
          "document_versions_index_chunk_count_check",
          "document_versions_index_manifest_sha256_check",
          "document_versions_failure_code_check",
          "document_versions_lifecycle_check",
        ])
          assert.ok(definitions.has(name), `missing constraint ${name}`);
        const status = definitions.get("document_versions_status_check")!;
        for (const value of [
          "draft",
          "indexed",
          "published",
          "revoked",
          "failed",
        ])
          assert.match(status.definition, new RegExp(`'${value}'`));
        assert.equal(
          definitions.get("document_versions_published_by_fkey")?.confdeltype,
          "r",
        );
        assert.equal(
          definitions.get("document_versions_revoked_by_fkey")?.confdeltype,
          "r",
        );

        const indexes = await admin.query<{ indexname: string }>(
          `SELECT indexname FROM pg_indexes
           WHERE schemaname = 'public' AND tablename = 'document_versions'
             AND indexname = ANY($1::text[])`,
          [
            [
              "document_versions_published_by_idx",
              "document_versions_revoked_by_idx",
              "document_versions_published_retrieval_idx",
            ],
          ],
        );
        assert.deepEqual(indexes.rows.map((row) => row.indexname).sort(), [
          "document_versions_published_by_idx",
          "document_versions_published_retrieval_idx",
          "document_versions_revoked_by_idx",
        ]);

        const preserved = await admin.query(
          `SELECT id::text, sha256, storage_key::text, revision, page_count,
                  index_model, index_dimensions, index_chunk_count,
                  index_manifest_sha256, indexed_at, published_by, published_at,
                  revoked_by, revoked_at, failure_code
           FROM public.document_versions WHERE id = $1`,
          [draftId],
        );
        assert.deepEqual(preserved.rows[0], {
          id: draftId,
          sha256,
          storage_key: storageKey,
          revision: 0,
          page_count: null,
          index_model: null,
          index_dimensions: null,
          index_chunk_count: null,
          index_manifest_sha256: null,
          indexed_at: null,
          published_by: null,
          published_at: null,
          revoked_by: null,
          revoked_at: null,
          failure_code: null,
        });
      },
    );

    await t.test(
      "database rejects every incomplete lifecycle shape",
      async () => {
        const columns = await admin.query(
          `SELECT revision FROM public.document_versions LIMIT 0`,
        );
        assert.equal(columns.fields[0].name, "revision");

        const invalid: Array<[string, VersionShape]> = [
          ["negative revision", { status: "draft", revision: -1 }],
          [
            "page count zero",
            {
              status: "failed",
              mediaType: "application/pdf",
              pageCount: 0,
              failureCode: "INDEX_FAILED",
            },
          ],
          [
            "page count above limit",
            {
              status: "failed",
              mediaType: "application/pdf",
              pageCount: 201,
              failureCode: "INDEX_FAILED",
            },
          ],
          [
            "malformed manifest",
            { ...indexed, indexManifestSha256: "not-a-sha256" },
          ],
          [
            "malformed failure code",
            { status: "failed", failureCode: "bad-code" },
          ],
          ["indexed without model", { ...indexed, indexModel: null }],
          ["indexed without dimensions", { ...indexed, indexDimensions: null }],
          [
            "indexed without chunk count",
            { ...indexed, indexChunkCount: null },
          ],
          [
            "indexed without manifest",
            { ...indexed, indexManifestSha256: null },
          ],
          ["indexed without timestamp", { ...indexed, indexedAt: null }],
          [
            "indexed before creation",
            { ...indexed, indexedAt: new Date("2026-11-06T07:59:59.000Z") },
          ],
          [
            "published without actor",
            { ...indexed, status: "published", revision: 2, publishedAt },
          ],
          [
            "published without time",
            {
              ...indexed,
              status: "published",
              revision: 2,
              publishedBy: actorId,
            },
          ],
          [
            "published before indexing",
            {
              ...indexed,
              status: "published",
              revision: 2,
              publishedBy: actorId,
              publishedAt: createdAt,
            },
          ],
          [
            "revoked without prior publication",
            {
              ...indexed,
              status: "revoked",
              revision: 3,
              revokedBy: actorId,
              revokedAt,
            },
          ],
          [
            "revoked before publication",
            {
              ...indexed,
              status: "revoked",
              revision: 3,
              publishedBy: actorId,
              publishedAt,
              revokedBy: actorId,
              revokedAt: indexedAt,
            },
          ],
          ["draft with lifecycle data", { status: "draft", indexedAt }],
          ["failed without code", { status: "failed" }],
          [
            "failed with index evidence",
            { ...indexed, status: "failed", failureCode: "INDEX_FAILED" },
          ],
        ];
        for (const [name, shape] of invalid)
          await assert.rejects(insertVersion(shape), { code: "23514" }, name);
      },
    );

    await t.test("database accepts each complete lifecycle shape", async () => {
      await insertVersion({ status: "draft" });
      await insertVersion(indexed);
      await insertVersion({
        ...indexed,
        status: "published",
        revision: 2,
        publishedBy: actorId,
        publishedAt,
      });
      await insertVersion({
        ...indexed,
        status: "revoked",
        revision: 3,
        publishedBy: actorId,
        publishedAt,
        revokedBy: actorId,
        revokedAt,
      });
      await insertVersion({
        status: "failed",
        revision: 1,
        mediaType: "application/pdf",
        pageCount: 200,
        failureCode: "EMBEDDING_FAILED",
      });
    });

    await t.test(
      "runtime can write lifecycle data and chunks but not immutable authority",
      async () => {
        await assert.rejects(
          runtime.query("CREATE TABLE public.source_forbidden (id integer)"),
          { code: "42501" },
        );
        await assert.rejects(
          runtime.query("SELECT * FROM public.schema_migrations"),
          { code: "42501" },
        );
        await assert.rejects(
          runtime.query("UPDATE public.users SET role = 'staff'"),
          { code: "42501" },
        );

        const runtimeDocument = await runtime.query<{ id: string }>(
          `INSERT INTO public.documents (title, created_by, created_at)
           VALUES ('Runtime lifecycle fixture', $1, $2) RETURNING id`,
          [actorId, createdAt],
        );
        const runtimeVersion = await runtime.query<{ id: string }>(
          `INSERT INTO public.document_versions
           (document_id, version, status, access_level, effective_from, effective_to,
            source_url, original_filename, media_type, byte_length, sha256,
            storage_key, created_by, created_at)
           VALUES ($1, 1, 'draft', 'staff', NULL, NULL,
                   'https://example.edu.vn/runtime', 'runtime.txt', 'text/plain',
                   10, $2, $3, $4, $5)
           RETURNING id`,
          [
            runtimeDocument.rows[0].id,
            "c".repeat(64),
            randomUUID(),
            actorId,
            createdAt,
          ],
        );
        await runtime.query(
          `UPDATE public.document_versions
           SET status = 'failed', revision = 1, failure_code = 'INDEX_FAILED'
           WHERE id = $1`,
          [runtimeVersion.rows[0].id],
        );
        const chunk = await runtime.query<{ id: string }>(
          `INSERT INTO public.chunks
           (document_version_id, chunk_index, text, page, sha256)
           VALUES ($1, 0, 'Chunk text', NULL, $2) RETURNING id`,
          [runtimeVersion.rows[0].id, "d".repeat(64)],
        );
        await runtime.query(
          "UPDATE public.chunks SET text = 'Updated chunk' WHERE id = $1",
          [chunk.rows[0].id],
        );
        await runtime.query("DELETE FROM public.chunks WHERE id = $1", [
          chunk.rows[0].id,
        ]);

        for (const [column, value] of [
          ["version", 9],
          ["storage_key", randomUUID()],
          ["sha256", "e".repeat(64)],
          ["access_level", "public"],
        ])
          await assert.rejects(
            runtime.query(
              `UPDATE public.document_versions SET ${column} = $1 WHERE id = $2`,
              [value, runtimeVersion.rows[0].id],
            ),
            { code: "42501" },
          );
        await assert.rejects(
          runtime.query("DELETE FROM public.document_versions WHERE id = $1", [
            runtimeVersion.rows[0].id,
          ]),
          { code: "42501" },
        );
        await assert.rejects(
          runtime.query("DELETE FROM public.documents WHERE id = $1", [
            runtimeDocument.rows[0].id,
          ]),
          { code: "42501" },
        );
      },
    );
  } finally {
    try {
      if (actorId) {
        await admin.query(
          `DELETE FROM public.chunks
           WHERE document_version_id IN
             (SELECT id FROM public.document_versions WHERE created_by = $1)`,
          [actorId],
        );
        await admin.query(
          "DELETE FROM public.document_versions WHERE created_by = $1",
          [actorId],
        );
        await admin.query(
          "DELETE FROM public.documents WHERE created_by = $1",
          [actorId],
        );
        await admin.query("DELETE FROM public.users WHERE issuer = $1", [
          issuer,
        ]);
      }
    } finally {
      await Promise.all([admin.end(), runtime.end()]);
    }
  }
});
