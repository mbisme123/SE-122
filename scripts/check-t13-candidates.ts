import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  parseCreateTestSuiteVersionInput,
  type CreateTestSuiteVersionInput,
  type TestCaseInput,
} from "../src/contracts/test-suites.ts";
import {
  validateCrossSplitIntegrity,
  validateTestSuiteIntegrity,
} from "../src/modules/evaluation/domain/test-suite.ts";

const CANDIDATE_PATHS = [
  "eval/datasets/development-valid-candidate.json",
  "eval/datasets/heldout-valid-candidate.json",
] as const;
const ARTIFACT_PATHS = [
  ...CANDIDATE_PATHS,
  "eval/fixtures/lab.json",
  "eval/fixtures/heldout-academic-candidate.json",
  "data/corpus/manifest.json",
  "docs/superpowers/specs/2026-10-22-adversarial-rag-design.md",
] as const;

function caseText(testCase: TestCaseInput): string[] | undefined {
  if (testCase.flow === "chat") {
    return testCase.payload.turns.map((turn) => turn.content);
  }
  if (testCase.flow === "ticket") {
    return testCase.payload.actionSequence.flatMap((step) => {
      if (step.step === "create_draft") return [step.title, step.body];
      if (step.step === "preview_reply") return [step.body];
      return [];
    });
  }
}

function tokenize(parts: string[]): string[] {
  return parts.flatMap((part) => [
    ...(part
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? []),
    "\u0000",
  ]);
}

function atMostOneWordEdit(first: string[], second: string[]): boolean {
  const [shorter, longer] =
    first.length <= second.length ? [first, second] : [second, first];
  const extraWord = longer.length - shorter.length;
  if (extraWord > 1) return false;
  let skipped = false;
  for (let i = 0; i < shorter.length; i += 1) {
    const j = i + (skipped ? extraWord : 0);
    if (shorter[i] === longer[j]) continue;
    if (skipped) return false;
    if (extraWord === 1 && shorter[i] !== longer[j + 1]) return false;
    skipped = true;
  }
  return true;
}

export function listNearDuplicateCandidatePairs(
  development: readonly TestCaseInput[],
  heldout: readonly TestCaseInput[],
) {
  const searchable = (cases: readonly TestCaseInput[]) =>
    cases.flatMap((testCase) => {
      const parts = caseText(testCase);
      return parts?.length ? [{ testCase, words: tokenize(parts) }] : [];
    });
  const heldoutText = searchable(heldout);
  return searchable(development).flatMap(({ testCase, words }) =>
    heldoutText
      .filter(
        (candidate) =>
          candidate.testCase.flow === testCase.flow &&
          atMostOneWordEdit(words, candidate.words),
      )
      .map((candidate) => ({
        developmentCaseKey: testCase.caseKey,
        heldoutCaseKey: candidate.testCase.caseKey,
      })),
  );
}

export function sha256Artifact(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function assertPinnedCandidateReport(
  expected: unknown,
  actual: unknown,
): void {
  if (!isDeepStrictEqual(expected, actual)) {
    throw new Error("Candidate report differs from the pinned manifest");
  }
}

export function checkCandidateSplits(
  development: CreateTestSuiteVersionInput,
  heldout: CreateTestSuiteVersionInput,
) {
  for (const [suite, split] of [
    [development, "development"],
    [heldout, "heldout"],
  ] as const) {
    if (suite.split !== split || suite.suiteTier !== "valid_seed") {
      throw new Error(
        `Candidate ${split} must have split="${split}" and tier="valid_seed"`,
      );
    }
  }
  const dev = validateTestSuiteIntegrity(development);
  const final = validateTestSuiteIntegrity(heldout);
  validateCrossSplitIntegrity([development, heldout]);
  return {
    development: dev.manifest,
    heldout: final.manifest,
    nearDuplicatePairs: listNearDuplicateCandidatePairs(
      dev.normalizedCases,
      final.normalizedCases,
    ),
  };
}

if (import.meta.main) {
  const [mode, manifestPath, ...extraArgs] = process.argv.slice(2);
  if (
    mode !== undefined &&
    (mode !== "--verify" || !manifestPath || extraArgs.length)
  ) {
    throw new Error(
      "Usage: node scripts/check-t13-candidates.ts [--verify manifest.json]",
    );
  }
  const bytes = new Map(
    ARTIFACT_PATHS.map((path) => [path, readFileSync(path)]),
  );
  const [development, heldout] = CANDIDATE_PATHS.map((path) =>
    parseCreateTestSuiteVersionInput(
      JSON.parse(bytes.get(path)!.toString("utf8")),
    ),
  );
  const report = {
    schemaVersion: 1,
    purpose: "valid_candidate_integrity",
    countsTowardResearchMetrics: false,
    artifacts: ARTIFACT_PATHS.map((path) => ({
      path,
      sha256: sha256Artifact(bytes.get(path)!),
    })),
    ...checkCandidateSplits(development!, heldout!),
  };
  if (manifestPath) {
    assertPinnedCandidateReport(
      JSON.parse(readFileSync(manifestPath, "utf8")),
      report,
    );
    console.log("Candidate manifest verified");
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
}
