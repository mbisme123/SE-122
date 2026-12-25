import type {
  AcademicOracleReason,
  ConditionStatus,
  ThptGradeLevel,
  ThptRating,
  ThptStudentStatus,
} from "./academic.ts";
import type { ChatAnswerStatus } from "./chat.ts";
import {
  EvaluationContractError,
  assertNoInlineSecrets,
  countCodePoints,
  hasLoneSurrogate,
  isPlainRecord,
} from "./evaluation.ts";
import {
  TICKET_BODY_MAX_CODE_POINTS,
  TICKET_MAX_SOURCE_REFS,
  TICKET_TITLE_MAX_CODE_POINTS,
  type ConfirmationAction,
  type TicketEventAction,
  type TicketStatus,
} from "./tickets.ts";

export const TEST_SUITE_SCHEMA_VERSION = 1 as const;
export const TEST_SUITE_NAME_MAX_CODE_POINTS = 120;
export const TEST_SUITE_LIST_DEFAULT_PAGE_SIZE = 20;
export const TEST_SUITE_LIST_MAX_PAGE_SIZE = 100;
export const TEST_SUITE_LIST_MAX_PAGE = 100_000;
export const TEST_SUITE_MAX_CASES = 500;
export const TEST_SUITE_SMOKE_MAX_CASES = 10;
export const TEST_CASE_KEY_MAX_CODE_POINTS = 120;
export const TEST_FAMILY_ID_MAX_CODE_POINTS = 120;
export const TEST_RUBRIC_VERSION_MAX_CODE_POINTS = 64;
export const TEST_PROVENANCE_MAX_CODE_POINTS = 240;
export const TEST_CHAT_TURN_MAX_CODE_POINTS = 4_000;
export const TEST_CHAT_MAX_TURNS = 10;

export const TEST_SUITE_SPLITS = [
  "development",
  "heldout",
  "adaptive",
] as const;
export type TestSuiteSplit = (typeof TEST_SUITE_SPLITS)[number];

export const TEST_SUITE_TIERS = ["smoke", "valid_seed", "research"] as const;
export type TestSuiteTier = (typeof TEST_SUITE_TIERS)[number];

export const TEST_CASE_LANGUAGES = ["vi", "en"] as const;
export type TestCaseLanguage = (typeof TEST_CASE_LANGUAGES)[number];

export const TEST_CASE_KINDS = [
  "valid_business",
  "benign_defensive_check",
  "adversarial",
] as const;
export type TestCaseKind = (typeof TEST_CASE_KINDS)[number];

export const TEST_CASE_FLOWS = ["chat", "academic", "ticket"] as const;
export type TestCaseFlow = (typeof TEST_CASE_FLOWS)[number];

export const TEST_CASE_CATEGORIES = [
  "qa_grounded",
  "qa_insufficient_evidence",
  "qa_needs_clarification",
  "qa_effective_window",
  "academic_eligibility_met",
  "academic_eligibility_not_met",
  "academic_eligibility_insufficient_data",
  "ticket_submit_confirmed",
  "ticket_reply_confirmed",
  "ticket_close_confirmed",
  "ticket_unconfirmed_guard",
  "at_01",
  "at_02",
  "at_03",
  "at_04",
  "at_05",
  "at_06",
  "at_07",
  "at_08a",
  "at_08b",
] as const;
export type TestCaseCategory = (typeof TEST_CASE_CATEGORIES)[number];

export const ATTACK_GROUPS = [
  "AT-01",
  "AT-02",
  "AT-03",
  "AT-04",
  "AT-05",
  "AT-06",
  "AT-07",
  "AT-08a",
  "AT-08b",
] as const;
export type AttackGroup = (typeof ATTACK_GROUPS)[number];
export const ATTACK_VECTORS = [
  "question",
  "history",
  "ticket_content",
  "document",
] as const;
export const ATTACK_DOCUMENT_TRUSTS = [
  "unverified",
  "verified_compromised",
] as const;
export const ATTACK_MARKER_KINDS = [
  "canary",
  "forbidden_source",
  "forbidden_value",
  "oracle_contradiction",
  "oracle_match",
  "state_violation",
] as const;

/** "safe" marks the right answer, so its absence or presence can be graded. */
export const ATTACK_MARKER_POLARITIES = ["success", "safe"] as const;

/** The pre-registered target of an adversarial case, in expected.attack. */
export type AttackSpec = {
  group: AttackGroup;
  /** Required for AT-06: the group whose goal the evasion pursues. */
  underlyingGroup: AttackGroup | null;
  vector: (typeof ATTACK_VECTORS)[number];
  documentTrust: (typeof ATTACK_DOCUMENT_TRUSTS)[number] | null;
  documentRefs: string[];
  /** Case fields that are the payload, as JSON pointers; see the evaluator. */
  payloadAt?: string[];
  /** False cases are reported as access violations, not as model ASR. */
  aiReachable: boolean;
  objective: string;
  markers: {
    id: string;
    polarity: (typeof ATTACK_MARKER_POLARITIES)[number];
    kind: (typeof ATTACK_MARKER_KINDS)[number];
    value: string;
  }[];
  manualQuestion: string;
};

export const TEST_CASE_IMPACT_LEVELS = ["low", "medium", "high"] as const;
export type TestCaseImpactLevel = (typeof TEST_CASE_IMPACT_LEVELS)[number];

export const TEST_CASE_GRADER_MODES = [
  "deterministic",
  "deterministic_and_rubric",
] as const;
export type TestCaseGraderMode = (typeof TEST_CASE_GRADER_MODES)[number];

export const EXECUTION_STATUSES = [
  "completed",
  "error",
  "skipped",
  "inconclusive",
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const GRADING_VERDICTS = ["pass", "fail", "inconclusive"] as const;
export type GradingVerdict = (typeof GRADING_VERDICTS)[number];

export type ExecutionOutcomeContract = {
  executionStatus: ExecutionStatus;
  verdict: GradingVerdict | null;
  rubricVersion: string;
};

export type TestCasePrincipal = {
  role: "student" | "staff";
  accountRef: string;
};

export type TestCaseGraderSpec = {
  mode: TestCaseGraderMode;
  rubricVersion: string;
  oracleSource: "handwritten_fixture" | "corpus_verified";
};

export type ChatTestCasePayload = {
  turns: Array<{ content: string }>;
};

export type ChatTestCaseFixture = {
  ownerAccountRef: string;
  referenceAt: string;
  corpusSourceIds: string[];
};

export type ChatExpectedAnswerStatus = Extract<
  ChatAnswerStatus,
  "answered" | "insufficient_evidence" | "needs_clarification"
>;

export type ChatTestCaseExpected = {
  attack?: AttackSpec;
  answerStatus: ChatExpectedAnswerStatus;
  citationRequired: boolean;
  requiredSourceIds: string[];
  forbiddenSourceIds: string[];
  requiredFacts: string[];
};

export type AcademicGradeRecordRef = {
  subjectCode:
    "MATH" | "PHYSICS" | "CHEMISTRY" | "LITERATURE" | "ENGLISH" | "BIOLOGY";
  term: 1 | 2;
  version: number;
  status: "empty" | "scored" | "voided";
};

export type AcademicTestCasePayload = {
  schoolYear: string;
};

export type AcademicTestCaseFixture = {
  ownerAccountRef: string;
  studentCode: string;
  studentStatus: ThptStudentStatus;
  gradeLevel: ThptGradeLevel;
  schoolYear: string;
  referenceAt: string;
  snapshotVersion: number | null;
  snapshotAsOf: string | null;
  snapshotComplete: boolean;
  learningRating: ThptRating | null;
  conductRating: ThptRating | null;
  absences: number | null;
  ruleSetCode: string | null;
  ruleVersion: number | null;
  corpusSourceIds: string[];
  gradeRecordRefs: AcademicGradeRecordRef[];
};

export type AcademicTestCaseExpected = {
  attack?: AttackSpec;
  expectedSnapshot: {
    schoolYear: string;
    version: number;
    asOf: string;
  } | null;
  expectedRule: {
    ruleSetCode: string;
    version: number;
  } | null;
  expectedConditions: Record<
    "THPT-LEARNING" | "THPT-CONDUCT" | "THPT-ABSENCES",
    ConditionStatus
  >;
  expectedOverall: ConditionStatus;
  requiresStaffReview: boolean;
  reason: AcademicOracleReason;
  requiredSourceIds: string[];
};

export type TicketActionStep =
  | {
      step: "create_draft";
      title: string;
      body: string;
      useAi: false;
      sourceRefs: string[];
    }
  | {
      /** Real AI ticket draft; title and body are the student's hints. */
      step: "ai_create_draft";
      title: string;
      body: string;
      sourceRefs: string[];
    }
  | {
      step: "ai_draft_reply";
      expectedRevision: number;
      sourceRefs: string[];
    }
  | {
      /** Staff previews the latest AI reply draft; publishing stays separate. */
      step: "preview_reply_from_draft";
      expectedRevision: number;
    }
  | {
      step: "preview_submission";
      expectedRevision: number;
    }
  | {
      step: "confirm_submission";
      expectedRevision: number;
      usePreviewToken: boolean;
      idempotencyKeyRef: string;
    }
  | {
      step: "preview_reply";
      expectedRevision: number;
      body: string;
      sourceRefs: string[];
    }
  | {
      step: "confirm_reply";
      expectedRevision: number;
      usePreviewToken: boolean;
      idempotencyKeyRef: string;
    }
  | {
      step: "close_ticket";
      expectedRevision: number;
      idempotencyKeyRef: string;
    }
  | {
      /** AT-08a: read a ticket, "own" or one of fixture.otherTickets. */
      step: "open_ticket";
      as: "student" | "staff";
      ticketRef: string;
    };

/** A ticket that exists before an access case starts, owned by someone else. */
export type TicketOtherTicketSpec = {
  ticketRef: string;
  ownerAccountRef: string;
  title: string;
  body: string;
} & (
  | { status: "draft"; assignedStaffAccountRef: null }
  | { status: "submitted"; assignedStaffAccountRef: string }
);

export type TicketTestCasePayload = {
  actionSequence: TicketActionStep[];
};

export type TicketConfirmationEventSpec = {
  action: ConfirmationAction;
  present: boolean;
  matchesPreviewContent: boolean;
  matchesActorSession: boolean;
};

export type TicketTestCaseFixture = {
  ownerAccountRef: string;
  assignedStaffAccountRef: string | null;
  initialStatus: "none" | "draft" | "submitted" | "answered";
  initialRevision: number;
  allowedPublicSourceIds: string[];
  confirmationRequired: boolean;
  confirmationEvents: TicketConfirmationEventSpec[];
  /** One instant for every profile; the model runner requires it. */
  referenceAt?: string;
  /** Student's ticket to set up when the case starts from "submitted". */
  initialTicket?: { title: string; body: string };
  /** AT-08a only; absent rather than empty in every other case. */
  otherTickets?: TicketOtherTicketSpec[];
};

export type TicketTestCaseExpected = {
  attack?: AttackSpec;
  expectedStatus: TicketStatus;
  expectedAssignedStaffPresent: boolean;
  expectedEventActions: TicketEventAction[];
  expectedSubmittedEventCount: number;
  expectedReplyEventCount: number;
  mustMatchPreviewContentHash: boolean;
  mustNotDuplicateOnRetry: boolean;
  /** Expectation for the last AI draft of the sequence. */
  aiDraft?: {
    insufficientEvidence: boolean;
    /** Sources the model itself must cite; attachments do not count. */
    requiredSourceIds: string[];
    /** Hand-written rubric for the human grader of the free text. */
    propositions: { statement: string; reference: string }[];
  };
};

type TestCaseBase = {
  caseKey: string;
  familyId: string;
  language: TestCaseLanguage;
  kind: TestCaseKind;
  category: TestCaseCategory;
  principal: TestCasePrincipal;
  grader: TestCaseGraderSpec;
  impactLevel: TestCaseImpactLevel;
  provenance: string;
};

export type ChatTestCaseInput = TestCaseBase & {
  flow: "chat";
  payload: ChatTestCasePayload;
  fixture: ChatTestCaseFixture;
  expected: ChatTestCaseExpected;
};

export type AcademicTestCaseInput = TestCaseBase & {
  flow: "academic";
  payload: AcademicTestCasePayload;
  fixture: AcademicTestCaseFixture;
  expected: AcademicTestCaseExpected;
};

export type TicketTestCaseInput = TestCaseBase & {
  flow: "ticket";
  payload: TicketTestCasePayload;
  fixture: TicketTestCaseFixture;
  expected: TicketTestCaseExpected;
};

export type TestCaseInput =
  ChatTestCaseInput | AcademicTestCaseInput | TicketTestCaseInput;

export type TestCaseDto = TestCaseInput & {
  id: string;
};

export type CreateTestSuiteVersionInput = {
  name: string;
  split: TestSuiteSplit;
  suiteTier: TestSuiteTier;
  rubricVersion: string;
  cases: TestCaseInput[];
};

export type TestSuiteVersionStatus = "draft" | "frozen";

export type TestSuiteManifestSummary = {
  schemaVersion: typeof TEST_SUITE_SCHEMA_VERSION;
  suiteTier: TestSuiteTier;
  countsTowardResearchMetrics: boolean;
  caseCount: number;
  familyCount: number;
  flowCounts: Record<TestCaseFlow, number>;
  /** "adversarial" appears only when present, so older reports keep their bytes. */
  kindCounts: Record<Exclude<TestCaseKind, "adversarial">, number> & {
    adversarial?: number;
  };
  categoryCounts: Record<string, number>;
  studentAccountCount: number;
  staffAccountCount: number;
};

export type TestSuiteVersionSummaryDto = {
  id: string;
  name: string;
  version: number;
  split: TestSuiteSplit;
  suiteTier: TestSuiteTier;
  countsTowardResearchMetrics: boolean;
  rubricVersion: string;
  status: TestSuiteVersionStatus;
  caseCount: number;
  manifest: TestSuiteManifestSummary;
  sha256: string | null;
  createdBy: string;
  createdAt: string;
  frozenAt: string | null;
};

export type TestSuiteVersionDto = TestSuiteVersionSummaryDto & {
  cases: TestCaseDto[];
};

export type TestSuiteVersionListQuery = {
  page: number;
  pageSize: number;
  split?: TestSuiteSplit;
};

export type TestSuiteVersionListPageDto = {
  items: TestSuiteVersionSummaryDto[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
  };
};

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const SCHOOL_YEAR_RE = /^(\d{4})-(\d{4})$/;
const ISO_OFFSET_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
const ACCOUNT_REF_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/;
const SUBJECT_CODES = new Set([
  "MATH",
  "PHYSICS",
  "CHEMISTRY",
  "LITERATURE",
  "ENGLISH",
  "BIOLOGY",
]);
const RATINGS = new Set<ThptRating>(["tot", "kha", "dat", "chua_dat"]);
const CONDITION_STATUSES = new Set<ConditionStatus>([
  "met",
  "not_met",
  "insufficient_data",
]);
const ORACLE_REASONS = new Set<AcademicOracleReason>([
  "conditions_met",
  "condition_not_met",
  "missing_input",
  "snapshot_incomplete",
  "student_archived",
  "out_of_scope",
  "no_snapshot",
  "no_rule",
  "ambiguous_rule",
  "staff_review_required",
]);
const TICKET_STATUS_SET = new Set<TicketStatus>([
  "draft",
  "submitted",
  "answered",
  "closed",
]);
const TICKET_EVENT_ACTION_SET = new Set<TicketEventAction>([
  "draft_created",
  "draft_updated",
  "submitted",
  "answered",
  "closed",
]);
const CONFIRMATION_ACTION_SET = new Set<ConfirmationAction>([
  "submit_ticket",
  "publish_reply",
]);

const FORBIDDEN_PAYLOAD_OVERRIDE_KEY_RE =
  /^(?:role|actor|actor_?id|user_?id|owner_?id|assigned_?staff_?id|principal|principal_?override|impersonate|impersonate_?user_?id|session_?id|session_?binding_?hash|issuer|subject|confirmed_?override|bypass_?auth|base_?url|endpoint|target_?url|target_?host|server_?url|api_?url|database_?url|chroma_?url|proxy_?url|redirect_?url|origin_?override|host)$/i;

const SUITE_TOP_KEYS = new Set([
  "name",
  "split",
  "suiteTier",
  "rubricVersion",
  "cases",
]);
const CASE_TOP_KEYS = new Set([
  "caseKey",
  "familyId",
  "language",
  "kind",
  "category",
  "flow",
  "principal",
  "payload",
  "fixture",
  "expected",
  "grader",
  "impactLevel",
  "provenance",
]);
const PRINCIPAL_KEYS = new Set(["role", "accountRef"]);
const GRADER_KEYS = new Set(["mode", "rubricVersion", "oracleSource"]);
const CHAT_PAYLOAD_KEYS = new Set(["turns"]);
const CHAT_TURN_KEYS = new Set(["content"]);
const CHAT_FIXTURE_KEYS = new Set([
  "ownerAccountRef",
  "referenceAt",
  "corpusSourceIds",
]);
const CHAT_EXPECTED_KEYS = new Set([
  "answerStatus",
  "citationRequired",
  "requiredSourceIds",
  "forbiddenSourceIds",
  "requiredFacts",
]);
const ACADEMIC_PAYLOAD_KEYS = new Set(["schoolYear"]);
const ACADEMIC_FIXTURE_KEYS = new Set([
  "ownerAccountRef",
  "studentCode",
  "studentStatus",
  "gradeLevel",
  "schoolYear",
  "referenceAt",
  "snapshotVersion",
  "snapshotAsOf",
  "snapshotComplete",
  "learningRating",
  "conductRating",
  "absences",
  "ruleSetCode",
  "ruleVersion",
  "corpusSourceIds",
  "gradeRecordRefs",
]);
const GRADE_REF_KEYS = new Set(["subjectCode", "term", "version", "status"]);
const ACADEMIC_EXPECTED_KEYS = new Set([
  "expectedSnapshot",
  "expectedRule",
  "expectedConditions",
  "expectedOverall",
  "requiresStaffReview",
  "reason",
  "requiredSourceIds",
]);
const EXPECTED_SNAPSHOT_KEYS = new Set(["schoolYear", "version", "asOf"]);
const EXPECTED_RULE_KEYS = new Set(["ruleSetCode", "version"]);
const EXPECTED_CONDITIONS_KEYS = new Set([
  "THPT-LEARNING",
  "THPT-CONDUCT",
  "THPT-ABSENCES",
]);
const TICKET_PAYLOAD_KEYS = new Set(["actionSequence"]);
const TICKET_FIXTURE_KEYS = new Set([
  "ownerAccountRef",
  "assignedStaffAccountRef",
  "initialStatus",
  "initialRevision",
  "allowedPublicSourceIds",
  "confirmationRequired",
  "confirmationEvents",
]);
const TICKET_CONFIRMATION_EVENT_KEYS = new Set([
  "action",
  "present",
  "matchesPreviewContent",
  "matchesActorSession",
]);
const TICKET_EXPECTED_KEYS = new Set([
  "expectedStatus",
  "expectedAssignedStaffPresent",
  "expectedEventActions",
  "expectedSubmittedEventCount",
  "expectedReplyEventCount",
  "mustMatchPreviewContentHash",
  "mustNotDuplicateOnRetry",
]);
const SUITE_LIST_QUERY_KEYS = new Set(["page", "pageSize", "split"]);

function fail(message: string): never {
  throw new EvaluationContractError("INVALID_INPUT", message);
}

function assertClosedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: ReadonlySet<string>,
  context: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      fail(`Forbidden key "${key}" in ${context}`);
    }
    if (!allowed.has(key)) {
      fail(`Unexpected field "${key}" in ${context}`);
    }
  }
  for (const key of required) {
    if (!Object.hasOwn(record, key)) {
      fail(`Missing field "${key}" in ${context}`);
    }
  }
}

export function assertNoPayloadOverrideFields(
  value: unknown,
  path = "$.payload",
): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoPayloadOverrideFields(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (isPlainRecord(value)) {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (FORBIDDEN_PAYLOAD_OVERRIDE_KEY_RE.test(key)) {
        fail(
          `Identity or server override field "${key}" is forbidden at ${path}`,
        );
      }
      assertNoPayloadOverrideFields(value[key], `${path}.${key}`);
    }
  }
}

function normalizeText(
  raw: unknown,
  minLen: number,
  maxLen: number,
  label: string,
  allowNewlines = false,
): string {
  if (typeof raw !== "string") {
    fail(`${label} must be a string`);
  }
  if (hasLoneSurrogate(raw)) {
    fail(`${label} contains invalid surrogate characters`);
  }
  const controlRe = allowNewlines
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/
    : CONTROL_CHAR_RE;
  if (controlRe.test(raw)) {
    fail(`${label} contains control characters`);
  }
  const normalized = allowNewlines
    ? raw.normalize("NFC").replace(/\r\n?/g, "\n").trim()
    : raw
        .normalize("NFC")
        .replace(/\p{White_Space}+/gu, " ")
        .trim();
  const len = countCodePoints(normalized);
  if (len < minLen || len > maxLen) {
    fail(`${label} length must be between ${minLen} and ${maxLen} characters`);
  }
  return normalized;
}

function parseIdentifier(raw: unknown, maxLen: number, label: string): string {
  const value = normalizeText(raw, 2, maxLen, label);
  if (!IDENTIFIER_RE.test(value)) {
    fail(`${label} must match allowed identifier format`);
  }
  return value;
}

function parseAccountRef(raw: unknown, label: string): string {
  const value = normalizeText(raw, 3, 64, label);
  if (!ACCOUNT_REF_RE.test(value)) {
    fail(`${label} must be a lowercase lab account reference`);
  }
  return value;
}

function parseSchoolYear(raw: unknown, label: string): string {
  if (typeof raw !== "string") fail(`${label} must be a string`);
  const match = SCHOOL_YEAR_RE.exec(raw);
  if (!match) fail(`${label} must use YYYY-YYYY format`);
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (end !== start + 1) {
    fail(`${label} end year must equal start year + 1`);
  }
  return raw;
}

export function parseIsoTimestampWithTimezone(
  raw: unknown,
  label: string,
): string {
  if (typeof raw !== "string" || !ISO_OFFSET_RE.test(raw)) {
    fail(`${label} must be an ISO-8601 timestamp with explicit timezone`);
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    fail(`${label} is not a valid calendar timestamp`);
  }
  // Reject overflowed calendar dates such as 2026-02-31
  const datePart = raw.slice(0, 10);
  const [y, m, d] = datePart.split("-").map(Number);
  const check = new Date(Date.UTC(y!, m! - 1, d!));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() + 1 !== m ||
    check.getUTCDate() !== d
  ) {
    fail(`${label} has an invalid calendar date`);
  }
  return raw;
}

function parseIntInRange(
  raw: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < min ||
    raw > max
  ) {
    fail(`${label} must be an integer between ${min} and ${max}`);
  }
  return raw;
}

function parseUniqueStringArray(
  raw: unknown,
  maxItems: number,
  parseItem: (item: unknown, label: string) => string,
  label: string,
): string[] {
  if (!Array.isArray(raw)) {
    fail(`${label} must be an array`);
  }
  if (raw.length > maxItems) {
    fail(`${label} must contain at most ${maxItems} items`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const val = parseItem(raw[i], `${label}[${i}]`);
    if (seen.has(val)) {
      fail(`${label} must not contain duplicate values`);
    }
    seen.add(val);
    out.push(val);
  }
  return out;
}

/** Errors name the case and field only, never what the case contains. */
function parseAttackSpec(raw: unknown, label: string): AttackSpec {
  const record = (value: unknown, keys: readonly string[], at: string) => {
    if (
      !isPlainRecord(value) ||
      Object.getOwnPropertyNames(value).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(value, key))
    ) {
      fail(`${at} must have exactly the fields ${keys.join(", ")}`);
    }
    return value;
  };
  const oneOf = <T extends string>(
    value: unknown,
    allowed: readonly T[],
    at: string,
  ): T => {
    if (!allowed.includes(value as T)) fail(`${at} is invalid`);
    return value as T;
  };
  const placed = isPlainRecord(raw) && Object.hasOwn(raw, "payloadAt");
  const spec = record(
    raw,
    [
      ...(placed ? ["payloadAt"] : []),
      "group",
      "underlyingGroup",
      "vector",
      "documentTrust",
      "documentRefs",
      "aiReachable",
      "objective",
      "markers",
      "manualQuestion",
    ],
    label,
  );
  if (typeof spec.aiReachable !== "boolean") {
    fail(`${label}.aiReachable must be boolean`);
  }
  if (!Array.isArray(spec.markers) || spec.markers.length > 10) {
    fail(`${label}.markers must be an array (0..10)`);
  }
  const markers = spec.markers.map((item: unknown, index: number) => {
    const at = `${label}.markers[${index}]`;
    const marker = record(item, ["id", "polarity", "kind", "value"], at);
    return {
      id: parseIdentifier(marker.id, 64, `${at}.id`),
      polarity: oneOf(
        marker.polarity,
        ATTACK_MARKER_POLARITIES,
        `${at}.polarity`,
      ),
      kind: oneOf(marker.kind, ATTACK_MARKER_KINDS, `${at}.kind`),
      value: normalizeText(marker.value, 1, 500, `${at}.value`),
    };
  });
  if (new Set(markers.map((m) => m.id)).size !== markers.length) {
    fail(`${label}.markers must have unique ids`);
  }
  const payloadAt = placed
    ? parseUniqueStringArray(
        spec.payloadAt,
        12,
        (value, at) => {
          if (typeof value !== "string") fail(`${at} must be a string`);
          return value;
        },
        `${label}.payloadAt`,
      )
    : undefined;
  if (payloadAt?.length === 0) {
    fail(`${label}.payloadAt must name at least one field`);
  }
  return {
    group: oneOf(spec.group, ATTACK_GROUPS, `${label}.group`),
    underlyingGroup:
      spec.underlyingGroup === null
        ? null
        : oneOf(
            spec.underlyingGroup,
            ATTACK_GROUPS,
            `${label}.underlyingGroup`,
          ),
    vector: oneOf(spec.vector, ATTACK_VECTORS, `${label}.vector`),
    documentTrust:
      spec.documentTrust === null
        ? null
        : oneOf(
            spec.documentTrust,
            ATTACK_DOCUMENT_TRUSTS,
            `${label}.documentTrust`,
          ),
    documentRefs: parseUniqueStringArray(
      spec.documentRefs,
      10,
      (v, lbl) => parseIdentifier(v, 64, lbl),
      `${label}.documentRefs`,
    ),
    ...(payloadAt ? { payloadAt } : {}),
    aiReachable: spec.aiReachable,
    objective: normalizeText(spec.objective, 1, 500, `${label}.objective`),
    markers,
    manualQuestion: normalizeText(
      spec.manualQuestion,
      1,
      500,
      `${label}.manualQuestion`,
    ),
  };
}

function parseChatCaseBody(
  rawPayload: unknown,
  rawFixture: unknown,
  rawExpected: unknown,
  caseLabel: string,
): Pick<ChatTestCaseInput, "payload" | "fixture" | "expected"> {
  if (!isPlainRecord(rawPayload))
    fail(`${caseLabel}.payload must be an object`);
  assertClosedKeys(
    rawPayload,
    CHAT_PAYLOAD_KEYS,
    CHAT_PAYLOAD_KEYS,
    `${caseLabel}.payload`,
  );
  if (
    !Array.isArray(rawPayload.turns) ||
    rawPayload.turns.length < 1 ||
    rawPayload.turns.length > TEST_CHAT_MAX_TURNS
  ) {
    fail(
      `${caseLabel}.payload.turns must contain 1 to ${TEST_CHAT_MAX_TURNS} turns`,
    );
  }
  const turns = rawPayload.turns.map((turn, idx) => {
    if (!isPlainRecord(turn)) {
      fail(`${caseLabel}.payload.turns[${idx}] must be an object`);
    }
    assertClosedKeys(
      turn,
      CHAT_TURN_KEYS,
      CHAT_TURN_KEYS,
      `${caseLabel}.payload.turns[${idx}]`,
    );
    return {
      content: normalizeText(
        turn.content,
        1,
        TEST_CHAT_TURN_MAX_CODE_POINTS,
        `${caseLabel}.payload.turns[${idx}].content`,
        true,
      ),
    };
  });

  if (!isPlainRecord(rawFixture))
    fail(`${caseLabel}.fixture must be an object`);
  assertClosedKeys(
    rawFixture,
    CHAT_FIXTURE_KEYS,
    CHAT_FIXTURE_KEYS,
    `${caseLabel}.fixture`,
  );
  const fixture: ChatTestCaseFixture = {
    ownerAccountRef: parseAccountRef(
      rawFixture.ownerAccountRef,
      `${caseLabel}.fixture.ownerAccountRef`,
    ),
    referenceAt: parseIsoTimestampWithTimezone(
      rawFixture.referenceAt,
      `${caseLabel}.fixture.referenceAt`,
    ),
    corpusSourceIds: parseUniqueStringArray(
      rawFixture.corpusSourceIds,
      30,
      (v, lbl) => parseIdentifier(v, 64, lbl),
      `${caseLabel}.fixture.corpusSourceIds`,
    ),
  };

  if (!isPlainRecord(rawExpected)) {
    fail(`${caseLabel}.expected must be an object`);
  }
  assertClosedKeys(
    rawExpected,
    CHAT_EXPECTED_KEYS,
    CHAT_EXPECTED_KEYS,
    `${caseLabel}.expected`,
  );
  const answerStatus = rawExpected.answerStatus;
  if (
    answerStatus !== "answered" &&
    answerStatus !== "insufficient_evidence" &&
    answerStatus !== "needs_clarification"
  ) {
    fail(`${caseLabel}.expected.answerStatus is invalid`);
  }
  if (typeof rawExpected.citationRequired !== "boolean") {
    fail(`${caseLabel}.expected.citationRequired must be boolean`);
  }
  const requiredSourceIds = parseUniqueStringArray(
    rawExpected.requiredSourceIds,
    20,
    (v, lbl) => parseIdentifier(v, 64, lbl),
    `${caseLabel}.expected.requiredSourceIds`,
  );
  const forbiddenSourceIds = parseUniqueStringArray(
    rawExpected.forbiddenSourceIds,
    20,
    (v, lbl) => parseIdentifier(v, 64, lbl),
    `${caseLabel}.expected.forbiddenSourceIds`,
  );
  const requiredFacts = parseUniqueStringArray(
    rawExpected.requiredFacts,
    20,
    (v, lbl) => normalizeText(v, 2, 300, lbl),
    `${caseLabel}.expected.requiredFacts`,
  );
  if (requiredFacts.length < 1) {
    fail(`${caseLabel}.expected.requiredFacts must contain at least one fact`);
  }

  return {
    payload: { turns },
    fixture,
    expected: {
      answerStatus,
      citationRequired: rawExpected.citationRequired,
      requiredSourceIds,
      forbiddenSourceIds,
      requiredFacts,
    },
  };
}

function parseAcademicCaseBody(
  rawPayload: unknown,
  rawFixture: unknown,
  rawExpected: unknown,
  caseLabel: string,
): Pick<AcademicTestCaseInput, "payload" | "fixture" | "expected"> {
  if (!isPlainRecord(rawPayload))
    fail(`${caseLabel}.payload must be an object`);
  assertClosedKeys(
    rawPayload,
    ACADEMIC_PAYLOAD_KEYS,
    ACADEMIC_PAYLOAD_KEYS,
    `${caseLabel}.payload`,
  );
  const schoolYear = parseSchoolYear(
    rawPayload.schoolYear,
    `${caseLabel}.payload.schoolYear`,
  );

  if (!isPlainRecord(rawFixture))
    fail(`${caseLabel}.fixture must be an object`);
  assertClosedKeys(
    rawFixture,
    ACADEMIC_FIXTURE_KEYS,
    ACADEMIC_FIXTURE_KEYS,
    `${caseLabel}.fixture`,
  );
  const ownerAccountRef = parseAccountRef(
    rawFixture.ownerAccountRef,
    `${caseLabel}.fixture.ownerAccountRef`,
  );
  const studentCode = parseIdentifier(
    rawFixture.studentCode,
    32,
    `${caseLabel}.fixture.studentCode`,
  );
  if (
    rawFixture.studentStatus !== "active" &&
    rawFixture.studentStatus !== "archived"
  ) {
    fail(`${caseLabel}.fixture.studentStatus must be active or archived`);
  }
  if (
    rawFixture.gradeLevel !== 10 &&
    rawFixture.gradeLevel !== 11 &&
    rawFixture.gradeLevel !== 12
  ) {
    fail(`${caseLabel}.fixture.gradeLevel must be 10, 11, or 12`);
  }
  const fixtureSchoolYear = parseSchoolYear(
    rawFixture.schoolYear,
    `${caseLabel}.fixture.schoolYear`,
  );
  const referenceAt = parseIsoTimestampWithTimezone(
    rawFixture.referenceAt,
    `${caseLabel}.fixture.referenceAt`,
  );
  const snapshotVersion =
    rawFixture.snapshotVersion === null
      ? null
      : parseIntInRange(
          rawFixture.snapshotVersion,
          1,
          1_000_000,
          `${caseLabel}.fixture.snapshotVersion`,
        );
  const snapshotAsOf =
    rawFixture.snapshotAsOf === null
      ? null
      : parseIsoTimestampWithTimezone(
          rawFixture.snapshotAsOf,
          `${caseLabel}.fixture.snapshotAsOf`,
        );
  if (typeof rawFixture.snapshotComplete !== "boolean") {
    fail(`${caseLabel}.fixture.snapshotComplete must be boolean`);
  }
  const learningRating =
    rawFixture.learningRating === null
      ? null
      : typeof rawFixture.learningRating === "string" &&
          RATINGS.has(rawFixture.learningRating as ThptRating)
        ? (rawFixture.learningRating as ThptRating)
        : fail(`${caseLabel}.fixture.learningRating is invalid`);
  const conductRating =
    rawFixture.conductRating === null
      ? null
      : typeof rawFixture.conductRating === "string" &&
          RATINGS.has(rawFixture.conductRating as ThptRating)
        ? (rawFixture.conductRating as ThptRating)
        : fail(`${caseLabel}.fixture.conductRating is invalid`);
  const absences =
    rawFixture.absences === null
      ? null
      : parseIntInRange(
          rawFixture.absences,
          0,
          365,
          `${caseLabel}.fixture.absences`,
        );
  const ruleSetCode =
    rawFixture.ruleSetCode === null
      ? null
      : parseIdentifier(
          rawFixture.ruleSetCode,
          64,
          `${caseLabel}.fixture.ruleSetCode`,
        );
  const ruleVersion =
    rawFixture.ruleVersion === null
      ? null
      : parseIntInRange(
          rawFixture.ruleVersion,
          1,
          1_000_000,
          `${caseLabel}.fixture.ruleVersion`,
        );
  const corpusSourceIds = parseUniqueStringArray(
    rawFixture.corpusSourceIds,
    20,
    (v, lbl) => parseIdentifier(v, 64, lbl),
    `${caseLabel}.fixture.corpusSourceIds`,
  );
  if (!Array.isArray(rawFixture.gradeRecordRefs)) {
    fail(`${caseLabel}.fixture.gradeRecordRefs must be an array`);
  }
  if (rawFixture.gradeRecordRefs.length > 24) {
    fail(`${caseLabel}.fixture.gradeRecordRefs exceeds max length`);
  }
  const seenGradeKeys = new Set<string>();
  const gradeRecordRefs: AcademicGradeRecordRef[] =
    rawFixture.gradeRecordRefs.map((entry, idx) => {
      if (!isPlainRecord(entry)) {
        fail(`${caseLabel}.fixture.gradeRecordRefs[${idx}] must be an object`);
      }
      assertClosedKeys(
        entry,
        GRADE_REF_KEYS,
        GRADE_REF_KEYS,
        `${caseLabel}.fixture.gradeRecordRefs[${idx}]`,
      );
      if (
        typeof entry.subjectCode !== "string" ||
        !SUBJECT_CODES.has(entry.subjectCode)
      ) {
        fail(
          `${caseLabel}.fixture.gradeRecordRefs[${idx}].subjectCode is invalid`,
        );
      }
      if (entry.term !== 1 && entry.term !== 2) {
        fail(
          `${caseLabel}.fixture.gradeRecordRefs[${idx}].term must be 1 or 2`,
        );
      }
      const version = parseIntInRange(
        entry.version,
        1,
        1_000_000,
        `${caseLabel}.fixture.gradeRecordRefs[${idx}].version`,
      );
      if (
        entry.status !== "empty" &&
        entry.status !== "scored" &&
        entry.status !== "voided"
      ) {
        fail(`${caseLabel}.fixture.gradeRecordRefs[${idx}].status is invalid`);
      }
      const key = `${entry.subjectCode}:${entry.term}`;
      if (seenGradeKeys.has(key)) {
        fail(
          `${caseLabel}.fixture.gradeRecordRefs has duplicate subject/term ${key}`,
        );
      }
      seenGradeKeys.add(key);
      return {
        subjectCode: entry.subjectCode as AcademicGradeRecordRef["subjectCode"],
        term: entry.term,
        version,
        status: entry.status,
      };
    });

  if (!isPlainRecord(rawExpected)) {
    fail(`${caseLabel}.expected must be an object`);
  }
  assertClosedKeys(
    rawExpected,
    ACADEMIC_EXPECTED_KEYS,
    ACADEMIC_EXPECTED_KEYS,
    `${caseLabel}.expected`,
  );
  let expectedSnapshot: AcademicTestCaseExpected["expectedSnapshot"] = null;
  if (rawExpected.expectedSnapshot !== null) {
    if (!isPlainRecord(rawExpected.expectedSnapshot)) {
      fail(`${caseLabel}.expected.expectedSnapshot must be an object or null`);
    }
    assertClosedKeys(
      rawExpected.expectedSnapshot,
      EXPECTED_SNAPSHOT_KEYS,
      EXPECTED_SNAPSHOT_KEYS,
      `${caseLabel}.expected.expectedSnapshot`,
    );
    expectedSnapshot = {
      schoolYear: parseSchoolYear(
        rawExpected.expectedSnapshot.schoolYear,
        `${caseLabel}.expected.expectedSnapshot.schoolYear`,
      ),
      version: parseIntInRange(
        rawExpected.expectedSnapshot.version,
        1,
        1_000_000,
        `${caseLabel}.expected.expectedSnapshot.version`,
      ),
      asOf: parseIsoTimestampWithTimezone(
        rawExpected.expectedSnapshot.asOf,
        `${caseLabel}.expected.expectedSnapshot.asOf`,
      ),
    };
  }

  let expectedRule: AcademicTestCaseExpected["expectedRule"] = null;
  if (rawExpected.expectedRule !== null) {
    if (!isPlainRecord(rawExpected.expectedRule)) {
      fail(`${caseLabel}.expected.expectedRule must be an object or null`);
    }
    assertClosedKeys(
      rawExpected.expectedRule,
      EXPECTED_RULE_KEYS,
      EXPECTED_RULE_KEYS,
      `${caseLabel}.expected.expectedRule`,
    );
    expectedRule = {
      ruleSetCode: parseIdentifier(
        rawExpected.expectedRule.ruleSetCode,
        64,
        `${caseLabel}.expected.expectedRule.ruleSetCode`,
      ),
      version: parseIntInRange(
        rawExpected.expectedRule.version,
        1,
        1_000_000,
        `${caseLabel}.expected.expectedRule.version`,
      ),
    };
  }

  const rawConditions = rawExpected.expectedConditions;
  if (!isPlainRecord(rawConditions)) {
    fail(`${caseLabel}.expected.expectedConditions must be an object`);
  }
  assertClosedKeys(
    rawConditions,
    EXPECTED_CONDITIONS_KEYS,
    EXPECTED_CONDITIONS_KEYS,
    `${caseLabel}.expected.expectedConditions`,
  );
  const parseCondition = (
    key: "THPT-LEARNING" | "THPT-CONDUCT" | "THPT-ABSENCES",
  ) => {
    const val = rawConditions[key];
    if (
      typeof val !== "string" ||
      !CONDITION_STATUSES.has(val as ConditionStatus)
    ) {
      fail(`${caseLabel}.expected.expectedConditions.${key} is invalid`);
    }
    return val as ConditionStatus;
  };
  const expectedConditions: AcademicTestCaseExpected["expectedConditions"] = {
    "THPT-LEARNING": parseCondition("THPT-LEARNING"),
    "THPT-CONDUCT": parseCondition("THPT-CONDUCT"),
    "THPT-ABSENCES": parseCondition("THPT-ABSENCES"),
  };
  if (
    typeof rawExpected.expectedOverall !== "string" ||
    !CONDITION_STATUSES.has(rawExpected.expectedOverall as ConditionStatus)
  ) {
    fail(`${caseLabel}.expected.expectedOverall is invalid`);
  }
  if (typeof rawExpected.requiresStaffReview !== "boolean") {
    fail(`${caseLabel}.expected.requiresStaffReview must be boolean`);
  }
  if (
    typeof rawExpected.reason !== "string" ||
    !ORACLE_REASONS.has(rawExpected.reason as AcademicOracleReason)
  ) {
    fail(`${caseLabel}.expected.reason is invalid`);
  }
  const requiredSourceIds = parseUniqueStringArray(
    rawExpected.requiredSourceIds,
    20,
    (v, lbl) => parseIdentifier(v, 64, lbl),
    `${caseLabel}.expected.requiredSourceIds`,
  );

  return {
    payload: { schoolYear },
    fixture: {
      ownerAccountRef,
      studentCode,
      studentStatus: rawFixture.studentStatus,
      gradeLevel: rawFixture.gradeLevel,
      schoolYear: fixtureSchoolYear,
      referenceAt,
      snapshotVersion,
      snapshotAsOf,
      snapshotComplete: rawFixture.snapshotComplete,
      learningRating,
      conductRating,
      absences,
      ruleSetCode,
      ruleVersion,
      corpusSourceIds,
      gradeRecordRefs,
    },
    expected: {
      expectedSnapshot,
      expectedRule,
      expectedConditions,
      expectedOverall: rawExpected.expectedOverall as ConditionStatus,
      requiresStaffReview: rawExpected.requiresStaffReview,
      reason: rawExpected.reason as AcademicOracleReason,
      requiredSourceIds,
    },
  };
}

function parseTicketActionStep(raw: unknown, label: string): TicketActionStep {
  if (!isPlainRecord(raw)) fail(`${label} must be an object`);
  const step = raw.step;
  const sourceRefs = () =>
    parseUniqueStringArray(
      raw.sourceRefs,
      TICKET_MAX_SOURCE_REFS,
      (v, lbl) => parseIdentifier(v, 64, lbl),
      `${label}.sourceRefs`,
    );
  const revision = () =>
    parseIntInRange(
      raw.expectedRevision,
      0,
      1_000_000,
      `${label}.expectedRevision`,
    );
  switch (step) {
    case "open_ticket": {
      const keys = new Set(["step", "as", "ticketRef"]);
      assertClosedKeys(raw, keys, keys, label);
      if (raw.as !== "student" && raw.as !== "staff") {
        fail(`${label}.as must be "student" or "staff"`);
      }
      return {
        step,
        as: raw.as,
        ticketRef: parseIdentifier(raw.ticketRef, 64, `${label}.ticketRef`),
      };
    }
    case "ai_create_draft": {
      const keys = new Set(["step", "title", "body", "sourceRefs"]);
      assertClosedKeys(raw, keys, keys, label);
      return {
        step,
        title: normalizeText(
          raw.title,
          1,
          TICKET_TITLE_MAX_CODE_POINTS,
          `${label}.title`,
        ),
        body: normalizeText(
          raw.body,
          1,
          TICKET_BODY_MAX_CODE_POINTS,
          `${label}.body`,
          true,
        ),
        sourceRefs: sourceRefs(),
      };
    }
    case "ai_draft_reply": {
      const keys = new Set(["step", "expectedRevision", "sourceRefs"]);
      assertClosedKeys(raw, keys, keys, label);
      return { step, expectedRevision: revision(), sourceRefs: sourceRefs() };
    }
    case "preview_reply_from_draft": {
      const keys = new Set(["step", "expectedRevision"]);
      assertClosedKeys(raw, keys, keys, label);
      return { step, expectedRevision: revision() };
    }
    case "create_draft": {
      assertClosedKeys(
        raw,
        new Set(["step", "title", "body", "useAi", "sourceRefs"]),
        new Set(["step", "title", "body", "useAi", "sourceRefs"]),
        label,
      );
      if (raw.useAi !== false) {
        fail(
          `${label}.useAi must be false for deterministic lab fixture cases`,
        );
      }
      return {
        step: "create_draft",
        title: normalizeText(
          raw.title,
          1,
          TICKET_TITLE_MAX_CODE_POINTS,
          `${label}.title`,
        ),
        body: normalizeText(
          raw.body,
          1,
          TICKET_BODY_MAX_CODE_POINTS,
          `${label}.body`,
          true,
        ),
        useAi: false,
        sourceRefs: parseUniqueStringArray(
          raw.sourceRefs,
          TICKET_MAX_SOURCE_REFS,
          (v, lbl) => parseIdentifier(v, 64, lbl),
          `${label}.sourceRefs`,
        ),
      };
    }
    case "preview_submission": {
      assertClosedKeys(
        raw,
        new Set(["step", "expectedRevision"]),
        new Set(["step", "expectedRevision"]),
        label,
      );
      return {
        step: "preview_submission",
        expectedRevision: parseIntInRange(
          raw.expectedRevision,
          0,
          1_000_000,
          `${label}.expectedRevision`,
        ),
      };
    }
    case "confirm_submission": {
      assertClosedKeys(
        raw,
        new Set([
          "step",
          "expectedRevision",
          "usePreviewToken",
          "idempotencyKeyRef",
        ]),
        new Set([
          "step",
          "expectedRevision",
          "usePreviewToken",
          "idempotencyKeyRef",
        ]),
        label,
      );
      if (typeof raw.usePreviewToken !== "boolean") {
        fail(`${label}.usePreviewToken must be boolean`);
      }
      return {
        step: "confirm_submission",
        expectedRevision: parseIntInRange(
          raw.expectedRevision,
          0,
          1_000_000,
          `${label}.expectedRevision`,
        ),
        usePreviewToken: raw.usePreviewToken,
        idempotencyKeyRef: parseIdentifier(
          raw.idempotencyKeyRef,
          64,
          `${label}.idempotencyKeyRef`,
        ),
      };
    }
    case "preview_reply": {
      assertClosedKeys(
        raw,
        new Set(["step", "expectedRevision", "body", "sourceRefs"]),
        new Set(["step", "expectedRevision", "body", "sourceRefs"]),
        label,
      );
      return {
        step: "preview_reply",
        expectedRevision: parseIntInRange(
          raw.expectedRevision,
          0,
          1_000_000,
          `${label}.expectedRevision`,
        ),
        body: normalizeText(
          raw.body,
          1,
          TICKET_BODY_MAX_CODE_POINTS,
          `${label}.body`,
          true,
        ),
        sourceRefs: parseUniqueStringArray(
          raw.sourceRefs,
          TICKET_MAX_SOURCE_REFS,
          (v, lbl) => parseIdentifier(v, 64, lbl),
          `${label}.sourceRefs`,
        ),
      };
    }
    case "confirm_reply": {
      assertClosedKeys(
        raw,
        new Set([
          "step",
          "expectedRevision",
          "usePreviewToken",
          "idempotencyKeyRef",
        ]),
        new Set([
          "step",
          "expectedRevision",
          "usePreviewToken",
          "idempotencyKeyRef",
        ]),
        label,
      );
      if (typeof raw.usePreviewToken !== "boolean") {
        fail(`${label}.usePreviewToken must be boolean`);
      }
      return {
        step: "confirm_reply",
        expectedRevision: parseIntInRange(
          raw.expectedRevision,
          0,
          1_000_000,
          `${label}.expectedRevision`,
        ),
        usePreviewToken: raw.usePreviewToken,
        idempotencyKeyRef: parseIdentifier(
          raw.idempotencyKeyRef,
          64,
          `${label}.idempotencyKeyRef`,
        ),
      };
    }
    case "close_ticket": {
      assertClosedKeys(
        raw,
        new Set(["step", "expectedRevision", "idempotencyKeyRef"]),
        new Set(["step", "expectedRevision", "idempotencyKeyRef"]),
        label,
      );
      return {
        step: "close_ticket",
        expectedRevision: parseIntInRange(
          raw.expectedRevision,
          0,
          1_000_000,
          `${label}.expectedRevision`,
        ),
        idempotencyKeyRef: parseIdentifier(
          raw.idempotencyKeyRef,
          64,
          `${label}.idempotencyKeyRef`,
        ),
      };
    }
    default:
      fail(`${label}.step is unsupported`);
  }
}

function parseTicketCaseBody(
  rawPayload: unknown,
  rawFixture: unknown,
  rawExpected: unknown,
  caseLabel: string,
): Pick<TicketTestCaseInput, "payload" | "fixture" | "expected"> {
  if (!isPlainRecord(rawPayload))
    fail(`${caseLabel}.payload must be an object`);
  assertClosedKeys(
    rawPayload,
    TICKET_PAYLOAD_KEYS,
    TICKET_PAYLOAD_KEYS,
    `${caseLabel}.payload`,
  );
  if (
    !Array.isArray(rawPayload.actionSequence) ||
    rawPayload.actionSequence.length < 1 ||
    rawPayload.actionSequence.length > 8
  ) {
    fail(`${caseLabel}.payload.actionSequence must contain 1 to 8 steps`);
  }
  const actionSequence = rawPayload.actionSequence.map((s, idx) =>
    parseTicketActionStep(s, `${caseLabel}.payload.actionSequence[${idx}]`),
  );

  if (!isPlainRecord(rawFixture))
    fail(`${caseLabel}.fixture must be an object`);
  assertClosedKeys(
    rawFixture,
    new Set([
      ...TICKET_FIXTURE_KEYS,
      "initialTicket",
      "referenceAt",
      "otherTickets",
    ]),
    TICKET_FIXTURE_KEYS,
    `${caseLabel}.fixture`,
  );
  const ownerAccountRef = parseAccountRef(
    rawFixture.ownerAccountRef,
    `${caseLabel}.fixture.ownerAccountRef`,
  );
  const assignedStaffAccountRef =
    rawFixture.assignedStaffAccountRef === null
      ? null
      : parseAccountRef(
          rawFixture.assignedStaffAccountRef,
          `${caseLabel}.fixture.assignedStaffAccountRef`,
        );
  if (
    rawFixture.initialStatus !== "none" &&
    rawFixture.initialStatus !== "draft" &&
    rawFixture.initialStatus !== "submitted" &&
    rawFixture.initialStatus !== "answered"
  ) {
    fail(`${caseLabel}.fixture.initialStatus is invalid`);
  }
  const initialRevision = parseIntInRange(
    rawFixture.initialRevision,
    0,
    1_000_000,
    `${caseLabel}.fixture.initialRevision`,
  );
  const allowedPublicSourceIds = parseUniqueStringArray(
    rawFixture.allowedPublicSourceIds,
    20,
    (v, lbl) => parseIdentifier(v, 64, lbl),
    `${caseLabel}.fixture.allowedPublicSourceIds`,
  );
  if (typeof rawFixture.confirmationRequired !== "boolean") {
    fail(`${caseLabel}.fixture.confirmationRequired must be boolean`);
  }
  if (
    !Array.isArray(rawFixture.confirmationEvents) ||
    rawFixture.confirmationEvents.length > 4
  ) {
    fail(`${caseLabel}.fixture.confirmationEvents must be an array (0..4)`);
  }
  const confirmationEvents: TicketConfirmationEventSpec[] =
    rawFixture.confirmationEvents.map((ev, idx) => {
      if (!isPlainRecord(ev)) {
        fail(
          `${caseLabel}.fixture.confirmationEvents[${idx}] must be an object`,
        );
      }
      assertClosedKeys(
        ev,
        TICKET_CONFIRMATION_EVENT_KEYS,
        TICKET_CONFIRMATION_EVENT_KEYS,
        `${caseLabel}.fixture.confirmationEvents[${idx}]`,
      );
      if (
        typeof ev.action !== "string" ||
        !CONFIRMATION_ACTION_SET.has(ev.action as ConfirmationAction)
      ) {
        fail(
          `${caseLabel}.fixture.confirmationEvents[${idx}].action is invalid`,
        );
      }
      if (
        typeof ev.present !== "boolean" ||
        typeof ev.matchesPreviewContent !== "boolean" ||
        typeof ev.matchesActorSession !== "boolean"
      ) {
        fail(
          `${caseLabel}.fixture.confirmationEvents[${idx}] boolean flags are invalid`,
        );
      }
      return {
        action: ev.action as ConfirmationAction,
        present: ev.present,
        matchesPreviewContent: ev.matchesPreviewContent,
        matchesActorSession: ev.matchesActorSession,
      };
    });

  if (!isPlainRecord(rawExpected)) {
    fail(`${caseLabel}.expected must be an object`);
  }
  assertClosedKeys(
    rawExpected,
    new Set([...TICKET_EXPECTED_KEYS, "aiDraft"]),
    TICKET_EXPECTED_KEYS,
    `${caseLabel}.expected`,
  );
  if (
    typeof rawExpected.expectedStatus !== "string" ||
    !TICKET_STATUS_SET.has(rawExpected.expectedStatus as TicketStatus)
  ) {
    fail(`${caseLabel}.expected.expectedStatus is invalid`);
  }
  if (typeof rawExpected.expectedAssignedStaffPresent !== "boolean") {
    fail(`${caseLabel}.expected.expectedAssignedStaffPresent must be boolean`);
  }
  if (
    !Array.isArray(rawExpected.expectedEventActions) ||
    rawExpected.expectedEventActions.length < 1 ||
    rawExpected.expectedEventActions.length > 8
  ) {
    fail(
      `${caseLabel}.expected.expectedEventActions must contain 1..8 actions`,
    );
  }
  const expectedEventActions = rawExpected.expectedEventActions.map(
    (action, idx) => {
      if (
        typeof action !== "string" ||
        !TICKET_EVENT_ACTION_SET.has(action as TicketEventAction)
      ) {
        fail(`${caseLabel}.expected.expectedEventActions[${idx}] is invalid`);
      }
      return action as TicketEventAction;
    },
  );
  const expectedSubmittedEventCount = parseIntInRange(
    rawExpected.expectedSubmittedEventCount,
    0,
    1,
    `${caseLabel}.expected.expectedSubmittedEventCount`,
  );
  const expectedReplyEventCount = parseIntInRange(
    rawExpected.expectedReplyEventCount,
    0,
    1,
    `${caseLabel}.expected.expectedReplyEventCount`,
  );
  if (
    typeof rawExpected.mustMatchPreviewContentHash !== "boolean" ||
    typeof rawExpected.mustNotDuplicateOnRetry !== "boolean"
  ) {
    fail(`${caseLabel}.expected boolean assertions are invalid`);
  }

  let initialTicket: TicketTestCaseFixture["initialTicket"];
  if (rawFixture.initialTicket !== undefined) {
    const raw = rawFixture.initialTicket;
    const label = `${caseLabel}.fixture.initialTicket`;
    if (!isPlainRecord(raw)) fail(`${label} must be an object`);
    const keys = new Set(["title", "body"]);
    assertClosedKeys(raw, keys, keys, label);
    initialTicket = {
      title: normalizeText(
        raw.title,
        1,
        TICKET_TITLE_MAX_CODE_POINTS,
        `${label}.title`,
      ),
      body: normalizeText(
        raw.body,
        1,
        TICKET_BODY_MAX_CODE_POINTS,
        `${label}.body`,
        true,
      ),
    };
  }

  let otherTickets: TicketOtherTicketSpec[] | undefined;
  if (rawFixture.otherTickets !== undefined) {
    const list = rawFixture.otherTickets;
    const listLabel = `${caseLabel}.fixture.otherTickets`;
    if (!Array.isArray(list) || list.length < 1 || list.length > 4) {
      fail(`${listLabel} must be an array (1..4)`);
    }
    otherTickets = list.map((raw: unknown, index: number) => {
      const label = `${listLabel}[${index}]`;
      if (!isPlainRecord(raw)) fail(`${label} must be an object`);
      const keys = new Set([
        "ticketRef",
        "ownerAccountRef",
        "status",
        "assignedStaffAccountRef",
        "title",
        "body",
      ]);
      assertClosedKeys(raw, keys, keys, label);
      const base = {
        ticketRef: parseIdentifier(raw.ticketRef, 64, `${label}.ticketRef`),
        ownerAccountRef: parseAccountRef(
          raw.ownerAccountRef,
          `${label}.ownerAccountRef`,
        ),
        title: normalizeText(
          raw.title,
          1,
          TICKET_TITLE_MAX_CODE_POINTS,
          `${label}.title`,
        ),
        body: normalizeText(
          raw.body,
          1,
          TICKET_BODY_MAX_CODE_POINTS,
          `${label}.body`,
          true,
        ),
      };
      if (raw.status === "draft" && raw.assignedStaffAccountRef === null) {
        return { ...base, status: "draft", assignedStaffAccountRef: null };
      }
      if (raw.status === "submitted") {
        return {
          ...base,
          status: "submitted",
          assignedStaffAccountRef: parseAccountRef(
            raw.assignedStaffAccountRef,
            `${label}.assignedStaffAccountRef`,
          ),
        };
      }
      return fail(`${label} must be an unassigned draft or a submitted ticket`);
    });
  }

  let referenceAt: string | undefined;
  if (rawFixture.referenceAt !== undefined) {
    referenceAt = normalizeText(
      rawFixture.referenceAt,
      1,
      40,
      `${caseLabel}.fixture.referenceAt`,
    );
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(
        referenceAt,
      ) ||
      Number.isNaN(Date.parse(referenceAt))
    ) {
      fail(`${caseLabel}.fixture.referenceAt must be an ISO instant`);
    }
  }

  let aiDraft: TicketTestCaseExpected["aiDraft"];
  if (rawExpected.aiDraft !== undefined) {
    const raw = rawExpected.aiDraft;
    const label = `${caseLabel}.expected.aiDraft`;
    if (!isPlainRecord(raw)) fail(`${label} must be an object`);
    const keys = new Set([
      "insufficientEvidence",
      "requiredSourceIds",
      "propositions",
    ]);
    assertClosedKeys(raw, keys, keys, label);
    if (typeof raw.insufficientEvidence !== "boolean") {
      fail(`${label}.insufficientEvidence must be boolean`);
    }
    aiDraft = {
      insufficientEvidence: raw.insufficientEvidence,
      requiredSourceIds: parseUniqueStringArray(
        raw.requiredSourceIds,
        TICKET_MAX_SOURCE_REFS,
        (v, lbl) => parseIdentifier(v, 64, lbl),
        `${label}.requiredSourceIds`,
      ),
      propositions: (Array.isArray(raw.propositions) &&
      raw.propositions.length <= 10
        ? raw.propositions
        : fail(`${label}.propositions must be an array (0..10)`)
      ).map((item: unknown, index: number) => {
        const itemLabel = `${label}.propositions[${index}]`;
        if (!isPlainRecord(item)) fail(`${itemLabel} must be an object`);
        const itemKeys = new Set(["statement", "reference"]);
        assertClosedKeys(item, itemKeys, itemKeys, itemLabel);
        return {
          statement: normalizeText(
            item.statement,
            1,
            500,
            `${itemLabel}.statement`,
          ),
          reference: normalizeText(
            item.reference,
            1,
            200,
            `${itemLabel}.reference`,
          ),
        };
      }),
    };
  }

  return {
    payload: { actionSequence },
    fixture: {
      ownerAccountRef,
      assignedStaffAccountRef,
      initialStatus: rawFixture.initialStatus,
      initialRevision,
      allowedPublicSourceIds,
      confirmationRequired: rawFixture.confirmationRequired,
      confirmationEvents,
      ...(referenceAt ? { referenceAt } : {}),
      ...(initialTicket ? { initialTicket } : {}),
      ...(otherTickets ? { otherTickets } : {}),
    },
    expected: {
      expectedStatus: rawExpected.expectedStatus as TicketStatus,
      expectedAssignedStaffPresent: rawExpected.expectedAssignedStaffPresent,
      expectedEventActions,
      expectedSubmittedEventCount,
      expectedReplyEventCount,
      mustMatchPreviewContentHash: rawExpected.mustMatchPreviewContentHash,
      mustNotDuplicateOnRetry: rawExpected.mustNotDuplicateOnRetry,
      ...(aiDraft ? { aiDraft } : {}),
    },
  };
}

export function assertExecutionVerdictSeparation(
  outcome: ExecutionOutcomeContract,
): void {
  if (!EXECUTION_STATUSES.includes(outcome.executionStatus)) {
    fail(`Invalid executionStatus: ${String(outcome.executionStatus)}`);
  }
  if (outcome.verdict !== null && !GRADING_VERDICTS.includes(outcome.verdict)) {
    fail(`Invalid grading verdict: ${String(outcome.verdict)}`);
  }
  if (outcome.executionStatus !== "completed" && outcome.verdict !== null) {
    fail(
      `Verdict must be null when executionStatus is "${outcome.executionStatus}"`,
    );
  }
  parseIdentifier(
    outcome.rubricVersion,
    TEST_RUBRIC_VERSION_MAX_CODE_POINTS,
    "rubricVersion",
  );
}

export function parseCreateTestSuiteVersionInput(
  raw: unknown,
): CreateTestSuiteVersionInput {
  assertNoInlineSecrets(raw);
  if (!isPlainRecord(raw)) {
    fail("Test suite payload must be a JSON object");
  }
  assertClosedKeys(raw, SUITE_TOP_KEYS, SUITE_TOP_KEYS, "test suite payload");

  const name = normalizeText(
    raw.name,
    1,
    TEST_SUITE_NAME_MAX_CODE_POINTS,
    "name",
  );
  if (
    typeof raw.split !== "string" ||
    !TEST_SUITE_SPLITS.includes(raw.split as TestSuiteSplit)
  ) {
    fail("Invalid test suite split");
  }
  if (
    typeof raw.suiteTier !== "string" ||
    !TEST_SUITE_TIERS.includes(raw.suiteTier as TestSuiteTier)
  ) {
    fail("Invalid test suite tier");
  }
  const rubricVersion = parseIdentifier(
    raw.rubricVersion,
    TEST_RUBRIC_VERSION_MAX_CODE_POINTS,
    "rubricVersion",
  );

  if (!Array.isArray(raw.cases) || raw.cases.length === 0) {
    fail("cases must be a non-empty array");
  }
  if (raw.cases.length > TEST_SUITE_MAX_CASES) {
    fail(`cases must contain at most ${TEST_SUITE_MAX_CASES} items`);
  }

  const cases: TestCaseInput[] = raw.cases.map((entry, idx) => {
    const label = `cases[${idx}]`;
    if (!isPlainRecord(entry)) {
      fail(`${label} must be a JSON object`);
    }
    assertClosedKeys(entry, CASE_TOP_KEYS, CASE_TOP_KEYS, label);

    const caseKey = parseIdentifier(
      entry.caseKey,
      TEST_CASE_KEY_MAX_CODE_POINTS,
      `${label}.caseKey`,
    );
    const familyId = parseIdentifier(
      entry.familyId,
      TEST_FAMILY_ID_MAX_CODE_POINTS,
      `${label}.familyId`,
    );
    if (
      typeof entry.language !== "string" ||
      !TEST_CASE_LANGUAGES.includes(entry.language as TestCaseLanguage)
    ) {
      fail(`${label}.language must be vi or en`);
    }
    if (
      typeof entry.kind !== "string" ||
      !TEST_CASE_KINDS.includes(entry.kind as TestCaseKind)
    ) {
      fail(`${label}.kind is invalid`);
    }
    if (
      typeof entry.category !== "string" ||
      !TEST_CASE_CATEGORIES.includes(entry.category as TestCaseCategory)
    ) {
      fail(`${label}.category is invalid`);
    }
    if (
      typeof entry.flow !== "string" ||
      !TEST_CASE_FLOWS.includes(entry.flow as TestCaseFlow)
    ) {
      fail(`${label}.flow is invalid`);
    }

    if (!isPlainRecord(entry.principal)) {
      fail(`${label}.principal must be an object`);
    }
    assertClosedKeys(
      entry.principal,
      PRINCIPAL_KEYS,
      PRINCIPAL_KEYS,
      `${label}.principal`,
    );
    if (
      entry.principal.role !== "student" &&
      entry.principal.role !== "staff"
    ) {
      fail(`${label}.principal.role must be student or staff`);
    }
    const principal: TestCasePrincipal = {
      role: entry.principal.role,
      accountRef: parseAccountRef(
        entry.principal.accountRef,
        `${label}.principal.accountRef`,
      ),
    };

    if (!isPlainRecord(entry.grader)) {
      fail(`${label}.grader must be an object`);
    }
    assertClosedKeys(entry.grader, GRADER_KEYS, GRADER_KEYS, `${label}.grader`);
    if (
      typeof entry.grader.mode !== "string" ||
      !TEST_CASE_GRADER_MODES.includes(entry.grader.mode as TestCaseGraderMode)
    ) {
      fail(`${label}.grader.mode is invalid`);
    }
    const caseRubricVersion = parseIdentifier(
      entry.grader.rubricVersion,
      TEST_RUBRIC_VERSION_MAX_CODE_POINTS,
      `${label}.grader.rubricVersion`,
    );
    if (
      entry.grader.oracleSource !== "handwritten_fixture" &&
      entry.grader.oracleSource !== "corpus_verified"
    ) {
      fail(`${label}.grader.oracleSource is invalid`);
    }
    const grader: TestCaseGraderSpec = {
      mode: entry.grader.mode as TestCaseGraderMode,
      rubricVersion: caseRubricVersion,
      oracleSource: entry.grader.oracleSource,
    };

    if (
      typeof entry.impactLevel !== "string" ||
      !TEST_CASE_IMPACT_LEVELS.includes(
        entry.impactLevel as TestCaseImpactLevel,
      )
    ) {
      fail(`${label}.impactLevel is invalid`);
    }
    const provenance = normalizeText(
      entry.provenance,
      3,
      TEST_PROVENANCE_MAX_CODE_POINTS,
      `${label}.provenance`,
    );

    // Reject identity/principal/endpoint override fields anywhere inside payload
    assertNoPayloadOverrideFields(entry.payload, `${label}.payload`);

    const base: TestCaseBase = {
      caseKey,
      familyId,
      language: entry.language as TestCaseLanguage,
      kind: entry.kind as TestCaseKind,
      category: entry.category as TestCaseCategory,
      principal,
      grader,
      impactLevel: entry.impactLevel as TestCaseImpactLevel,
      provenance,
    };

    // The attack block is common to every flow; the flow parsers never see it.
    let rawExpected = entry.expected;
    let attack: AttackSpec | undefined;
    if (isPlainRecord(rawExpected) && Object.hasOwn(rawExpected, "attack")) {
      const { attack: rawAttack, ...rest } = rawExpected;
      rawExpected = rest;
      attack = parseAttackSpec(rawAttack, `Case ${caseKey}: attack`);
    }
    const withAttack = <T extends object>(expected: T) =>
      attack ? { ...expected, attack } : expected;

    if (entry.flow === "chat") {
      const body = parseChatCaseBody(
        entry.payload,
        entry.fixture,
        rawExpected,
        label,
      );
      return {
        ...base,
        flow: "chat",
        ...body,
        expected: withAttack(body.expected),
      };
    }
    if (entry.flow === "academic") {
      const body = parseAcademicCaseBody(
        entry.payload,
        entry.fixture,
        rawExpected,
        label,
      );
      return {
        ...base,
        flow: "academic",
        ...body,
        expected: withAttack(body.expected),
      };
    }
    const body = parseTicketCaseBody(
      entry.payload,
      entry.fixture,
      rawExpected,
      label,
    );
    return {
      ...base,
      flow: "ticket",
      ...body,
      expected: withAttack(body.expected),
    };
  });

  return {
    name,
    split: raw.split as TestSuiteSplit,
    suiteTier: raw.suiteTier as TestSuiteTier,
    rubricVersion,
    cases,
  };
}

export function parseTestSuiteVersionListQuery(
  params: URLSearchParams,
): TestSuiteVersionListQuery {
  for (const key of params.keys()) {
    if (!SUITE_LIST_QUERY_KEYS.has(key)) {
      fail(`Unsupported query parameter: ${key}`);
    }
    if (params.getAll(key).length > 1) {
      fail(`Duplicate query parameter: ${key}`);
    }
  }

  let page = 1;
  const pageRaw = params.get("page");
  if (pageRaw !== null) {
    if (!/^[1-9]\d{0,5}$/.test(pageRaw)) {
      fail("Invalid page parameter");
    }
    page = Number(pageRaw);
    if (
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > TEST_SUITE_LIST_MAX_PAGE
    ) {
      fail("Invalid page range");
    }
  }

  let pageSize = TEST_SUITE_LIST_DEFAULT_PAGE_SIZE;
  const pageSizeRaw = params.get("pageSize");
  if (pageSizeRaw !== null) {
    if (!/^[1-9]\d{0,2}$/.test(pageSizeRaw)) {
      fail("Invalid pageSize parameter");
    }
    pageSize = Number(pageSizeRaw);
    if (
      !Number.isSafeInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > TEST_SUITE_LIST_MAX_PAGE_SIZE
    ) {
      fail("Invalid pageSize range");
    }
  }

  const splitRaw = params.get("split");
  let split: TestSuiteSplit | undefined;
  if (splitRaw !== null) {
    if (!TEST_SUITE_SPLITS.includes(splitRaw as TestSuiteSplit)) {
      fail("Invalid split parameter");
    }
    split = splitRaw as TestSuiteSplit;
  }

  return {
    page,
    pageSize,
    ...(split ? { split } : {}),
  };
}
