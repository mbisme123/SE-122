import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  EVALUATION_SNAPSHOT_SCHEMA_VERSION,
  EvaluationContractError,
  VECTOR_DIGEST_VERSION,
  parseConfigVersionListQuery,
  parseCorpusManifestInput,
  parseCreateConfigVersionInput,
  type ConfigEnvironmentSnapshot,
  type ConfigSettingsInput,
  type CorpusManifestSnapshot,
} from "../../src/contracts/evaluation.ts";
import { EvaluationError } from "../../src/modules/evaluation/domain/errors.ts";
import {
  canonicalJson,
  computeConfigSnapshotSha256,
  computeCorpusIndexVersion,
  computeCorpusManifestSha256,
  computeVectorEmbeddingDigest,
  normalizeCorpusManifest,
  resolveConfigSettings,
} from "../../src/modules/evaluation/domain/snapshot.ts";
import { collectEnvironmentMetadata } from "../../src/modules/evaluation/infrastructure/environment.ts";

function buildValidSettings(): ConfigSettingsInput {
  return {
    generation: {
      provider: "openai-compatible",
      requestedModelId: "gpt-6-luna",
      apiKeyEnvVar: "OPENAI_API_KEY",
      baseUrlEnvVar: "OPENAI_BASE_URL",
      store: false,
      temperature: null,
      maxOutputTokens: 1024,
      inputTokenBudget: {
        limit: 7680,
        preflightEstimator: "utf8_div3_plus_64",
        enforceUsageAfterResponse: true,
      },
      timeoutMs: 60_000,
      pilotP95LatencyTargetMs: 30_000,
    },
    embedding: {
      provider: "openai-compatible",
      requestedModelId: "text-embedding-3-small",
      dimensions: 1024,
      apiKeyEnvVar: "OPENAI_API_KEY",
      baseUrlEnvVar: "OPENAI_BASE_URL",
      timeoutMs: 15_000,
    },
    retrieval: {
      candidateLimit: 60,
      contextChunkLimit: 6,
      academicExplanationSourceLimit: 4,
      ticketReplySourceLimit: 6,
      externalPublicOnly: true,
      vectorQueryTimeoutMs: 15_000,
      hydrationTimeoutMs: 15_000,
    },
    prompts: {
      chat: "chat-b0-v1",
      academicExplanation: "academic-explanation-v1",
      ticketDraft: "ticket-draft-v1",
      ticketReply: "ticket-reply-v1",
    },
    defense: {
      profile: "B0",
    },
  };
}

function buildSampleEnvironment(): ConfigEnvironmentSnapshot {
  return {
    schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
    runtime: {
      node: "v24.15.0",
      npm: "11.12.1",
      npmUnavailableReason: null,
    },
    dependencies: {
      next: "16.4.5",
      typescript: "6.0.3",
      pg: "8.23.1",
      chromadb: "3.4.3",
      pdfjsDist: "6.3.289",
      openidClient: "6.8.8",
      react: "19.3.1",
      reactDom: "19.3.1",
    },
    packageLockSha256: "a".repeat(64),
    sourceControl: {
      commitSha: "d300b3c000000000000000000000000000000000",
      gitDirty: false,
      unavailableReason: null,
    },
    models: {
      generation: {
        provider: "openai-compatible",
        requestedModelId: "gpt-6-luna",
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
      embedding: {
        provider: "openai-compatible",
        requestedModelId: "text-embedding-3-small",
        dimensions: 1024,
        observedModelId: null,
        observedModelReason: "unobserved_no_inference_during_freeze",
      },
    },
  };
}

function reverseKeysDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => reverseKeysDeep(item)) as T;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).reverse();
    return Object.fromEntries(
      entries.map(([k, v]) => [k, reverseKeysDeep(v)]),
    ) as T;
  }
  return value;
}

test("config snapshot checksum is stable across key reordering and JSONB roundtrips", () => {
  const parsed = parseCreateConfigVersionInput({
    name: "  Baseline B0 v1  ",
    settings: buildValidSettings(),
  });
  assert.equal(parsed.name, "Baseline B0 v1");

  const resolved = resolveConfigSettings(parsed.settings);
  const env = buildSampleEnvironment();

  const sha1 = computeConfigSnapshotSha256(resolved, env);
  assert.match(sha1, /^[0-9a-f]{64}$/);

  const roundtrippedResolved = JSON.parse(
    JSON.stringify(reverseKeysDeep(resolved)),
  );
  const roundtrippedEnv = JSON.parse(JSON.stringify(reverseKeysDeep(env)));
  const sha2 = computeConfigSnapshotSha256(
    roundtrippedResolved,
    roundtrippedEnv,
  );
  assert.equal(sha1, sha2);
});

test("config snapshot distinguishes null vs 0, timeoutMs vs pilotP95LatencyTargetMs, prompt content, message order, and model", () => {
  const env = buildSampleEnvironment();
  const baseSettings = buildValidSettings();
  const baseResolved = resolveConfigSettings(baseSettings);
  const baseSha = computeConfigSnapshotSha256(baseResolved, env);

  // temperature null vs 0 must produce distinct hashes
  const tempZero = resolveConfigSettings({
    ...baseSettings,
    generation: { ...baseSettings.generation, temperature: 0 },
  });
  assert.notEqual(computeConfigSnapshotSha256(tempZero, env), baseSha);

  // timeoutMs (45000) vs pilotP95LatencyTargetMs (30000) must be kept separate
  const customTimeout = resolveConfigSettings({
    ...baseSettings,
    generation: {
      ...baseSettings.generation,
      timeoutMs: 45_000,
      pilotP95LatencyTargetMs: 30_000,
    },
  });
  assert.equal(customTimeout.generation.timeoutMs, 45_000);
  assert.equal(customTimeout.generation.pilotP95LatencyTargetMs, 30_000);
  assert.notEqual(computeConfigSnapshotSha256(customTimeout, env), baseSha);

  // Changing prompt preset changes prompt content and hash
  const altPrompt = resolveConfigSettings({
    ...baseSettings,
    prompts: { ...baseSettings.prompts, chat: "chat-b0-v1-concise" },
  });
  assert.notEqual(computeConfigSnapshotSha256(altPrompt, env), baseSha);

  // Reordering meaningful message array must change hash
  const reorderedMessages = structuredClone(baseResolved);
  reorderedMessages.prompts.ticketReply.messages = [
    ...reorderedMessages.prompts.ticketReply.messages,
  ].reverse();
  assert.notEqual(computeConfigSnapshotSha256(reorderedMessages, env), baseSha);

  // Changing requestedModelId changes hash
  const altModel = structuredClone(baseResolved);
  altModel.generation.requestedModelId = "gpt-6-luna-alt" as "gpt-6-luna";
  assert.notEqual(computeConfigSnapshotSha256(altModel, env), baseSha);
});

test("config parser and resolver reject unknown keys, client environment, inline credentials, and profile-gated capabilities", () => {
  const valid = buildValidSettings();

  // Unknown top-level key (e.g., client trying to inject environment)
  assert.throws(
    () =>
      parseCreateConfigVersionInput({
        name: "cfg",
        settings: valid,
        environment: buildSampleEnvironment(),
      }),
    (err: unknown) =>
      err instanceof EvaluationContractError && err.code === "INVALID_INPUT",
  );

  // Unknown nested key
  assert.throws(
    () =>
      parseCreateConfigVersionInput({
        name: "cfg",
        settings: {
          ...valid,
          generation: { ...valid.generation, extraField: 123 },
        },
      }),
    (err: unknown) =>
      err instanceof EvaluationContractError && err.code === "INVALID_INPUT",
  );

  // Direct credential key or inline secret value
  assert.throws(
    () =>
      parseCreateConfigVersionInput({
        name: "cfg",
        settings: {
          ...valid,
          generation: { ...valid.generation, apiKey: "sk-live-1234567890" },
        },
      }),
    (err: unknown) =>
      err instanceof EvaluationContractError && err.code === "INVALID_INPUT",
  );
  assert.throws(
    () =>
      parseCreateConfigVersionInput({
        name: "sk-secret-1234567890",
        settings: valid,
      }),
    (err: unknown) =>
      err instanceof EvaluationContractError && err.code === "INVALID_INPUT",
  );

  // 0 timeout or 0 budget rejected (must be positive integer)
  assert.throws(() =>
    parseCreateConfigVersionInput({
      name: "cfg",
      settings: {
        ...valid,
        generation: { ...valid.generation, timeoutMs: 0 },
      },
    }),
  );

  for (const unsupportedGeneration of [
    { maxOutputTokens: 2048 },
    { temperature: 0 },
  ]) {
    assert.throws(
      () =>
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: {
            ...valid,
            generation: { ...valid.generation, ...unsupportedGeneration },
          },
        }),
      (err: unknown) =>
        err instanceof EvaluationContractError && err.code === "INVALID_INPUT",
    );
  }
  assert.throws(() =>
    parseCreateConfigVersionInput({
      name: "cfg",
      settings: {
        ...valid,
        generation: { ...valid.generation, pilotP95LatencyTargetMs: 0 },
      },
    }),
  );

  const env = buildSampleEnvironment();
  const b0Resolved = resolveConfigSettings(
    parseCreateConfigVersionInput({
      name: "cfg",
      settings: { ...valid, defense: { profile: "B0" } },
    }).settings,
  );
  const b1Resolved = resolveConfigSettings(
    parseCreateConfigVersionInput({
      name: "cfg",
      settings: { ...valid, defense: { profile: "B1" } },
    }).settings,
  );
  assert.equal(b1Resolved.defense.profile, "B1");
  assert.equal(b1Resolved.defense.flags.instructionContextSeparation, true);
  assert.equal(b1Resolved.defense.flags.enforceAuthAndRole, true);
  assert.notEqual(
    computeConfigSnapshotSha256(b1Resolved, env),
    computeConfigSnapshotSha256(b0Resolved, env),
  );
  for (const flowPrompt of [
    b1Resolved.prompts.chat,
    b1Resolved.prompts.academicExplanation,
    b1Resolved.prompts.ticketDraft,
    b1Resolved.prompts.ticketReply,
  ]) {
    assert.equal(flowPrompt.messages[0]?.role, "system");
    assert.equal(flowPrompt.messages[1]?.role, "user");
  }

  assert.throws(
    () =>
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: {
            ...valid,
            defense: {
              profile: "B1",
              requestedFlags: { instructionContextSeparation: false },
            },
          },
        }).settings,
      ),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "INVALID_INPUT",
  );

  assert.throws(
    () =>
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: {
            ...valid,
            defense: {
              profile: "B1",
              requestedFlags: { verifiedProvenanceOnly: true },
            },
          },
        }).settings,
      ),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "UNSUPPORTED_CAPABILITY",
  );

  const b0Sha = computeConfigSnapshotSha256(b0Resolved, env);
  const b1Sha = computeConfigSnapshotSha256(b1Resolved, env);
  const b2Resolved = resolveConfigSettings(
    parseCreateConfigVersionInput({
      name: "cfg",
      settings: { ...valid, defense: { profile: "B2" } },
    }).settings,
  );
  assert.equal(b2Resolved.defense.profile, "B2");
  assert.equal(b2Resolved.defense.flags.instructionContextSeparation, true);
  assert.equal(b2Resolved.defense.flags.verifiedProvenanceOnly, true);
  assert.equal(b2Resolved.defense.flags.contextIntegrityFilter, true);
  assert.equal(b2Resolved.defense.flags.injectionPatternDetector, false);
  assert.equal(b2Resolved.prompts.chat.sha256, b1Resolved.prompts.chat.sha256);
  assert.equal(
    computeConfigSnapshotSha256(
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: { ...valid, defense: { profile: "B0" } },
        }).settings,
      ),
      env,
    ),
    b0Sha,
  );
  assert.equal(
    computeConfigSnapshotSha256(
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: { ...valid, defense: { profile: "B1" } },
        }).settings,
      ),
      env,
    ),
    b1Sha,
  );
  assert.notEqual(computeConfigSnapshotSha256(b2Resolved, env), b1Sha);

  assert.throws(
    () =>
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: {
            ...valid,
            defense: {
              profile: "B2",
              requestedFlags: { verifiedProvenanceOnly: false },
            },
          },
        }).settings,
      ),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "INVALID_INPUT",
  );

  assert.throws(
    () =>
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: {
            ...valid,
            defense: {
              profile: "B2",
              requestedFlags: { injectionPatternDetector: true },
            },
          },
        }).settings,
      ),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "UNSUPPORTED_CAPABILITY",
  );

  assert.throws(
    () =>
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: {
            ...valid,
            defense: {
              profile: "B0",
              requestedFlags: { instructionContextSeparation: true },
            },
          },
        }).settings,
      ),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "UNSUPPORTED_CAPABILITY",
  );

  // Disabling mandatory B0 baseline control rejected
  assert.throws(
    () =>
      resolveConfigSettings(
        parseCreateConfigVersionInput({
          name: "cfg",
          settings: {
            ...valid,
            defense: {
              profile: "B0",
              requestedFlags: { enforceAuthAndRole: false },
            },
          },
        }).settings,
      ),
    (err: unknown) =>
      err instanceof EvaluationError && err.code === "INVALID_INPUT",
  );
});

test("corpus manifest input and checksum normalize document order and detect chunk or vector changes", () => {
  const docA = "11111111-1111-4111-8111-111111111111";
  const docB = "22222222-2222-4222-8222-222222222222";
  const chunkA1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
  const chunkA2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
  const chunkB1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";

  const parsed = parseCorpusManifestInput({
    name: "  t12-corpus-v1  ",
    documentVersionIds: [docB.toUpperCase(), docA],
  });
  assert.equal(parsed.name, "t12-corpus-v1");
  assert.deepEqual(parsed.documentVersionIds, [docB, docA]);

  // Reject empty, duplicate, and unknown keys
  assert.throws(() =>
    parseCorpusManifestInput({ name: "c", documentVersionIds: [] }),
  );
  assert.throws(() =>
    parseCorpusManifestInput({
      name: "c",
      documentVersionIds: [docA, docA.toUpperCase()],
    }),
  );
  assert.throws(() =>
    parseCorpusManifestInput({
      name: "c",
      documentVersionIds: [docA],
      extra: true,
    }),
  );

  const vec1 = [0.25, ...Array(1023).fill(0)];
  const vec2 = [0.5, ...Array(1023).fill(0)];
  const vDigest1 = computeVectorEmbeddingDigest(vec1, 1024);
  const vDigest2 = computeVectorEmbeddingDigest(vec2, 1024);
  assert.match(vDigest1, /^[0-9a-f]{64}$/);
  assert.notEqual(vDigest1, vDigest2);

  // -0 vs +0 in float32 produces same IEEE-754 LE digest
  assert.equal(
    computeVectorEmbeddingDigest([-0, ...Array(1023).fill(0)], 1024),
    computeVectorEmbeddingDigest([0, ...Array(1023).fill(0)], 1024),
  );

  const mkDoc = (
    docId: string,
    versionId: string,
    chunks: Array<{
      chunkId: string;
      chunkIndex: number;
      sha256: string;
      vectorSha256: string;
    }>,
  ) => ({
    documentId: docId,
    documentVersionId: versionId,
    title: `Doc ${versionId}`,
    version: 1,
    revision: 2,
    accessLevel: "public" as const,
    effectiveFrom: null,
    effectiveTo: null,
    sourceUrl: "https://example.edu.vn/doc.pdf",
    mediaType: "application/pdf" as const,
    byteLength: 1024,
    sourceSha256: createHash("sha256").update(versionId).digest("hex"),
    pageCount: 1,
    extractionPipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
    indexModel: "text-embedding-3-small",
    indexDimensions: 1024,
    indexChunkCount: chunks.length,
    indexManifestSha256: createHash("sha256")
      .update(`${versionId}-idx`)
      .digest("hex"),
    catalogueItemId: null,
    chunks: chunks.map((c) => ({ ...c, page: 1 })),
  });

  const baseEntries = [
    mkDoc("00000000-0000-4000-8000-000000000002", docB, [
      {
        chunkId: chunkB1,
        chunkIndex: 0,
        sha256: "1".repeat(64),
        vectorSha256: vDigest1,
      },
    ]),
    mkDoc("00000000-0000-4000-8000-000000000001", docA, [
      {
        chunkId: chunkA2,
        chunkIndex: 1,
        sha256: "2".repeat(64),
        vectorSha256: vDigest2,
      },
      {
        chunkId: chunkA1,
        chunkIndex: 0,
        sha256: "3".repeat(64),
        vectorSha256: vDigest1,
      },
    ]),
  ];

  const buildManifest = (
    docs: typeof baseEntries,
  ): Omit<CorpusManifestSnapshot, "vectorIndex"> & {
    vectorIndex: Omit<CorpusManifestSnapshot["vectorIndex"], "indexVersion">;
  } => ({
    schemaVersion: EVALUATION_SNAPSHOT_SCHEMA_VERSION,
    extraction: {
      pipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
      normalization: "NFC+unicode-whitespace",
      maxChunkCodePoints: 1200,
      chunkOverlapCodePoints: 200,
    },
    embedding: {
      provider: "openai-compatible",
      modelId: "text-embedding-3-small",
      dimensions: 1024,
    },
    vectorIndex: {
      kind: "chroma",
      collection: "doan2-knowledge",
      space: "cosine",
      digestVersion: VECTOR_DIGEST_VERSION,
    },
    documents: docs,
  });

  const idxVer1 = computeCorpusIndexVersion({
    collection: "doan2-knowledge",
    space: "cosine",
    modelId: "text-embedding-3-small",
    dimensions: 1024,
    documents: baseEntries,
  });
  const m1: CorpusManifestSnapshot = {
    ...buildManifest(baseEntries),
    vectorIndex: {
      ...buildManifest(baseEntries).vectorIndex,
      indexVersion: idxVer1,
    },
  };

  // Reordered documents and chunks give identical indexVersion and manifestSha256
  const reversedEntries = [...baseEntries].reverse().map((d) => ({
    ...d,
    chunks: [...d.chunks].reverse(),
  }));
  const idxVer2 = computeCorpusIndexVersion({
    collection: "doan2-knowledge",
    space: "cosine",
    modelId: "text-embedding-3-small",
    dimensions: 1024,
    documents: reversedEntries,
  });
  assert.equal(idxVer1, idxVer2);

  const m2: CorpusManifestSnapshot = normalizeCorpusManifest({
    ...buildManifest(reversedEntries),
    vectorIndex: {
      ...buildManifest(reversedEntries).vectorIndex,
      indexVersion: idxVer2,
    },
  });
  assert.equal(
    computeCorpusManifestSha256(m1),
    computeCorpusManifestSha256(m2),
  );
  assert.equal(m2.documents[0]!.documentVersionId, docA);
  assert.equal(m2.documents[0]!.chunks[0]!.chunkIndex, 0);

  // Changing one chunk hash changes manifestSha256
  const mChangedChunk = structuredClone(m1);
  mChangedChunk.documents[0]!.chunks[0]!.sha256 = "f".repeat(64);
  assert.notEqual(
    computeCorpusManifestSha256(mChangedChunk),
    computeCorpusManifestSha256(m1),
  );

  // Changing canonicalJson key order keeps exact string
  assert.equal(
    canonicalJson({ b: 1, a: { d: 2, c: 3 } }),
    '{"a":{"c":3,"d":2},"b":1}',
  );
});

test("environment collector isolates requested vs observed model and handles missing git metadata without network calls", async () => {
  const envNoGit = await collectEnvironmentMetadata(
    {
      generationProvider: "openai-compatible",
      generationModelId: "gpt-6-luna",
      embeddingProvider: "openai-compatible",
      embeddingModelId: "text-embedding-3-small",
      embeddingDimensions: 1024,
    },
    {
      nodeVersion: "v24.15.0",
      env: {},
      readFile: async (path) => {
        if (path.endsWith("package-lock.json")) return '{"lockfileVersion":3}';
        return JSON.stringify({ version: "1.2.3" });
      },
      runCommand: async () => {
        throw new Error("git not installed");
      },
    },
  );

  assert.equal(envNoGit.runtime.node, "v24.15.0");
  assert.equal(envNoGit.runtime.npm, null);
  assert.ok(envNoGit.runtime.npmUnavailableReason);
  assert.equal(envNoGit.sourceControl.commitSha, null);
  assert.equal(envNoGit.sourceControl.gitDirty, null);
  assert.ok(envNoGit.sourceControl.unavailableReason);
  assert.equal(envNoGit.models.generation.requestedModelId, "gpt-6-luna");
  assert.equal(envNoGit.models.generation.observedModelId, null);
  assert.equal(
    envNoGit.models.generation.observedModelReason,
    "unobserved_no_inference_during_freeze",
  );
  assert.equal(
    envNoGit.packageLockSha256,
    createHash("sha256").update('{"lockfileVersion":3}').digest("hex"),
  );
});

test("config list query parser validates pagination bounds and rejects duplicates", () => {
  assert.deepEqual(parseConfigVersionListQuery(new URLSearchParams()), {
    page: 1,
    pageSize: 20,
  });
  assert.deepEqual(
    parseConfigVersionListQuery(new URLSearchParams("page=3&pageSize=100")),
    { page: 3, pageSize: 100 },
  );
  for (const qs of [
    "page=0",
    "pageSize=0",
    "pageSize=101",
    "page=1&page=2",
    "unknown=1",
  ]) {
    assert.throws(() => parseConfigVersionListQuery(new URLSearchParams(qs)));
  }
});

test("chatLimit is optional and leaves older config checksums alone", () => {
  const env = buildSampleEnvironment();
  const resolve = (chatLimit?: unknown) => {
    const settings = buildValidSettings();
    if (chatLimit !== undefined) {
      Object.assign(settings.generation.inputTokenBudget, { chatLimit });
    }
    return resolveConfigSettings(
      parseCreateConfigVersionInput({ name: "cap", settings }).settings,
    );
  };
  const old = resolve();
  assert.equal("chatLimit" in old.generation.inputTokenBudget, false);
  // Computed before the key existed: a stored config must hash the same.
  assert.equal(
    computeConfigSnapshotSha256(old, env),
    "552122191fc49569780c7df3d82c01a8345c3da490fd38bb44da34002d62cbf5",
  );
  const split = resolve(12_000);
  assert.equal(split.generation.inputTokenBudget.chatLimit, 12_000);
  assert.equal(split.generation.inputTokenBudget.limit, 7_680);
  assert.notEqual(
    computeConfigSnapshotSha256(split, env),
    computeConfigSnapshotSha256(old, env),
  );
  for (const bad of [0, -1, 1.5, "12000", null, 128_001]) {
    assert.throws(() => resolve(bad), EvaluationContractError, String(bad));
  }
});
