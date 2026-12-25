import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { runWorkerCli } from "../../scripts/eval-worker.ts";
import {
  assertEvalLabOwnership,
  assertEvalLabTarget,
  assertPublicCatalogue,
  resolveEvalLabMarker,
  readCatalogue,
} from "../../scripts/setup-eval-lab.ts";

const PASSWORD = "lab-only-runtime-password";
const url = (hostPort: string, database = "doan2_lab") =>
  `postgresql://doan2_app:${PASSWORD}@${hostPort}/${database}`;
const env = {
  CHROMA_URL: "http://127.0.0.1:8000",
  CHROMA_COLLECTION: "doan2-eval-v1",
  OPENAI_BASE_URL: "http://127.0.0.1:11435/v1",
  DOAN2_EVAL_LAB_EMBEDDINGS: "fake",
};

test("eval lab target accepts only the isolated lab", () => {
  assert.doesNotThrow(() => assertEvalLabTarget(url("127.0.0.1:55440"), env));
});

test("eval lab target refuses every other database target", () => {
  for (const refused of [
    url("127.0.0.1:5432"),
    url("127.0.0.1"),
    url("127.0.0.1:5433"),
    url("127.0.0.1:55437"),
    url("127.0.0.1:55441"),
    url("192.168.1.10:55440"),
    url("db.example.com:55440"),
    url("127.0.0.1:55440", "doan2_identity_test"),
    `${url("127.0.0.1:55440")}?host=db.example.com`,
    "not-a-url",
  ]) {
    assert.throws(
      () => assertEvalLabTarget(refused, env),
      /eval lab/i,
      refused.replace(PASSWORD, "***"),
    );
  }
});

test("eval lab target refuses a foreign vector store", () => {
  for (const override of [
    { CHROMA_COLLECTION: "doan2-knowledge" },
    { CHROMA_COLLECTION: undefined },
    { CHROMA_URL: "http://chroma.example.com:8000" },
    { CHROMA_URL: undefined },
  ]) {
    assert.throws(
      () =>
        assertEvalLabTarget(url("127.0.0.1:55440"), { ...env, ...override }),
      /eval lab/i,
    );
  }
});

test("a lab indexed with fake embeddings cannot be used with a paid provider", () => {
  const paid = {
    ...env,
    DOAN2_EVAL_LAB_EMBEDDINGS: "fake",
    OPENAI_BASE_URL: "https://gateway.example.com/v1",
  };
  assert.throws(
    () => assertEvalLabTarget(url("127.0.0.1:55440"), paid),
    /fake embeddings/i,
  );
  assert.doesNotThrow(() =>
    assertEvalLabTarget(url("127.0.0.1:55440"), {
      ...paid,
      DOAN2_EVAL_LAB_EMBEDDINGS: "gateway",
    }),
  );
});

test("eval lab target needs an explicit provider address for both flags", () => {
  for (const DOAN2_EVAL_LAB_EMBEDDINGS of ["fake", "gateway"]) {
    for (const OPENAI_BASE_URL of [
      undefined,
      "",
      "   ",
      "not-a-url",
      "http://gateway.example.com/v1",
    ]) {
      assert.throws(
        () =>
          assertEvalLabTarget(url("127.0.0.1:55440"), {
            ...env,
            DOAN2_EVAL_LAB_EMBEDDINGS,
            OPENAI_BASE_URL,
          }),
        /eval lab/i,
        `${DOAN2_EVAL_LAB_EMBEDDINGS} with ${JSON.stringify(OPENAI_BASE_URL)}`,
      );
    }
  }
});

test("model worker refuses the main lab database before connecting", async () => {
  await assert.rejects(
    runWorkerCli(
      [
        "--target",
        "lab",
        "--adapter",
        "model",
        "--run-id",
        "0f8b7c1e-2d34-4a56-9b78-1c2d3e4f5a6b",
      ],
      {
        ...env,
        DATABASE_URL: url("127.0.0.1:5432"),
        OPENAI_API_KEY: "fixture-key",
      } as unknown as NodeJS.ProcessEnv,
    ),
    /eval lab/i,
  );
});

const owned = {
  labId: "lab-1",
  container: "lab-1",
  volume: "lab-1",
  collection: "lab-1",
};

test("destroy removes only what carries this lab's label", () => {
  assert.deepEqual(assertEvalLabOwnership(owned), [
    "container",
    "volume",
    "collection",
  ]);
  assert.deepEqual(assertEvalLabOwnership({ ...owned, container: undefined }), [
    "volume",
    "collection",
  ]);
});

test("destroy deletes nothing when any resource is foreign or unlabelled", () => {
  for (const foreign of [
    { container: "lab-2" },
    { volume: null },
    { collection: null },
  ]) {
    assert.throws(
      () => assertEvalLabOwnership({ ...owned, ...foreign }),
      /not created by this eval lab/i,
    );
  }
  assert.throws(
    () => assertEvalLabOwnership({ ...owned, labId: "" }),
    /marker/i,
  );
});

test("eval lab target requires a known embeddings flag", () => {
  for (const flag of [undefined, "", "FAKE", "Gateway", "real", " fake"]) {
    for (const endpoint of [
      "http://127.0.0.1:11435/v1",
      "https://gateway.example.com/v1",
    ]) {
      assert.throws(
        () =>
          assertEvalLabTarget(url("127.0.0.1:55440"), {
            ...env,
            DOAN2_EVAL_LAB_EMBEDDINGS: flag,
            OPENAI_BASE_URL: endpoint,
          }),
        /eval lab/i,
        `flag ${JSON.stringify(flag)} with ${endpoint}`,
      );
    }
  }
});

test("a writing task also pins the admin URL and the document store", () => {
  const root = mkdtempSync(join(tmpdir(), "doan2-eval-lab-test-"));
  try {
    const labDir = join(root, "eval-lab");
    const documents = join(labDir, "documents");
    const outside = join(root, "outside");
    mkdirSync(documents, { recursive: true });
    mkdirSync(outside);
    symlinkSync(outside, join(labDir, "escape"), "junction");
    writeFileSync(join(labDir, "a-file"), "");
    const admin = (hostPort: string, database = "doan2_lab") =>
      `postgresql://doan2_owner:${PASSWORD}@${hostPort}/${database}`;
    const writing = {
      ...env,
      MIGRATION_DATABASE_URL: admin("127.0.0.1:55440"),
      DOCUMENT_STORAGE_ROOT: documents,
    };
    const check = (override: Record<string, string | undefined>) => () =>
      assertEvalLabTarget(
        url("127.0.0.1:55440"),
        { ...writing, ...override },
        { writes: true, labDir },
      );

    assert.doesNotThrow(check({}));
    for (const override of [
      { MIGRATION_DATABASE_URL: undefined },
      { MIGRATION_DATABASE_URL: admin("127.0.0.1:5432") },
      { MIGRATION_DATABASE_URL: admin("127.0.0.1:55440", "postgres") },
      { MIGRATION_DATABASE_URL: admin("db.example.com:55440") },
      { DOCUMENT_STORAGE_ROOT: undefined },
      { DOCUMENT_STORAGE_ROOT: outside },
      { DOCUMENT_STORAGE_ROOT: labDir },
      { DOCUMENT_STORAGE_ROOT: join(documents, "..", "..", "outside") },
      { DOCUMENT_STORAGE_ROOT: join(labDir, "escape") },
      { DOCUMENT_STORAGE_ROOT: join(labDir, "not-there") },
      { DOCUMENT_STORAGE_ROOT: relative(process.cwd(), documents) },
      { DOCUMENT_STORAGE_ROOT: join(labDir, "a-file") },
    ]) {
      assert.throws(check(override), /eval lab/i, Object.keys(override)[0]);
    }
    // A read-only caller does not need either of them.
    assert.doesNotThrow(() => assertEvalLabTarget(url("127.0.0.1:55440"), env));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("destroy uses the Chroma server recorded when the lab was created", () => {
  const marker = JSON.stringify({
    labId: "lab-1",
    chromaUrl: "http://127.0.0.1:8000",
  });
  for (const current of [{}, { CHROMA_URL: "http://127.0.0.1:8000/" }]) {
    assert.deepEqual(resolveEvalLabMarker(marker, current), {
      labId: "lab-1",
      chromaUrl: "http://127.0.0.1:8000",
    });
  }
  assert.throws(
    () => resolveEvalLabMarker(marker, { CHROMA_URL: "http://127.0.0.1:8001" }),
    /nothing was deleted/i,
  );
  for (const broken of [
    "",
    "lab-1",
    "{}",
    '{"labId":"lab-1"}',
    '{"labId":"","chromaUrl":"http://127.0.0.1:8000"}',
  ]) {
    assert.throws(
      () => resolveEvalLabMarker(broken, {}),
      /nothing was deleted/i,
      broken,
    );
  }
});

test("the eval corpus takes public catalogue entries only", () => {
  assert.doesNotThrow(() =>
    assertPublicCatalogue([{ id: "A", accessLevel: "public" }]),
  );
  for (const accessLevel of ["staff", undefined, "PUBLIC"]) {
    assert.throws(
      () =>
        assertPublicCatalogue([
          { id: "A", accessLevel: "public" },
          { id: "B", accessLevel },
        ]),
      /B/,
    );
  }
});

/** Refuses any non-loopback fetch in the child, whatever the code under test does. */
const LOOPBACK_ONLY = `data:text/javascript,
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const host = new URL(input?.url ?? input).hostname;
    if (host !== "127.0.0.1") throw new Error("test blocked a request");
    return real(input, init);
  };`;

test("gateway create without a provider address stops before anything else", async () => {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(500).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as { port: number };
    for (const OPENAI_BASE_URL of [undefined, "", "   "]) {
      const stderr = await new Promise<string>((done) => {
        const child = spawn(
          process.execPath,
          [
            "--conditions=react-server",
            "--import",
            LOOPBACK_ONLY,
            "scripts/setup-eval-lab.ts",
            "create",
            "--embeddings",
            "gateway",
          ],
          {
            // Built from nothing: no .env, and no PATH to find Docker with.
            env: {
              SystemRoot: process.env.SystemRoot,
              PATH: "",
              CHROMA_URL: `http://127.0.0.1:${port}`,
              OPENAI_API_KEY: "fixture-key",
              DOAN2_EVAL_ALLOW_PAID_PROVIDER: "1",
              ...(OPENAI_BASE_URL === undefined ? {} : { OPENAI_BASE_URL }),
            } as unknown as NodeJS.ProcessEnv,
            stdio: ["ignore", "ignore", "pipe"],
          },
        );
        let text = "";
        child.stderr.on("data", (chunk) => (text += chunk));
        child.on("close", () => done(text));
      });
      assert.match(stderr, /OPENAI_BASE_URL/, JSON.stringify(OPENAI_BASE_URL));
    }
    assert.equal(requests, 0);
  } finally {
    server.close();
  }
});

test("adversarial seed refuses a target outside the eval lab before writing", async () => {
  const child = spawn(
    process.execPath,
    ["--conditions=react-server", "scripts/seed-adversarial-corpus.ts"],
    {
      env: {
        ...process.env,
        ...env,
        // Nothing listens on port 1: a connection attempt would not say this.
        DATABASE_URL: url("127.0.0.1:1"),
      },
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const code = await new Promise((done) => child.on("close", done));
  assert.equal(code, 1);
  assert.match(stderr, /Refusing target outside the eval lab/);
});

test("the lab reads its catalogue from the checkout, not the calling folder", async () => {
  const before = process.cwd();
  const elsewhere = await mkdtemp(join(tmpdir(), "doan2-elsewhere-"));
  try {
    process.chdir(elsewhere);
    assert.ok(readCatalogue().length > 1);
  } finally {
    process.chdir(before);
    await rm(elsewhere, { recursive: true, force: true });
  }
});
