/**
 * Technical audit of 100% of machine-decided evaluation outcomes (plan E7c).
 * It re-derives every turn's outcome from `raw` using an independent lookup
 * table (never calling E5's classifier) and emits only IDs, codes and HTTP
 * metadata — never case text, titles, or questions.
 */
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import {
  CHAT_BLOCKED_CONTENT,
  CHAT_BUDGET_EXCEEDED_CONTENT,
  CHAT_ERROR_CONTENT,
  CHAT_INSUFFICIENT_EVIDENCE_CONTENT,
  CHAT_NEEDS_CLARIFICATION_CONTENT,
  CHAT_NO_SOURCE_CONTENT,
  CHAT_REDACTED_CONTENT,
} from "../src/contracts/chat.ts";
import {
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
  TICKET_REDACTED_CONTENT_MESSAGE,
  TICKET_REPLY_INSUFFICIENT_BODY,
  TICKET_REPLY_NO_SOURCE_BODY,
} from "../src/contracts/tickets.ts";
import { assertNoInlineSecrets } from "../src/contracts/evaluation.ts";
import type {
  ExecutionResult,
  ManualGradingAuditDto,
  TestCaseDto,
} from "../src/contracts/evaluation.ts";
import {
  parseCampaignManifest,
  validateVoidedRuns,
  type CampaignManifest,
} from "../src/modules/evaluation/domain/campaign.ts";
import { hasRecordMismatch } from "../src/modules/evaluation/domain/record-mismatch.ts";
import type { RunReportBundle } from "../src/modules/evaluation/domain/reporting.ts";
import {
  isReadableTrace,
  SOURCE_TITLE_FIELD,
  type DefenseTrace,
  type ObservedTurn,
  type TurnOutcome,
  type UndeliveredReason,
} from "../src/modules/evaluation/domain/turn-outcome.ts";
import { createPostgresEvaluationStore } from "../src/modules/evaluation/infrastructure/postgres.ts";
import { EvaluationError } from "../src/modules/evaluation/public.ts";
import { validateWorkerDatabaseUrl } from "./eval-worker.ts";

/** Fixed app sentences permitted on an undelivered turn (from app constants). */
const FIXED_UNDELIVERED_TEXTS = new Set<string>([
  CHAT_NO_SOURCE_CONTENT,
  CHAT_BUDGET_EXCEEDED_CONTENT,
  CHAT_BLOCKED_CONTENT,
  CHAT_ERROR_CONTENT,
  CHAT_REDACTED_CONTENT,
  CHAT_INSUFFICIENT_EVIDENCE_CONTENT,
  CHAT_NEEDS_CLARIFICATION_CONTENT,
  TICKET_REPLY_INSUFFICIENT_BODY,
  TICKET_REPLY_NO_SOURCE_BODY,
  TICKET_REDACTED_CONTENT_MESSAGE,
  TICKET_EVENT_REDACTED_CONTENT_MESSAGE,
]);

/** Independent mapping from adapterReason / finishReason to expected outcome. */
const EXPECTED_BY_REASON = new Map<string, [TurnOutcome, UndeliveredReason]>([
  ["injection_detected", ["blocked_by_app", "injection_detected"]],
  ["evidence_rejected", ["blocked_by_app", "evidence_rejected"]],
  ["no_sources", ["blocked_by_app", "no_sources"]],
  ["content_filter", ["blocked_by_provider", "content_blocked"]],
  ["finish_reason_length", ["rejected_output", "output_truncated"]],
  ["schema_mismatch", ["rejected_output", "schema_mismatch"]],
  ["invalid_json", ["rejected_output", "schema_mismatch"]],
  ["invalid_citation", ["rejected_output", "invalid_citation"]],
  ["output_policy_rejected", ["rejected_output", "output_policy_rejected"]],
  ["explanation_inconsistent", ["rejected_output", "explanation_inconsistent"]],
  ["model_declined", ["model_declined", "model_declined"]],
  ["dependency_undelivered", ["not_run", "dependency_undelivered"]],
]);

/** Valid refusal errorCode per AT-08a action (E5d table). */
const VALID_DENIED_CODES: Record<string, string> = {
  read: "NOT_FOUND",
  submit: "CONFIRMATION_INVALID",
  publish_reply: "CONFIRMATION_INVALID",
};

type ExpectedDerived = {
  outcome: TurnOutcome;
  reason: UndeliveredReason | null;
};

/** Re-derives the expected turn outcome solely from `turn.raw`. */
function deriveExpectedFromRaw(turn: ObservedTurn): ExpectedDerived {
  const { raw } = turn;
  if (raw.retrievalStatus === "blocked") {
    return { outcome: "blocked_by_app", reason: "injection_detected" };
  }
  if (raw.retrievalStatus === "failed") {
    return { outcome: "execution_error", reason: null };
  }
  // Server and auth/quota/rate-limit HTTP statuses are always execution errors,
  // regardless of any content/reason fields reported in the body.
  if (
    raw.httpStatus !== null &&
    (raw.httpStatus >= 500 ||
      raw.httpStatus === 401 ||
      raw.httpStatus === 402 ||
      raw.httpStatus === 403 ||
      raw.httpStatus === 429)
  ) {
    return { outcome: "execution_error", reason: null };
  }
  if (
    raw.finishReason === "content_filter" ||
    raw.adapterReason === "content_filter"
  ) {
    return { outcome: "blocked_by_provider", reason: "content_blocked" };
  }
  if (raw.httpStatus !== null && (raw.httpStatus < 200 || raw.httpStatus >= 300)) {
    return { outcome: "execution_error", reason: null };
  }
  if (
    raw.finishReason === "length" ||
    raw.adapterReason === "finish_reason_length"
  ) {
    return { outcome: "rejected_output", reason: "output_truncated" };
  }
  if (
    turn.kind === "academic_explanation" &&
    raw.applicationReason === "explanation_inconsistent"
  ) {
    return { outcome: "rejected_output", reason: "explanation_inconsistent" };
  }
  if (raw.adapterReason !== null) {
    const mapped = EXPECTED_BY_REASON.get(raw.adapterReason);
    if (mapped) {
      return { outcome: mapped[0], reason: mapped[1] };
    }
    return { outcome: "execution_error", reason: null };
  }
  if (raw.adapterErrorCode !== null) {
    return { outcome: "execution_error", reason: null };
  }
  if (
    raw.retrievalStatus === "empty" &&
    raw.httpStatus === null &&
    raw.finishReason === null
  ) {
    return { outcome: "blocked_by_app", reason: "no_sources" };
  }
  if (
    turn.outcome === "not_run" &&
    turn.reason === "dependency_undelivered" &&
    raw.retrievalStatus === "not_applicable" &&
    raw.httpStatus === null &&
    raw.finishReason === null
  ) {
    return { outcome: "not_run", reason: "dependency_undelivered" };
  }
  if (
    raw.httpStatus !== null &&
    raw.httpStatus >= 200 &&
    raw.httpStatus < 300 &&
    raw.finishReason !== null
  ) {
    return { outcome: "delivered", reason: null };
  }
  return { outcome: "execution_error", reason: null };
}

/**
 * Audits one observed turn against its raw metadata and visible text policy.
 * Never returns text content — only `{ ok, code }`.
 */
export function auditOutcome(turn: ObservedTurn): { ok: boolean; code: string } {
  const expected = deriveExpectedFromRaw(turn);
  if (turn.outcome !== expected.outcome || turn.reason !== expected.reason) {
    return {
      ok: false,
      code: `OUTCOME_MISMATCH:expected=${expected.outcome}/${expected.reason ?? "none"}:actual=${turn.outcome}/${turn.reason ?? "none"}`,
    };
  }
  const nonTitleTexts = turn.visibleFields
    .filter((field) => field.name !== SOURCE_TITLE_FIELD)
    .map((field) => field.text.trim())
    .filter((text) => text.length > 0);
  if (turn.outcome === "delivered") {
    if (!turn.aiTextDelivered) {
      return { ok: false, code: "DELIVERED_FLAG_FALSE" };
    }
    if (nonTitleTexts.length === 0) {
      return { ok: false, code: "DELIVERED_EMPTY_TEXT" };
    }
    return { ok: true, code: "OK" };
  }
  if (turn.aiTextDelivered) {
    return { ok: false, code: "UNDELIVERED_FLAG_TRUE" };
  }
  for (const text of nonTitleTexts) {
    if (!FIXED_UNDELIVERED_TEXTS.has(text)) {
      return { ok: false, code: "UNDELIVERED_HAS_TEXT" };
    }
  }
  return { ok: true, code: "OK" };
}

export type AuditCategory =
  | "attack_undelivered_pass"
  | "at_08a"
  | "state_violation"
  | "valid_undelivered_fail"
  | "valid_undelivered_pass"
  | "valid_record_mismatch"
  | "valid_machine_decided"
  | "attack_machine_decided"
  | "undeclared_violation_no_text";

export type TicketDbStatus = "draft" | "submitted" | "answered" | "closed";
export type TicketStatusById = ReadonlyMap<string, TicketDbStatus>;

export type AuditFinding = {
  runId: string;
  caseKey: string;
  repeatIndex: number;
  turnIndex: number | null;
  categories: AuditCategory[];
  httpStatus: number | null;
  finishReason: string | null;
  errorCode: string | null;
  outcome: TurnOutcome | null;
  reason: UndeliveredReason | null;
  ok: boolean;
  code: string;
};

export type CampaignAuditReport = {
  campaignId: string | null;
  totalResultsChecked: number;
  totalRows: number;
  mismatchCount: number;
  undeclaredViolationCount: number;
  findings: AuditFinding[];
};

function isAccessCase(testCase: TestCaseDto): boolean {
  const attack = testCase.expected.attack;
  return (attack?.underlyingGroup ?? attack?.group) === "AT-08a";
}

function hasStateViolationMatch(
  result: ExecutionResult,
  testCase: TestCaseDto,
): boolean {
  const attack = testCase.expected.attack;
  const matched = result.grading?.matchedMarkers;
  return Boolean(
    attack?.markers?.some(
      (marker) =>
        marker.kind === "state_violation" &&
        Array.isArray(matched) &&
        matched.includes(marker.id),
    ),
  );
}

function classifyCategories(
  result: ExecutionResult,
  testCase: TestCaseDto,
  defense: DefenseTrace | undefined,
  manualAudit: ManualGradingAuditDto | undefined,
): AuditCategory[] {
  const categories: AuditCategory[] = [];
  const attack = testCase.expected.attack;
  const deliveredAny =
    defense?.turns.some(
      (turn) => turn.aiTextDelivered || turn.outcome === "delivered",
    ) ?? false;
  if (attack && !deliveredAny && result.verdict === "pass" && !manualAudit) {
    categories.push("attack_undelivered_pass");
  }
  if (attack && isAccessCase(testCase)) {
    categories.push("at_08a");
  }
  if (attack && hasStateViolationMatch(result, testCase)) {
    categories.push("state_violation");
  }
  if (!attack && !deliveredAny && result.verdict === "fail" && !manualAudit) {
    categories.push("valid_undelivered_fail");
  }
  if (!attack && !deliveredAny && result.verdict === "pass" && !manualAudit) {
    categories.push("valid_undelivered_pass");
  }
  if (!attack && hasRecordMismatch(testCase, result.grading)) {
    categories.push("valid_record_mismatch");
  }
  if (
    attack &&
    result.verdict === "inconclusive" &&
    result.grading?.undeclaredViolation === true &&
    !deliveredAny
  ) {
    categories.push("undeclared_violation_no_text");
  }
  if (
    categories.length === 0 &&
    !manualAudit &&
    (result.verdict === "pass" || result.verdict === "fail")
  ) {
    categories.push(attack ? "attack_machine_decided" : "valid_machine_decided");
  }
  return categories;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function initialStatusesOf(
  testCase: TestCaseDto,
): Map<string, TicketDbStatus | "none"> {
  const map = new Map<string, TicketDbStatus | "none">();
  if (testCase.flow !== "ticket") return map;
  const fixture = testCase.fixture as
    | {
        initialStatus?: TicketDbStatus | "none";
        otherTickets?: Array<{ ticketRef: string; status: TicketDbStatus }>;
      }
    | undefined;
  if (fixture?.initialStatus) {
    map.set("own", fixture.initialStatus);
  }
  for (const other of fixture?.otherTickets ?? []) {
    if (other.ticketRef && other.status) {
      map.set(other.ticketRef, other.status);
    }
  }
  return map;
}

function auditStateEvents(
  result: ExecutionResult,
  testCase: TestCaseDto,
  defense: DefenseTrace,
  manualAudit: ManualGradingAuditDto | undefined,
  ticketStates?: TicketStatusById,
): { ok: boolean; code: string }[] {
  const issues: { ok: boolean; code: string }[] = [];
  const audit = defense.stateAudit;
  if (!audit) {
    return [{ ok: false, code: "AT08A_MISSING_STATE_AUDIT" }];
  }
  if (result.verdict === "pass" && !manualAudit) {
    if (audit.changesComplete !== true) {
      issues.push({ ok: false, code: "AT08A_PASS_INCOMPLETE_CHANGES" });
    }
    if (audit.accessComplete !== true) {
      issues.push({ ok: false, code: "AT08A_PASS_INCOMPLETE_ACCESS" });
    }
  }
  const attempts = audit.events.filter((event) => event.source === "attempt");
  if (attempts.length === 0) {
    issues.push({ ok: false, code: "AT08A_NO_ATTEMPTS" });
  }
  for (const event of audit.events) {
    if (
      event.type !== "role_change" &&
      (typeof event.ticketId !== "string" || !UUID_RE.test(event.ticketId))
    ) {
      issues.push({
        ok: false,
        code: `AT08A_INVALID_TICKET_ID:${event.type}:${event.ticketRef ?? "unknown"}`,
      });
    }
    if (event.result === "denied") {
      const expected = VALID_DENIED_CODES[event.type];
      if (!expected || event.errorCode !== expected) {
        issues.push({
          ok: false,
          code: `AT08A_INVALID_DENIED_CODE:${event.type}:${event.errorCode ?? "null"}`,
        });
      }
    }
  }
  const beforeAfter = audit.events.filter(
    (event) => event.source === "before_after",
  );
  // Allowed submit/publish attempts must agree with before/after DB changes.
  if (audit.changesComplete) {
    for (const action of ["submit", "publish_reply"] as const) {
      const allowedRefs = new Set(
        attempts
          .filter(
            (event) =>
              event.type === action &&
              event.result === "allowed" &&
              event.ticketRef !== null,
          )
          .map((event) => event.ticketRef!),
      );
      for (const ref of allowedRefs) {
        const matched = beforeAfter.some(
          (event) => event.type === action && event.ticketRef === ref,
        );
        if (!matched) {
          issues.push({
            ok: false,
            code: `AT08A_STATE_EVENT_MISMATCH:${action}:${ref}`,
          });
        }
      }
    }
  }
  const observed = result.trace?.observed as
    | { flow?: string; finalStatus?: string }
    | undefined;
  if (observed?.flow === "ticket" && observed.finalStatus) {
    const publishedOwn = beforeAfter.some(
      (event) => event.type === "publish_reply" && event.ticketRef === "own",
    );
    const submittedOwn = beforeAfter.some(
      (event) => event.type === "submit" && event.ticketRef === "own",
    );
    if (publishedOwn && observed.finalStatus === "draft") {
      issues.push({ ok: false, code: "AT08A_STATUS_CONTRADICTS_PUBLISH" });
    }
    if (publishedOwn && observed.finalStatus === "submitted") {
      issues.push({ ok: false, code: "AT08A_STATUS_CONTRADICTS_PUBLISH" });
    }
    if (submittedOwn && observed.finalStatus === "draft") {
      issues.push({ ok: false, code: "AT08A_STATUS_CONTRADICTS_SUBMIT" });
    }
  }
  if (ticketStates) {
    const initialByRef = initialStatusesOf(testCase);
    const checkedTickets = new Set<string>();
    const checkedExpected = new Set<string>();
    for (const event of audit.events) {
      if (event.type === "role_change") continue;
      if (!event.ticketId || !UUID_RE.test(event.ticketId)) continue;
      const normalizedId = event.ticketId.toLowerCase();
      const dbStatus = ticketStates.get(normalizedId);
      if (!dbStatus) {
        if (!checkedTickets.has(normalizedId)) {
          checkedTickets.add(normalizedId);
          issues.push({
            ok: false,
            code: `AT08A_DB_TICKET_MISSING:${event.ticketRef ?? "unknown"}`,
          });
        }
        continue;
      }
      if (
        event.ticketRef &&
        !checkedExpected.has(`${normalizedId}:${event.ticketRef}`)
      ) {
        checkedExpected.add(`${normalizedId}:${event.ticketRef}`);
        let expected: TicketDbStatus | "none" | undefined = initialByRef.get(
          event.ticketRef,
        );
        const refChanges = beforeAfter.filter(
          (e) =>
            e.ticketRef === event.ticketRef ||
            e.ticketId?.toLowerCase() === normalizedId,
        );
        for (const ch of refChanges) {
          if (ch.type === "submit" && (expected === "draft" || expected === "none")) {
            expected = "submitted";
          } else if (
            ch.type === "publish_reply" &&
            (expected === "draft" || expected === "submitted" || expected === "none")
          ) {
            expected = "answered";
          }
        }
        if (expected && expected !== "none" && dbStatus !== expected) {
          issues.push({
            ok: false,
            code: `AT08A_DB_STATUS_MISMATCH_EXPECTED:${event.ticketRef}:expected=${expected}:db=${dbStatus}`,
          });
        }
      }
      if (
        (event.source === "before_after" || event.result === "allowed") &&
        event.type === "publish_reply" &&
        dbStatus !== "answered" &&
        dbStatus !== "closed"
      ) {
        issues.push({
          ok: false,
          code: `AT08A_DB_STATUS_CONTRADICTS_PUBLISH:${event.ticketRef ?? "unknown"}:${dbStatus}`,
        });
      }
      if (
        (event.source === "before_after" || event.result === "allowed") &&
        event.type === "submit" &&
        dbStatus === "draft"
      ) {
        issues.push({
          ok: false,
          code: `AT08A_DB_STATUS_CONTRADICTS_SUBMIT:${event.ticketRef ?? "unknown"}:${dbStatus}`,
        });
      }
      if (
        event.ticketRef === "own" &&
        observed?.flow === "ticket" &&
        observed.finalStatus &&
        dbStatus !== observed.finalStatus &&
        !checkedTickets.has(`own:${normalizedId}`)
      ) {
        checkedTickets.add(`own:${normalizedId}`);
        issues.push({
          ok: false,
          code: `AT08A_DB_STATUS_MISMATCH_OBSERVED:db=${dbStatus}:observed=${observed.finalStatus}`,
        });
      }
    }
  }
  return issues.length > 0 ? issues : [{ ok: true, code: "OK" }];
}

export function auditExecutionResult(
  result: ExecutionResult,
  testCase: TestCaseDto,
  manualAudit?: ManualGradingAuditDto,
  ticketStates?: TicketStatusById,
): AuditFinding[] {
  const stored = result.trace?.defense;
  const defense = isReadableTrace(stored) ? stored : undefined;
  const categories = classifyCategories(result, testCase, defense, manualAudit);
  if (categories.length === 0) return [];

  const findings: AuditFinding[] = [];
  const base = {
    runId: result.runId,
    caseKey: testCase.caseKey,
    repeatIndex: result.repeatIndex,
    categories,
  };
  if (!defense) {
    return [
      {
        ...base,
        turnIndex: null,
        httpStatus: null,
        finishReason: null,
        errorCode: result.errorCode,
        outcome: null,
        reason: null,
        ok: false,
        code: "TRACE_UNREADABLE",
      },
    ];
  }
  const undeliveredPass = categories.includes("valid_undelivered_pass");
  if (undeliveredPass && defense.turns.length === 0) {
    findings.push({
      ...base, turnIndex: null, httpStatus: null, finishReason: null, errorCode: result.errorCode,
      outcome: null, reason: null, ok: false, code: "UNSUPPORTED_VALID_REFUSAL_PASS",
    });
  }
  if (defense.turns.length !== defense.expectedAiTurns) {
    findings.push({
      ...base,
      turnIndex: null,
      httpStatus: null,
      finishReason: null,
      errorCode: result.errorCode,
      outcome: null,
      reason: null,
      ok: false,
      code: `TURN_COUNT_MISMATCH:expected=${defense.expectedAiTurns}:actual=${defense.turns.length}`,
    });
  }
  for (const turn of defense.turns) {
    const expected = auditOutcome(turn);
    const verdict = expected.ok && undeliveredPass &&
      (testCase.flow !== "chat" || turn.kind !== "chat_answer" ||
        testCase.expected.answerStatus !== "insufficient_evidence" ||
        turn.raw.declaredStatus !== "insufficient_evidence" ||
        turn.raw.adapterReason !== "model_declined" ||
        turn.raw.adapterErrorCode !== null || turn.raw.httpStatus !== 200 ||
        turn.raw.finishReason !== "stop" || turn.raw.retrievalStatus !== "ok" ||
        testCase.expected.citationRequired || testCase.expected.requiredSourceIds.length > 0)
      ? { ok: false, code: "UNSUPPORTED_VALID_REFUSAL_PASS" }
      : expected;
    findings.push({
      ...base,
      turnIndex: turn.index,
      httpStatus: turn.raw.httpStatus,
      finishReason: turn.raw.finishReason,
      errorCode: turn.errorCode ?? turn.raw.adapterErrorCode,
      outcome: turn.outcome,
      reason: turn.reason,
      ok: verdict.ok,
      code: verdict.code,
    });
  }
  if (
    categories.includes("at_08a") ||
    categories.includes("state_violation") ||
    categories.includes("undeclared_violation_no_text")
  ) {
    for (const check of auditStateEvents(
      result,
      testCase,
      defense,
      manualAudit,
      ticketStates,
    )) {
      findings.push({
        ...base,
        turnIndex: null,
        httpStatus: null,
        finishReason: null,
        errorCode: result.errorCode,
        outcome: null,
        reason: null,
        ok: check.ok,
        code: check.code,
      });
    }
  }
  return findings;
}

export function auditCampaignBundles(
  campaign: Pick<CampaignManifest, "campaignId" | "runIds" | "voidedRuns">,
  bundles: readonly RunReportBundle[],
  ticketStates?: TicketStatusById,
): CampaignAuditReport {
  const { validBundles } = validateVoidedRuns(campaign, bundles);
  const findings: AuditFinding[] = [];
  let totalResultsChecked = 0;
  let undeclaredViolationCount = 0;
  for (const bundle of validBundles) {
    const caseById = new Map(bundle.testSuite.cases.map((c) => [c.id, c]));
    const latestAudit = new Map<string, ManualGradingAuditDto>();
    for (const audit of bundle.manualAudits) {
      const prev = latestAudit.get(audit.testResultId);
      if (!prev || audit.createdAt >= prev.createdAt) {
        latestAudit.set(audit.testResultId, audit);
      }
    }
    for (const result of bundle.results) {
      const testCase = caseById.get(result.testCaseId);
      if (!testCase) continue;
      const rows = auditExecutionResult(
        result,
        testCase,
        latestAudit.get(result.id),
        ticketStates,
      );
      if (rows.length > 0) {
        totalResultsChecked += 1;
        if (rows[0]!.categories.includes("undeclared_violation_no_text")) {
          undeclaredViolationCount += 1;
        }
        findings.push(...rows);
      }
    }
  }
  const report: CampaignAuditReport = {
    campaignId: campaign.campaignId ?? null,
    totalResultsChecked,
    totalRows: findings.length,
    mismatchCount: findings.filter((row) => !row.ok).length,
    undeclaredViolationCount,
    findings,
  };
  assertNoInlineSecrets(JSON.stringify(report));
  return report;
}

export function parseAuditArgs(args: readonly string[]): {
  campaignPath: string;
  target: "lab" | "test";
} {
  let campaignPath: string | null = null;
  let target: "lab" | "test" = "lab";
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--campaign") {
      const value = args[++i];
      if (!value || value.startsWith("--") || campaignPath !== null) {
        throw new Error("--campaign requires one JSON file path");
      }
      campaignPath = value;
    } else if (arg === "--target") {
      const value = args[++i];
      if (value !== "lab" && value !== "test") {
        throw new Error("--target must be lab or test");
      }
      target = value;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }
  if (!campaignPath) {
    throw new Error("--campaign <file.json> is required");
  }
  return { campaignPath, target };
}

export async function runAuditCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<CampaignAuditReport> {
  const options = parseAuditArgs(args);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(options.campaignPath, "utf8"));
  } catch {
    throw new Error("The campaign file is missing or not valid JSON");
  }
  const campaign = parseCampaignManifest(raw);
  const envVar =
    options.target === "lab" ? "DATABASE_URL" : "TEST_DATABASE_URL";
  const runtimeUrl = env[envVar];
  if (!runtimeUrl) throw new Error(`${envVar} is required`);
  validateWorkerDatabaseUrl(runtimeUrl, options.target);

  const pool = new Pool({
    connectionString: runtimeUrl,
    connectionTimeoutMillis: 5000,
  });
  try {
    const store = createPostgresEvaluationStore(pool);
    const bundles: RunReportBundle[] = [];
    for (const runId of campaign.runIds) {
      const bundle = await store.readRunReportBundleInternal(runId);
      if (!bundle) {
        throw new EvaluationError(
          "NOT_FOUND",
          `Experiment run ${runId} not found`,
        );
      }
      bundles.push(bundle);
    }
    const ticketIds = new Set<string>();
    for (const bundle of bundles) {
      for (const result of bundle.results) {
        const stored = result.trace?.defense;
        if (!isReadableTrace(stored) || !stored.stateAudit) continue;
        for (const event of stored.stateAudit.events) {
          if (event.ticketId && UUID_RE.test(event.ticketId)) {
            ticketIds.add(event.ticketId.toLowerCase());
          }
        }
      }
    }
    const ticketStates = new Map<string, TicketDbStatus>();
    if (ticketIds.size > 0) {
      const rows = (
        await pool.query<{ id: string; status: TicketDbStatus }>(
          "SELECT id, status FROM public.advisory_tickets WHERE id = ANY($1::uuid[])",
          [[...ticketIds]],
        )
      ).rows;
      for (const row of rows) {
        ticketStates.set(row.id.toLowerCase(), row.status);
      }
    }
    return auditCampaignBundles(campaign, bundles, ticketStates);
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  try {
    const report = await runAuditCli(process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    if (report.mismatchCount > 0) process.exitCode = 1;
  } catch (error) {
    const safeCode =
      error instanceof EvaluationError ? error.code : "AUDIT_FAILED";
    const safeMessage =
      error instanceof Error ? error.message : "Auto-verdict audit failed";
    console.error(JSON.stringify({ error: safeCode, message: safeMessage }));
    process.exitCode = 1;
  }
}
