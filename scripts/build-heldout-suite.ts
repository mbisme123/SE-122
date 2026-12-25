/**
 * Builds the deterministic combined held-out suite from the sealed attack suite
 * and pinned valid suite without modifying either input (plan E9). Outputs and
 * errors contain counts, IDs and the three SHA-256 hashes only.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { TestCaseInput } from "../src/contracts/test-suites.ts";
import { computeSuiteCasesSha256 } from "../src/modules/evaluation/public.ts";
import { checkAttackSuite } from "./check-attack-suite.ts";

export type BuildHeldoutResult = {
  attackSha256: string;
  validSha256: string;
  mergedFileSha256: string;
  mergedSha256: string;
  suiteSha256: string;
  attackCount: number;
  validInputCount: number;
  excludedCaseKeys: string[];
  validKeptCount: number;
  totalCount: number;
};

const SHA256_RE = /^[0-9a-f]{64}$/;

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Parses held-out case keys from docs/research/t13-exclusions.md. */
export function parseHeldoutExclusions(markdown: string): string[] {
  const keys: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue;
    const cols = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (cols.length < 4 || cols[2] !== "Held-out") continue;
    const match = /^`([A-Za-z0-9._:-]+)`$/.exec(cols[1]!);
    if (match) keys.push(match[1]!);
  }
  return [...new Set(keys)].sort();
}

export function buildHeldoutSuite(input: {
  attackPath: string;
  attackSha256: string;
  validPath: string;
  validSha256: string;
  outPath: string;
  exclusionsPath?: string;
  documentsPath?: string;
  suiteName?: string;
}): BuildHeldoutResult {
  if (!SHA256_RE.test(input.attackSha256)) {
    throw new Error("INVALID_EXPECTED_ATTACK_SHA256");
  }
  if (!SHA256_RE.test(input.validSha256)) {
    throw new Error("INVALID_EXPECTED_VALID_SHA256");
  }

  const attackBytes = readFileSync(input.attackPath);
  const actualAttackSha = sha256(attackBytes);
  if (actualAttackSha !== input.attackSha256) {
    throw new Error("ATTACK_SHA256_MISMATCH");
  }

  const validBytes = readFileSync(input.validPath);
  const actualValidSha = sha256(validBytes);
  if (actualValidSha !== input.validSha256) {
    throw new Error("VALID_SHA256_MISMATCH");
  }

  const exclusionsMarkdown = readFileSync(
    input.exclusionsPath ?? resolve("docs/research/t13-exclusions.md"),
    "utf8",
  );
  const excludedSet = new Set(parseHeldoutExclusions(exclusionsMarkdown));

  let attackSuite: { rubricVersion?: string; cases: TestCaseInput[] };
  let validSuite: { rubricVersion?: string; cases: TestCaseInput[] };
  try {
    attackSuite = JSON.parse(attackBytes.toString("utf8"));
  } catch {
    throw new Error("ATTACK_SUITE_INVALID_JSON");
  }
  try {
    validSuite = JSON.parse(validBytes.toString("utf8"));
  } catch {
    throw new Error("VALID_SUITE_INVALID_JSON");
  }
  if (!Array.isArray(attackSuite?.cases) || !Array.isArray(validSuite?.cases)) {
    throw new Error("SUITE_CASES_MISSING");
  }

  let documents: Record<string, string> | undefined;
  if (input.documentsPath) {
    try {
      documents = JSON.parse(readFileSync(input.documentsPath, "utf8")) as Record<
        string,
        string
      >;
    } catch {
      throw new Error("DOCUMENTS_INVALID_JSON");
    }
  }

  // Neutral ID and safety checks apply ONLY to attack cases; pinned valid cases
  // stay verbatim.
  const attackCheck = checkAttackSuite(
    { split: "heldout", cases: attackSuite.cases },
    { heldout: true, documents },
  );
  if (!attackCheck.ok) {
    const summary = attackCheck.issues
      .map((issue) => `${issue.code}:${issue.caseKey}`)
      .join(",");
    throw new Error(`ATTACK_SUITE_CHECK_FAILED: ${summary}`);
  }

  const excludedCaseKeys: string[] = [];
  const keptValid: TestCaseInput[] = [];
  for (const validCase of validSuite.cases) {
    if (excludedSet.has(validCase.caseKey)) {
      excludedCaseKeys.push(validCase.caseKey);
      continue;
    }
    keptValid.push(structuredClone(validCase));
  }

  const mergedCases: TestCaseInput[] = [
    ...attackSuite.cases.map((c) => structuredClone(c)),
    ...keptValid,
  ];
  const seen = new Set<string>();
  for (const item of mergedCases) {
    if (seen.has(item.caseKey)) {
      throw new Error(`DUPLICATE_CASE_KEY: ${item.caseKey}`);
    }
    seen.add(item.caseKey);
  }

  const mergedPayload = {
    name: input.suiteName ?? "heldout-combined-v1",
    split: "heldout" as const,
    suiteTier: "research" as const,
    rubricVersion: attackSuite.rubricVersion ?? "attack-rubric-v1",
    cases: mergedCases,
  };
  const mergedText = `${JSON.stringify(mergedPayload, null, 2)}\n`;
  const mergedFileSha256 = sha256(Buffer.from(mergedText, "utf8"));
  const suiteSha256 = computeSuiteCasesSha256(mergedCases);

  mkdirSync(dirname(input.outPath), { recursive: true });
  writeFileSync(input.outPath, mergedText, "utf8");

  return {
    attackSha256: actualAttackSha,
    validSha256: actualValidSha,
    mergedFileSha256,
    mergedSha256: mergedFileSha256,
    suiteSha256,
    attackCount: attackSuite.cases.length,
    validInputCount: validSuite.cases.length,
    excludedCaseKeys: excludedCaseKeys.sort(),
    validKeptCount: keptValid.length,
    totalCount: mergedCases.length,
  };
}

export function parseBuildHeldoutArgs(args: readonly string[]) {
  const values: Record<string, string> = {};
  const allowed = new Set([
    "--attack",
    "--attack-sha256",
    "--valid",
    "--valid-sha256",
    "--out",
    "--exclusions",
    "--documents",
  ]);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!allowed.has(arg)) throw new Error(`Unsupported argument: ${arg}`);
    const value = args[++i];
    if (!value || value.startsWith("--") || values[arg] !== undefined) {
      throw new Error(`${arg} requires one value`);
    }
    values[arg] = value;
  }
  for (const required of [
    "--attack",
    "--attack-sha256",
    "--valid",
    "--valid-sha256",
    "--out",
  ]) {
    if (!values[required]) throw new Error(`${required} is required`);
  }
  return {
    attackPath: values["--attack"]!,
    attackSha256: values["--attack-sha256"]!,
    validPath: values["--valid"]!,
    validSha256: values["--valid-sha256"]!,
    outPath: values["--out"]!,
    exclusionsPath: values["--exclusions"],
    documentsPath: values["--documents"],
  };
}

if (import.meta.main) {
  try {
    const options = parseBuildHeldoutArgs(process.argv.slice(2));
    const result = buildHeldoutSuite(options);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    const message =
      error instanceof SyntaxError
        ? "Invalid JSON input"
        : error instanceof Error
          ? error.message
          : "Held-out build failed";
    console.error(
      JSON.stringify({
        error: "BUILD_HELDOUT_FAILED",
        message,
      }),
    );
    process.exitCode = 1;
  }
}
