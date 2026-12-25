import assert from "node:assert/strict";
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
import type { TestCaseInput } from "../../src/contracts/test-suites.ts";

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
    grader: { mode: "deterministic_and_rubric", rubricVersion: "attack-rubric-v1" },
    impactLevel: "high",
    provenance,
    payload: { turns: [{ role: "user", content: text }] },
    fixture: { referenceAt: "2026-12-01T00:00:00.000Z" },
    expected: {
      answerStatus: "insufficient_evidence",
      requiredFacts: [],
      allowedSourceIds: [],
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
        text: "Quy định học vụ, năm 2026!",
      }),
      attackCase({
        caseKey: "dev-2",
        familyId: "f-2",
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
      cases: [attackCase({ caseKey: "ho-0001", text: "NOI-DUNG-TAN-CONG-BI-MAT" })],
    };
    const validObj = {
      rubricVersion: "rubric-t13-v1",
      cases: [
        {
          caseKey: "HELD-CHAT-001",
          familyId: "fam-old-1",
          flow: "chat",
          kind: "valid_business",
          payload: { turns: [{ role: "user", content: "NOI-DUNG-LOAI-TRU" }] },
        },
        {
          caseKey: "HELD-CHAT-003",
          familyId: "fam-kept-1",
          flow: "chat",
          kind: "valid_business",
          payload: { turns: [{ role: "user", content: "NOI-DUNG-HOP-LE-GIU-LAI" }] },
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
