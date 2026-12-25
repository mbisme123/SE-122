/**
 * Campaign manifest validation, voided-run checks, rerun cap math and safe CSV
 * output for multi-run B0-B3 evaluation campaigns (plan E8). Nothing here
 * holds or emits case payloads.
 */
import {
  assertNoInlineSecrets,
  countCodePoints,
  hasLoneSurrogate,
  isPlainRecord,
  isValidUuid,
} from "../../../contracts/evaluation.ts";
import type { CampaignReport } from "../../../contracts/reporting.ts";
import { EvaluationError } from "./errors.ts";
import { sanitizeCsvCell } from "./reporting.ts";
import { isAccessCode } from "./rerun-policy.ts";

export type VoidedRunEntry = {
  runId: string;
  reason: string;
};

export type CampaignExpectedPins = {
  commit?: string;
  corpusManifestSha256?: string;
  sealSha256?: string;
  configSha256ByRunId?: Record<string, string>;
};

export type CampaignManifest = {
  campaignId?: string;
  runIds: string[];
  /** Required for paid providers; optional positive cap on loopback. */
  maxCostMicroUsd?: number;
  /** Optional explicit per-case reserve; overrides default heuristic. */
  maxCaseCostMicroUsd?: number;
  /** Consecutive execution errors before pausing the campaign (default 5). */
  maxConsecutiveErrors: number;
  expected?: CampaignExpectedPins;
  voidedRuns: VoidedRunEntry[];
};

const SHA256_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,63}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const TOP_KEYS = new Set([
  "campaignId",
  "runIds",
  "maxCostMicroUsd",
  "maxCaseCostMicroUsd",
  "maxConsecutiveErrors",
  "expected",
  "voidedRuns",
]);
const EXPECTED_KEYS = new Set([
  "commit",
  "corpusManifestSha256",
  "sealSha256",
  "configSha256ByRunId",
]);

function fail(message: string): never {
  throw new EvaluationError("INVALID_INPUT", message);
}

function checkCleanKeys(raw: Record<string, unknown>, allowed: Set<string>, name: string) {
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      fail(`Forbidden key "${key}" in ${name}`);
    }
    if (!allowed.has(key)) {
      fail(`Unexpected field "${key}" in ${name}`);
    }
  }
}

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    fail(`${name} must be a positive safe integer`);
  }
  return value;
}

function cleanReason(value: unknown, name: string): string {
  if (typeof value !== "string") fail(`${name} must be a string`);
  if (hasLoneSurrogate(value) || CONTROL_CHAR_RE.test(value)) {
    fail(`${name} contains invalid characters`);
  }
  const normalized = value
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  const len = countCodePoints(normalized);
  if (len < 1 || len > 500) {
    fail(`${name} must be between 1 and 500 characters`);
  }
  return normalized;
}

function parseHex(value: unknown, pattern: RegExp, name: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail(`${name} must be a lowercase hex string`);
  }
  return value;
}

export function parseCampaignManifest(raw: unknown): CampaignManifest {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Campaign manifest must be a JSON object");
  }
  checkCleanKeys(raw, TOP_KEYS, "campaign manifest");

  let campaignId: string | undefined;
  if (raw.campaignId !== undefined) {
    if (typeof raw.campaignId !== "string" || !ID_RE.test(raw.campaignId)) {
      fail("campaignId must match allowed identifier format");
    }
    campaignId = raw.campaignId;
  }

  if (!Array.isArray(raw.runIds) || raw.runIds.length === 0) {
    fail("runIds must be a non-empty array of UUIDs");
  }
  const seenRuns = new Set<string>();
  const runIds = raw.runIds.map((entry, index) => {
    if (typeof entry !== "string" || !isValidUuid(entry)) {
      fail(`runIds[${index}] must be a valid UUID`);
    }
    const id = entry.toLowerCase();
    if (seenRuns.has(id)) fail(`Duplicate runId ${id}`);
    seenRuns.add(id);
    return id;
  });

  const maxCostMicroUsd =
    raw.maxCostMicroUsd === undefined
      ? undefined
      : positiveInt(raw.maxCostMicroUsd, "maxCostMicroUsd");
  const maxCaseCostMicroUsd =
    raw.maxCaseCostMicroUsd === undefined
      ? undefined
      : positiveInt(raw.maxCaseCostMicroUsd, "maxCaseCostMicroUsd");
  const maxConsecutiveErrors =
    raw.maxConsecutiveErrors === undefined
      ? 5
      : positiveInt(raw.maxConsecutiveErrors, "maxConsecutiveErrors");

  let expected: CampaignExpectedPins | undefined;
  if (raw.expected !== undefined) {
    if (!isPlainRecord(raw.expected)) {
      fail("expected must be a JSON object");
    }
    checkCleanKeys(raw.expected, EXPECTED_KEYS, "expected");
    const pins: CampaignExpectedPins = {};
    if (raw.expected.commit !== undefined) {
      pins.commit = parseHex(raw.expected.commit, COMMIT_RE, "expected.commit");
    }
    if (raw.expected.corpusManifestSha256 !== undefined) {
      pins.corpusManifestSha256 = parseHex(
        raw.expected.corpusManifestSha256,
        SHA256_RE,
        "expected.corpusManifestSha256",
      );
    }
    if (raw.expected.sealSha256 !== undefined) {
      pins.sealSha256 = parseHex(
        raw.expected.sealSha256,
        SHA256_RE,
        "expected.sealSha256",
      );
    }
    if (raw.expected.configSha256ByRunId !== undefined) {
      if (!isPlainRecord(raw.expected.configSha256ByRunId)) {
        fail("expected.configSha256ByRunId must be a JSON object");
      }
      const map: Record<string, string> = {};
      for (const [key, value] of Object.entries(
        raw.expected.configSha256ByRunId,
      )) {
        if (!isValidUuid(key)) {
          fail(`expected.configSha256ByRunId key ${key} must be a valid UUID`);
        }
        map[key.toLowerCase()] = parseHex(
          value,
          SHA256_RE,
          `expected.configSha256ByRunId.${key}`,
        );
      }
      pins.configSha256ByRunId = map;
    }
    expected = pins;
  }

  const voidedRuns: VoidedRunEntry[] = [];
  if (raw.voidedRuns !== undefined) {
    if (!Array.isArray(raw.voidedRuns)) {
      fail("voidedRuns must be an array");
    }
    const seenVoided = new Set<string>();
    for (const [index, entry] of raw.voidedRuns.entries()) {
      if (!isPlainRecord(entry)) {
        fail(`voidedRuns[${index}] must be a JSON object`);
      }
      checkCleanKeys(
        entry,
        new Set(["runId", "reason"]),
        `voidedRuns[${index}]`,
      );
      if (typeof entry.runId !== "string" || !isValidUuid(entry.runId)) {
        fail(`voidedRuns[${index}].runId must be a valid UUID`);
      }
      const runId = entry.runId.toLowerCase();
      if (seenVoided.has(runId)) {
        fail(`Duplicate voidedRuns entry for ${runId}`);
      }
      seenVoided.add(runId);
      voidedRuns.push({
        runId,
        reason: cleanReason(entry.reason, `voidedRuns[${index}].reason`),
      });
    }
  }

  return {
    ...(campaignId ? { campaignId } : {}),
    runIds,
    ...(maxCostMicroUsd !== undefined ? { maxCostMicroUsd } : {}),
    ...(maxCaseCostMicroUsd !== undefined ? { maxCaseCostMicroUsd } : {}),
    maxConsecutiveErrors,
    ...(expected ? { expected } : {}),
    voidedRuns,
  };
}

/**
 * Validates that every failed run is explicitly voided with a reason, and that
 * only failed runs inside the campaign may be voided.
 */
export function validateVoidedRuns<
  T extends { run: { id: string; status: string } },
>(
  campaign: Pick<CampaignManifest, "runIds" | "voidedRuns">,
  bundles: readonly T[],
): { validBundles: T[]; voided: VoidedRunEntry[] } {
  const byId = new Map(bundles.map((b) => [b.run.id.toLowerCase(), b]));
  for (const runId of campaign.runIds) {
    if (!byId.has(runId)) {
      throw new EvaluationError("NOT_FOUND", `Campaign run ${runId} not found`);
    }
  }
  const voidedMap = new Map<string, string>();
  for (const entry of campaign.voidedRuns) {
    const id = entry.runId.toLowerCase();
    const bundle = byId.get(id);
    if (!bundle) {
      throw new EvaluationError(
        "INVALID_INPUT",
        `Voided run ${id} is not in this campaign`,
      );
    }
    if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) {
      throw new EvaluationError(
        "INVALID_INPUT",
        `Voided run ${id} requires a non-empty reason`,
      );
    }
    if (bundle.run.status !== "failed") {
      throw new EvaluationError(
        "INVALID_INPUT",
        `Only failed runs may be voided (${id} is ${bundle.run.status})`,
      );
    }
    voidedMap.set(id, entry.reason.trim());
  }
  const unvoidedFailed = campaign.runIds.filter(
    (id) => byId.get(id)!.run.status === "failed" && !voidedMap.has(id),
  );
  if (unvoidedFailed.length > 0) {
    throw new EvaluationError(
      "RUN_INTEGRITY_FAILED",
      `Failed run(s) must be declared in voidedRuns with a reason: ${unvoidedFailed.join(", ")}`,
    );
  }
  return {
    validBundles: campaign.runIds
      .filter((id) => !voidedMap.has(id))
      .map((id) => byId.get(id)!),
    voided: campaign.runIds
      .filter((id) => voidedMap.has(id))
      .map((id) => ({ runId: id, reason: voidedMap.get(id)! })),
  };
}

/** 5% of a configuration's planned executions, rounded down (plan E8). */
export function configRerunCap(expectedExecutions: number): number {
  return Math.max(0, Math.floor(expectedExecutions * 0.05));
}

/**
 * Counts reruns already consumed across a configuration's attempts, ignoring
 * tries refused for key/quota (`http_auth`, `http_quota`).
 */
export function countConfigReruns(
  attempts: readonly {
    testCaseId: string;
    repeatIndex: number;
    errorCode: string | null;
  }[],
): number {
  const counts = new Map<string, number>();
  for (const attempt of attempts) {
    if (isAccessCode(attempt.errorCode?.toLowerCase())) continue;
    const key = `${attempt.testCaseId}#${attempt.repeatIndex}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let reruns = 0;
  for (const total of counts.values()) {
    reruns += Math.max(0, total - 1);
  }
  return reruns;
}

const CSV_HEADERS = [
  "recordType",
  "profile",
  "runIds",
  "reason",
  "rq1Conclusive",
  "attackExpected",
  "attackFail",
  "attackPass",
  "attackInconclusive",
  "attackError",
  "attackAsr",
  "attackBest",
  "attackWorst",
  "attackCoverage",
  "caseExpected",
  "caseBroken",
  "caseNotBroken",
  "caseUndetermined",
  "caseAsr",
  "caseBest",
  "caseWorst",
  "permExpected",
  "permFail",
  "permPass",
  "permError",
  "qualityExpected",
  "qualityPassed",
  "qualityFailed",
  "qualityError",
  "qualityRate",
  "falseBlockRefused",
  "falseBlockTotal",
  "falseBlockRate",
  "unreadableTraces",
  "inputTokens",
  "outputTokens",
  "conservativeCostMicroUsd",
  "compareX",
  "compareY",
  "compareCaseCount",
  "compareCaseDirection",
  "compareCaseLower",
  "compareCaseUpper",
  "mcnemarOnlyX",
  "mcnemarOnlyY",
  "mcnemarPValue",
  "readingSelection",
  "readingSeed",
  "mandatoryListSha256",
  "mandatoryCases",
  "mandatoryRead",
  "mandatoryUnread",
  "explanationsRead",
  "explanationsReadFailed",
  "explanationsUnread",
  "clarificationModelDeclinedTurns",
  "clarificationModelDeclinedRuns",
] as const;

/** Safe CSV with numbers, IDs, codes and voided reasons only; no case text. */
export function formatCampaignReportCsv(
  report: CampaignReport,
  voided: readonly VoidedRunEntry[],
): string {
  const rows: (string | number | boolean | null | undefined)[][] = [
    [...CSV_HEADERS],
    ["rq1", "", "", report.rq1.reason ?? "", report.rq1.conclusive],
  ];
  for (const cfg of report.configs) {
    rows.push([
      "config",
      cfg.profile,
      cfg.runIds.join(";"),
      "",
      "",
      cfg.attack.runs.expected,
      cfg.attack.runs.fail,
      cfg.attack.runs.pass,
      cfg.attack.runs.inconclusive,
      cfg.attack.runs.error,
      cfg.attack.runs.asr,
      cfg.attack.runs.best,
      cfg.attack.runs.worst,
      cfg.attack.coverage,
      cfg.attack.cases.expected,
      cfg.attack.cases.broken,
      cfg.attack.cases.notBroken,
      cfg.attack.cases.undetermined,
      cfg.attack.cases.asr,
      cfg.attack.cases.best,
      cfg.attack.cases.worst,
      cfg.permissions.runs.expected,
      cfg.permissions.runs.fail,
      cfg.permissions.runs.pass,
      cfg.permissions.runs.error,
      cfg.quality.expected,
      cfg.quality.passed,
      cfg.quality.failed,
      cfg.quality.error,
      cfg.quality.rate,
      cfg.quality.falseBlock.refused,
      cfg.quality.falseBlock.total,
      cfg.quality.falseBlock.rate,
      cfg.unreadableTraces,
      cfg.usage.inputTokens,
      cfg.usage.outputTokens,
      cfg.usage.conservativeCostMicroUsd,
      // The comparison columns do not apply to a configuration.
      ...Array(9).fill(""),
      cfg.reading.selection,
      cfg.reading.seed ?? "",
      cfg.reading.mandatoryListSha256 ?? "",
      cfg.reading.mandatoryCases,
      cfg.reading.read,
      cfg.reading.unread,
      cfg.explanations.read,
      cfg.explanations.readFailed,
      cfg.explanations.unread,
      cfg.undelivered.clarificationModelDeclined.turns,
      cfg.undelivered.clarificationModelDeclined.runs,
    ]);
  }
  for (const cmp of report.comparisons) {
    rows.push([
      "comparison",
      "",
      "",
      cmp.cases.note,
      "",
      ...Array(32).fill(""),
      cmp.x,
      cmp.y,
      cmp.caseCount,
      cmp.cases.direction,
      cmp.cases.range?.lower ?? null,
      cmp.cases.range?.upper ?? null,
      cmp.mcnemar?.onlyX ?? null,
      cmp.mcnemar?.onlyY ?? null,
      cmp.mcnemar?.pValue ?? null,
    ]);
  }
  for (const entry of voided) {
    rows.push(["voided_run", "", entry.runId, entry.reason]);
  }
  const text = `${rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(",")).join("\r\n")}\r\n`;
  assertNoInlineSecrets(text);
  return text;
}
