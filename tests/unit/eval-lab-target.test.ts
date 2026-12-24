import assert from "node:assert/strict";
import test from "node:test";
import { runWorkerCli } from "../../scripts/eval-worker.ts";
import {
  assertEvalLabOwnership,
  assertEvalLabTarget,
} from "../../scripts/setup-eval-lab.ts";

const PASSWORD = "lab-only-runtime-password";
const url = (hostPort: string, database = "doan2_lab") =>
  `postgresql://doan2_app:${PASSWORD}@${hostPort}/${database}`;
const env = {
  CHROMA_URL: "http://127.0.0.1:8000",
  CHROMA_COLLECTION: "doan2-eval-v1",
  OPENAI_BASE_URL: "http://127.0.0.1:11435/v1",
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
