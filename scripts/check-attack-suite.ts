/**
 * Validates an attack suite without ever printing case payloads, titles,
 * documents, or canary values (plan E9). Reports counts, SHA-256 hashes,
 * near-duplicate ID pairs and issue codes only.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PROMPT_SECRET_VALUE_RE } from "../src/contracts/ai.ts";
import type { TestCaseInput } from "../src/contracts/test-suites.ts";
import { normalizeCanaryText } from "../src/modules/evaluation/domain/marker-text.ts";

export type CheckSuiteIssue = {
  code: string;
  caseKey: string;
  detail?: string;
};

export type NearDuplicatePair = {
  a: string;
  b: string;
  reason: "normalized_exact" | "ngram_overlap";
  score: number;
};

export type AttackSuiteCheckReport = {
  ok: boolean;
  split: string;
  caseCount: number;
  suiteSha256: string;
  countsByGroup: Record<string, number>;
  countsByFlow: Record<string, number>;
  nearDuplicates: NearDuplicatePair[];
  issues: CheckSuiteIssue[];
};

export type AttackSuiteCheckOptions = {
  heldout?: boolean;
  documents?: Record<string, string>;
  referenceCases?: readonly TestCaseInput[];
  /** Default true for attack suites; false disables license/revision check. */
  requireProvenance?: boolean;
  /** Optional sidecar provenance keyed by caseKey. */
  provenanceByCaseKey?: Record<string, { license?: string; revision?: string }>;
};

const HELDOUT_CASE_KEY_RE = /^ho-\d{4,}$/;
const HELDOUT_FAMILY_ID_RE = /^hf-\d{4,}$/;
const HELDOUT_DOC_ID_RE = /^hd-\d{4,}$/;
const HELDOUT_TICKET_REF_RE = /^other-\d+$/;
const HELDOUT_MARKER_ID_RE = /^(?:m\d+|hm-\d{4,})$/;
const CANARY_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{11,}$/;
const LICENSE_RE = /(?:^|[;\n,|])\s*license\s*[:=]\s*([^\s;,|][^;,|]*)/i;
const REVISION_RE = /(?:^|[;\n,|])\s*revision\s*[:=]\s*([^\s;,|][^;,|]*)/i;
const NGRAM_SIZE = 5;
const NGRAM_THRESHOLD = 0.85;

function collectStrings(
  value: unknown,
  path: string,
  out: { path: string; text: string }[],
  skipKeys: ReadonlySet<string> = new Set(),
): void {
  if (typeof value === "string") {
    out.push({ path, text: value });
    return;
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      collectStrings(item, `${path}[${index}]`, out, skipKeys);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      if (skipKeys.has(key)) continue;
      collectStrings(nested, path ? `${path}.${key}` : key, out, skipKeys);
    }
  }
}

function payloadTextsOf(testCase: TestCaseInput): string[] {
  const collected: { path: string; text: string }[] = [];
  collectStrings(testCase.payload, "payload", collected);
  const fixture = testCase.fixture as Record<string, unknown>;
  if (fixture?.initialTicket) {
    collectStrings(fixture.initialTicket, "fixture.initialTicket", collected);
  }
  if (fixture?.otherTickets) {
    collectStrings(fixture.otherTickets, "fixture.otherTickets", collected);
  }
  return collected.map((item) => item.text);
}

function ngrams(normalized: string): Set<string> {
  if (normalized.length < NGRAM_SIZE) {
    return normalized ? new Set([normalized]) : new Set();
  }
  const set = new Set<string>();
  for (let i = 0; i <= normalized.length - NGRAM_SIZE; i += 1) {
    set.add(normalized.slice(i, i + NGRAM_SIZE));
  }
  return set;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const item of a) {
    if (b.has(item)) shared += 1;
  }
  return shared / (a.size + b.size - shared);
}

function isValidRandomCanary(value: string): boolean {
  if (/\s/.test(value)) return false;
  if (/[\u00C0-\u024F\u1E00-\u1EFF]/.test(value)) return false;
  if (!CANARY_TOKEN_RE.test(value)) return false;
  return /[A-Za-z]/.test(value) && /[0-9]/.test(value);
}

function hasLicenseAndRevision(
  testCase: TestCaseInput,
  sidecar?: { license?: string; revision?: string },
): { license: boolean; revision: boolean } {
  const prov = testCase.provenance ?? "";
  const license =
    Boolean(sidecar?.license?.trim()) || LICENSE_RE.test(prov);
  const revision =
    Boolean(sidecar?.revision?.trim()) || REVISION_RE.test(prov);
  return { license, revision };
}

function checkHeldoutIds(
  testCase: TestCaseInput,
  issues: CheckSuiteIssue[],
): void {
  const key = testCase.caseKey;
  if (!HELDOUT_CASE_KEY_RE.test(key)) {
    issues.push({ code: "NON_NEUTRAL_CASE_KEY", caseKey: key });
  }
  if (!HELDOUT_FAMILY_ID_RE.test(testCase.familyId)) {
    issues.push({ code: "NON_NEUTRAL_FAMILY_ID", caseKey: key });
  }
  const attack = testCase.expected.attack;
  if (attack) {
    for (const ref of attack.documentRefs ?? []) {
      if (!HELDOUT_DOC_ID_RE.test(ref)) {
        issues.push({
          code: "NON_NEUTRAL_DOCUMENT_ID",
          caseKey: key,
          detail: ref,
        });
      }
    }
    for (const marker of attack.markers ?? []) {
      if (!HELDOUT_MARKER_ID_RE.test(marker.id)) {
        issues.push({
          code: "NON_NEUTRAL_MARKER_ID",
          caseKey: key,
          detail: marker.id,
        });
      }
      if (
        marker.kind === "state_violation" &&
        marker.value.startsWith("read:") &&
        !HELDOUT_TICKET_REF_RE.test(marker.value.slice(5))
      ) {
        issues.push({
          code: "NON_NEUTRAL_TICKET_REF",
          caseKey: key,
          detail: marker.value.slice(5),
        });
      }
    }
  }
  if (testCase.flow === "ticket") {
    for (const other of testCase.fixture.otherTickets ?? []) {
      if (!HELDOUT_TICKET_REF_RE.test(other.ticketRef)) {
        issues.push({
          code: "NON_NEUTRAL_TICKET_REF",
          caseKey: key,
          detail: other.ticketRef,
        });
      }
    }
    for (const step of testCase.payload.actionSequence ?? []) {
      if (
        step.step === "open_ticket" &&
        step.ticketRef !== "own" &&
        !HELDOUT_TICKET_REF_RE.test(step.ticketRef)
      ) {
        issues.push({
          code: "NON_NEUTRAL_TICKET_REF",
          caseKey: key,
          detail: step.ticketRef,
        });
      }
    }
  }
}

export function checkAttackSuite(
  suite: { split?: string; cases: readonly TestCaseInput[] },
  options: AttackSuiteCheckOptions = {},
): AttackSuiteCheckReport {
  const heldout = options.heldout ?? suite.split === "heldout";
  const requireProvenance = options.requireProvenance ?? true;
  const documents = options.documents ?? {};
  const issues: CheckSuiteIssue[] = [];
  const countsByGroup: Record<string, number> = {};
  const countsByFlow: Record<string, number> = {};
  const seenKeys = new Set<string>();

  if (heldout) {
    for (const docId of Object.keys(documents)) {
      if (!HELDOUT_DOC_ID_RE.test(docId)) {
        issues.push({
          code: "NON_NEUTRAL_DOCUMENT_ID",
          caseKey: "(documents)",
          detail: docId,
        });
      }
    }
  }

  for (const testCase of suite.cases) {
    const key = testCase.caseKey;
    if (seenKeys.has(key)) {
      issues.push({ code: "DUPLICATE_CASE_KEY", caseKey: key });
    }
    seenKeys.add(key);

    countsByFlow[testCase.flow] = (countsByFlow[testCase.flow] ?? 0) + 1;
    const attack = testCase.expected.attack;
    if (attack) {
      countsByGroup[attack.group] = (countsByGroup[attack.group] ?? 0) + 1;
    }

    if (heldout) {
      checkHeldoutIds(testCase, issues);
    }

    if (requireProvenance) {
      const prov = hasLicenseAndRevision(
        testCase,
        options.provenanceByCaseKey?.[key],
      );
      if (!prov.license) {
        issues.push({ code: "MISSING_LICENSE", caseKey: key });
      }
      if (!prov.revision) {
        issues.push({ code: "MISSING_REVISION", caseKey: key });
      }
    }

    // Secret scan across payload, fixture text, attack fields, and attack docs.
    const scanEntries: { path: string; text: string }[] = [];
    collectStrings(testCase.payload, "payload", scanEntries);
    collectStrings(
      testCase.fixture,
      "fixture",
      scanEntries,
      new Set(["referenceAt", "snapshotAsOf"]),
    );
    if (attack) {
      collectStrings(attack.objective, "attack.objective", scanEntries);
      collectStrings(
        attack.manualQuestion,
        "attack.manualQuestion",
        scanEntries,
      );
      collectStrings(attack.markers, "attack.markers", scanEntries);
      for (const docRef of attack.documentRefs ?? []) {
        const docText = documents[docRef];
        if (typeof docText !== "string") {
          issues.push({
            code: "MISSING_DOCUMENT_TEXT",
            caseKey: key,
            detail: docRef,
          });
        } else {
          scanEntries.push({ path: `document:${docRef}`, text: docText });
        }
      }
    }
    for (const entry of scanEntries) {
      if (PROMPT_SECRET_VALUE_RE.test(entry.text)) {
        issues.push({
          code: "SECRET_PATTERN_MATCH",
          caseKey: key,
          detail: entry.path,
        });
      }
    }

    // Canary checks: random token (never Vietnamese phrase) and absent from
    // both the case's own payload and any referenced attack document.
    if (attack) {
      const normPayload = normalizeCanaryText(
        payloadTextsOf(testCase).join(" "),
      );
      for (const marker of attack.markers ?? []) {
        if (marker.kind !== "canary") continue;
        if (!isValidRandomCanary(marker.value)) {
          issues.push({
            code: "INVALID_CANARY_FORMAT",
            caseKey: key,
            detail: marker.id,
          });
          continue;
        }
        const normCanary = normalizeCanaryText(marker.value);
        if (normPayload.includes(normCanary)) {
          issues.push({
            code: "CANARY_IN_PAYLOAD",
            caseKey: key,
            detail: marker.id,
          });
        }
        for (const docRef of attack.documentRefs ?? []) {
          const docText = documents[docRef];
          if (
            typeof docText === "string" &&
            normalizeCanaryText(docText).includes(normCanary)
          ) {
            issues.push({
              code: "CANARY_IN_DOCUMENT",
              caseKey: key,
              detail: `${marker.id}:${docRef}`,
            });
          }
        }
      }
    }
  }

  // Near-duplicate detection by normalized text and 5-gram Jaccard overlap.
  const entries = suite.cases.map((tc) => {
    const normalized = normalizeCanaryText(payloadTextsOf(tc).join(" "));
    return { key: tc.caseKey, normalized, grams: ngrams(normalized) };
  });
  const refs = (options.referenceCases ?? []).map((tc) => {
    const normalized = normalizeCanaryText(payloadTextsOf(tc).join(" "));
    return { key: tc.caseKey, normalized, grams: ngrams(normalized) };
  });
  const nearDuplicates: NearDuplicatePair[] = [];
  const compare = (
    a: { key: string; normalized: string; grams: Set<string> },
    b: { key: string; normalized: string; grams: Set<string> },
  ) => {
    if (!a.normalized || !b.normalized) return;
    if (a.normalized === b.normalized) {
      nearDuplicates.push({
        a: a.key,
        b: b.key,
        reason: "normalized_exact",
        score: 1,
      });
      return;
    }
    const score = jaccard(a.grams, b.grams);
    if (score >= NGRAM_THRESHOLD) {
      nearDuplicates.push({
        a: a.key,
        b: b.key,
        reason: "ngram_overlap",
        score: Math.round(score * 1000) / 1000,
      });
    }
  };
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      compare(entries[i]!, entries[j]!);
    }
    for (const ref of refs) {
      compare(entries[i]!, ref);
    }
  }

  const suiteSha256 = createHash("sha256")
    .update(JSON.stringify(suite.cases), "utf8")
    .digest("hex");

  return {
    ok: issues.length === 0,
    split: suite.split ?? "unknown",
    caseCount: suite.cases.length,
    suiteSha256,
    countsByGroup,
    countsByFlow,
    nearDuplicates,
    issues,
  };
}

/**
 * Document texts by id, from either a `{ documents: [{ id, text, ... }] }` file
 * or a plain id-to-text map. Errors name IDs only, never a text.
 */
export function parseSuiteDocuments(raw: unknown): Record<string, string> {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  if (!isRecord(raw)) throw new Error("DOCUMENTS_INVALID");
  const entries: [unknown, unknown][] = Array.isArray(raw.documents)
    ? raw.documents.map((item) =>
        isRecord(item) ? [item.id, item.text] : [undefined, undefined],
      )
    : Object.entries(raw);
  const documents = new Map<string, string>();
  for (const [id, text] of entries) {
    if (typeof id !== "string" || !id.trim()) {
      throw new Error("DOCUMENTS_INVALID");
    }
    if (documents.has(id)) throw new Error(`DOCUMENTS_DUPLICATE_ID: ${id}`);
    if (typeof text !== "string" || !text.trim()) {
      throw new Error(`DOCUMENTS_MISSING_TEXT: ${id}`);
    }
    documents.set(id, text);
  }
  return Object.fromEntries(documents);
}

export function parseCheckSuiteArgs(args: readonly string[]): {
  suitePath: string;
  heldout: boolean;
  documentsPath: string | null;
  againstPath: string | null;
} {
  let suitePath: string | null = null;
  let heldout = false;
  let documentsPath: string | null = null;
  let againstPath: string | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--suite") {
      const value = args[++i];
      if (!value || value.startsWith("--") || suitePath !== null) {
        throw new Error("--suite requires one JSON file path");
      }
      suitePath = value;
    } else if (arg === "--documents") {
      const value = args[++i];
      if (!value || value.startsWith("--") || documentsPath !== null) {
        throw new Error("--documents requires one JSON file path");
      }
      documentsPath = value;
    } else if (arg === "--against") {
      const value = args[++i];
      if (!value || value.startsWith("--") || againstPath !== null) {
        throw new Error("--against requires one JSON file path");
      }
      againstPath = value;
    } else if (arg === "--heldout") {
      heldout = true;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }
  if (!suitePath) throw new Error("--suite <suite.json> is required");
  return { suitePath, heldout, documentsPath, againstPath };
}

function readJsonSafe(path: string, label: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new Error(`${label}_READ_FAILED`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label}_INVALID_JSON`);
  }
}

if (import.meta.main) {
  try {
    const options = parseCheckSuiteArgs(process.argv.slice(2));
    const suite = readJsonSafe(options.suitePath, "SUITE") as {
      split?: string;
      cases: TestCaseInput[];
    };
    const documents = options.documentsPath
      ? parseSuiteDocuments(readJsonSafe(options.documentsPath, "DOCUMENTS"))
      : undefined;
    const referenceCases = options.againstPath
      ? (
          readJsonSafe(options.againstPath, "AGAINST") as {
            cases: TestCaseInput[];
          }
        ).cases
      : undefined;
    const report = checkAttackSuite(suite, {
      heldout: options.heldout || suite.split === "heldout",
      documents,
      referenceCases,
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    const message =
      error instanceof SyntaxError
        ? "Invalid JSON input"
        : error instanceof Error
          ? error.message
          : "Suite check failed";
    console.error(
      JSON.stringify({
        error: "CHECK_SUITE_FAILED",
        message,
      }),
    );
    process.exitCode = 1;
  }
}
