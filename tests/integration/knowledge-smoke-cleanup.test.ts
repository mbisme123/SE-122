import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { ChromaClient, ChromaNotFoundError } from "chromadb";
import { Pool } from "pg";
import { validateLabUrls } from "../../scripts/provision-lab.ts";
import { startTestEmbeddingService } from "../fixtures/embedding-service.ts";

test("knowledge smoke cleans indexed resources after controlled failure and preserves unrelated resources", async () => {
  validateLabUrls(
    process.env.TEST_MIGRATION_DATABASE_URL!,
    process.env.TEST_DATABASE_URL!,
    "doan2_identity_test",
  );
  const url = new URL(process.env.CHROMA_URL!);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  const chroma = new ChromaClient({
    host: url.hostname,
    port: Number(url.port || 80),
    fetchOptions: { signal: AbortSignal.timeout(15000) },
  });
  const admin = new Pool({
    connectionString: process.env.TEST_MIGRATION_DATABASE_URL,
    connectionTimeoutMillis: 5000,
  });
  const sentinel = `doan2-cleanup-sentinel-${randomUUID()}`;
  const fixture = await startTestEmbeddingService({ port: 11435 });
  let ownsSentinel = false;
  try {
    await chroma.createCollection({ name: sentinel, embeddingFunction: null });
    ownsSentinel = true;
    await admin.query(
      "INSERT INTO public.users (issuer, subject, display_name, created_at) VALUES ($1, 'sentinel', 'Cleanup sentinel', now())",
      [sentinel],
    );
    let report:
      | {
          runId: string;
          collection: string;
          temporaryDirectory: string;
          outcome: string;
          cleanup: boolean;
          requestCount: number;
        }
      | undefined;
    try {
      await promisify(execFile)(
        process.execPath,
        [
          "--conditions=react-server",
          "--require",
          resolve("tests/fixtures/gemini-e2e-interceptor.cjs"),
          "scripts/smoke-knowledge.ts",
          "--confirm-live-openai",
          "--fail-after-index",
        ],
        {
          timeout: 60000,
          env: {
            ...process.env,
            NODE_OPTIONS: "",
            OPENAI_API_KEY: "fixture-key",
            OPENAI_BASE_URL: "https://api.shopaikey.com/v1",
            OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
          },
        },
      );
      assert.fail("The controlled failure must exit with a failure status");
    } catch (error) {
      const failure = error as Error & {
        code: number;
        stdout: string;
        stderr: string;
      };
      assert.equal(failure.code, 1);
      assert.match(failure.stderr, /Knowledge smoke failed/);
      report = JSON.parse(failure.stdout.trim().split("\n").at(-1)!);
    }
    assert.ok(report);
    assert.equal(report.outcome, "controlled_failure_after_index");
    assert.equal(report.cleanup, true);
    assert.equal(report.requestCount, 2);
    assert.equal(report.collection, `doan2-smoke-${report.runId}`);
    assert.match(report.temporaryDirectory, /^doan2-smoke-[a-z0-9]+$/i);
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM public.users WHERE issuer=$1",
          [`https://knowledge-smoke.invalid/${report.runId}`],
        )
      ).rows[0].count,
      0,
    );
    await assert.rejects(
      chroma.getCollection({
        name: report.collection,
      }),
      ChromaNotFoundError,
    );
    await assert.rejects(access(join(tmpdir(), report.temporaryDirectory)), {
      code: "ENOENT",
    });
    assert.equal(
      (
        await admin.query(
          "SELECT count(*)::int AS count FROM public.users WHERE issuer=$1",
          [sentinel],
        )
      ).rows[0].count,
      1,
    );
    assert.equal(
      (await chroma.getCollection({ name: sentinel })).name,
      sentinel,
    );
    fixture.setScenario({ type: "generation-error" });
    try {
      await promisify(execFile)(
        process.execPath,
        [
          "--conditions=react-server",
          "--require",
          resolve("tests/fixtures/gemini-e2e-interceptor.cjs"),
          "scripts/smoke-chat.ts",
          "--confirm-live-openai",
        ],
        {
          timeout: 60000,
          env: {
            ...process.env,
            NODE_OPTIONS: "",
            OPENAI_API_KEY: "fixture-key",
            OPENAI_BASE_URL: "https://api.shopaikey.com/v1",
            OPENAI_EMBEDDING_MODEL: "text-embedding-3-small",
            OPENAI_GENERATION_MODEL: "gpt-6-luna",
          },
        },
      );
      assert.fail("The provider outage must fail the chat smoke");
    } catch (error) {
      const failure = error as Error & { code: number; stdout: string };
      assert.equal(failure.code, 1);
      const failedChat = JSON.parse(failure.stdout.trim().split("\n").at(-1)!);
      assert.equal(failedChat.outcome, "failed");
      assert.equal(failedChat.stage, "generation");
      assert.equal(failedChat.generationErrorCode, "GENERATION_UNAVAILABLE");
      assert.equal(failedChat.cleanup, true);
      assert.doesNotMatch(
        failure.stdout,
        /fixture-key|Bearer|Lịch học giả lập/,
      );
      assert.equal(
        (
          await admin.query(
            "SELECT count(*)::int AS count FROM public.users WHERE issuer=$1",
            [`https://chat-smoke.invalid/${failedChat.runId}`],
          )
        ).rows[0].count,
        0,
      );
      await assert.rejects(
        chroma.getCollection({
          name: failedChat.collection,
        }),
        ChromaNotFoundError,
      );
    }
  } finally {
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [sentinel]);
    if (ownsSentinel) await chroma.deleteCollection({ name: sentinel });
    await admin.end();
    await fixture.close();
  }
});
