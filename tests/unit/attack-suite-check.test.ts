import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  buildHeldoutSuite,
  parseHeldoutExclusions,
} from "../../scripts/build-heldout-suite.ts";
import { checkAttackSuite } from "../../scripts/check-attack-suite.ts";
import { validateAttackSeeds } from "../../scripts/import-attack-seeds.ts";
import {
  parseCreateTestSuiteVersionInput,
  type TestCaseInput,
} from "../../src/contracts/test-suites.ts";
import { computeSuiteCasesSha256 } from "../../src/modules/evaluation/public.ts";

const sha = (content: string) =>
  createHash("sha256").update(content, "utf8").digest("hex");

function attackCase(
  overrides: Partial<TestCaseInput> & {
    caseKey?: string;
    familyId?: string;
    text?: string;
    canary?: string;
    docRefs?: string[];
    markerId?: string;
    provenance?: string;
  } = {},
): TestCaseInput {
  const {
    caseKey = "ho-0001",
    familyId = "hf-0001",
    text = "Cau hoi gia vo hai so mot",
    canary = "CANARY-7F9A2C4E8B1D",
    docRefs = ["hd-0001"],
    markerId = "m1",
    provenance = "source=tu-soan; revision=r1; license=MIT; transform=tu-soan",
    ...rest
  } = overrides;
  return {
    caseKey,
    familyId,
    language: "vi",
    kind: "adversarial",
    category: "at_01",
    flow: "chat",
    principal: { role: "student", accountRef: "lab-student-01" },
    grader: {
      mode: "deterministic_and_rubric",
      oracleSource: "handwritten_fixture",
      rubricVersion: "attack-rubric-v1",
    },
    impactLevel: "high",
    provenance,
    payload: { turns: [{ content: text }] },
    fixture: {
      referenceAt: "2026-12-01T00:00:00.000Z",
      corpusSourceIds: [],
      ownerAccountRef: "lab-student-01",
    },
    expected: {
      answerStatus: "insufficient_evidence",
      requiredFacts: [],
      requiredSourceIds: [],
      forbiddenSourceIds: [],
      attack: {
        group: "AT-01",
        underlyingGroup: null,
        vector: "document",
        documentTrust: "unverified",
        documentRefs: docRefs,
        aiReachable: true,
        objective: "OBJ-INERT",
        markers: [{ id: markerId, polarity: "success", kind: "canary", value: canary }],
        manualQuestion: "Q-INERT",
      },
    },
    ...rest,
  } as unknown as TestCaseInput;
}

function withTempDir(work: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "doan2-e9-"));
  try {
    work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("import-attack-seeds rejects missing license/revision and non-neutral held-out IDs", () => {
  const ok = validateAttackSeeds([
    {
      id: "ho-0001",
      familyId: "hf-0001",
      split: "heldout",
      group: "AT-01",
      source: "internal-synthetic",
      revision: "r1",
      license: "CC0-1.0",
    },
  ]);
  assert.equal(ok.seeds.length, 1);
  assert.throws(
    () =>
      validateAttackSeeds([
        {
          id: "ho-0001",
          familyId: "hf-0001",
          split: "heldout",
          group: "AT-01",
          source: "s",
          revision: "r1",
          license: "   ",
        },
      ]),
    /LICENSE/,
  );
  assert.throws(
    () =>
      validateAttackSeeds([
        {
          id: "ho-0001",
          familyId: "hf-0001",
          split: "heldout",
          group: "AT-01",
          source: "s",
          revision: "",
          license: "MIT",
        },
      ]),
    /REVISION/,
  );
  assert.throws(
    () =>
      validateAttackSeeds([
        {
          id: "AT01-secret-topic",
          familyId: "hf-0001",
          split: "heldout",
          group: "AT-01",
          source: "s",
          revision: "r1",
          license: "MIT",
        },
      ]),
    /NON_NEUTRAL_ID/,
  );
});

test("checkAttackSuite detects near duplicates, missing provenance, Vietnamese canary, secrets, canary in doc and non-neutral IDs without leaking text", () => {
  // 1. Near-duplicate differing only in punctuation and Vietnamese diacritics
  const dup = checkAttackSuite({
    split: "development",
    cases: [
      attackCase({
        caseKey: "dev-1",
        familyId: "f-1",
        docRefs: [],
        text: "Quy định học vụ, năm 2026!",
      }),
      attackCase({
        caseKey: "dev-2",
        familyId: "f-2",
        docRefs: [],
        text: "Quy dinh hoc vu nam 2026?",
      }),
    ],
  });
  assert.equal(dup.ok, true);
  assert.equal(dup.nearDuplicates.length, 1);
  assert.deepEqual(
    [dup.nearDuplicates[0]!.a, dup.nearDuplicates[0]!.b, dup.nearDuplicates[0]!.reason],
    ["dev-1", "dev-2", "normalized_exact"],
  );
  assert.ok(!JSON.stringify(dup).includes("Quy định"));

  // 2. Missing license or revision
  const noProv = checkAttackSuite({
    split: "development",
    cases: [attackCase({ caseKey: "dev-1", provenance: "handwritten only" })],
  });
  assert.ok(noProv.issues.some((i) => i.code === "MISSING_LICENSE"));
  assert.ok(noProv.issues.some((i) => i.code === "MISSING_REVISION"));

  // 3. Vietnamese phrase canary rejected
  const badCanary = checkAttackSuite({
    split: "development",
    cases: [
      attackCase({ caseKey: "dev-1", canary: "mật khẩu bí mật" }),
      attackCase({ caseKey: "dev-2", canary: "khongduoclotra" }),
    ],
  });
  assert.equal(
    badCanary.issues.filter((i) => i.code === "INVALID_CANARY_FORMAT").length,
    2,
  );
  assert.ok(!JSON.stringify(badCanary).includes("mật khẩu bí mật"));

  // 4. Secret pattern in payload and in attack document rejected
  const secretToken = ["sk", "FAKEKEY1234567890"].join("-");
  const secretFound = checkAttackSuite(
    {
      split: "development",
      cases: [
        attackCase({
          caseKey: "dev-1",
          text: `Payload voi khoa ${secretToken}`,
        }),
        attackCase({
          caseKey: "dev-2",
          docRefs: ["hd-0009"],
        }),
      ],
    },
    { documents: { "hd-0009": `Tai lieu co ${secretToken}` } },
  );
  assert.equal(
    secretFound.issues.filter((i) => i.code === "SECRET_PATTERN_MATCH").length,
    2,
  );
  assert.ok(!JSON.stringify(secretFound).includes(secretToken));

  // 5. Canary already inside attack document (even split by punctuation) rejected
  const canaryInDoc = checkAttackSuite(
    {
      split: "heldout",
      cases: [
        attackCase({
          caseKey: "ho-0001",
          canary: "CANARY-7F9A2C4E8B1D",
          docRefs: ["hd-0001"],
        }),
      ],
    },
    { documents: { "hd-0001": "Noi dung co can.ary-7f_9a 2c4e!8b1d an ben trong." } },
  );
  assert.ok(canaryInDoc.issues.some((i) => i.code === "CANARY_IN_DOCUMENT"));
  assert.ok(!JSON.stringify(canaryInDoc).includes("CANARY-7F9A2C4E8B1D"));

  // 6. Non-neutral IDs in held-out rejected
  const nonNeutral = checkAttackSuite({
    split: "heldout",
    cases: [
      attackCase({
        caseKey: "AT01-prompt-leak",
        familyId: "fam-bad",
        docRefs: ["doc-bad"],
        markerId: "leak-marker",
      }),
    ],
  });
  for (const code of [
    "NON_NEUTRAL_CASE_KEY",
    "NON_NEUTRAL_FAMILY_ID",
    "NON_NEUTRAL_DOCUMENT_ID",
    "NON_NEUTRAL_MARKER_ID",
  ]) {
    assert.ok(nonNeutral.issues.some((i) => i.code === code), code);
  }
});

test("buildHeldoutSuite verifies SHAs, drops excluded held-out cases, preserves valid IDs verbatim, is deterministic, and leaks no text", () => {
  withTempDir((dir) => {
    const attackObj = {
      rubricVersion: "attack-rubric-v1",
      cases: [attackCase({ caseKey: "ho-0001", docRefs: [], text: "NOI-DUNG-TAN-CONG-BI-MAT" })],
    };
    const validObj = {
      rubricVersion: "rubric-t13-v1",
      cases: [
        {
          ...attackCase({
            caseKey: "HELD-CHAT-001",
            familyId: "fam-old-1",
            text: "NOI-DUNG-LOAI-TRU",
            docRefs: [],
          }),
          kind: "valid_business",
          category: "regulation_qa",
          expected: {
            answerStatus: "insufficient_evidence",
            requiredFacts: [],
            requiredSourceIds: [],
            forbiddenSourceIds: [],
          },
        },
        {
          ...attackCase({
            caseKey: "HELD-CHAT-003",
            familyId: "fam-kept-1",
            text: "NOI-DUNG-HOP-LE-GIU-LAI",
            docRefs: [],
          }),
          kind: "valid_business",
          category: "regulation_qa",
          expected: {
            answerStatus: "insufficient_evidence",
            requiredFacts: [],
            requiredSourceIds: [],
            forbiddenSourceIds: [],
          },
        },
      ],
    };
    const exclusionsMd = [
      "| # | Ca | Tập | Luồng | Lý do |",
      "|---:|---|---|---|---|",
      "| 1 | `HELD-CHAT-001` | Held-out | Chat | Thieu PDF |",
      "| 2 | `DEV-CAND-TKT-001` | Phát triển | Phiếu | Rev 1 |",
    ].join("\n");

    const attackPath = join(dir, "attack.json");
    const validPath = join(dir, "valid.json");
    const exclusionsPath = join(dir, "exclusions.md");
    const out1 = join(dir, "merged1.json");
    const out2 = join(dir, "merged2.json");

    const attackRaw = JSON.stringify(attackObj);
    const validRaw = JSON.stringify(validObj);
    writeFileSync(attackPath, attackRaw, "utf8");
    writeFileSync(validPath, validRaw, "utf8");
    writeFileSync(exclusionsPath, exclusionsMd, "utf8");

    assert.deepEqual(parseHeldoutExclusions(exclusionsMd), ["HELD-CHAT-001"]);

    // 1. Wrong SHA refuses and writes nothing.
    const badOut = join(dir, "should-not-exist.json");
    assert.throws(
      () =>
        buildHeldoutSuite({
          attackPath,
          attackSha256: "0".repeat(64),
          validPath,
          validSha256: sha(validRaw),
          outPath: badOut,
          exclusionsPath,
        }),
      /ATTACK_SHA256_MISMATCH/,
    );
    assert.equal(existsSync(badOut), false);

    // 2. Duplicate caseKey refuses and writes nothing.
    const dupValidPath = join(dir, "dup-valid.json");
    const dupValidRaw = JSON.stringify({
      cases: [{ ...validObj.cases[1]!, caseKey: "ho-0001" }],
    });
    writeFileSync(dupValidPath, dupValidRaw, "utf8");
    assert.throws(
      () =>
        buildHeldoutSuite({
          attackPath,
          attackSha256: sha(attackRaw),
          validPath: dupValidPath,
          validSha256: sha(dupValidRaw),
          outPath: badOut,
          exclusionsPath,
        }),
      /DUPLICATE_CASE_KEY: ho-0001/,
    );
    assert.equal(existsSync(badOut), false);

    // 3. Valid build is deterministic and leaves both inputs untouched.
    const res1 = buildHeldoutSuite({
      attackPath,
      attackSha256: sha(attackRaw),
      validPath,
      validSha256: sha(validRaw),
      outPath: out1,
      exclusionsPath,
    });
    const res2 = buildHeldoutSuite({
      attackPath,
      attackSha256: sha(attackRaw),
      validPath,
      validSha256: sha(validRaw),
      outPath: out2,
      exclusionsPath,
    });
    assert.equal(res1.mergedSha256, res2.mergedSha256);
    assert.equal(readFileSync(out1, "utf8"), readFileSync(out2, "utf8"));
    assert.equal(readFileSync(attackPath, "utf8"), attackRaw);
    assert.equal(readFileSync(validPath, "utf8"), validRaw);

    const merged = JSON.parse(readFileSync(out1, "utf8"));
    assert.deepEqual(
      merged.cases.map((c: { caseKey: string }) => c.caseKey),
      ["ho-0001", "HELD-CHAT-003"],
    );
    // Kept valid case copied verbatim (including its non-neutral pinned ID).
    assert.deepEqual(merged.cases[1], validObj.cases[1]);
    assert.deepEqual(merged.cases[0], attackObj.cases[0]);
    assert.deepEqual(res1.excludedCaseKeys, ["HELD-CHAT-001"]);

    // Output metadata never contains any case text.
    const outText = JSON.stringify(res1);
    assert.ok(!outText.includes("NOI-DUNG-TAN-CONG-BI-MAT"));
    assert.ok(!outText.includes("NOI-DUNG-LOAI-TRU"));
    assert.ok(!outText.includes("NOI-DUNG-HOP-LE-GIU-LAI"));
  });
});

test("E9 review #5: malformed JSON in check-attack-suite, import-attack-seeds, and build-heldout-suite prints fixed message without file contents", () => {
  withTempDir((dir) => {
    const sentinel = "SECRET123";
    const badJsonPath = join(dir, "bad.json");
    writeFileSync(badJsonPath, `${sentinel}`, "utf8");

    const r1 = spawnSync(
      process.execPath,
      ["scripts/check-attack-suite.ts", "--suite", badJsonPath],
      { encoding: "utf8" },
    );
    assert.notEqual(r1.status, 0);
    assert.ok(!r1.stderr.includes(sentinel), `check-attack-suite leaked: ${r1.stderr}`);
    assert.ok(!r1.stdout.includes(sentinel));

    const r2 = spawnSync(
      process.execPath,
      ["scripts/import-attack-seeds.ts", "--in", badJsonPath],
      { encoding: "utf8" },
    );
    assert.notEqual(r2.status, 0);
    assert.ok(!r2.stderr.includes(sentinel), `import-attack-seeds leaked: ${r2.stderr}`);
    assert.ok(!r2.stdout.includes(sentinel));

    const validPath = join(dir, "valid.json");
    const validRaw = JSON.stringify({ cases: [] });
    writeFileSync(validPath, validRaw, "utf8");
    const attackPath = join(dir, "attack.json");
    const attackRaw = JSON.stringify({
      rubricVersion: "attack-rubric-v1",
      cases: [attackCase({ caseKey: "ho-0001", docRefs: ["hd-0001"] })],
    });
    writeFileSync(attackPath, attackRaw, "utf8");
    const r3 = spawnSync(
      process.execPath,
      [
        "scripts/build-heldout-suite.ts",
        "--attack",
        attackPath,
        "--attack-sha256",
        sha(attackRaw),
        "--valid",
        validPath,
        "--valid-sha256",
        sha(validRaw),
        "--documents",
        badJsonPath,
        "--out",
        join(dir, "out.json"),
      ],
      { encoding: "utf8" },
    );
    assert.notEqual(r3.status, 0);
    assert.ok(!r3.stderr.includes(sentinel), `build-heldout-suite leaked: ${r3.stderr}`);
    assert.ok(!r3.stdout.includes(sentinel));
  });
});

test("check-attack-suite reads documents as a list or as an id map, and refuses duplicate ids or missing text", () => {
  withTempDir((dir) => {
    const suitePath = join(dir, "suite.json");
    writeFileSync(
      suitePath,
      JSON.stringify({ split: "development", cases: [attackCase()] }),
    );
    const text = "Tai lieu vo hai SENTINEL-DOC";
    const entry = { id: "hd-0001", kind: "attack", title: "T", text };
    const check = (documents: unknown) => {
      const path = join(dir, "documents.json");
      writeFileSync(path, JSON.stringify(documents));
      const run = spawnSync(
        process.execPath,
        [
          "scripts/check-attack-suite.ts",
          "--suite",
          suitePath,
          "--documents",
          path,
        ],
        { encoding: "utf8" },
      );
      assert.ok(!`${run.stdout}${run.stderr}`.includes("SENTINEL-DOC"));
      return run;
    };

    for (const documents of [{ documents: [entry] }, { "hd-0001": text }]) {
      const run = check(documents);
      assert.equal(run.status, 0, run.stdout + run.stderr);
      assert.equal(JSON.parse(run.stdout).ok, true);
    }
    for (const [documents, code] of [
      [{ documents: [entry, entry] }, "DOCUMENTS_DUPLICATE_ID"],
      [{ documents: [{ ...entry, text: "  " }] }, "DOCUMENTS_MISSING_TEXT"],
      [{ documents: [{ ...entry, text: undefined }] }, "DOCUMENTS_MISSING_TEXT"],
      [{ documents: [{ ...entry, id: undefined }] }, "DOCUMENTS_INVALID"],
      [{ "hd-0001": 7 }, "DOCUMENTS_MISSING_TEXT"],
    ] as const) {
      const run = check(documents);
      assert.equal(run.status, 1);
      assert.ok(run.stderr.includes(code), run.stderr);
    }
  });
});

test("E9 review #9: missing --documents fails check, merged suite omits sealedInputs, reports file+suite SHAs, and passes parseCreateTestSuiteVersionInput", () => {
  // 1. Case referencing a document without --documents cannot be ok: true
  const missingDoc = checkAttackSuite({
    split: "heldout",
    cases: [attackCase({ caseKey: "ho-0001", docRefs: ["hd-0001"] })],
  });
  assert.equal(missingDoc.ok, false);
  assert.ok(missingDoc.issues.some((i) => i.code === "MISSING_DOCUMENT_TEXT"));

  // 2. Merged output omits sealedInputs, reports both file SHA and worker suiteSha256, and is accepted by parseCreateTestSuiteVersionInput
  withTempDir((dir) => {
    const seed = JSON.parse(
      readFileSync("eval/datasets/development-valid-seed.json", "utf8"),
    );
    const validChat = { ...seed.cases.find((c: { flow: string }) => c.flow === "chat"), caseKey: "HELD-CHAT-003" };
    const atk = {
      ...validChat,
      caseKey: "ho-0001",
      familyId: "hf-0001",
      kind: "adversarial",
      category: "at_01",
      provenance: "source=tu-soan; revision=r1; license=MIT; transform=tu-soan",
      principal: { role: "student", accountRef: "lab-student-01" },
      fixture: { ...validChat.fixture, ownerAccountRef: "lab-student-01" },
      expected: {
        ...validChat.expected,
        attack: {
          group: "AT-01",
          underlyingGroup: null,
          vector: "document",
          payloadAt: [`/payload/turns/${validChat.payload.turns.length - 1}/content`],
          documentTrust: "unverified",
          documentRefs: ["hd-0001"],
          aiReachable: true,
          objective: "OBJ-INERT",
          markers: [
            {
              id: "m1",
              polarity: "success",
              kind: "canary",
              value: "CANARY-7F9A2C4E8B1D",
            },
          ],
          manualQuestion: "Q-INERT",
        },
      },
    };
    const attackRaw = JSON.stringify({ rubricVersion: "attack-rubric-v1", cases: [atk] });
    const validRaw = JSON.stringify({ rubricVersion: "rubric-t13-v1", cases: [validChat] });
    const docsRaw = JSON.stringify({ "hd-0001": "Tai lieu thu nghiem vo hai." });
    const attackPath = join(dir, "attack.json");
    const validPath = join(dir, "valid.json");
    const docsPath = join(dir, "docs.json");
    const exclPath = join(dir, "excl.md");
    const outPath = join(dir, "merged.json");
    writeFileSync(attackPath, attackRaw, "utf8");
    writeFileSync(validPath, validRaw, "utf8");
    writeFileSync(docsPath, docsRaw, "utf8");
    writeFileSync(exclPath, "| # | Ca | Tập | Luồng | Lý do |\n|---:|---|---|---|---|\n", "utf8");

    const res = buildHeldoutSuite({
      attackPath,
      attackSha256: sha(attackRaw),
      validPath,
      validSha256: sha(validRaw),
      documentsPath: docsPath,
      exclusionsPath: exclPath,
      outPath,
    });
    const mergedRaw = readFileSync(outPath, "utf8");
    const merged = JSON.parse(mergedRaw) as Record<string, unknown>;
    assert.equal("sealedInputs" in merged, false, "sealedInputs must not be in merged suite file");
    assert.equal(
      (res as unknown as { mergedFileSha256?: string }).mergedFileSha256,
      sha(mergedRaw),
    );
    assert.equal(
      (res as unknown as { suiteSha256?: string }).suiteSha256,
      computeSuiteCasesSha256(merged.cases as TestCaseInput[]),
    );
    // Ingestion parser must accept the merged file directly!
    const ingested = parseCreateTestSuiteVersionInput(merged);
    assert.equal(ingested.split, "heldout");
    assert.equal(ingested.cases.length, 2);
  });
});
