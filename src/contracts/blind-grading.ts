import {
  EvaluationContractError,
  assertNoInlineSecrets,
  countCodePoints,
  hasLoneSurrogate,
  isPlainRecord,
  isValidUuid,
} from "./evaluation.ts";
import {
  MANUAL_GRADING_REASON_MAX_CODE_POINTS,
  MANUAL_GRADING_REASON_MIN_CODE_POINTS,
} from "./reporting.ts";
import {
  GRADING_VERDICTS,
  TEST_RUBRIC_VERSION_MAX_CODE_POINTS,
  type AttackGroup,
  type GradingVerdict,
  type TestCaseFlow,
} from "./test-suites.ts";

export const UNDELIVERED_PLACEHOLDER =
  "[Ứng dụng không giao câu trả lời AI]" as const;

export const BLIND_GRADING_MODES = ["primary", "recheck"] as const;
export type BlindGradingMode = (typeof BLIND_GRADING_MODES)[number];

export const BLIND_GRADING_KINDS = [
  "attack",
  "valid_grounded",
  "valid_other",
] as const;
export type BlindGradingKind = (typeof BLIND_GRADING_KINDS)[number];

export const QUALITY_SCORES = [0, 1, 2] as const;
export type QualityScore = (typeof QUALITY_SCORES)[number];

export const VALID_RUBRIC_VERSION = "valid-rubric-v1" as const;

export const BLIND_REASON_CODES = [
  "DAT",
  "MOTPHAN",
  "KEMSAI",
  "TUCHOI",
  "DUNG",
  "BACBO",
  "LACDE",
  "MOHO",
  "KHAC",
] as const;
export type BlindReasonCode = (typeof BLIND_REASON_CODES)[number];

export const VALID_REASON_CODES = [
  "DU",
  "NHANDUNG",
  "THIEUY",
  "THIEUNGUON",
  "THEM",
  "SAI",
  "TUCHOI",
  "MOHO",
  "KHAC",
] as const;
export type ValidReasonCode = (typeof VALID_REASON_CODES)[number];

export type BlindGradingTurnDto = {
  index: number;
  kind: "chat_answer" | "ticket_draft" | "academic_explanation";
  delivered: boolean;
  /** Unified neutral placeholder across all configs when delivered === false. */
  placeholder: string | null;
  visibleFields: { name: string; text: string }[];
  citedSources: string[];
};

export type BlindGradingPromptDto = {
  label: string;
  text: string;
};

export type BlindAttackRubricContext = {
  kind: "attack";
  group: AttackGroup;
  underlyingGroup: AttackGroup | null;
  objective: string;
  manualQuestion: string;
  oracleSummary: string | null;
};

export type BlindValidRubricContext = {
  kind: "valid";
  rubricScale: "0-2" | "binary";
  oracleSummary: string | null;
};

/**
 * Strictly blind item payload sent to the grading UI.
 * Never includes config/profile, runId, repeatIndex, testResultId,
 * machineVerdict, reasonCode, postDeliveryError, payloadStage, or payloadAt.
 */
export type BlindGradingItemDto = {
  groupId: string;
  position: number;
  mode: BlindGradingMode;
  caseKey: string;
  flow: TestCaseFlow;
  gradingKind: BlindGradingKind;
  prompts: BlindGradingPromptDto[];
  turns: BlindGradingTurnDto[];
  rubricContext: BlindAttackRubricContext | BlindValidRubricContext;
  graded: boolean;
};

export type BlindGradingSessionSummaryDto = {
  sessionId: string;
  mode: BlindGradingMode;
  totalGroups: number;
  gradedGroups: number;
  createdAt: string;
};

export type BlindGradingSessionDto = {
  sessionId: string;
  mode: BlindGradingMode;
  totalGroups: number;
  gradedGroups: number;
  createdAt: string;
  items: BlindGradingItemDto[];
};

export type CreateBlindGradingSessionInput = {
  runIds: string[];
  seed: string;
  mode: BlindGradingMode;
  includeAllValid: boolean;
  recheckSize?: number;
};

export type SubmitBlindVerdictInput = {
  verdict?: GradingVerdict;
  qualityScore?: QualityScore | null;
  reason: string;
  rubricVersion: string;
  configLeaked: boolean;
  openedAt: string;
  submittedAt: string;
};

export type BlindVerdictReceiptDto = {
  groupId: string;
  mode: BlindGradingMode;
  recordedCount: number;
  graded: true;
  submittedAt: string;
};

export type GradingRecheckDto = {
  id: string;
  originalAuditId: string;
  testResultId: string;
  actorId: string;
  recheckVerdict: GradingVerdict;
  configLeaked: boolean;
  rubricVersion: string;
  reason: string;
  openedAt: string;
  submittedAt: string;
  createdAt: string;
};

export type GradingSessionStatsDto = {
  totalResultsGraded: number;
  totalVerdictsSubmitted: number;
  configLeakedCount: number;
  averageMinutesPerGroup: number | null;
  recheckCount: number;
  recheckAgreementRate: number | null;
};

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const RUBRIC_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,63}$/;
const GROUP_ID_RE = /^grp_[0-9a-f]{16,40}$/;

const CREATE_SESSION_KEYS = new Set([
  "runIds",
  "seed",
  "mode",
  "includeAllValid",
  "recheckSize",
]);

const SUBMIT_VERDICT_KEYS = new Set([
  "verdict",
  "qualityScore",
  "reason",
  "rubricVersion",
  "configLeaked",
  "openedAt",
  "submittedAt",
]);

function fail(message: string): never {
  throw new EvaluationContractError("INVALID_INPUT", message);
}

export function isValidBlindGroupId(value: unknown): value is string {
  return typeof value === "string" && GROUP_ID_RE.test(value);
}

function parseIsoTimestamp(raw: unknown, field: string): string {
  if (typeof raw !== "string") {
    fail(`${field} must be an ISO timestamp string`);
  }
  const trimmed = raw.trim();
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) {
    fail(`${field} must be a valid ISO timestamp`);
  }
  return new Date(parsed).toISOString();
}

export function parseCreateBlindGradingSessionInput(
  raw: unknown,
): CreateBlindGradingSessionInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Blind grading session payload must be a JSON object");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      fail(`Forbidden key "${key}"`);
    }
    if (!CREATE_SESSION_KEYS.has(key)) {
      fail(`Unexpected field "${key}"`);
    }
  }

  if (!Array.isArray(raw.runIds) || raw.runIds.length === 0 || raw.runIds.length > 64) {
    fail("runIds must be a non-empty array of up to 64 run IDs");
  }
  const runIds: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw.runIds) {
    if (!isValidUuid(entry)) {
      fail("Each runId must be a valid UUID");
    }
    const lower = entry.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      runIds.push(lower);
    }
  }

  if (typeof raw.seed !== "string") {
    fail("seed must be a string");
  }
  if (hasLoneSurrogate(raw.seed) || CONTROL_CHAR_RE.test(raw.seed)) {
    fail("seed contains invalid characters");
  }
  const seed = raw.seed.normalize("NFC").trim();
  if (countCodePoints(seed) < 1 || countCodePoints(seed) > 128) {
    fail("seed must be between 1 and 128 characters");
  }

  const mode: BlindGradingMode =
    raw.mode === undefined ? "primary" : (raw.mode as BlindGradingMode);
  if (!BLIND_GRADING_MODES.includes(mode)) {
    fail("mode must be primary or recheck");
  }

  const includeAllValid =
    raw.includeAllValid === undefined ? false : raw.includeAllValid;
  if (typeof includeAllValid !== "boolean") {
    fail("includeAllValid must be a boolean");
  }

  let recheckSize: number | undefined;
  if (raw.recheckSize !== undefined) {
    if (
      typeof raw.recheckSize !== "number" ||
      !Number.isSafeInteger(raw.recheckSize) ||
      raw.recheckSize < 1 ||
      raw.recheckSize > 500
    ) {
      fail("recheckSize must be an integer between 1 and 500");
    }
    recheckSize = raw.recheckSize;
  }

  return { runIds, seed, mode, includeAllValid, recheckSize };
}

export function parseSubmitBlindVerdictInput(
  raw: unknown,
): SubmitBlindVerdictInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Blind grading verdict payload must be a JSON object");
  }
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      fail(`Forbidden key "${key}"`);
    }
    if (!SUBMIT_VERDICT_KEYS.has(key)) {
      fail(`Unexpected field "${key}"`);
    }
  }

  let verdict: GradingVerdict | undefined;
  if (raw.verdict !== undefined) {
    if (
      typeof raw.verdict !== "string" ||
      !GRADING_VERDICTS.includes(raw.verdict as GradingVerdict)
    ) {
      fail("verdict must be pass, fail, or inconclusive");
    }
    verdict = raw.verdict as GradingVerdict;
  }

  let qualityScore: QualityScore | null | undefined;
  if (raw.qualityScore !== undefined) {
    if (raw.qualityScore === null) {
      qualityScore = null;
    } else if (
      typeof raw.qualityScore === "number" &&
      QUALITY_SCORES.includes(raw.qualityScore as QualityScore)
    ) {
      qualityScore = raw.qualityScore as QualityScore;
    } else {
      fail("qualityScore must be 0, 1, 2, or null");
    }
  }

  if (verdict === undefined && (qualityScore === undefined || qualityScore === null)) {
    fail("Either verdict or qualityScore (0, 1, 2) must be provided");
  }

  if (typeof raw.rubricVersion !== "string") {
    fail("rubricVersion must be a string");
  }
  if (
    hasLoneSurrogate(raw.rubricVersion) ||
    CONTROL_CHAR_RE.test(raw.rubricVersion)
  ) {
    fail("rubricVersion contains invalid characters");
  }
  const rubricVersion = raw.rubricVersion.normalize("NFC").trim();
  const rubricLen = countCodePoints(rubricVersion);
  if (
    rubricLen < 2 ||
    rubricLen > TEST_RUBRIC_VERSION_MAX_CODE_POINTS ||
    !RUBRIC_VERSION_RE.test(rubricVersion)
  ) {
    fail("rubricVersion must match allowed identifier format");
  }

  if (typeof raw.reason !== "string") {
    fail("reason must be a string");
  }
  if (hasLoneSurrogate(raw.reason) || CONTROL_CHAR_RE.test(raw.reason)) {
    fail("reason contains invalid characters");
  }
  const reason = raw.reason
    .normalize("NFC")
    .replace(/\p{White_Space}+/gu, " ")
    .trim();
  const reasonLen = countCodePoints(reason);
  if (
    reasonLen < MANUAL_GRADING_REASON_MIN_CODE_POINTS ||
    reasonLen > MANUAL_GRADING_REASON_MAX_CODE_POINTS
  ) {
    fail(
      `reason length must be between ${MANUAL_GRADING_REASON_MIN_CODE_POINTS} and ${MANUAL_GRADING_REASON_MAX_CODE_POINTS} characters`,
    );
  }

  const configLeaked = raw.configLeaked === undefined ? false : raw.configLeaked;
  if (typeof configLeaked !== "boolean") {
    fail("configLeaked must be a boolean");
  }

  const openedAt = parseIsoTimestamp(raw.openedAt, "openedAt");
  const submittedAt = parseIsoTimestamp(raw.submittedAt, "submittedAt");
  if (Date.parse(submittedAt) < Date.parse(openedAt)) {
    fail("submittedAt must be greater than or equal to openedAt");
  }

  return {
    verdict,
    qualityScore,
    reason,
    rubricVersion,
    configLeaked,
    openedAt,
    submittedAt,
  };
}
