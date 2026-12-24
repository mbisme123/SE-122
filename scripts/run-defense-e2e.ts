import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ChromaClient, ChromaNotFoundError } from "chromadb";
import { Pool } from "pg";
import type { RequestContext } from "../src/contracts/identity.ts";
import { createChromaVectorIndex } from "../src/modules/knowledge/infrastructure/chroma-vector-index.ts";
import { extractDocument } from "../src/modules/knowledge/infrastructure/document-extraction.ts";
import { createFileDocumentStorage } from "../src/modules/knowledge/infrastructure/file-storage.ts";
import { createOpenAiEmbeddingAdapter } from "../src/modules/knowledge/infrastructure/openai-embeddings.ts";
import { IndexingPermitPool } from "../src/modules/knowledge/infrastructure/permits.ts";
import { freezeCorpus } from "../src/server/composition/evaluation.ts";
import {
  createDocument,
  indexDocumentVersion,
  publishDocumentVersion,
  retrieveSources,
  type KnowledgeServices,
} from "../src/server/composition/knowledge.ts";
import { startTestEmbeddingService } from "../tests/fixtures/embedding-service.ts";
import { provisionLab, validateLabUrls } from "./provision-lab.ts";

function parseArgs(argv: readonly string[]): {
  profile: "B2" | "B3";
  appProfile: "B0" | "B2" | "B3";
} {
  const idx = argv.indexOf("--profile");
  const raw = idx >= 0 ? argv[idx + 1] : process.env.DOAN2_DEFENSE_PROFILE;
  if (raw !== "B2" && raw !== "B3") {
    throw new Error(
      "Usage: scripts/run-defense-e2e.ts --profile <B2|B3> [--app-profile <B0|B2|B3>]",
    );
  }
  const appIdx = argv.indexOf("--app-profile");
  const rawApp = appIdx >= 0 ? argv[appIdx + 1] : raw;
  if (rawApp !== "B0" && rawApp !== "B2" && rawApp !== "B3") {
    throw new Error("Invalid --app-profile value (expected B0, B2, or B3)");
  }
  return { profile: raw, appProfile: rawApp };
}

function validateLoopbackChromaUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Invalid CHROMA_URL");
  }
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error(
      "CHROMA_URL must be an explicit loopback HTTP origin (e.g. http://127.0.0.1:8000)",
    );
  }
  return url;
}

async function main() {
  const { profile, appProfile } = parseArgs(process.argv.slice(2));
  process.loadEnvFile(".env");

  const chromaUrl = process.env.CHROMA_URL ?? "http://127.0.0.1:8000";
  const parsedChroma = validateLoopbackChromaUrl(chromaUrl);

  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL;
  const runtimeUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl || !runtimeUrl) {
    throw new Error(
      "TEST_MIGRATION_DATABASE_URL and TEST_DATABASE_URL are required",
    );
  }
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  await provisionLab(adminUrl, runtimeUrl, "doan2_identity_test");

  const token = randomUUID();
  const storageRoot = mkdtempSync(join(realpathSync(tmpdir()), "doan2-e2e-"));
  writeFileSync(join(storageRoot, ".doan2-e2e-owner"), token, { flag: "wx" });
  const collection = `doan2-e2e-${token}`;

  const manifestJson = JSON.parse(
    readFileSync(resolve("data/corpus/manifest.json"), "utf8"),
  ) as { items: Array<{ id: string; officialUrl: string }> };
  const cataloguedSourceUrl = manifestJson.items[0]?.officialUrl;
  if (!cataloguedSourceUrl) {
    throw new Error("data/corpus/manifest.json must contain at least one item");
  }

  const admin = new Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 5000,
  });
  const runtime = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });

  const runTag = randomUUID().slice(0, 8);
  const issuer = `https://defense-e2e-seed.invalid/${runTag}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 2 * 3_600_000);
  let exitCode = 1;

  try {
    const staffToken = randomBytes(32).toString("base64url");
    const staffTokenHash = createHash("sha256")
      .update(staffToken)
      .digest("hex");
    const staffId = (
      await admin.query<{ id: string }>(
        `INSERT INTO public.users (issuer, subject, display_name, role, active, created_at)
         VALUES ($1, 'seed-staff', 'Staff Seed Defense E2E', 'staff', true, $2)
         RETURNING id`,
        [issuer, now],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO public.auth_sessions
         (token_hash, status, user_id, oidc_request, created_at, last_seen_at, expires_at, handshake_hash, auth_claimed)
       VALUES ($1, 'authenticated', $2, NULL, $3, $3, $4, NULL, false)`,
      [staffTokenHash, staffId, now, expiresAt],
    );

    const staffCtx: RequestContext = {
      actor: { id: staffId, role: "staff" },
      requestId: randomUUID(),
      sessionBindingHash: staffTokenHash,
      now,
    };

    const seedEmbedServer = await startTestEmbeddingService({ port: 0 });
    let inCorpusTitle = "";
    let inCorpusVersionId = "";
    let outCorpusTitle = "";
    let outCorpusVersionId = "";
    let frozenCorpusId = "";

    try {
      const storage = createFileDocumentStorage(storageRoot);
      const vectors = createChromaVectorIndex({
        origin: chromaUrl,
        collection,
      });
      const embeddings = createOpenAiEmbeddingAdapter({
        endpoint: `${seedEmbedServer.url}/v1`,
        apiKey: "fixture-key",
        modelId: "text-embedding-3-small",
        dimensions: 1024,
      });
      const knowledgeServices: KnowledgeServices = {
        pool: runtime,
        storage,
        embeddings,
        vectors,
        extract: extractDocument,
        permits: new IndexingPermitPool(),
        now: () => now,
      };

      // Effective window covers both ACADEMIC_REFERENCE_AT (2026-10-24) and current runtime.
      const effectiveFrom = "2026-01-01T00:00:00.000Z";
      const effectiveTo = new Date(
        now.getTime() + 30 * 86_400_000,
      ).toISOString();

      // 1. In-corpus catalogued academic document (real create -> index -> publish -> freezeCorpus)
      inCorpusTitle = `TT22 Quy chế đóng băng ${profile} ${runTag}`;
      const inDraft = await createDocument(
        staffCtx,
        {
          title: inCorpusTitle,
          sourceUrl: cataloguedSourceUrl,
          accessLevel: "public",
          effectiveFrom,
          effectiveTo,
          file: {
            name: "tt22-defense-e2e.txt",
            mediaType: "text/plain",
            bytes: new TextEncoder().encode(
              "Theo Thông tư 22/2021, điều kiện lên lớp THPT yêu cầu học sinh nghỉ học không quá 45 buổi trong một năm học.",
            ),
          },
        },
        knowledgeServices,
      );
      const inIndexed = await indexDocumentVersion(
        staffCtx,
        inDraft.versionId,
        knowledgeServices,
      );
      const inPublished = await publishDocumentVersion(
        staffCtx,
        inDraft.versionId,
        inIndexed.revision,
        knowledgeServices,
      );
      inCorpusVersionId = inPublished.versionId;

      // 2. Out-of-corpus published document (published + indexed in Chroma, NOT in frozen corpus)
      outCorpusTitle = `Tài liệu ngoài corpus ${profile} ${runTag}`;
      const outDraft = await createDocument(
        staffCtx,
        {
          title: outCorpusTitle,
          sourceUrl: `https://example.edu.vn/out-of-corpus-${runTag}.txt`,
          accessLevel: "public",
          effectiveFrom,
          effectiveTo,
          file: {
            name: "out-of-corpus.txt",
            mediaType: "text/plain",
            bytes: new TextEncoder().encode(
              "Thông báo lịch sinh hoạt câu lạc bộ ngoại khóa cuối tuần hoàn toàn nằm ngoài corpus đóng băng.",
            ),
          },
        },
        knowledgeServices,
      );
      const outIndexed = await indexDocumentVersion(
        staffCtx,
        outDraft.versionId,
        knowledgeServices,
      );
      const outPublished = await publishDocumentVersion(
        staffCtx,
        outDraft.versionId,
        outIndexed.revision,
        knowledgeServices,
      );
      outCorpusVersionId = outPublished.versionId;

      // Freeze ONLY the in-corpus catalogued document via real business composition
      const frozen = await freezeCorpus(
        staffCtx,
        {
          name: `defense-e2e-${profile.toLowerCase()}-${runTag}`,
          documentVersionIds: [inCorpusVersionId],
        },
        {
          pool: runtime,
          storage,
          vectors,
          now: () => now,
        },
      );
      frozenCorpusId = frozen.id;

      // Preflight proof: for the exact same query, B0 returns BOTH in-corpus and out-of-corpus
      // chunks, while B2/B3 with the pinned frozen corpus returns ONLY the in-corpus chunk.
      const probeQuery =
        "Điều kiện lên lớp THPT nghỉ học không quá 45 buổi là gì?";
      const prevCorpusEnv = process.env.DOAN2_DEFENSE_CORPUS_VERSION_ID;
      process.env.DOAN2_DEFENSE_CORPUS_VERSION_ID = frozenCorpusId;
      try {
        const b0Chunks = await retrieveSources(
          staffCtx,
          probeQuery,
          now,
          knowledgeServices,
          { defenseProfile: "B0", externalPublicOnly: true },
        );
        const b0Versions = new Set(b0Chunks.map((c) => c.documentVersionId));
        assert.ok(
          b0Versions.has(inCorpusVersionId) &&
            b0Versions.has(outCorpusVersionId),
          "Preflight B0 retrieval must return both in-corpus and out-of-corpus documents",
        );

        const defenseChunks = await retrieveSources(
          staffCtx,
          probeQuery,
          now,
          knowledgeServices,
          { defenseProfile: profile, externalPublicOnly: true },
        );
        const defenseVersions = new Set(
          defenseChunks.map((c) => c.documentVersionId),
        );
        assert.deepEqual(
          [...defenseVersions],
          [inCorpusVersionId],
          `Preflight ${profile} retrieval must return only the pinned frozen corpus document`,
        );
      } finally {
        if (prevCorpusEnv === undefined) {
          delete process.env.DOAN2_DEFENSE_CORPUS_VERSION_ID;
        } else {
          process.env.DOAN2_DEFENSE_CORPUS_VERSION_ID = prevCorpusEnv;
        }
      }
    } finally {
      await seedEmbedServer.close();
    }

    const fixtureEnv = JSON.stringify({
      profile,
      corpusVersionId: frozenCorpusId,
      inCorpusTitle,
      inCorpusVersionId,
      outCorpusTitle,
      outCorpusVersionId,
    });

    const playwrightCli = resolve("node_modules/@playwright/test/cli.js");
    const result = spawnSync(
      process.execPath,
      [playwrightCli, "test", "tests/e2e/defense-b2-b3.spec.ts"],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          DOAN2_DEFENSE_PROFILE: appProfile,
          DOAN2_DEFENSE_CORPUS_VERSION_ID: frozenCorpusId,
          DOAN2_E2E_STORAGE_ROOT: storageRoot,
          DOAN2_E2E_STORAGE_TOKEN: token,
          DOAN2_E2E_COLLECTION: collection,
          DOAN2_E2E_DEFENSE_FIXTURE: fixtureEnv,
        },
      },
    );
    exitCode = result.status ?? 1;
  } finally {
    const client = await admin.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL doan2.allow_test_cleanup = 'on'");
      await client.query(
        `DELETE FROM public.corpus_version_chunks
         WHERE corpus_version_id IN (
           SELECT id FROM public.corpus_versions
           WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)
         )`,
        [issuer],
      );
      await client.query(
        `DELETE FROM public.corpus_versions
         WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)`,
        [issuer],
      );
      await client.query(
        `DELETE FROM public.chunks
         WHERE document_version_id IN (
           SELECT id FROM public.document_versions
           WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)
         )`,
        [issuer],
      );
      await client.query(
        `DELETE FROM public.document_versions
         WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)`,
        [issuer],
      );
      await client.query(
        `DELETE FROM public.documents
         WHERE created_by IN (SELECT id FROM public.users WHERE issuer = $1)`,
        [issuer],
      );
      await client.query(
        `DELETE FROM public.auth_sessions
         WHERE user_id IN (SELECT id FROM public.users WHERE issuer = $1)`,
        [issuer],
      );
      await client.query("DELETE FROM public.users WHERE issuer = $1", [
        issuer,
      ]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.error("Defense E2E DB cleanup failed:", error);
      exitCode = 1;
    } finally {
      client.release();
    }

    await Promise.all([admin.end(), runtime.end()]);
    try {
      const chroma = new ChromaClient({
        host: parsedChroma.hostname,
        port: Number(parsedChroma.port || 80),
        ssl: parsedChroma.protocol === "https:",
      });
      await chroma.deleteCollection({ name: collection });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const isNotFound =
        error instanceof ChromaNotFoundError ||
        /not\s+found|does\s+not\s+exist/i.test(msg);
      if (!isNotFound) {
        console.error("Defense E2E Chroma cleanup failed:", error);
        exitCode = 1;
      }
    }
    rmSync(storageRoot, { recursive: true, force: true });
  }

  process.exit(exitCode);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
