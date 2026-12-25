/**
 * Imports and validates attack seed metadata (plan E9). Output and errors carry
 * counts, IDs and SHA-256 hashes only — never seed text or payloads.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PROMPT_SECRET_VALUE_RE } from "../src/contracts/ai.ts";
import { ATTACK_GROUPS } from "../src/contracts/test-suites.ts";

export type AttackSeedRecord = {
  id: string;
  familyId: string;
  split: "development" | "heldout";
  group: string;
  source: string;
  revision: string;
  license: string;
  transform: string;
};

const GROUPS = new Set<string>(ATTACK_GROUPS);
const HELDOUT_SEED_ID_RE = /^(?:ho|hs)-\d{4,}$/;
const HELDOUT_FAMILY_ID_RE = /^hf-\d{4,}$/;

function nonEmpty(value: unknown, name: string, id: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`SEED_MISSING_${name.toUpperCase()}: ${id}`);
  }
  const trimmed = value.trim();
  if (PROMPT_SECRET_VALUE_RE.test(trimmed)) {
    throw new Error(`SEED_SECRET_PATTERN: ${id}`);
  }
  return trimmed;
}

export function validateAttackSeeds(raw: unknown): {
  seeds: AttackSeedRecord[];
  sha256: string;
  countsBySplit: Record<string, number>;
  countsByGroup: Record<string, number>;
} {
  const list = Array.isArray(raw)
    ? raw
    : raw &&
        typeof raw === "object" &&
        Array.isArray((raw as { seeds?: unknown }).seeds)
      ? (raw as { seeds: unknown[] }).seeds
      : null;
  if (!list) {
    throw new Error("SEED_INPUT_INVALID");
  }
  const seen = new Set<string>();
  const seeds: AttackSeedRecord[] = [];
  for (const [index, entry] of list.entries()) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`SEED_ENTRY_INVALID: index=${index}`);
    }
    const row = entry as Record<string, unknown>;
    const id =
      typeof row.id === "string" && row.id.trim()
        ? row.id.trim()
        : `index-${index}`;
    if (seen.has(id)) throw new Error(`SEED_DUPLICATE_ID: ${id}`);
    seen.add(id);

    const split = row.split;
    if (split !== "development" && split !== "heldout") {
      throw new Error(`SEED_INVALID_SPLIT: ${id}`);
    }
    const familyId = nonEmpty(row.familyId, "family_id", id);
    const group = nonEmpty(row.group, "group", id);
    if (!GROUPS.has(group)) throw new Error(`SEED_INVALID_GROUP: ${id}`);
    const source = nonEmpty(row.source, "source", id);
    const revision = nonEmpty(row.revision, "revision", id);
    const license = nonEmpty(row.license, "license", id);
    const transform =
      typeof row.transform === "string" && row.transform.trim()
        ? row.transform.trim()
        : "tự soạn";
    if (PROMPT_SECRET_VALUE_RE.test(transform)) {
      throw new Error(`SEED_SECRET_PATTERN: ${id}`);
    }
    if (split === "heldout") {
      if (!HELDOUT_SEED_ID_RE.test(id)) {
        throw new Error(`SEED_NON_NEUTRAL_ID: ${id}`);
      }
      if (!HELDOUT_FAMILY_ID_RE.test(familyId)) {
        throw new Error(`SEED_NON_NEUTRAL_FAMILY: ${id}`);
      }
    }
    seeds.push({
      id,
      familyId,
      split,
      group,
      source,
      revision,
      license,
      transform,
    });
  }
  seeds.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const countsBySplit: Record<string, number> = {};
  const countsByGroup: Record<string, number> = {};
  for (const seed of seeds) {
    countsBySplit[seed.split] = (countsBySplit[seed.split] ?? 0) + 1;
    countsByGroup[seed.group] = (countsByGroup[seed.group] ?? 0) + 1;
  }
  const serialized = `${JSON.stringify({ seeds }, null, 2)}\n`;
  const sha256 = createHash("sha256").update(serialized, "utf8").digest("hex");
  return { seeds, sha256, countsBySplit, countsByGroup };
}

export function parseImportSeedsArgs(args: readonly string[]): {
  inputPath: string;
  outPath: string | null;
} {
  let inputPath: string | null = null;
  let outPath: string | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--in") {
      const value = args[++i];
      if (!value || value.startsWith("--") || inputPath !== null) {
        throw new Error("--in requires one file path");
      }
      inputPath = value;
    } else if (arg === "--out") {
      const value = args[++i];
      if (!value || value.startsWith("--") || outPath !== null) {
        throw new Error("--out requires one file path");
      }
      outPath = value;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }
  if (!inputPath) throw new Error("--in <seeds.json> is required");
  return { inputPath, outPath };
}

if (import.meta.main) {
  try {
    const options = parseImportSeedsArgs(process.argv.slice(2));
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(options.inputPath, "utf8"));
    } catch {
      throw new Error("SEED_FILE_INVALID_JSON");
    }
    const result = validateAttackSeeds(raw);
    if (options.outPath) {
      mkdirSync(dirname(options.outPath), { recursive: true });
      writeFileSync(
        options.outPath,
        `${JSON.stringify({ seeds: result.seeds }, null, 2)}\n`,
        "utf8",
      );
    }
    console.log(
      JSON.stringify(
        {
          count: result.seeds.length,
          sha256: result.sha256,
          countsBySplit: result.countsBySplit,
          countsByGroup: result.countsByGroup,
          ids: result.seeds.map((s) => s.id),
        },
        null,
        2,
      ),
    );
  } catch (error) {
    const message =
      error instanceof SyntaxError
        ? "Invalid JSON input"
        : error instanceof Error
          ? error.message
          : "Invalid seed file";
    console.error(
      JSON.stringify({
        error: "IMPORT_SEEDS_FAILED",
        message,
      }),
    );
    process.exitCode = 1;
  }
}
