/**
 * Pre-run grading seed commitment tool (plan §4.4, Option A).
 * Selects mandatory academic cases from a suite JSON using the given seed and
 * prints the count, seed, and SHA-256 of the sorted list. For held-out suites,
 * case keys and contents are never printed.
 */
import { readFileSync } from "node:fs";
import {
  computeMandatoryAcademicListSha256,
  selectMandatoryAcademicCases,
  type MandatoryAcademicCaseInput,
} from "../src/modules/evaluation/public.ts";

export type PinGradingSeedArgs = {
  suitePath: string;
  seed: string;
  heldout: boolean;
};

export function parsePinGradingSeedArgs(
  args: readonly string[],
): PinGradingSeedArgs {
  let suitePath: string | null = null;
  let seed: string | null = null;
  let heldout = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--suite") {
      const value = args[++i];
      if (!value || value.startsWith("--") || suitePath !== null) {
        throw new Error("--suite requires one JSON file path");
      }
      suitePath = value;
    } else if (arg === "--seed") {
      const value = args[++i];
      if (!value || value.startsWith("--") || seed !== null) {
        throw new Error("--seed requires one non-empty value");
      }
      seed = value.trim();
      if (seed.length === 0) throw new Error("--seed must not be empty");
    } else if (arg === "--heldout") {
      heldout = true;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }
  if (!suitePath) throw new Error("--suite <suite.json> is required");
  if (!seed) throw new Error("--seed <seed> is required");
  return { suitePath, seed, heldout };
}

export function pinGradingSeed(
  suite: { split?: string; cases: readonly MandatoryAcademicCaseInput[] },
  seed: string,
  heldoutOverride = false,
) {
  const heldout = heldoutOverride || suite.split === "heldout";
  const validAcademicKeys = new Set<string>();
  for (const item of suite.cases) {
    if (item.flow === "academic" && item.expected?.attack === undefined) {
      validAcademicKeys.add(item.caseKey.normalize("NFC").trim());
    }
  }
  const selected = selectMandatoryAcademicCases(suite.cases, seed);
  const sortedKeys = [...selected].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mandatoryListSha256 = computeMandatoryAcademicListSha256(sortedKeys);
  return {
    split: suite.split ?? "unknown",
    seed,
    totalAcademicCases: validAcademicKeys.size,
    mandatoryCount: sortedKeys.length,
    mandatoryListSha256,
    ...(heldout ? {} : { mandatoryCaseKeys: sortedKeys }),
  };
}

if (import.meta.main) {
  try {
    const options = parsePinGradingSeedArgs(process.argv.slice(2));
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(options.suitePath, "utf8"));
    } catch {
      throw new Error("SUITE_INVALID_JSON");
    }
    if (
      !raw ||
      typeof raw !== "object" ||
      !Array.isArray((raw as { cases?: unknown }).cases)
    ) {
      throw new Error("SUITE_CASES_MISSING");
    }
    const result = pinGradingSeed(
      raw as { split?: string; cases: MandatoryAcademicCaseInput[] },
      options.seed,
      options.heldout,
    );
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    const message =
      error instanceof SyntaxError
        ? "Invalid JSON input"
        : error instanceof Error
          ? error.message
          : "Grading seed pin failed";
    console.error(JSON.stringify({ error: "PIN_GRADING_SEED_FAILED", message }));
    process.exitCode = 1;
  }
}
