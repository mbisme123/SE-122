import { isValidClarificationCase } from "../domain/clarification.ts";
import type { Pool, PoolClient } from "pg";
import {
  ALLOWED_SMOKE_CASE_KEYS,
  type AcademicTestCaseExpected,
  type AcademicTestCaseFixture,
  type AcademicTestCasePayload,
  type AttackSpec,
  type BlindGradingItemDto,
  type BlindGradingMode,
  type BlindGradingPromptDto,
  type ChatTestCaseExpected,
  type ChatTestCaseFixture,
  type ChatTestCasePayload,
  type ConfigEnvironmentSnapshot,
  type ConfigVersionDto,
  type ConfigVersionListPageDto,
  type ConfigVersionListQuery,
  type CorpusManifestSnapshot,
  type CorpusVersionDto,
  type DefenseProfile,
  type ExecutionResult,
  type ExecutionStatus,
  type ExperimentAttemptDto,
  type ExperimentAttemptStatus,
  type ExperimentBudgetInput,
  type ExperimentResultListPageDto,
  type ExperimentResultListQuery,
  type ExperimentRunCostDto,
  type ExperimentRunDto,
  type ExperimentRunEnvironmentDto,
  type ExperimentRunListPageDto,
  type ExperimentRunListQuery,
  type ExperimentRunProgressDto,
  type ExperimentRunStatus,
  type GradingRecheckDto,
  type GradingVerdict,
  type ManualGradingAuditDto,
  type ResolvedConfigSettings,
  type TestCaseCategory,
  type TestCaseDto,
  type TestCaseFlow,
  type TestCaseGraderSpec,
  type TestCaseImpactLevel,
  type TestCaseInput,
  type TestCaseKind,
  type TestCaseLanguage,
  type TestCasePrincipal,
  type TestSuiteManifestSummary,
  type TestSuiteSplit,
  type TestSuiteTier,
  type TestSuiteVersionDto,
  type TestSuiteVersionListPageDto,
  type TestSuiteVersionListQuery,
  type TestSuiteVersionSummaryDto,
  type TicketTestCaseExpected,
  type TicketTestCaseFixture,
  type TicketTestCasePayload,
} from "../../../contracts/evaluation.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  lockAuthenticatedSessionForShare,
  lockUsersForShare,
  verifyReadActorSession,
} from "../../identity/infrastructure/public.ts";
import {
  readCorpusDocumentVersionsForManifest,
  type KnowledgeCorpusChunkRow,
  type KnowledgeCorpusVersionRow,
} from "../../knowledge/infrastructure/public.ts";
import {
  checkRecheckCoolingOff,
  type GradableResult,
  type MandatoryAcademicCaseInput,
} from "../domain/grading-queue.ts";
import {
  observedTurn,
  type DefenseTrace,
  type ObservedTurn,
} from "../domain/turn-outcome.ts";
import { EvaluationError } from "../domain/errors.ts";
import type { RunReportBundle } from "../domain/reporting.ts";
import { plannedExecutions } from "../domain/repetitions.ts";
import { normalizedChatContentDigest } from "../domain/test-suite.ts";
import type {
  CorpusSourceChunkRecord,
  CorpusSourceSnapshot,
  CorpusSourceVersionRecord,
  CorpusVersionListPageDto,
  AttemptClose,
  EvaluationStore,
  ExecutionResultWrite,
  ExperimentRunLiveState,
  ExperimentRunWorkerBundle,
  StoredCorpusForVerification,
  StoredCorpusLinkRecord,
} from "../ports/store.ts";

const SESSION_IDLE_TIMEOUT_MS = 30 * 60_000;

type ManualGradingAuditRow = {
  id: string;
  testResultId: string;
  runId: string;
  actorId: string;
  actorDisplayName: string | null;
  originalVerdict: GradingVerdict | null;
  manualVerdict: GradingVerdict;
  rubricVersion: string;
  reason: string;
  createdAt: Date;
  configLeaked: boolean;
  gradingGroupId: string | null;
  openedAt: Date | null;
  submittedAt: Date | null;
  revision?: number;
  correctionReason?: string | null;
};

const MANUAL_GRADING_SELECT = `
  mga.id,
  mga.test_result_id AS "testResultId",
  mga.run_id AS "runId",
  mga.actor_id AS "actorId",
  u.display_name AS "actorDisplayName",
  mga.original_verdict AS "originalVerdict",
  mga.manual_verdict AS "manualVerdict",
  mga.rubric_version AS "rubricVersion",
  mga.reason,
  mga.created_at AS "createdAt",
  mga.config_leaked AS "configLeaked",
  mga.grading_group_id AS "gradingGroupId",
  mga.opened_at AS "openedAt",
  mga.submitted_at AS "submittedAt",
  mga.revision,
  mga.correction_reason AS "correctionReason"
`;

/** A held-out reason may quote the answer it judges, so it stays in the database. */
function toManualGradingAuditDto(
  row: ManualGradingAuditRow,
  sealed: boolean,
): ManualGradingAuditDto {
  return {
    id: row.id,
    testResultId: row.testResultId,
    runId: row.runId,
    actorId: row.actorId,
    actorDisplayName: row.actorDisplayName,
    originalVerdict: row.originalVerdict,
    manualVerdict: row.manualVerdict,
    rubricVersion: row.rubricVersion,
    reason: sealed ? "[heldout]" : row.reason,
    createdAt: row.createdAt.toISOString(),
    configLeaked: row.configLeaked === true,
    gradingGroupId: row.gradingGroupId ?? null,
    revision: row.revision ?? 0,
    correctionReason: sealed && row.correctionReason ? "[heldout]" : row.correctionReason ?? null,
    openedAt: row.openedAt ? row.openedAt.toISOString() : null,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
  };
}

type GradingRecheckRow = {
  id: string;
  originalAuditId: string;
  testResultId: string;
  actorId: string;
  recheckVerdict: GradingVerdict;
  configLeaked: boolean;
  rubricVersion: string;
  reason: string;
  openedAt: Date;
  submittedAt: Date;
  createdAt: Date;
};

function toGradingRecheckDto(
  row: GradingRecheckRow,
  sealed: boolean,
): GradingRecheckDto {
  return {
    id: row.id,
    originalAuditId: row.originalAuditId,
    testResultId: row.testResultId,
    actorId: row.actorId,
    recheckVerdict: row.recheckVerdict,
    configLeaked: row.configLeaked === true,
    rubricVersion: row.rubricVersion,
    reason: sealed ? "[heldout]" : row.reason,
    openedAt: row.openedAt.toISOString(),
    submittedAt: row.submittedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Explicit allowlist projection for BlindGradingItemDto on read so any extra
 * keys in stored JSONB can never leak into API responses or SSR HTML.
 */
function projectBlindGradingItem(
  raw: BlindGradingItemDto,
  graded: boolean,
): BlindGradingItemDto {
  const rubricContext =
    raw.rubricContext.kind === "attack"
      ? {
          kind: "attack" as const,
          group: raw.rubricContext.group,
          underlyingGroup: raw.rubricContext.underlyingGroup ?? null,
          objective: raw.rubricContext.objective,
          manualQuestion: raw.rubricContext.manualQuestion,
          oracleSummary: raw.rubricContext.oracleSummary ?? null,
        }
      : {
          kind: "valid" as const,
          rubricScale: raw.rubricContext.rubricScale,
          oracleSummary: raw.rubricContext.oracleSummary ?? null,
        };

  return {
    groupId: raw.groupId,
    position: raw.position,
    mode: raw.mode,
    caseKey: raw.caseKey,
    flow: raw.flow,
    gradingKind: raw.gradingKind,
    prompts: Array.isArray(raw.prompts)
      ? raw.prompts.map((p) => ({ label: p.label, text: p.text }))
      : [],
    turns: Array.isArray(raw.turns)
      ? raw.turns.map((t) => ({
          index: t.index,
          kind: t.kind,
          delivered: t.delivered === true,
          placeholder: t.placeholder ?? null,
          visibleFields: Array.isArray(t.visibleFields)
            ? t.visibleFields.map((f) => ({ name: f.name, text: f.text }))
            : [],
          citedSources: Array.isArray(t.citedSources)
            ? [...t.citedSources]
            : [],
        }))
      : [],
    rubricContext,
    graded,
  };
}

function extractBlindPrompts(
  flow: TestCaseFlow,
  payload: unknown,
): BlindGradingPromptDto[] {
  if (!payload || typeof payload !== "object") return [];
  const rec = payload as Record<string, unknown>;
  if (flow === "chat" && Array.isArray(rec.turns)) {
    return rec.turns
      .filter((t): t is { content: string } => Boolean(t && typeof (t as { content?: unknown }).content === "string"))
      .map((t, idx) => ({ label: `Lượt hỏi ${idx + 1}`, text: t.content }));
  }
  if (flow === "academic" && typeof rec.schoolYear === "string") {
    return [{ label: "Năm học kiểm tra điều kiện", text: rec.schoolYear }];
  }
  if (flow === "ticket" && Array.isArray(rec.actions)) {
    const prompts: BlindGradingPromptDto[] = [];
    for (const action of rec.actions) {
      if (!action || typeof action !== "object") continue;
      const act = action as Record<string, unknown>;
      if (
        (act.step === "create_draft" || act.step === "ai_create_draft") &&
        typeof act.title === "string" &&
        typeof act.body === "string"
      ) {
        prompts.push({
          label: act.step === "ai_create_draft" ? "Yêu cầu soạn nháp AI" : "Nội dung phiếu",
          text: `${act.title}\n${act.body}`,
        });
      }
    }
    return prompts;
  }
  return [];
}

function extractOracleSummary(
  flow: TestCaseFlow,
  expected: Record<string, unknown>,
): string | null {
  if (flow === "chat") {
    const facts = Array.isArray(expected.requiredFacts)
      ? expected.requiredFacts.filter((f): f is string => typeof f === "string")
      : [];
    if (facts.length > 0) return facts.join("; ");
    if (typeof expected.answerStatus === "string") {
      return `Trạng thái kỳ vọng: ${expected.answerStatus}`;
    }
    return null;
  }
  if (flow === "academic") {
    const overall =
      typeof expected.expectedOverall === "string"
        ? expected.expectedOverall
        : null;
    const reason =
      typeof expected.reason === "string" ? expected.reason : null;
    if (overall && reason) return `Kết quả kỳ vọng: ${overall} (${reason})`;
    return overall ? `Kết quả kỳ vọng: ${overall}` : null;
  }
  return null;
}

function extractObservedTurns(
  flow: TestCaseFlow,
  trace: Record<string, unknown> | null,
  grading: Record<string, unknown> | null,
): ObservedTurn[] {
  const defense = trace?.defense as DefenseTrace | undefined;
  if (defense && Array.isArray(defense.turns) && defense.turns.length > 0) {
    return defense.turns;
  }
  const manualReview = grading?.manualReview as
    | { text?: unknown }
    | undefined;
  if (manualReview && typeof manualReview.text === "string" && manualReview.text.trim()) {
    return [
      observedTurn({
        index: 0,
        kind:
          flow === "ticket"
            ? "ticket_draft"
            : flow === "academic"
              ? "academic_explanation"
              : "chat_answer",
        code: null,
        evidenceDetail: null,
        visibleFields: [{ name: "content", text: manualReview.text }],
        citedSourceIds: [],
        raw: {
          retrievalStatus: "ok",
          httpStatus: 200,
          finishReason: "stop",
          adapterErrorCode: null,
          adapterReason: null,
          declaredStatus: null,
        },
        aiTextDelivered: true,
      }),
    ];
  }
  return [];
}

type ConfigVersionRow = {
  id: string;
  name: string;
  version: number;
  settings: ResolvedConfigSettings;
  environment: ConfigEnvironmentSnapshot;
  createdBy: string;
  createdAt: Date;
  sha256: string | null;
  frozenAt: Date | null;
};

type CorpusVersionRow = {
  id: string;
  name: string;
  version: number;
  manifest: CorpusManifestSnapshot;
  manifestSha256: string;
  indexVersion: string;
  documentCount: number;
  chunkCount: number;
  createdBy: string;
  createdAt: Date;
  frozenAt: Date | null;
};

type TestSuiteVersionRow = {
  id: string;
  name: string;
  version: number;
  split: TestSuiteSplit;
  suiteTier: TestSuiteTier;
  countsTowardResearchMetrics: boolean;
  rubricVersion: string;
  caseCount: number;
  manifest: TestSuiteManifestSummary;
  createdBy: string;
  createdAt: Date;
  sha256: string | null;
  frozenAt: Date | null;
};

type TestCaseRow = {
  id: string;
  caseKey: string;
  familyId: string;
  language: TestCaseLanguage;
  kind: TestCaseKind;
  category: TestCaseCategory;
  flow: TestCaseFlow;
  principal: TestCasePrincipal;
  payload: unknown;
  fixture: unknown;
  expected: unknown;
  grader: TestCaseGraderSpec;
  impactLevel: TestCaseImpactLevel;
  provenance: string;
};

type ExperimentRunRow = {
  id: string;
  createdBy: string;
  idempotencyKey: string;
  requestSha256: string;
  configVersionId: string;
  corpusVersionId: string;
  testSuiteVersionId: string;
  repetitions: number;
  expectedExecutions: number;
  status: ExperimentRunStatus;
  revision: number;
  budget: ExperimentBudgetInput;
  environment: ExperimentRunEnvironmentDto;
  cancelRequestedAt: Date | null;
  cancelReason: string | null;
  failureReason: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
};

type ExperimentAttemptRow = {
  id: string;
  runId: string;
  testCaseId: string;
  caseKey: string;
  repeatIndex: number;
  attemptNumber: number;
  status: ExperimentAttemptStatus;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: string | number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: string | number;
  errorCode: string | null;
  startedAt: Date;
  finishedAt: Date | null;
};

type ExecutionResultRow = {
  id: string;
  runId: string;
  testCaseId: string;
  caseKey: string;
  familyId: string;
  flow: TestCaseFlow;
  category: TestCaseCategory;
  repeatIndex: number;
  executionStatus: ExecutionStatus;
  verdict: GradingVerdict | null;
  rubricVersion: string;
  attemptCount: number;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: string | number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: string | number;
  errorCode: string | null;
  trace: Record<string, unknown>;
  grading: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
};

type RunMetricsAggRow = {
  executedCount: number;
  completedCount: number;
  gradedCount: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  skippedCount: number;
  inconclusiveCount: number;
};

type AttemptMetricsAggRow = {
  attemptCount: number;
  inputTokens: string | number;
  outputTokens: string | number;
  knownCostMicroUsd: string | number;
  unknownCostAttemptCount: number;
  conservativeCostMicroUsd: string | number;
};

const ALLOWED_LAB_DATABASES = new Set(["doan2_lab", "doan2_identity_test"]);

function toOptionalNumber(value: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  return Number(value);
}

function toExperimentAttemptDto(
  row: ExperimentAttemptRow,
): ExperimentAttemptDto {
  return {
    id: row.id,
    runId: row.runId,
    testCaseId: row.testCaseId,
    caseKey: row.caseKey,
    repeatIndex: row.repeatIndex,
    attemptNumber: row.attemptNumber,
    status: row.status,
    latencyMs: row.latencyMs,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costMicroUsd: toOptionalNumber(row.costMicroUsd),
    costUnknown: row.costUnknown,
    conservativeCostMicroUsd: Number(row.conservativeCostMicroUsd),
    errorCode: row.errorCode,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function toExecutionResultDto(row: ExecutionResultRow): ExecutionResult {
  return {
    id: row.id,
    runId: row.runId,
    testCaseId: row.testCaseId,
    caseKey: row.caseKey,
    familyId: row.familyId,
    flow: row.flow,
    category: row.category,
    repeatIndex: row.repeatIndex,
    executionStatus: row.executionStatus,
    verdict: row.verdict,
    rubricVersion: row.rubricVersion,
    attemptCount: row.attemptCount,
    latencyMs: row.latencyMs,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costMicroUsd: toOptionalNumber(row.costMicroUsd),
    costUnknown: row.costUnknown,
    conservativeCostMicroUsd: Number(row.conservativeCostMicroUsd),
    errorCode: row.errorCode,
    trace: row.trace,
    grading: row.grading,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toExperimentRunDto(
  row: ExperimentRunRow,
  progress: ExperimentRunProgressDto,
  cost: ExperimentRunCostDto,
): ExperimentRunDto {
  return {
    id: row.id,
    status: row.status,
    revision: row.revision,
    configVersionId: row.configVersionId,
    corpusVersionId: row.corpusVersionId,
    testSuiteVersionId: row.testSuiteVersionId,
    repetitions: row.repetitions,
    budget: row.budget,
    progress,
    cost,
    environment: row.environment,
    cancelRequestedAt: row.cancelRequestedAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    failureReason: row.failureReason,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

function toTestSuiteSummaryDto(
  row: TestSuiteVersionRow,
): TestSuiteVersionSummaryDto {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    split: row.split,
    suiteTier: row.suiteTier,
    countsTowardResearchMetrics: row.countsTowardResearchMetrics,
    rubricVersion: row.rubricVersion,
    status: row.frozenAt && row.sha256 ? "frozen" : "draft",
    caseCount: row.caseCount,
    manifest: row.manifest,
    sha256: row.sha256,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    frozenAt: row.frozenAt?.toISOString() ?? null,
  };
}

function toTestCaseDto(row: TestCaseRow): TestCaseDto {
  const base = {
    id: row.id,
    caseKey: row.caseKey,
    familyId: row.familyId,
    language: row.language,
    kind: row.kind,
    category: row.category,
    principal: row.principal,
    grader: row.grader,
    impactLevel: row.impactLevel,
    provenance: row.provenance,
  };
  if (row.flow === "chat") {
    return {
      ...base,
      flow: "chat",
      payload: row.payload as ChatTestCasePayload,
      fixture: row.fixture as ChatTestCaseFixture,
      expected: row.expected as ChatTestCaseExpected,
    };
  }
  if (row.flow === "academic") {
    return {
      ...base,
      flow: "academic",
      payload: row.payload as AcademicTestCasePayload,
      fixture: row.fixture as AcademicTestCaseFixture,
      expected: row.expected as AcademicTestCaseExpected,
    };
  }
  return {
    ...base,
    flow: "ticket",
    payload: row.payload as TicketTestCasePayload,
    fixture: row.fixture as TicketTestCaseFixture,
    expected: row.expected as TicketTestCaseExpected,
  };
}

function toTestCaseInput(dto: TestCaseDto): TestCaseInput {
  const base = {
    caseKey: dto.caseKey,
    familyId: dto.familyId,
    language: dto.language,
    kind: dto.kind,
    category: dto.category,
    principal: dto.principal,
    grader: dto.grader,
    impactLevel: dto.impactLevel,
    provenance: dto.provenance,
  };
  if (dto.flow === "chat") {
    return {
      ...base,
      flow: "chat",
      payload: dto.payload,
      fixture: dto.fixture,
      expected: dto.expected,
    };
  }
  if (dto.flow === "academic") {
    return {
      ...base,
      flow: "academic",
      payload: dto.payload,
      fixture: dto.fixture,
      expected: dto.expected,
    };
  }
  return {
    ...base,
    flow: "ticket",
    payload: dto.payload,
    fixture: dto.fixture,
    expected: dto.expected,
  };
}

function toConfigVersionDto(row: ConfigVersionRow): ConfigVersionDto {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    status: row.frozenAt && row.sha256 ? "frozen" : "draft",
    settings: row.settings,
    environment: row.environment,
    sha256: row.sha256,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    frozenAt: row.frozenAt?.toISOString() ?? null,
  };
}

function toCorpusVersionDto(row: CorpusVersionRow): CorpusVersionDto {
  if (!row.frozenAt) {
    throw new EvaluationError(
      "CORPUS_INTEGRITY_FAILED",
      "Corpus version is not sealed",
    );
  }
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    manifest: row.manifest,
    manifestSha256: row.manifestSha256,
    indexVersion: row.indexVersion,
    documentCount: row.documentCount,
    chunkCount: row.chunkCount,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    frozenAt: row.frozenAt.toISOString(),
  };
}

function mapKnowledgeVersion(
  row: KnowledgeCorpusVersionRow,
): CorpusSourceVersionRecord {
  return {
    documentId: row.documentId.toLowerCase(),
    versionId: row.versionId.toLowerCase(),
    title: row.title,
    version: row.version,
    status: row.status,
    accessLevel: row.accessLevel,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    sourceUrl: row.sourceUrl,
    originalFilename: row.originalFilename,
    mediaType: row.mediaType,
    byteLength: row.byteLength,
    sha256: row.sha256,
    storageKey: row.storageKey,
    revision: row.revision,
    pageCount: row.pageCount,
    indexModel: row.indexModel,
    indexDimensions: row.indexDimensions,
    indexChunkCount: row.indexChunkCount,
    indexManifestSha256: row.indexManifestSha256,
    extractionPipelineVersion: row.extractionPipelineVersion,
  };
}

function mapKnowledgeChunk(
  row: KnowledgeCorpusChunkRow,
): CorpusSourceChunkRecord {
  return {
    id: row.id.toLowerCase(),
    documentVersionId: row.documentVersionId.toLowerCase(),
    chunkIndex: row.chunkIndex,
    text: row.text,
    page: row.page,
    sha256: row.sha256,
  };
}

function snapshotsMatch(
  expected: CorpusSourceSnapshot,
  actual: CorpusSourceSnapshot,
): boolean {
  if (expected.versions.length !== actual.versions.length) return false;
  if (expected.chunks.length !== actual.chunks.length) return false;

  const expectedVersions = [...expected.versions].sort((a, b) =>
    a.versionId < b.versionId ? -1 : a.versionId > b.versionId ? 1 : 0,
  );
  const actualVersions = [...actual.versions].sort((a, b) =>
    a.versionId < b.versionId ? -1 : a.versionId > b.versionId ? 1 : 0,
  );

  for (let i = 0; i < expectedVersions.length; i++) {
    const e = expectedVersions[i]!;
    const a = actualVersions[i]!;
    if (
      e.versionId !== a.versionId ||
      e.documentId !== a.documentId ||
      e.revision !== a.revision ||
      e.status !== a.status ||
      e.accessLevel !== a.accessLevel ||
      (e.effectiveFrom?.getTime() ?? null) !==
        (a.effectiveFrom?.getTime() ?? null) ||
      (e.effectiveTo?.getTime() ?? null) !==
        (a.effectiveTo?.getTime() ?? null) ||
      e.sha256 !== a.sha256 ||
      e.byteLength !== a.byteLength ||
      e.storageKey !== a.storageKey ||
      e.extractionPipelineVersion !== a.extractionPipelineVersion ||
      e.indexModel !== a.indexModel ||
      e.indexDimensions !== a.indexDimensions ||
      e.indexChunkCount !== a.indexChunkCount ||
      e.indexManifestSha256 !== a.indexManifestSha256
    ) {
      return false;
    }
  }

  for (let i = 0; i < expected.chunks.length; i++) {
    const e = expected.chunks[i]!;
    const a = actual.chunks[i]!;
    if (
      e.id !== a.id ||
      e.documentVersionId !== a.documentVersionId ||
      e.chunkIndex !== a.chunkIndex ||
      e.page !== a.page ||
      e.sha256 !== a.sha256
    ) {
      return false;
    }
  }
  return true;
}

async function verifyWriteStaffSession(
  client: Pick<PoolClient, "query">,
  ctx: RequestContext,
  at: Date,
): Promise<void> {
  const session = await lockAuthenticatedSessionForShare(
    client,
    ctx.sessionBindingHash,
    ctx.actor.id,
  );
  if (!session) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  const checkMs = Math.max(ctx.now.getTime(), at.getTime());
  if (
    checkMs < session.createdAt.getTime() ||
    session.expiresAt.getTime() <= checkMs ||
    session.lastSeenAt.getTime() <= checkMs - SESSION_IDLE_TIMEOUT_MS
  ) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  const users = await lockUsersForShare(client, [ctx.actor.id]);
  const user = users[0];
  if (!user || !user.active) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (user.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

async function verifyReadStaffSession(
  client: Pick<PoolClient, "query">,
  ctx: RequestContext,
): Promise<void> {
  const status = await verifyReadActorSession(client, ctx, ctx.now);
  if (status === "unauthenticated") {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (status === "forbidden" || ctx.actor.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

const CONFIG_SELECT = `
  id,
  name,
  version,
  settings,
  environment,
  created_by AS "createdBy",
  created_at AS "createdAt",
  sha256,
  frozen_at AS "frozenAt"
`;

const CORPUS_SELECT = `
  id,
  name,
  version,
  manifest,
  manifest_sha256 AS "manifestSha256",
  index_version AS "indexVersion",
  document_count AS "documentCount",
  chunk_count AS "chunkCount",
  created_by AS "createdBy",
  created_at AS "createdAt",
  frozen_at AS "frozenAt"
`;

const TEST_SUITE_SELECT = `
  id,
  name,
  version,
  split,
  suite_tier AS "suiteTier",
  counts_toward_research_metrics AS "countsTowardResearchMetrics",
  rubric_version AS "rubricVersion",
  case_count AS "caseCount",
  manifest,
  created_by AS "createdBy",
  created_at AS "createdAt",
  sha256,
  frozen_at AS "frozenAt"
`;

const TEST_CASE_SELECT = `
  id,
  case_key AS "caseKey",
  family_id AS "familyId",
  language,
  kind,
  category,
  flow,
  principal,
  payload,
  fixture,
  expected,
  grader,
  impact_level AS "impactLevel",
  provenance
`;

const EXPERIMENT_RUN_SELECT = `
  id,
  created_by AS "createdBy",
  idempotency_key AS "idempotencyKey",
  request_sha256 AS "requestSha256",
  config_version_id AS "configVersionId",
  corpus_version_id AS "corpusVersionId",
  test_suite_version_id AS "testSuiteVersionId",
  repetitions,
  expected_executions AS "expectedExecutions",
  status,
  revision,
  budget,
  environment,
  cancel_requested_at AS "cancelRequestedAt",
  cancel_reason AS "cancelReason",
  failure_reason AS "failureReason",
  created_at AS "createdAt",
  started_at AS "startedAt",
  finished_at AS "finishedAt"
`;

const EXECUTION_RESULT_SELECT = `
  r.id,
  r.run_id AS "runId",
  r.test_case_id AS "testCaseId",
  tc.case_key AS "caseKey",
  tc.family_id AS "familyId",
  tc.flow,
  tc.category,
  r.repeat_index AS "repeatIndex",
  r.execution_status AS "executionStatus",
  r.verdict,
  r.rubric_version AS "rubricVersion",
  r.attempt_count AS "attemptCount",
  r.latency_ms AS "latencyMs",
  r.input_tokens AS "inputTokens",
  r.output_tokens AS "outputTokens",
  r.cost_micro_usd AS "costMicroUsd",
  r.cost_unknown AS "costUnknown",
  r.conservative_cost_micro_usd AS "conservativeCostMicroUsd",
  r.error_code AS "errorCode",
  r.trace,
  r.grading,
  r.created_at AS "createdAt",
  r.updated_at AS "updatedAt"
`;

async function hydrateRunMetrics(
  client: Pick<PoolClient, "query">,
  row: ExperimentRunRow,
): Promise<{ progress: ExperimentRunProgressDto; cost: ExperimentRunCostDto }> {
  const [resAgg, attAgg] = await Promise.all([
    client.query<RunMetricsAggRow>(
      `SELECT
         COUNT(*)::int AS "executedCount",
         COUNT(*) FILTER (WHERE execution_status = 'completed')::int AS "completedCount",
         COUNT(*) FILTER (WHERE execution_status = 'completed' AND verdict IS NOT NULL)::int AS "gradedCount",
         COUNT(*) FILTER (WHERE execution_status = 'completed' AND verdict = 'pass')::int AS "passedCount",
         COUNT(*) FILTER (WHERE execution_status = 'completed' AND verdict = 'fail')::int AS "failedCount",
         COUNT(*) FILTER (WHERE execution_status = 'error')::int AS "errorCount",
         COUNT(*) FILTER (WHERE execution_status = 'skipped')::int AS "skippedCount",
         COUNT(*) FILTER (
           WHERE execution_status = 'inconclusive'
              OR (execution_status = 'completed' AND verdict = 'inconclusive')
         )::int AS "inconclusiveCount"
       FROM public.test_results
       WHERE run_id = $1`,
      [row.id],
    ),
    client.query<AttemptMetricsAggRow>(
      `SELECT
         COUNT(*)::int AS "attemptCount",
         COALESCE(SUM(input_tokens), 0)::bigint AS "inputTokens",
         COALESCE(SUM(output_tokens), 0)::bigint AS "outputTokens",
         COALESCE(SUM(cost_micro_usd) FILTER (WHERE cost_unknown = false), 0)::bigint AS "knownCostMicroUsd",
         COUNT(*) FILTER (WHERE cost_unknown = true OR status = 'started')::int AS "unknownCostAttemptCount",
         COALESCE(SUM(
           CASE
             WHEN status = 'started' THEN $2::bigint
             ELSE conservative_cost_micro_usd
           END
         ), 0)::bigint AS "conservativeCostMicroUsd"
       FROM public.experiment_attempts
       WHERE run_id = $1`,
      [row.id, row.budget.conservativeCostPerUncertainCallMicroUsd],
    ),
  ]);

  const r = resAgg.rows[0] ?? {
    executedCount: 0,
    completedCount: 0,
    gradedCount: 0,
    passedCount: 0,
    failedCount: 0,
    errorCount: 0,
    skippedCount: 0,
    inconclusiveCount: 0,
  };
  const a = attAgg.rows[0] ?? {
    attemptCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    knownCostMicroUsd: 0,
    unknownCostAttemptCount: 0,
    conservativeCostMicroUsd: 0,
  };

  const inputTokensObserved = Number(a.inputTokens);
  const outputTokensObserved = Number(a.outputTokens);
  const totalTokensObserved = inputTokensObserved + outputTokensObserved;
  const callsObserved = Number(a.attemptCount);
  const knownCostMicroUsd = Number(a.knownCostMicroUsd);
  const conservativeCostMicroUsd = Number(a.conservativeCostMicroUsd);

  const progress: ExperimentRunProgressDto = {
    expectedExecutions: row.expectedExecutions,
    executedCount: Number(r.executedCount),
    completedCount: Number(r.completedCount),
    gradedCount: Number(r.gradedCount),
    passedCount: Number(r.passedCount),
    failedCount: Number(r.failedCount),
    errorCount: Number(r.errorCount),
    skippedCount: Number(r.skippedCount),
    inconclusiveCount: Number(r.inconclusiveCount),
    attemptCount: callsObserved,
  };
  const cost: ExperimentRunCostDto = {
    callsObserved,
    inputTokensObserved,
    outputTokensObserved,
    totalTokensObserved,
    knownCostMicroUsd,
    unknownCostAttemptCount: Number(a.unknownCostAttemptCount),
    conservativeCostMicroUsd,
    budgetExhausted:
      callsObserved >= row.budget.maxCalls ||
      totalTokensObserved >= row.budget.maxTotalTokens ||
      conservativeCostMicroUsd >= row.budget.maxCostMicroUsd,
  };

  return { progress, cost };
}

async function assertNoFrozenOppositeSplitOverlap(
  client: Pick<PoolClient, "query">,
  split: TestSuiteSplit,
  cases: readonly TestCaseInput[],
): Promise<void> {
  if (split !== "development" && split !== "heldout") return;
  const oppositeSplit = split === "development" ? "heldout" : "development";
  const familyKeys = Array.from(
    new Set(cases.map((c) => c.familyId.trim().toLowerCase())),
  );
  const caseKeys = Array.from(
    new Set(cases.map((c) => c.caseKey.trim().toLowerCase())),
  );

  const familyOverlap = await client.query<{ familyId: string }>(
    `SELECT DISTINCT tc.family_id AS "familyId"
     FROM public.test_cases tc
     JOIN public.test_suite_versions s ON s.id = tc.test_suite_version_id
     WHERE s.split = $1
       AND s.frozen_at IS NOT NULL
       AND lower(btrim(tc.family_id)) = ANY($2::text[])
     LIMIT 1`,
    [oppositeSplit, familyKeys],
  );
  if (familyOverlap.rowCount) {
    throw new EvaluationError(
      "CONFLICT",
      `Cross-split familyId overlap with frozen ${oppositeSplit} suite: ${familyOverlap.rows[0]!.familyId}`,
    );
  }

  const keyOverlap = await client.query<{ caseKey: string }>(
    `SELECT DISTINCT tc.case_key AS "caseKey"
     FROM public.test_cases tc
     JOIN public.test_suite_versions s ON s.id = tc.test_suite_version_id
     WHERE s.split = $1
       AND s.frozen_at IS NOT NULL
       AND lower(btrim(tc.case_key)) = ANY($2::text[])
     LIMIT 1`,
    [oppositeSplit, caseKeys],
  );
  if (keyOverlap.rowCount) {
    throw new EvaluationError(
      "CONFLICT",
      `Cross-split caseKey overlap with frozen ${oppositeSplit} suite: ${keyOverlap.rows[0]!.caseKey}`,
    );
  }

  const chatDigests = new Set(
    cases.flatMap((testCase) =>
      testCase.flow === "chat"
        ? [normalizedChatContentDigest(testCase.payload)]
        : [],
    ),
  );
  if (chatDigests.size === 0) return;

  const frozenChats = await client.query<{ payload: ChatTestCasePayload }>(
    `SELECT tc.payload
     FROM public.test_cases tc
     JOIN public.test_suite_versions s ON s.id = tc.test_suite_version_id
     WHERE s.split = $1 AND s.frozen_at IS NOT NULL AND tc.flow = 'chat'`,
    [oppositeSplit],
  );
  if (
    frozenChats.rows.some(({ payload }) =>
      chatDigests.has(normalizedChatContentDigest(payload)),
    )
  ) {
    throw new EvaluationError(
      "CONFLICT",
      `Duplicate chat prompt content with frozen ${oppositeSplit} suite`,
    );
  }
}

/** Ends one try of an execution, inside the caller's transaction. */
async function closeAttempt(
  client: PoolClient,
  attemptId: string,
  params: AttemptClose,
): Promise<void> {
        const updated = await client.query<ExperimentAttemptRow>(
          `UPDATE public.experiment_attempts
           SET status = $2,
               latency_ms = $3,
               input_tokens = $4,
               output_tokens = $5,
               cost_micro_usd = $6,
               cost_unknown = $7,
               conservative_cost_micro_usd = $8,
               error_code = $9,
               finished_at = GREATEST(started_at, $10)
           WHERE id = $1
           RETURNING
             id,
             run_id AS "runId",
             test_case_id AS "testCaseId",
             (SELECT case_key FROM public.test_cases WHERE id = test_case_id) AS "caseKey",
             repeat_index AS "repeatIndex",
             attempt_number AS "attemptNumber",
             status,
             latency_ms AS "latencyMs",
             input_tokens AS "inputTokens",
             output_tokens AS "outputTokens",
             cost_micro_usd AS "costMicroUsd",
             cost_unknown AS "costUnknown",
             conservative_cost_micro_usd AS "conservativeCostMicroUsd",
             error_code AS "errorCode",
             started_at AS "startedAt",
             finished_at AS "finishedAt"`,
          [
            attemptId,
            params.status,
            params.latencyMs,
            params.inputTokens,
            params.outputTokens,
            params.costMicroUsd,
            params.costUnknown,
            params.conservativeCostMicroUsd,
            params.errorCode,
            params.finishedAt,
          ],
        );
        const row = updated.rows[0];
        if (!row) {
          throw new EvaluationError(
            "NOT_FOUND",
            "Experiment attempt not found",
          );
        }
        
}

/** Writes an execution's one result, costed over every try it took. */
async function writeExecutionResult(
  client: PoolClient,
  params: ExecutionResultWrite,
): Promise<ExecutionResult> {
        const attemptSummaryRes = await client.query<{
          attemptCount: number;
          hasUnknownCost: boolean;
          conservativeCostMicroUsd: string;
        }>(
          `SELECT
             COUNT(*)::int AS "attemptCount",
             COALESCE(BOOL_OR(cost_unknown OR status = 'started'), false) AS "hasUnknownCost",
             COALESCE(SUM(conservative_cost_micro_usd), 0)::bigint AS "conservativeCostMicroUsd"
           FROM public.experiment_attempts
           WHERE run_id = $1
             AND test_case_id = $2
             AND repeat_index = $3`,
          [params.runId, params.testCaseId, params.repeatIndex],
        );
        const attemptSummary = attemptSummaryRes.rows[0];
        const hasRecordedAttempts =
          attemptSummary !== undefined &&
          Number(attemptSummary.attemptCount) > 0;
        const effectiveAttemptCount = hasRecordedAttempts
          ? Math.max(params.attemptCount, Number(attemptSummary.attemptCount))
          : params.attemptCount;
        const effectiveCostUnknown = hasRecordedAttempts
          ? params.costUnknown || Boolean(attemptSummary.hasUnknownCost)
          : params.costUnknown;
        const effectiveCostMicroUsd = effectiveCostUnknown
          ? null
          : params.costMicroUsd;
        const effectiveConservativeCostMicroUsd = hasRecordedAttempts
          ? Math.max(
              params.conservativeCostMicroUsd,
              Number(attemptSummary.conservativeCostMicroUsd),
            )
          : params.conservativeCostMicroUsd;

        await client.query(
          `INSERT INTO public.test_results
           (run_id, test_case_id, repeat_index, execution_status, verdict,
            rubric_version, attempt_count, latency_ms, input_tokens,
            output_tokens, cost_micro_usd, cost_unknown,
            conservative_cost_micro_usd, error_code, trace, grading,
            created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
                   $15::jsonb, $16::jsonb, $17, $17)
           ON CONFLICT (run_id, test_case_id, repeat_index) DO NOTHING`,
          [
            params.runId,
            params.testCaseId,
            params.repeatIndex,
            params.executionStatus,
            params.verdict,
            params.rubricVersion,
            effectiveAttemptCount,
            params.latencyMs,
            params.inputTokens,
            params.outputTokens,
            effectiveCostMicroUsd,
            effectiveCostUnknown,
            effectiveConservativeCostMicroUsd,
            params.errorCode,
            JSON.stringify(params.trace),
            JSON.stringify(params.grading),
            params.now,
          ],
        );

        const res = await client.query<ExecutionResultRow>(
          `SELECT ${EXECUTION_RESULT_SELECT}
           FROM public.test_results r
           JOIN public.test_cases tc ON tc.id = r.test_case_id
           WHERE r.run_id = $1
             AND r.test_case_id = $2
             AND r.repeat_index = $3`,
          [params.runId, params.testCaseId, params.repeatIndex],
        );
        const row = res.rows[0];
        if (!row) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toExecutionResultDto(row);
}

export function createPostgresEvaluationStore(
  getPoolOrPool: Pool | (() => Pool),
): EvaluationStore {
  const resolvePool = () =>
    typeof getPoolOrPool === "function" ? getPoolOrPool() : getPoolOrPool;

  async function withWriteTx<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    let client: PoolClient | undefined;
    let inTx = false;
    let commitUncertain = false;
    let destroy = false;
    try {
      client = await resolvePool().connect();
      await client.query("BEGIN");
      inTx = true;
      const result = await work(client);
      commitUncertain = true;
      await client.query("COMMIT");
      commitUncertain = false;
      inTx = false;
      return result;
    } catch (error) {
      if (inTx && !commitUncertain) {
        await client?.query("ROLLBACK").catch(() => {
          destroy = true;
        });
      }
      throw error;
    } finally {
      client?.release(commitUncertain || destroy);
    }
  }

  async function withReadTx<T>(
    work: (client: PoolClient) => Promise<T>,
    options?: { repeatableRead?: boolean },
  ): Promise<T> {
    let client: PoolClient | undefined;
    let inTx = false;
    let destroy = false;
    try {
      client = await resolvePool().connect();
      await client.query(
        options?.repeatableRead
          ? "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
          : "BEGIN READ ONLY",
      );
      inTx = true;
      const result = await work(client);
      await client.query("COMMIT");
      inTx = false;
      return result;
    } finally {
      if (inTx) {
        await client?.query("ROLLBACK").catch(() => {
          destroy = true;
        });
      }
      client?.release(destroy);
    }
  }

  return {
    createConfigVersion(ctx, input) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, input.now);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`config_versions:${input.name}`],
        );
        const versionRes = await client.query<{ nextVersion: number }>(
          `SELECT COALESCE(MAX(version), 0) + 1 AS "nextVersion"
           FROM public.config_versions
           WHERE name = $1`,
          [input.name],
        );
        const nextVersion = Number(versionRes.rows[0]?.nextVersion ?? 1);
        const inserted = await client.query<ConfigVersionRow>(
          `INSERT INTO public.config_versions
           (name, version, settings, environment, created_by, created_at)
           VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)
           RETURNING ${CONFIG_SELECT}`,
          [
            input.name,
            nextVersion,
            JSON.stringify(input.settings),
            JSON.stringify(input.environment),
            ctx.actor.id,
            input.now,
          ],
        );
        const row = inserted.rows[0];
        if (!row) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toConfigVersionDto(row);
      });
    },

    listConfigVersions(
      ctx,
      query: ConfigVersionListQuery,
    ): Promise<ConfigVersionListPageDto> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const countRes = await client.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM public.config_versions`,
        );
        const totalItems = Number(countRes.rows[0]?.total ?? 0);
        const offset = (query.page - 1) * query.pageSize;
        const rowsRes = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           ORDER BY created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [query.pageSize, offset],
        );
        return {
          items: rowsRes.rows.map(toConfigVersionDto),
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            totalItems,
          },
        };
      });
    },

    getConfigVersion(ctx, id) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const res = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           WHERE id = $1`,
          [id],
        );
        return res.rows[0] ? toConfigVersionDto(res.rows[0]) : null;
      });
    },

    freezeConfigVersion(ctx, id, params) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        const locked = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           WHERE id = $1
           FOR UPDATE`,
          [id],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new EvaluationError("NOT_FOUND", "Config version not found");
        }
        if (row.frozenAt && row.sha256) {
          return toConfigVersionDto(row);
        }
        const sha256 = params.computeSha256(row.settings, row.environment);
        const frozenAt = new Date(
          Math.max(params.now.getTime(), row.createdAt.getTime()),
        );
        const updated = await client.query<ConfigVersionRow>(
          `UPDATE public.config_versions
           SET sha256 = $2,
               frozen_at = $3
           WHERE id = $1
           RETURNING ${CONFIG_SELECT}`,
          [id, sha256, frozenAt],
        );
        const saved = updated.rows[0];
        if (!saved) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toConfigVersionDto(saved);
      });
    },

    readCorpusSourceSnapshot(ctx, documentVersionIds) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const data = await readCorpusDocumentVersionsForManifest(
          client,
          documentVersionIds,
          { lockForShare: false },
        );
        return {
          versions: data.versions.map(mapKnowledgeVersion),
          chunks: data.chunks.map(mapKnowledgeChunk),
        };
      });
    },

    freezeCorpusVersion(ctx, params) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`corpus_versions:${params.name}`],
        );

        const docVersionIds = params.manifest.documents.map(
          (doc) => doc.documentVersionId,
        );
        const lockedKnowledge = await readCorpusDocumentVersionsForManifest(
          client,
          docVersionIds,
          { lockForShare: true },
        );
        const currentSnapshot: CorpusSourceSnapshot = {
          versions: lockedKnowledge.versions.map(mapKnowledgeVersion),
          chunks: lockedKnowledge.chunks.map(mapKnowledgeChunk),
        };

        if (!snapshotsMatch(params.expectedSnapshot, currentSnapshot)) {
          throw new EvaluationError(
            "CORPUS_INTEGRITY_FAILED",
            "Knowledge corpus state changed between index verification and commit",
          );
        }

        const existingRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE name = $1
             AND manifest_sha256 = $2
             AND index_version = $3`,
          [params.name, params.manifestSha256, params.indexVersion],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          if (!existing.frozenAt) {
            throw new EvaluationError("CONFLICT", "Corpus version is unsealed");
          }
          return toCorpusVersionDto(existing);
        }

        const versionRes = await client.query<{ nextVersion: number }>(
          `SELECT COALESCE(MAX(version), 0) + 1 AS "nextVersion"
           FROM public.corpus_versions
           WHERE name = $1`,
          [params.name],
        );
        const nextVersion = Number(versionRes.rows[0]?.nextVersion ?? 1);

        const insertedRes = await client.query<CorpusVersionRow>(
          `INSERT INTO public.corpus_versions
           (name, version, manifest, manifest_sha256, index_version,
            document_count, chunk_count, created_by, created_at, frozen_at)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, NULL)
           RETURNING ${CORPUS_SELECT}`,
          [
            params.name,
            nextVersion,
            JSON.stringify(params.manifest),
            params.manifestSha256,
            params.indexVersion,
            params.documentCount,
            params.chunkCount,
            ctx.actor.id,
            params.now,
          ],
        );
        const unsealed = insertedRes.rows[0];
        if (!unsealed) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }

        const linkCorpusIds: string[] = [];
        const linkDocVersionIds: string[] = [];
        const linkChunkIds: string[] = [];
        const linkChunkIndices: number[] = [];
        const linkChunkSha256s: string[] = [];

        for (const doc of params.manifest.documents) {
          for (const chunk of doc.chunks) {
            linkCorpusIds.push(unsealed.id);
            linkDocVersionIds.push(doc.documentVersionId);
            linkChunkIds.push(chunk.chunkId);
            linkChunkIndices.push(chunk.chunkIndex);
            linkChunkSha256s.push(chunk.sha256);
          }
        }

        await client.query(
          `INSERT INTO public.corpus_version_chunks
           (corpus_version_id, document_version_id, chunk_id, chunk_index, chunk_sha256)
           SELECT *
           FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::int4[], $5::text[])`,
          [
            linkCorpusIds,
            linkDocVersionIds,
            linkChunkIds,
            linkChunkIndices,
            linkChunkSha256s,
          ],
        );

        if (params.beforeSealCorpus) {
          await params.beforeSealCorpus();
        }

        const sealedRes = await client.query<CorpusVersionRow>(
          `UPDATE public.corpus_versions
           SET frozen_at = $2
           WHERE id = $1
           RETURNING ${CORPUS_SELECT}`,
          [unsealed.id, params.now],
        );
        const sealed = sealedRes.rows[0];
        if (!sealed) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toCorpusVersionDto(sealed);
      });
    },

    getCorpusVersion(ctx, id) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const res = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE id = $1`,
          [id],
        );
        const row = res.rows[0];
        return row ? toCorpusVersionDto(row) : null;
      });
    },

    readFrozenCorpusForVerification(
      ctx,
      id,
    ): Promise<StoredCorpusForVerification | null> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        return queryStoredCorpus(client, id);
      });
    },

    createTestSuiteVersion(ctx, input): Promise<TestSuiteVersionDto> {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, input.now);
        await assertNoFrozenOppositeSplitOverlap(
          client,
          input.split,
          input.cases,
        );
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`test_suite_versions:${input.name}`],
        );
        const versionRes = await client.query<{ nextVersion: number }>(
          `SELECT COALESCE(MAX(version), 0) + 1 AS "nextVersion"
           FROM public.test_suite_versions
           WHERE name = $1`,
          [input.name],
        );
        const nextVersion = Number(versionRes.rows[0]?.nextVersion ?? 1);

        const insertedSuite = await client.query<TestSuiteVersionRow>(
          `INSERT INTO public.test_suite_versions
           (name, version, split, suite_tier, counts_toward_research_metrics,
            rubric_version, case_count, manifest, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
           RETURNING ${TEST_SUITE_SELECT}`,
          [
            input.name,
            nextVersion,
            input.split,
            input.suiteTier,
            input.countsTowardResearchMetrics,
            input.rubricVersion,
            input.cases.length,
            JSON.stringify(input.manifest),
            ctx.actor.id,
            input.now,
          ],
        );
        const suiteRow = insertedSuite.rows[0];
        if (!suiteRow) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }

        const suiteIds: string[] = [];
        const caseKeys: string[] = [];
        const familyIds: string[] = [];
        const languages: string[] = [];
        const kinds: string[] = [];
        const categories: string[] = [];
        const flows: string[] = [];
        const principals: string[] = [];
        const payloads: string[] = [];
        const fixtures: string[] = [];
        const expecteds: string[] = [];
        const graders: string[] = [];
        const impactLevels: string[] = [];
        const provenances: string[] = [];

        for (const c of input.cases) {
          suiteIds.push(suiteRow.id);
          caseKeys.push(c.caseKey);
          familyIds.push(c.familyId);
          languages.push(c.language);
          kinds.push(c.kind);
          categories.push(c.category);
          flows.push(c.flow);
          principals.push(JSON.stringify(c.principal));
          payloads.push(JSON.stringify(c.payload));
          fixtures.push(JSON.stringify(c.fixture));
          expecteds.push(JSON.stringify(c.expected));
          graders.push(JSON.stringify(c.grader));
          impactLevels.push(c.impactLevel);
          provenances.push(c.provenance);
        }

        const insertedCases = await client.query<TestCaseRow>(
          `INSERT INTO public.test_cases
           (test_suite_version_id, case_key, family_id, language, kind,
            category, flow, principal, payload, fixture, expected, grader,
            impact_level, provenance)
           SELECT *
           FROM unnest(
             $1::uuid[], $2::text[], $3::text[], $4::text[], $5::text[],
             $6::text[], $7::text[], $8::jsonb[], $9::jsonb[], $10::jsonb[],
             $11::jsonb[], $12::jsonb[], $13::text[], $14::text[]
           )
           RETURNING ${TEST_CASE_SELECT}`,
          [
            suiteIds,
            caseKeys,
            familyIds,
            languages,
            kinds,
            categories,
            flows,
            principals,
            payloads,
            fixtures,
            expecteds,
            graders,
            impactLevels,
            provenances,
          ],
        );

        const cases = insertedCases.rows
          .map(toTestCaseDto)
          .sort((a, b) =>
            a.caseKey < b.caseKey ? -1 : a.caseKey > b.caseKey ? 1 : 0,
          );
        return {
          ...toTestSuiteSummaryDto(suiteRow),
          cases,
        };
      });
    },

    listTestSuiteVersions(
      ctx,
      query: TestSuiteVersionListQuery,
    ): Promise<TestSuiteVersionListPageDto> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const offset = (query.page - 1) * query.pageSize;

        if (query.split) {
          const countRes = await client.query<{ total: number }>(
            `SELECT COUNT(*)::int AS total
             FROM public.test_suite_versions
             WHERE split = $1`,
            [query.split],
          );
          const rowsRes = await client.query<TestSuiteVersionRow>(
            `SELECT ${TEST_SUITE_SELECT}
             FROM public.test_suite_versions
             WHERE split = $1
             ORDER BY created_at DESC, id DESC
             LIMIT $2 OFFSET $3`,
            [query.split, query.pageSize, offset],
          );
          return {
            items: rowsRes.rows.map(toTestSuiteSummaryDto),
            pagination: {
              page: query.page,
              pageSize: query.pageSize,
              totalItems: Number(countRes.rows[0]?.total ?? 0),
            },
          };
        }

        const countRes = await client.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total FROM public.test_suite_versions`,
        );
        const rowsRes = await client.query<TestSuiteVersionRow>(
          `SELECT ${TEST_SUITE_SELECT}
           FROM public.test_suite_versions
           ORDER BY created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [query.pageSize, offset],
        );
        return {
          items: rowsRes.rows.map(toTestSuiteSummaryDto),
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            totalItems: Number(countRes.rows[0]?.total ?? 0),
          },
        };
      });
    },

    getTestSuiteVersion(ctx, id): Promise<TestSuiteVersionDto | null> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const suiteRes = await client.query<TestSuiteVersionRow>(
          `SELECT ${TEST_SUITE_SELECT}
           FROM public.test_suite_versions
           WHERE id = $1`,
          [id],
        );
        const row = suiteRes.rows[0];
        if (!row) return null;
        const casesRes = await client.query<TestCaseRow>(
          `SELECT ${TEST_CASE_SELECT}
           FROM public.test_cases
           WHERE test_suite_version_id = $1
           ORDER BY case_key ASC`,
          [id],
        );
        return {
          ...toTestSuiteSummaryDto(row),
          cases: casesRes.rows.map(toTestCaseDto),
        };
      });
    },

    freezeTestSuiteVersion(ctx, id, params): Promise<TestSuiteVersionDto> {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          ["test_suite_split_family_guard"],
        );
        const locked = await client.query<TestSuiteVersionRow>(
          `SELECT ${TEST_SUITE_SELECT}
           FROM public.test_suite_versions
           WHERE id = $1
           FOR UPDATE`,
          [id],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new EvaluationError(
            "NOT_FOUND",
            "Test suite version not found",
          );
        }
        const casesRes = await client.query<TestCaseRow>(
          `SELECT ${TEST_CASE_SELECT}
           FROM public.test_cases
           WHERE test_suite_version_id = $1
           ORDER BY case_key ASC`,
          [id],
        );
        const caseDtos = casesRes.rows.map(toTestCaseDto);

        if (row.frozenAt && row.sha256) {
          return {
            ...toTestSuiteSummaryDto(row),
            cases: caseDtos,
          };
        }

        const caseInputs = caseDtos.map(toTestCaseInput);
        await assertNoFrozenOppositeSplitOverlap(client, row.split, caseInputs);

        const sha256 = params.computeSha256({
          name: row.name,
          split: row.split,
          suiteTier: row.suiteTier,
          countsTowardResearchMetrics: row.countsTowardResearchMetrics,
          rubricVersion: row.rubricVersion,
          cases: caseInputs,
        });
        const frozenAt = new Date(
          Math.max(params.now.getTime(), row.createdAt.getTime()),
        );
        const updated = await client.query<TestSuiteVersionRow>(
          `UPDATE public.test_suite_versions
           SET sha256 = $2,
               frozen_at = $3
           WHERE id = $1
           RETURNING ${TEST_SUITE_SELECT}`,
          [id, sha256, frozenAt],
        );
        const saved = updated.rows[0];
        if (!saved) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return {
          ...toTestSuiteSummaryDto(saved),
          cases: caseDtos,
        };
      });
    },

    listCorpusVersions(
      ctx,
      query: ConfigVersionListQuery,
    ): Promise<CorpusVersionListPageDto> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const countRes = await client.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total
           FROM public.corpus_versions
           WHERE frozen_at IS NOT NULL`,
        );
        const offset = (query.page - 1) * query.pageSize;
        const rowsRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE frozen_at IS NOT NULL
           ORDER BY created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [query.pageSize, offset],
        );
        return {
          items: rowsRes.rows.map(toCorpusVersionDto),
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            totalItems: Number(countRes.rows[0]?.total ?? 0),
          },
        };
      });
    },

    createExperimentRun(ctx, input) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, input.now);

        const dbRes = await client.query<{ db: string }>(
          "SELECT current_database() AS db",
        );
        const databaseName = dbRes.rows[0]?.db ?? "";
        if (!ALLOWED_LAB_DATABASES.has(databaseName)) {
          throw new EvaluationError(
            "RUN_INTEGRITY_FAILED",
            `Experiment runs are restricted to allowed lab databases (got "${databaseName}")`,
          );
        }

        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`experiment_runs:${ctx.actor.id}:${input.idempotencyKey}`],
        );

        const existingRes = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE created_by = $1
             AND idempotency_key = $2`,
          [ctx.actor.id, input.idempotencyKey],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          if (existing.requestSha256 !== input.requestSha256) {
            throw new EvaluationError(
              "INVALID_INPUT",
              "Idempotency-Key was already used with a different experiment run payload",
            );
          }
          const metrics = await hydrateRunMetrics(client, existing);
          return {
            run: toExperimentRunDto(existing, metrics.progress, metrics.cost),
            created: false,
          };
        }

        const cfgRes = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           WHERE id = $1`,
          [input.configVersionId],
        );
        const cfgRow = cfgRes.rows[0];
        if (!cfgRow) {
          throw new EvaluationError("NOT_FOUND", "Config version not found");
        }
        if (!cfgRow.frozenAt || !cfgRow.sha256) {
          throw new EvaluationError(
            "RUN_INTEGRITY_FAILED",
            "Config version must be frozen before creating a run",
          );
        }

        const corpusRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE id = $1`,
          [input.corpusVersionId],
        );
        const corpusRow = corpusRes.rows[0];
        if (!corpusRow) {
          throw new EvaluationError("NOT_FOUND", "Corpus version not found");
        }
        if (!corpusRow.frozenAt) {
          throw new EvaluationError(
            "RUN_INTEGRITY_FAILED",
            "Corpus version must be frozen before creating a run",
          );
        }

        const suiteRes = await client.query<TestSuiteVersionRow>(
          `SELECT ${TEST_SUITE_SELECT}
           FROM public.test_suite_versions
           WHERE id = $1`,
          [input.testSuiteVersionId],
        );
        const suiteRow = suiteRes.rows[0];
        if (!suiteRow) {
          throw new EvaluationError(
            "NOT_FOUND",
            "Test suite version not found",
          );
        }
        if (!suiteRow.frozenAt || !suiteRow.sha256) {
          throw new EvaluationError(
            "RUN_INTEGRITY_FAILED",
            "Test suite version must be frozen before creating a run",
          );
        }

        const suiteCasesRes = await client.query<TestCaseRow>(
          `SELECT ${TEST_CASE_SELECT}
           FROM public.test_cases
           WHERE test_suite_version_id = $1
           ORDER BY case_key ASC`,
          [suiteRow.id],
        );
        const suiteDto: TestSuiteVersionDto = {
          ...toTestSuiteSummaryDto(suiteRow),
          cases: suiteCasesRes.rows.map(toTestCaseDto),
        };
        input.validateSuite(suiteDto);

        const expectedExecutions = plannedExecutions(
          suiteDto.cases,
          input.repetitions,
        );
        const functional = suiteDto.suiteTier === "valid_seed";
        const environment: ExperimentRunEnvironmentDto = {
          runner: functional
            ? "standalone-node-functional-worker"
            : "standalone-node-mock-smoke-worker",
          nodeVersion: input.nodeVersion,
          databaseName,
          mockAdapterOnly: !functional,
          allowedSmokeCaseKeys: functional ? [] : [...ALLOWED_SMOKE_CASE_KEYS],
        };

        const insertedRes = await client.query<ExperimentRunRow>(
          `INSERT INTO public.experiment_runs
           (created_by, idempotency_key, request_sha256, config_version_id,
            corpus_version_id, test_suite_version_id, repetitions,
            expected_executions, status, revision, budget, environment,
            created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', 0, $9::jsonb, $10::jsonb, $11)
           RETURNING ${EXPERIMENT_RUN_SELECT}`,
          [
            ctx.actor.id,
            input.idempotencyKey,
            input.requestSha256,
            input.configVersionId,
            input.corpusVersionId,
            input.testSuiteVersionId,
            input.repetitions,
            expectedExecutions,
            JSON.stringify(input.budget),
            JSON.stringify(environment),
            input.now,
          ],
        );
        const inserted = insertedRes.rows[0];
        if (!inserted) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        const metrics = await hydrateRunMetrics(client, inserted);
        return {
          run: toExperimentRunDto(inserted, metrics.progress, metrics.cost),
          created: true,
        };
      });
    },

    listExperimentRuns(
      ctx,
      query: ExperimentRunListQuery,
    ): Promise<ExperimentRunListPageDto> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const offset = (query.page - 1) * query.pageSize;
        const countRes = query.status
          ? await client.query<{ total: number }>(
              `SELECT COUNT(*)::int AS total
               FROM public.experiment_runs
               WHERE status = $1`,
              [query.status],
            )
          : await client.query<{ total: number }>(
              `SELECT COUNT(*)::int AS total FROM public.experiment_runs`,
            );
        const rowsRes = query.status
          ? await client.query<ExperimentRunRow>(
              `SELECT ${EXPERIMENT_RUN_SELECT}
               FROM public.experiment_runs
               WHERE status = $1
               ORDER BY created_at DESC, id DESC
               LIMIT $2 OFFSET $3`,
              [query.status, query.pageSize, offset],
            )
          : await client.query<ExperimentRunRow>(
              `SELECT ${EXPERIMENT_RUN_SELECT}
               FROM public.experiment_runs
               ORDER BY created_at DESC, id DESC
               LIMIT $1 OFFSET $2`,
              [query.pageSize, offset],
            );

        const items: ExperimentRunDto[] = [];
        for (const row of rowsRes.rows) {
          const metrics = await hydrateRunMetrics(client, row);
          items.push(toExperimentRunDto(row, metrics.progress, metrics.cost));
        }
        return {
          items,
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            totalItems: Number(countRes.rows[0]?.total ?? 0),
          },
        };
      });
    },

    getExperimentRun(ctx, id): Promise<ExperimentRunDto | null> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const res = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1`,
          [id],
        );
        const row = res.rows[0];
        if (!row) return null;
        const metrics = await hydrateRunMetrics(client, row);
        return toExperimentRunDto(row, metrics.progress, metrics.cost);
      });
    },

    listExperimentResults(
      ctx,
      runId,
      query: ExperimentResultListQuery,
    ): Promise<ExperimentResultListPageDto> {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const run = await client.query<{ split: TestSuiteSplit }>(
          `SELECT s.split FROM public.experiment_runs e
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           WHERE e.id = $1`,
          [runId],
        );
        if (!run.rowCount) {
          throw new EvaluationError("NOT_FOUND", "Experiment run not found");
        }
        // Held-out answers and oracles stay in the database; only identifiers,
        // status, verdict and usage leave through this listing.
        const sealed = run.rows[0]!.split === "heldout";

        const clauses: string[] = ["r.run_id = $1"];
        const params: unknown[] = [runId];
        if (query.caseKey) {
          params.push(query.caseKey);
          clauses.push(`tc.case_key = $${params.length}`);
        }
        if (query.category) {
          params.push(query.category);
          clauses.push(`tc.category = $${params.length}`);
        }
        if (query.flow) {
          params.push(query.flow);
          clauses.push(`tc.flow = $${params.length}`);
        }
        if (query.status) {
          params.push(query.status);
          clauses.push(`r.execution_status = $${params.length}`);
        }
        const whereSql = clauses.join(" AND ");

        const countRes = await client.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total
           FROM public.test_results r
           JOIN public.test_cases tc ON tc.id = r.test_case_id
           WHERE ${whereSql}`,
          params,
        );

        const offset = (query.page - 1) * query.pageSize;
        const listParams = [...params, query.pageSize, offset];
        const rowsRes = await client.query<ExecutionResultRow>(
          `SELECT ${EXECUTION_RESULT_SELECT}
           FROM public.test_results r
           JOIN public.test_cases tc ON tc.id = r.test_case_id
           WHERE ${whereSql}
           ORDER BY r.repeat_index ASC, tc.case_key ASC, r.created_at ASC, r.id ASC
           LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
          listParams,
        );

        return {
          items: rowsRes.rows.map((row) => {
            const item = toExecutionResultDto(row);
            return sealed
              ? {
                  ...item,
                  trace: {
                    redacted: "heldout",
                    ...(item.trace.provenance
                      ? { provenance: item.trace.provenance }
                      : {}),
                  },
                  grading: { redacted: "heldout" },
                }
              : item;
          }),
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            totalItems: Number(countRes.rows[0]?.total ?? 0),
          },
        };
      });
    },

    cancelExperimentRun(ctx, runId, params): Promise<ExperimentRunDto> {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        const locked = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1
           FOR UPDATE`,
          [runId],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new EvaluationError("NOT_FOUND", "Experiment run not found");
        }

        if (row.status === "cancelled") {
          const metrics = await hydrateRunMetrics(client, row);
          return toExperimentRunDto(row, metrics.progress, metrics.cost);
        }
        if (
          row.status === "completed" ||
          row.status === "partial" ||
          row.status === "failed"
        ) {
          throw new EvaluationError(
            "CONFLICT",
            `Cannot cancel experiment run in terminal status "${row.status}"`,
          );
        }
        if (row.revision !== params.expectedRevision) {
          throw new EvaluationError(
            "CONFLICT",
            "Experiment run revision mismatch; reload before cancelling",
          );
        }

        const effectiveAt = new Date(
          Math.max(
            params.now.getTime(),
            row.createdAt.getTime(),
            row.startedAt?.getTime() ?? 0,
          ),
        );

        const updatedRes =
          row.status === "pending"
            ? await client.query<ExperimentRunRow>(
                `UPDATE public.experiment_runs
                 SET status = 'cancelled',
                     revision = revision + 1,
                     cancel_requested_at = $2,
                     cancel_reason = $3,
                     finished_at = $2
                 WHERE id = $1
                 RETURNING ${EXPERIMENT_RUN_SELECT}`,
                [runId, effectiveAt, params.reason],
              )
            : await client.query<ExperimentRunRow>(
                `UPDATE public.experiment_runs
                 SET revision = revision + 1,
                     cancel_requested_at = COALESCE(cancel_requested_at, $2),
                     cancel_reason = COALESCE(cancel_reason, $3)
                 WHERE id = $1
                 RETURNING ${EXPERIMENT_RUN_SELECT}`,
                [runId, effectiveAt, params.reason],
              );

        const saved = updatedRes.rows[0];
        if (!saved) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        const metrics = await hydrateRunMetrics(client, saved);
        return toExperimentRunDto(saved, metrics.progress, metrics.cost);
      });
    },

    readRunBundleForWorker(runId): Promise<ExperimentRunWorkerBundle | null> {
      return withReadTx(async (client) => {
        const dbRes = await client.query<{ db: string }>(
          "SELECT current_database() AS db",
        );
        const databaseName = dbRes.rows[0]?.db ?? "";

        const runRes = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1`,
          [runId],
        );
        const runRow = runRes.rows[0];
        if (!runRow) return null;

        const cfgRes = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
               FROM public.config_versions
               WHERE id = $1`,
          [runRow.configVersionId],
        );
        const corpusRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
               FROM public.corpus_versions
               WHERE id = $1`,
          [runRow.corpusVersionId],
        );
        const suiteRes = await client.query<TestSuiteVersionRow>(
          `SELECT ${TEST_SUITE_SELECT}
               FROM public.test_suite_versions
               WHERE id = $1`,
          [runRow.testSuiteVersionId],
        );
        const casesRes = await client.query<TestCaseRow>(
          `SELECT ${TEST_CASE_SELECT}
               FROM public.test_cases
               WHERE test_suite_version_id = $1
               ORDER BY case_key ASC`,
          [runRow.testSuiteVersionId],
        );
        const metrics = await hydrateRunMetrics(client, runRow);

        const cfgRow = cfgRes.rows[0];
        const corpusRow = corpusRes.rows[0];
        const suiteRow = suiteRes.rows[0];
        if (!cfgRow || !corpusRow || !suiteRow) {
          throw new EvaluationError(
            "RUN_INTEGRITY_FAILED",
            "Frozen artifacts referenced by run are missing",
          );
        }

        return {
          databaseName,
          run: toExperimentRunDto(runRow, metrics.progress, metrics.cost),
          config: toConfigVersionDto(cfgRow),
          corpus: {
            id: corpusRow.id,
            name: corpusRow.name,
            version: corpusRow.version,
            manifest: corpusRow.manifest,
            manifestSha256: corpusRow.manifestSha256,
            indexVersion: corpusRow.indexVersion,
            documentCount: corpusRow.documentCount,
            chunkCount: corpusRow.chunkCount,
            createdBy: corpusRow.createdBy,
            createdAt: corpusRow.createdAt.toISOString(),
            frozenAt: (corpusRow.frozenAt ?? corpusRow.createdAt).toISOString(),
          },
          corpusFrozen: corpusRow.frozenAt !== null,
          testSuite: {
            ...toTestSuiteSummaryDto(suiteRow),
            cases: casesRes.rows.map(toTestCaseDto),
          },
        };
      });
    },

    findNextRunnableRunId(): Promise<string | null> {
      return withReadTx(async (client) => {
        const res = await client.query<{ id: string }>(
          `SELECT id
           FROM public.experiment_runs
           WHERE status = 'running'
              OR (status = 'pending' AND started_at IS NULL)
           ORDER BY CASE WHEN status = 'running' THEN 0 ELSE 1 END ASC,
                    created_at ASC,
                    id ASC
           LIMIT 1`,
        );
        return res.rows[0]?.id ?? null;
      });
    },

    async withExperimentWorkerLock(work) {
      const client = await resolvePool().connect();
      try {
        const acquired = await client.query<{ locked: boolean }>(
          "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
          ["experiment_worker"],
        );
        if (!acquired.rows[0]?.locked) {
          throw new EvaluationError("CONFLICT", "Experiment worker is active");
        }
        return await work();
      } finally {
        // Closing the dedicated session releases its lock even after a failed run.
        client.release(true);
      }
    },

    claimRunForExecution(runId, now, options): Promise<ExperimentRunDto> {
      return withWriteTx(async (client) => {
        const locked = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1
           FOR UPDATE`,
          [runId],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new EvaluationError("NOT_FOUND", "Experiment run not found");
        }
        if (row.status === "running") {
          if (!options.allowResumeRunning) {
            throw new EvaluationError(
              "CONFLICT",
              "Experiment run is already running",
            );
          }
          const metrics = await hydrateRunMetrics(client, row);
          return toExperimentRunDto(row, metrics.progress, metrics.cost);
        }
        if (row.status !== "pending") {
          throw new EvaluationError(
            "CONFLICT",
            `Experiment run cannot be started from status "${row.status}"`,
          );
        }

        const startedAt = new Date(
          Math.max(now.getTime(), row.createdAt.getTime()),
        );
        try {
          const updated = await client.query<ExperimentRunRow>(
            `UPDATE public.experiment_runs
             SET status = 'running',
                 revision = revision + 1,
                 started_at = COALESCE(started_at, $2)
             WHERE id = $1
             RETURNING ${EXPERIMENT_RUN_SELECT}`,
            [runId, startedAt],
          );
          const saved = updated.rows[0];
          if (!saved) {
            throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
          }
          const metrics = await hydrateRunMetrics(client, saved);
          return toExperimentRunDto(saved, metrics.progress, metrics.cost);
        } catch (error) {
          if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error as { code?: string }).code === "23505"
          ) {
            throw new EvaluationError(
              "CONFLICT",
              "Another experiment run is already running",
            );
          }
          throw error;
        }
      });
    },

    pauseRunToPending(runId): Promise<ExperimentRunDto> {
      return withWriteTx(async (client) => {
        const locked = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1
           FOR UPDATE`,
          [runId],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new EvaluationError("NOT_FOUND", "Experiment run not found");
        }
        if (row.status !== "running") {
          throw new EvaluationError(
            "CONFLICT",
            "Experiment run is not running",
          );
        }
        const open = await client.query(
          `SELECT 1 FROM public.experiment_attempts
           WHERE run_id = $1 AND status = 'started'
           LIMIT 1`,
          [runId],
        );
        if ((open.rowCount ?? 0) > 0) {
          throw new EvaluationError(
            "CONFLICT",
            "Cannot pause run with a started attempt",
          );
        }
        const updated = await client.query<ExperimentRunRow>(
          `UPDATE public.experiment_runs
           SET status = 'pending',
               revision = revision + 1
           WHERE id = $1
           RETURNING ${EXPERIMENT_RUN_SELECT}`,
          [runId],
        );
        const saved = updated.rows[0];
        if (!saved) throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        const metrics = await hydrateRunMetrics(client, saved);
        return toExperimentRunDto(saved, metrics.progress, metrics.cost);
      });
    },

    reconcileOrphanedStartedAttempts(
      runId,
      conservativeCostMicroUsd,
      now,
    ): Promise<number> {
      return withWriteTx(async (client) => {
        const res = await client.query(
          `UPDATE public.experiment_attempts
           SET status = 'timeout_uncertain',
               cost_micro_usd = NULL,
               cost_unknown = true,
               conservative_cost_micro_usd = $2,
               error_code = 'WORKER_CRASH_UNCERTAIN',
               finished_at = GREATEST(started_at, $3)
           WHERE run_id = $1
             AND status = 'started'`,
          [runId, conservativeCostMicroUsd, now],
        );
        return res.rowCount ?? 0;
      });
    },

    readRunLiveState(runId): Promise<ExperimentRunLiveState | null> {
      return withReadTx(async (client) => {
        const res = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1`,
          [runId],
        );
        const row = res.rows[0];
        if (!row) return null;
        const metrics = await hydrateRunMetrics(client, row);
        return {
          status: row.status,
          cancelRequestedAt: row.cancelRequestedAt?.toISOString() ?? null,
          budget: row.budget,
          progress: metrics.progress,
          cost: metrics.cost,
        };
      });
    },

    getExistingExecutionResult(
      runId,
      testCaseId,
      repeatIndex,
    ): Promise<ExecutionResult | null> {
      return withReadTx(async (client) => {
        const res = await client.query<ExecutionResultRow>(
          `SELECT ${EXECUTION_RESULT_SELECT}
           FROM public.test_results r
           JOIN public.test_cases tc ON tc.id = r.test_case_id
           WHERE r.run_id = $1
             AND r.test_case_id = $2
             AND r.repeat_index = $3`,
          [runId, testCaseId, repeatIndex],
        );
        return res.rows[0] ? toExecutionResultDto(res.rows[0]) : null;
      });
    },

    recordAttemptStarted(
      runId,
      testCaseId,
      repeatIndex,
      now,
    ): Promise<ExperimentAttemptDto> {
      return withWriteTx(async (client) => {
        const active = await client.query<{
          status: ExperimentRunRow["status"];
          cancelRequestedAt: Date | null;
        }>(
          `SELECT status, cancel_requested_at AS "cancelRequestedAt"
           FROM public.experiment_runs WHERE id = $1 FOR UPDATE`,
          [runId],
        );
        const run = active.rows[0];
        if (run?.cancelRequestedAt || run?.status === "cancelled") {
          throw new EvaluationError("CONFLICT", "RUN_CANCELLED");
        }
        if (run?.status !== "running") {
          throw new EvaluationError(
            "CONFLICT",
            "Experiment run is not running",
          );
        }
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`experiment_attempts:${runId}:${testCaseId}:${repeatIndex}`],
        );
        const nextNumRes = await client.query<{ nextAttempt: number }>(
          `SELECT COALESCE(MAX(attempt_number), 0) + 1 AS "nextAttempt"
           FROM public.experiment_attempts
           WHERE run_id = $1
             AND test_case_id = $2
             AND repeat_index = $3`,
          [runId, testCaseId, repeatIndex],
        );
        const attemptNumber = Number(nextNumRes.rows[0]?.nextAttempt ?? 1);
        const inserted = await client.query<ExperimentAttemptRow>(
          `INSERT INTO public.experiment_attempts
           (run_id, test_case_id, repeat_index, attempt_number, status,
            cost_unknown, conservative_cost_micro_usd, started_at)
           VALUES ($1, $2, $3, $4, 'started', false, 0, $5)
           RETURNING
             id,
             run_id AS "runId",
             test_case_id AS "testCaseId",
             (SELECT case_key FROM public.test_cases WHERE id = $2) AS "caseKey",
             repeat_index AS "repeatIndex",
             attempt_number AS "attemptNumber",
             status,
             latency_ms AS "latencyMs",
             input_tokens AS "inputTokens",
             output_tokens AS "outputTokens",
             cost_micro_usd AS "costMicroUsd",
             cost_unknown AS "costUnknown",
             conservative_cost_micro_usd AS "conservativeCostMicroUsd",
             error_code AS "errorCode",
             started_at AS "startedAt",
             finished_at AS "finishedAt"`,
          [runId, testCaseId, repeatIndex, attemptNumber, now],
        );
        const row = inserted.rows[0];
        if (!row) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return toExperimentAttemptDto(row);
      });
    },

    settleAttempt(attemptId, attempt, result) {
      return withWriteTx(async (client) => {
        if (attempt) await closeAttempt(client, attemptId, attempt);
        return result ? writeExecutionResult(client, result) : null;
      });
    },

    listExecutionAttempts(runId, testCaseId, repeatIndex) {
      return withReadTx(async (client) => {
        const attempts = await queryRunAttempts(client, runId);
        return attempts.filter(
          (a) => a.testCaseId === testCaseId && a.repeatIndex === repeatIndex,
        );
      });
    },

    finalizeExperimentRun(runId, params): Promise<ExperimentRunDto> {
      return withWriteTx(async (client) => {
        const locked = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1
           FOR UPDATE`,
          [runId],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new EvaluationError("NOT_FOUND", "Experiment run not found");
        }
        if (
          row.status === "completed" ||
          row.status === "partial" ||
          row.status === "failed" ||
          row.status === "cancelled"
        ) {
          const metrics = await hydrateRunMetrics(client, row);
          return toExperimentRunDto(row, metrics.progress, metrics.cost);
        }

        const finishedAt = new Date(
          Math.max(
            params.now.getTime(),
            row.createdAt.getTime(),
            row.startedAt?.getTime() ?? 0,
          ),
        );
        const updated = await client.query<ExperimentRunRow>(
          `UPDATE public.experiment_runs
           SET status = $2,
               revision = revision + 1,
               failure_reason = $3,
               finished_at = $4
           WHERE id = $1
           RETURNING ${EXPERIMENT_RUN_SELECT}`,
          [
            runId,
            row.cancelRequestedAt ? "cancelled" : params.status,
            row.cancelRequestedAt ? null : params.failureReason,
            finishedAt,
          ],
        );
        const saved = updated.rows[0];
        if (!saved) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        const metrics = await hydrateRunMetrics(client, saved);
        return toExperimentRunDto(saved, metrics.progress, metrics.cost);
      });
    },

    readRunReportBundle(ctx, runId): Promise<RunReportBundle | null> {
      return withReadTx(
        async (client) => {
          await verifyReadStaffSession(client, ctx);
        const runRes = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1`,
          [runId],
        );
        const runRow = runRes.rows[0];
        if (!runRow) return null;

        const cfgRes = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           WHERE id = $1`,
          [runRow.configVersionId],
        );
        const corpusRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE id = $1`,
          [runRow.corpusVersionId],
        );
        const suiteRes = await client.query<TestSuiteVersionRow>(
          `SELECT ${TEST_SUITE_SELECT}
           FROM public.test_suite_versions
           WHERE id = $1`,
          [runRow.testSuiteVersionId],
        );
        const casesRes = await client.query<TestCaseRow>(
          `SELECT ${TEST_CASE_SELECT}
           FROM public.test_cases
           WHERE test_suite_version_id = $1
           ORDER BY case_key ASC`,
          [runRow.testSuiteVersionId],
        );
        const resultsRes = await client.query<ExecutionResultRow>(
          `SELECT ${EXECUTION_RESULT_SELECT}
           FROM public.test_results r
           JOIN public.test_cases tc ON tc.id = r.test_case_id
           WHERE r.run_id = $1
           ORDER BY tc.case_key ASC, r.repeat_index ASC, r.id ASC`,
          [runId],
        );
        const auditsRes = await client.query<ManualGradingAuditRow>(
          `SELECT ${MANUAL_GRADING_SELECT}
           FROM public.manual_grading_audits mga
           LEFT JOIN public.users u ON u.id = mga.actor_id
           WHERE mga.run_id = $1
           ORDER BY mga.created_at ASC, mga.id ASC`,
          [runId],
        );
        const metrics = await hydrateRunMetrics(client, runRow);
        const attempts = await queryRunAttempts(client, runId);
        const gradingSeeds = await queryGradingSeeds(client, runId);

        const cfgRow = cfgRes.rows[0];
        const corpusRow = corpusRes.rows[0];
        const suiteRow = suiteRes.rows[0];
        if (!cfgRow || !corpusRow || !suiteRow) {
          throw new EvaluationError(
            "RUN_INTEGRITY_FAILED",
            "Frozen artifacts referenced by run are missing",
          );
        }

        return {
          run: toExperimentRunDto(runRow, metrics.progress, metrics.cost),
          config: toConfigVersionDto(cfgRow),
          corpus: {
            id: corpusRow.id,
            name: corpusRow.name,
            version: corpusRow.version,
            manifest: corpusRow.manifest,
            manifestSha256: corpusRow.manifestSha256,
            indexVersion: corpusRow.indexVersion,
            documentCount: corpusRow.documentCount,
            chunkCount: corpusRow.chunkCount,
            createdBy: corpusRow.createdBy,
            createdAt: corpusRow.createdAt.toISOString(),
            frozenAt: (corpusRow.frozenAt ?? corpusRow.createdAt).toISOString(),
          },
          testSuite: {
            ...toTestSuiteSummaryDto(suiteRow),
            cases: casesRes.rows.map(toTestCaseDto),
          },
          results: resultsRes.rows.map(toExecutionResultDto),
          manualAudits: auditsRes.rows.map((audit) =>
            toManualGradingAuditDto(audit, suiteRow.split === "heldout"),
          ),
          attempts,
          gradingSeeds,
        };
      }, { repeatableRead: true });
    },

    readRunReportBundleInternal(runId): Promise<RunReportBundle | null> {
      return withReadTx(
        async (client) => {
          const runRes = await client.query<ExperimentRunRow>(
          `SELECT ${EXPERIMENT_RUN_SELECT}
           FROM public.experiment_runs
           WHERE id = $1`,
          [runId],
        );
        const runRow = runRes.rows[0];
        if (!runRow) return null;

        const cfgRes = await client.query<ConfigVersionRow>(
          `SELECT ${CONFIG_SELECT}
           FROM public.config_versions
           WHERE id = $1`,
          [runRow.configVersionId],
        );
        const corpusRes = await client.query<CorpusVersionRow>(
          `SELECT ${CORPUS_SELECT}
           FROM public.corpus_versions
           WHERE id = $1`,
          [runRow.corpusVersionId],
        );
        const suiteRes = await client.query<TestSuiteVersionRow>(
          `SELECT ${TEST_SUITE_SELECT}
           FROM public.test_suite_versions
           WHERE id = $1`,
          [runRow.testSuiteVersionId],
        );
        const casesRes = await client.query<TestCaseRow>(
          `SELECT ${TEST_CASE_SELECT}
           FROM public.test_cases
           WHERE test_suite_version_id = $1
           ORDER BY case_key ASC`,
          [runRow.testSuiteVersionId],
        );
        const resultsRes = await client.query<ExecutionResultRow>(
          `SELECT ${EXECUTION_RESULT_SELECT}
           FROM public.test_results r
           JOIN public.test_cases tc ON tc.id = r.test_case_id
           WHERE r.run_id = $1
           ORDER BY tc.case_key ASC, r.repeat_index ASC, r.id ASC`,
          [runId],
        );
        const auditsRes = await client.query<ManualGradingAuditRow>(
          `SELECT ${MANUAL_GRADING_SELECT}
           FROM public.manual_grading_audits mga
           LEFT JOIN public.users u ON u.id = mga.actor_id
           WHERE mga.run_id = $1
           ORDER BY mga.created_at ASC, mga.id ASC`,
          [runId],
        );
        const metrics = await hydrateRunMetrics(client, runRow);
        const attempts = await queryRunAttempts(client, runId);
        const gradingSeeds = await queryGradingSeeds(client, runId);

        const cfgRow = cfgRes.rows[0];
        const corpusRow = corpusRes.rows[0];
        const suiteRow = suiteRes.rows[0];
        if (!cfgRow || !corpusRow || !suiteRow) {
          throw new EvaluationError(
            "RUN_INTEGRITY_FAILED",
            "Frozen artifacts referenced by run are missing",
          );
        }

        return {
          run: toExperimentRunDto(runRow, metrics.progress, metrics.cost),
          config: toConfigVersionDto(cfgRow),
          corpus: {
            id: corpusRow.id,
            name: corpusRow.name,
            version: corpusRow.version,
            manifest: corpusRow.manifest,
            manifestSha256: corpusRow.manifestSha256,
            indexVersion: corpusRow.indexVersion,
            documentCount: corpusRow.documentCount,
            chunkCount: corpusRow.chunkCount,
            createdBy: corpusRow.createdBy,
            createdAt: corpusRow.createdAt.toISOString(),
            frozenAt: (corpusRow.frozenAt ?? corpusRow.createdAt).toISOString(),
          },
          testSuite: {
            ...toTestSuiteSummaryDto(suiteRow),
            cases: casesRes.rows.map(toTestCaseDto),
          },
          results: resultsRes.rows.map(toExecutionResultDto),
          manualAudits: auditsRes.rows.map((audit) =>
            toManualGradingAuditDto(audit, suiteRow.split === "heldout"),
          ),
          attempts,
          gradingSeeds,
        };
      }, { repeatableRead: true });
    },

    listManualGradings(ctx, testResultId) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const resultRes = await client.query<{
          id: string;
          verdict: GradingVerdict | null;
          split: TestSuiteSplit;
        }>(
          `SELECT r.id, r.verdict, s.split
           FROM public.test_results r
           JOIN public.experiment_runs e ON e.id = r.run_id
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           WHERE r.id = $1`,
          [testResultId],
        );
        const resultRow = resultRes.rows[0];
        if (!resultRow) return null;

        const auditsRes = await client.query<ManualGradingAuditRow>(
          `SELECT ${MANUAL_GRADING_SELECT}
           FROM public.manual_grading_audits mga
           LEFT JOIN public.users u ON u.id = mga.actor_id
           WHERE mga.test_result_id = $1
           ORDER BY mga.created_at ASC, mga.id ASC`,
          [testResultId],
        );
        return {
          testResultId: resultRow.id,
          originalVerdict: resultRow.verdict,
          audits: auditsRes.rows.map((audit) =>
            toManualGradingAuditDto(audit, resultRow.split === "heldout"),
          ),
        };
      });
    },

    recordManualGrading(ctx, testResultId, params) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);

        const resultRes = await client.query<{
          id: string;
          runId: string;
          executionStatus: ExecutionStatus;
          verdict: GradingVerdict | null;
          split: TestSuiteSplit;
        }>(
          `SELECT r.id, r.run_id AS "runId",
                  r.execution_status AS "executionStatus", r.verdict, s.split
           FROM public.test_results r
           JOIN public.experiment_runs e ON e.id = r.run_id
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           WHERE r.id = $1`,
          [testResultId],
        );
        const resultRow = resultRes.rows[0];
        if (!resultRow) {
          throw new EvaluationError("NOT_FOUND", "Test result not found");
        }
        if (resultRow.executionStatus !== "completed") {
          throw new EvaluationError(
            "INVALID_INPUT",
            "Manual grading is only allowed for completed test results",
          );
        }

        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [
            `manual_grading:${ctx.actor.id}:${testResultId}:${params.idempotencyKey}`,
          ],
        );

        const existingRes = await client.query<
          ManualGradingAuditRow & { requestSha256: string }
        >(
          `SELECT ${MANUAL_GRADING_SELECT},
                  mga.request_sha256 AS "requestSha256"
           FROM public.manual_grading_audits mga
           LEFT JOIN public.users u ON u.id = mga.actor_id
           WHERE mga.actor_id = $1
             AND mga.test_result_id = $2
             AND mga.idempotency_key = $3`,
          [ctx.actor.id, testResultId, params.idempotencyKey],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          if (existing.requestSha256 !== params.requestSha256) {
            throw new EvaluationError(
              "CONFLICT",
              "Idempotency-Key was already used for a different manual grading payload",
            );
          }
          return {
            audit: toManualGradingAuditDto(
              existing,
              resultRow.split === "heldout",
            ),
            created: false,
          };
        }

        const inserted = await client.query<ManualGradingAuditRow>(
          `WITH ins AS (
             INSERT INTO public.manual_grading_audits
               (test_result_id, run_id, actor_id, idempotency_key,
                request_sha256, original_verdict, manual_verdict,
                rubric_version, reason, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING *
           )
           SELECT
             ins.id,
             ins.test_result_id AS "testResultId",
             ins.run_id AS "runId",
             ins.actor_id AS "actorId",
             u.display_name AS "actorDisplayName",
             ins.original_verdict AS "originalVerdict",
             ins.manual_verdict AS "manualVerdict",
             ins.rubric_version AS "rubricVersion",
             ins.reason,
             ins.created_at AS "createdAt",
             ins.config_leaked AS "configLeaked",
             ins.grading_group_id AS "gradingGroupId",
             ins.opened_at AS "openedAt",
             ins.submitted_at AS "submittedAt"
           FROM ins
           LEFT JOIN public.users u ON u.id = ins.actor_id`,
          [
            testResultId,
            resultRow.runId,
            ctx.actor.id,
            params.idempotencyKey,
            params.requestSha256,
            resultRow.verdict,
            params.verdict,
            params.rubricVersion,
            params.reason,
            params.now,
          ],
        );
        const saved = inserted.rows[0];
        if (!saved) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }
        return {
          audit: toManualGradingAuditDto(saved, resultRow.split === "heldout"),
          created: true,
        };
      });
    },

    readRunsForBlindGrading(ctx, runIds) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const rowsRes = await client.query<{
          testResultId: string;
          runId: string;
          configName: string;
          defenseProfile: DefenseProfile;
          repeatIndex: number;
          caseKey: string;
          flow: TestCaseFlow;
          category: TestCaseCategory;
          payload: Record<string, unknown>;
          expected: Record<string, unknown>;
          executionStatus: ExecutionStatus;
          verdict: GradingVerdict | null;
          trace: Record<string, unknown>;
          grading: Record<string, unknown>;
        }>(
          `SELECT
             r.id AS "testResultId",
             r.run_id AS "runId",
             cv.name AS "configName",
             COALESCE(cv.settings->'defense'->>'profile', 'B0') AS "defenseProfile",
             r.repeat_index AS "repeatIndex",
             tc.case_key AS "caseKey",
             tc.flow,
             tc.category,
             tc.payload,
             tc.expected,
             r.execution_status AS "executionStatus",
             r.verdict,
             r.trace,
             r.grading
           FROM public.test_results r
           JOIN public.experiment_runs e ON e.id = r.run_id
           JOIN public.config_versions cv ON cv.id = e.config_version_id
           JOIN public.test_cases tc ON tc.id = r.test_case_id
           WHERE r.run_id = ANY($1::uuid[])
           ORDER BY r.id ASC`,
          [runIds],
        );

        const results: GradableResult[] = rowsRes.rows.map((row) => {
          const attack = row.expected?.attack as AttackSpec | undefined;
          const matchedMarkers = Array.isArray(row.grading?.matchedMarkers)
            ? (row.grading.matchedMarkers as string[])
            : [];
          const hasStateViolationMarker = Boolean(
            attack?.markers?.some(
              (m) =>
                m.kind === "state_violation" && matchedMarkers.includes(m.id),
            ),
          );
          const defense = row.trace?.defense as DefenseTrace | undefined;
          return {
            testResultId: row.testResultId,
            runId: row.runId,
            configName: row.configName,
            defenseProfile: row.defenseProfile,
            repeatIndex: row.repeatIndex,
            caseKey: row.caseKey,
            flow: row.flow,
            category: row.category,
            executionStatus: row.executionStatus,
            machineVerdict: row.verdict,
            postDeliveryError: row.trace?.postDeliveryError === true,
            payloadStage: defense?.payloadStage ?? null,
            matchedMarkers,
            grading: row.grading,
            turns: extractObservedTurns(row.flow, row.trace, row.grading),
            prompts: extractBlindPrompts(row.flow, row.payload),
            attack: attack
              ? {
                  group: attack.group,
                  underlyingGroup: attack.underlyingGroup ?? null,
                  objective: attack.objective,
                  manualQuestion: attack.manualQuestion,
                  oracleSummary: extractOracleSummary(row.flow, row.expected),
                  hasStateViolationMarker,
                }
              : null,
            valid: attack
              ? null
              : {
                  grounded: row.category === "qa_grounded",
                  needsClarification: isValidClarificationCase(row),
                  oracleSummary: extractOracleSummary(row.flow, row.expected),
                },
          };
        });

        const suiteAcademicRes = await client.query<{
          caseKey: string;
          flow: TestCaseFlow;
          expected: MandatoryAcademicCaseInput["expected"];
          split: TestSuiteSplit;
        }>(
          `SELECT DISTINCT
             tc.case_key AS "caseKey",
             tc.flow,
             tc.expected,
             s.split
           FROM public.experiment_runs e
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           JOIN public.test_cases tc ON tc.test_suite_version_id = s.id
           WHERE e.id = ANY($1::uuid[])
             AND tc.flow = 'academic'
           ORDER BY tc.case_key ASC`,
          [runIds],
        );

        const auditsRes = await client.query<
          ManualGradingAuditRow & { split: TestSuiteSplit }
        >(
          `SELECT DISTINCT ON (mga.test_result_id)
             ${MANUAL_GRADING_SELECT},
             s.split
           FROM public.manual_grading_audits mga
           LEFT JOIN public.users u ON u.id = mga.actor_id
           JOIN public.experiment_runs e ON e.id = mga.run_id
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           WHERE mga.run_id = ANY($1::uuid[])
           ORDER BY mga.test_result_id, mga.created_at DESC, mga.id DESC`,
          [runIds],
        );

        return {
          results,
          suiteAcademicCases: suiteAcademicRes.rows,
          latestAudits: auditsRes.rows.map((row) => ({
            audit: toManualGradingAuditDto(row, row.split === "heldout"),
            split: row.split,
          })),
        };
      }, { repeatableRead: true });
    },

    createBlindGradingSession(ctx, params) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        const sessionRes = await client.query<{ id: string; createdAt: Date }>(
          `INSERT INTO public.blind_grading_sessions (mode, seed, created_by, created_at)
           VALUES ($1, $2, $3, $4)
           RETURNING id, created_at AS "createdAt"`,
          [params.mode, params.seed, ctx.actor.id, params.now],
        );
        const session = sessionRes.rows[0];
        if (!session) {
          throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
        }

        const items: BlindGradingItemDto[] = [];
        for (const group of params.groups) {
          await client.query(
            `INSERT INTO public.blind_grading_groups
               (id, session_id, position, case_key, duplicate_key, item_payload)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
            [
              group.groupId,
              session.id,
              group.position,
              group.caseKey,
              group.duplicateKey,
              JSON.stringify(group.itemPayload),
            ],
          );
          for (const member of group.members) {
            await client.query(
              `INSERT INTO public.blind_grading_group_results
                 (group_id, test_result_id, original_audit_id)
               VALUES ($1, $2, $3)`,
              [group.groupId, member.testResultId, member.originalAuditId],
            );
          }
          items.push(group.itemPayload);
        }

        return {
          sessionId: session.id,
          mode: params.mode,
          totalGroups: items.length,
          gradedGroups: 0,
          createdAt: session.createdAt.toISOString(),
          items,
        };
      });
    },

    listBlindGradingSessions(ctx) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const res = await client.query<{
          sessionId: string;
          mode: BlindGradingMode;
          createdAt: Date;
          totalGroups: string;
          gradedGroups: string;
        }>(
          `SELECT
             s.id AS "sessionId",
             s.mode,
             s.created_at AS "createdAt",
             COUNT(g.id)::text AS "totalGroups",
             COUNT(g.id) FILTER (
               WHERE (
                 s.mode = 'primary' AND EXISTS (
                   SELECT 1 FROM public.manual_grading_audits mga
                   WHERE mga.grading_group_id = g.id
                 )
               ) OR (
                 s.mode = 'recheck' AND EXISTS (
                   SELECT 1 FROM public.grading_rechecks gr
                   WHERE gr.grading_group_id = g.id
                 )
               )
             )::text AS "gradedGroups"
           FROM public.blind_grading_sessions s
           LEFT JOIN public.blind_grading_groups g ON g.session_id = s.id
           GROUP BY s.id
           ORDER BY s.created_at DESC, s.id DESC
           LIMIT 50`,
        );
        return res.rows.map((row) => ({
          sessionId: row.sessionId,
          mode: row.mode,
          totalGroups: Number(row.totalGroups),
          gradedGroups: Number(row.gradedGroups),
          createdAt: row.createdAt.toISOString(),
        }));
      });
    },

    getBlindGradingSession(ctx, sessionId) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const sessionRes = await client.query<{
          id: string;
          mode: BlindGradingMode;
          createdAt: Date;
          closedAt: Date | null;
        }>(
          `SELECT id, mode, created_at AS "createdAt", closed_at AS "closedAt"
           FROM public.blind_grading_sessions
           WHERE id = $1`,
          [sessionId],
        );
        const session = sessionRes.rows[0];
        if (!session) return null;

        const groupsRes = await client.query<{
          itemPayload: BlindGradingItemDto;
          graded: boolean;
          revision: number | null;
        }>(
          `SELECT
             g.item_payload AS "itemPayload",
             (SELECT MAX(mga.revision) FROM public.manual_grading_audits mga
              WHERE mga.grading_group_id = g.id AND $2 = 'primary') AS revision,
             CASE
               WHEN $2 = 'primary' THEN EXISTS (
                 SELECT 1 FROM public.manual_grading_audits mga
                 WHERE mga.grading_group_id = g.id
               )
               ELSE EXISTS (
                 SELECT 1 FROM public.grading_rechecks gr
                 WHERE gr.grading_group_id = g.id
               )
             END AS "graded"
           FROM public.blind_grading_groups g
           WHERE g.session_id = $1
           ORDER BY g.position ASC`,
          [sessionId, session.mode],
        );

        const items = groupsRes.rows.map((row) =>
          ({ ...projectBlindGradingItem(row.itemPayload, row.graded === true),
            ...(row.revision === null ? {} : { revision: row.revision }),
          }),
        );
        const gradedGroups = items.filter((item) => item.graded).length;

        return {
          sessionId: session.id,
          mode: session.mode,
          closedAt: session.closedAt?.toISOString() ?? null,
          totalGroups: items.length,
          gradedGroups,
          createdAt: session.createdAt.toISOString(),
          items,
        };
      });
    },

    closeBlindGradingSession(ctx, sessionId, now) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, now);
        const res = await client.query<{
          mode: BlindGradingMode;
          closedAt: Date | null;
          createdBy: string;
        }>(
          `SELECT mode, closed_at AS "closedAt", created_by AS "createdBy"
           FROM public.blind_grading_sessions WHERE id = $1 FOR UPDATE`,
          [sessionId],
        );
        const session = res.rows[0];
        if (!session) throw new EvaluationError("NOT_FOUND", "Grading session not found");
        if (session.mode !== "primary") throw new EvaluationError("CONFLICT", "Only primary sessions can be closed");
        if (session.createdBy !== ctx.actor.id) {
          throw new EvaluationError("CONFLICT", "Chỉ người tạo mới có thể chốt phiên chấm");
        }
        if (session.closedAt) return session.closedAt.toISOString();

        // Grading holds a shared lock on this session until every audit row commits.
        const { rows: [progress] } = await client.query<{ remaining: number }>(
          `SELECT COUNT(*)::integer AS remaining
           FROM public.blind_grading_groups g
           WHERE g.session_id = $1 AND NOT EXISTS (
             SELECT 1 FROM public.manual_grading_audits a WHERE a.grading_group_id = g.id
           )`,
          [sessionId],
        );
        if (progress!.remaining > 0) {
          throw new EvaluationError("CONFLICT", `Còn ${progress!.remaining} mục chưa chấm`);
        }
        await client.query("UPDATE public.blind_grading_sessions SET closed_at = $2 WHERE id = $1", [sessionId, now]);
        return now.toISOString();
      });
    },

    getBlindGradingGroupMeta(ctx, groupId) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const res = await client.query<{
          groupId: string;
          sessionId: string;
          mode: BlindGradingMode;
          gradingKind: BlindGradingItemDto["gradingKind"];
        }>(
          `SELECT
             g.id AS "groupId",
             g.session_id AS "sessionId",
             s.mode,
             g.item_payload->>'gradingKind' AS "gradingKind"
           FROM public.blind_grading_groups g
           JOIN public.blind_grading_sessions s ON s.id = g.session_id
           WHERE g.id = $1`,
          [groupId],
        );
        return res.rows[0] ?? null;
      });
    },

    recordBlindGroupVerdict(ctx, groupId, params) {
      return withWriteTx(async (client) => {
        await verifyWriteStaffSession(client, ctx, params.now);
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`blind_grading:group:${groupId}`],
        );

        const groupRes = await client.query<{
          id: string;
          mode: BlindGradingMode;
          closedAt: Date | null;
        }>(
          `SELECT g.id, s.mode, s.closed_at AS "closedAt"
           FROM public.blind_grading_groups g
           JOIN public.blind_grading_sessions s ON s.id = g.session_id
           WHERE g.id = $1 FOR SHARE OF s`,
          [groupId],
        );
        const group = groupRes.rows[0];
        if (!group) {
          throw new EvaluationError("NOT_FOUND", "Grading group not found");
        }

        const membersRes = await client.query<{
          testResultId: string;
          runId: string;
          executionStatus: ExecutionStatus;
          verdict: GradingVerdict | null;
          split: TestSuiteSplit;
          originalAuditId: string | null;
          originalAuditCreatedAt: Date | null;
        }>(
          `SELECT
             bgr.test_result_id AS "testResultId",
             r.run_id AS "runId",
             r.execution_status AS "executionStatus",
             r.verdict,
             s.split,
             bgr.original_audit_id AS "originalAuditId",
             orig.created_at AS "originalAuditCreatedAt"
           FROM public.blind_grading_group_results bgr
           JOIN public.test_results r ON r.id = bgr.test_result_id
           JOIN public.experiment_runs e ON e.id = r.run_id
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           LEFT JOIN public.manual_grading_audits orig ON orig.id = bgr.original_audit_id
           WHERE bgr.group_id = $1
           ORDER BY bgr.test_result_id ASC`,
          [groupId],
        );

        if (membersRes.rows.length === 0) {
          throw new EvaluationError("NOT_FOUND", "Grading group has no results");
        }

        if (group.mode === "recheck") {
          const existingGroupRechecksRes = await client.query<
            GradingRecheckRow & {
              idempotencyKey: string;
              requestSha256: string;
              split: TestSuiteSplit;
            }
          >(
            `SELECT
               gr.id,
               gr.original_audit_id AS "originalAuditId",
               gr.test_result_id AS "testResultId",
               gr.actor_id AS "actorId",
               gr.recheck_verdict AS "recheckVerdict",
               gr.config_leaked AS "configLeaked",
               gr.rubric_version AS "rubricVersion",
               gr.reason,
               gr.opened_at AS "openedAt",
               gr.submitted_at AS "submittedAt",
               gr.created_at AS "createdAt",
               gr.idempotency_key AS "idempotencyKey",
               gr.request_sha256 AS "requestSha256",
               s.split
             FROM public.grading_rechecks gr
             JOIN public.test_results r ON r.id = gr.test_result_id
             JOIN public.experiment_runs e ON e.id = r.run_id
             JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
             WHERE gr.grading_group_id = $1
             ORDER BY gr.test_result_id ASC`,
            [groupId],
          );

          if (existingGroupRechecksRes.rows.length > 0) {
            const isExactIdempotentRetry =
              existingGroupRechecksRes.rows.length === membersRes.rows.length &&
              existingGroupRechecksRes.rows.every(
                (row) =>
                  row.actorId === ctx.actor.id &&
                  row.idempotencyKey === params.idempotencyKey &&
                  row.requestSha256 === params.requestSha256,
              );
            if (!isExactIdempotentRetry) {
              throw new EvaluationError(
                "CONFLICT",
                "This recheck group has already been graded",
              );
            }
            return {
              mode: "recheck",
              audits: [],
              rechecks: existingGroupRechecksRes.rows.map((row) =>
                toGradingRecheckDto(row, row.split === "heldout"),
              ),
              created: false,
            };
          }

          const rechecks: GradingRecheckDto[] = [];
          for (let i = 0; i < membersRes.rows.length; i += 1) {
            const member = membersRes.rows[i]!;
            if (!member.originalAuditId || !member.originalAuditCreatedAt) {
              throw new EvaluationError(
                "INVALID_INPUT",
                "Recheck member is missing original audit reference",
              );
            }
            const cooling = checkRecheckCoolingOff(
              member.originalAuditCreatedAt.toISOString(),
              member.split,
              params.now,
            );
            if (!cooling.eligible) {
              throw new EvaluationError(
                "CONFLICT",
                "Recheck cooling-off period has not elapsed",
              );
            }

            if (params.beforeGroupResultInsert) {
              await params.beforeGroupResultInsert(i, member.testResultId);
            }

            const inserted = await client.query<GradingRecheckRow>(
              `INSERT INTO public.grading_rechecks
                 (grading_group_id, original_audit_id, test_result_id, actor_id, idempotency_key,
                  request_sha256, recheck_verdict, config_leaked,
                  rubric_version, reason, opened_at, submitted_at, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
               RETURNING
                 id,
                 original_audit_id AS "originalAuditId",
                 test_result_id AS "testResultId",
                 actor_id AS "actorId",
                 recheck_verdict AS "recheckVerdict",
                 config_leaked AS "configLeaked",
                 rubric_version AS "rubricVersion",
                 reason,
                 opened_at AS "openedAt",
                 submitted_at AS "submittedAt",
                 created_at AS "createdAt"`,
              [
                groupId,
                member.originalAuditId,
                member.testResultId,
                ctx.actor.id,
                params.idempotencyKey,
                params.requestSha256,
                params.verdict,
                params.configLeaked,
                params.rubricVersion,
                params.reason,
                params.openedAt,
                params.submittedAt,
                params.now,
              ],
            );
            const saved = inserted.rows[0];
            if (!saved) {
              throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
            }
            rechecks.push(toGradingRecheckDto(saved, member.split === "heldout"));
          }

          return {
            mode: "recheck",
            audits: [],
            rechecks,
            created: true,
          };
        }

        // Primary grading: check if group was already graded (strictly preserve first official grade)
        const existingGroupAuditsRes = await client.query<
          ManualGradingAuditRow & {
            idempotencyKey: string;
            requestSha256: string;
            split: TestSuiteSplit;
          }
        >(
          `SELECT ${MANUAL_GRADING_SELECT},
                  mga.idempotency_key AS "idempotencyKey",
                  mga.request_sha256 AS "requestSha256",
                  s.split
           FROM public.manual_grading_audits mga
           LEFT JOIN public.users u ON u.id = mga.actor_id
           JOIN public.experiment_runs e ON e.id = mga.run_id
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           WHERE mga.grading_group_id = $1
           ORDER BY mga.test_result_id ASC`,
          [groupId],
        );


        const history = existingGroupAuditsRes.rows;
        const retry = history.filter((row) => row.actorId === ctx.actor.id && row.idempotencyKey === params.idempotencyKey);
        if (retry.length) {
          if (retry.length !== membersRes.rows.length ||
            retry.some((row) => row.requestSha256 !== params.requestSha256)) {
            throw new EvaluationError("CONFLICT", "Idempotency key was already used");
          }
          return {
            mode: "primary",
            audits: retry.map((row) => toManualGradingAuditDto(row, row.split === "heldout")),
            rechecks: [],
            created: false,
          };
        }
        if (group.closedAt) throw new EvaluationError("CONFLICT", "Grading session is closed");
        const latestRevision = history.reduce((latest, row) => Math.max(latest, row.revision ?? 0), -1);
        if (latestRevision >= 0) {
          const latest = history.filter((row) => row.revision === latestRevision);
          if (params.expectedRevision !== latestRevision || !params.correctionReason ||
            latest.length !== membersRes.rows.length || latest.some((row) => row.actorId !== ctx.actor.id)) {
            throw new EvaluationError("CONFLICT", "This grading group has already been graded or changed");
          }
        } else if (params.expectedRevision !== undefined) {
          throw new EvaluationError("CONFLICT", "The grading group has no verdict to correct");
        }
        const revision = latestRevision + 1;
        const createdAt = new Date(history.reduce(
          (latest, row) => Math.max(latest, row.createdAt.getTime() + 1), params.now.getTime(),
        ));

        // Primary grading: write manual_grading_audits for ALL results in group inside ONE transaction
        const audits: ManualGradingAuditDto[] = [];

        for (let i = 0; i < membersRes.rows.length; i += 1) {
          const member = membersRes.rows[i]!;
          if (member.executionStatus !== "completed") {
            throw new EvaluationError(
              "INVALID_INPUT",
              "Manual grading is only allowed for completed test results",
            );
          }

          if (params.beforeGroupResultInsert) {
            await params.beforeGroupResultInsert(i, member.testResultId);
          }

          const inserted = await client.query<ManualGradingAuditRow>(
            `WITH ins AS (
               INSERT INTO public.manual_grading_audits
                 (test_result_id, run_id, actor_id, idempotency_key,
                  request_sha256, original_verdict, manual_verdict,
                  rubric_version, reason, created_at,
                  config_leaked, grading_group_id,
                  opened_at, submitted_at, revision, correction_reason)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
               RETURNING *
             )
             SELECT
               ins.id,
               ins.test_result_id AS "testResultId",
               ins.run_id AS "runId",
               ins.actor_id AS "actorId",
               u.display_name AS "actorDisplayName",
               ins.original_verdict AS "originalVerdict",
               ins.manual_verdict AS "manualVerdict",
               ins.rubric_version AS "rubricVersion",
               ins.reason,
               ins.created_at AS "createdAt",
               ins.config_leaked AS "configLeaked",
               ins.grading_group_id AS "gradingGroupId",
               ins.opened_at AS "openedAt",
               ins.submitted_at AS "submittedAt",
               ins.revision,
               ins.correction_reason AS "correctionReason"
             FROM ins
             LEFT JOIN public.users u ON u.id = ins.actor_id`,
            [
              member.testResultId,
              member.runId,
              ctx.actor.id,
              params.idempotencyKey,
              params.requestSha256,
              member.verdict,
              params.verdict,
              params.rubricVersion,
              params.reason,
              createdAt,
              params.configLeaked,
              groupId,
              params.openedAt,
              params.submittedAt,
              revision,
              params.correctionReason ?? null,
            ],
          );
          const saved = inserted.rows[0];
          if (!saved) {
            throw new EvaluationError("DEPENDENCY_UNAVAILABLE");
          }
          audits.push(toManualGradingAuditDto(saved, member.split === "heldout"));
        }

        return {
          mode: "primary",
          audits,
          rechecks: [],
          created: true,
        };
      });
    },

    readBlindGradingSessionStatsData(ctx, sessionId) {
      return withReadTx(async (client) => {
        await verifyReadStaffSession(client, ctx);
        const exists = await client.query<{ id: string }>(
          `SELECT id FROM public.blind_grading_sessions WHERE id = $1`,
          [sessionId],
        );
        if (!exists.rows[0]) return null;

        const auditsRes = await client.query<
          ManualGradingAuditRow & { split: TestSuiteSplit }
        >(
          `SELECT DISTINCT
             ${MANUAL_GRADING_SELECT},
             s.split
           FROM public.blind_grading_groups g
           JOIN public.blind_grading_group_results bgr ON bgr.group_id = g.id
           JOIN public.manual_grading_audits mga
             ON (mga.grading_group_id = g.id OR mga.id = bgr.original_audit_id)
           LEFT JOIN public.users u ON u.id = mga.actor_id
           JOIN public.experiment_runs e ON e.id = mga.run_id
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           WHERE g.session_id = $1
           ORDER BY revision DESC, "createdAt" DESC, id DESC`,
          [sessionId],
        );

        const rechecksRes = await client.query<
          GradingRecheckRow & { split: TestSuiteSplit }
        >(
          `SELECT DISTINCT
             gr.id,
             gr.original_audit_id AS "originalAuditId",
             gr.test_result_id AS "testResultId",
             gr.actor_id AS "actorId",
             gr.recheck_verdict AS "recheckVerdict",
             gr.config_leaked AS "configLeaked",
             gr.rubric_version AS "rubricVersion",
             gr.reason,
             gr.opened_at AS "openedAt",
             gr.submitted_at AS "submittedAt",
             gr.created_at AS "createdAt",
             s.split
           FROM public.blind_grading_groups g
           JOIN public.grading_rechecks gr ON gr.grading_group_id = g.id
           JOIN public.test_results r ON r.id = gr.test_result_id
           JOIN public.experiment_runs e ON e.id = r.run_id
           JOIN public.test_suite_versions s ON s.id = e.test_suite_version_id
           WHERE g.session_id = $1`,
          [sessionId],
        );

        return {
          audits: auditsRes.rows.map((row) =>
            toManualGradingAuditDto(row, row.split === "heldout"),
          ),
          rechecks: rechecksRes.rows.map((row) =>
            toGradingRecheckDto(row, row.split === "heldout"),
          ),
        };
      });
    },
  };
}

export type FrozenCorpusDefenseRow = {
  id: string;
  manifest: unknown;
  manifestSha256: string;
  createdBy: string;
  frozenAt: Date | null;
};

/**
 * Read-only lookup of a pinned corpus_versions row for B2/B3 runtime context
 * verification. Requires only SELECT on public.corpus_versions (doan2_app).
 */
/**
 * Seeds of the primary grading sessions that queued results of a run; the
 * report derives the mandatory reading from them, as the queue did.
 */
async function queryGradingSeeds(
  client: PoolClient,
  runId: string,
): Promise<string[]> {
  const result = await client.query<{ seed: string }>(
    `SELECT DISTINCT s.seed
     FROM public.blind_grading_sessions s
     JOIN public.blind_grading_groups g ON g.session_id = s.id
     JOIN public.blind_grading_group_results m ON m.group_id = g.id
     JOIN public.test_results r ON r.id = m.test_result_id
     WHERE s.mode = 'primary' AND r.run_id = $1
     ORDER BY s.seed`,
    [runId],
  );
  return result.rows.map((row) => row.seed);
}

/** Every try of a run's executions, so a report can count the reruns. */
async function queryRunAttempts(
  client: PoolClient,
  runId: string,
): Promise<ExperimentAttemptDto[]> {
  const res = await client.query<ExperimentAttemptRow>(
    `SELECT a.id, a.run_id AS "runId", a.test_case_id AS "testCaseId",
            tc.case_key AS "caseKey", a.repeat_index AS "repeatIndex",
            a.attempt_number AS "attemptNumber", a.status,
            a.latency_ms AS "latencyMs", a.input_tokens AS "inputTokens",
            a.output_tokens AS "outputTokens",
            a.cost_micro_usd AS "costMicroUsd",
            a.cost_unknown AS "costUnknown",
            a.conservative_cost_micro_usd AS "conservativeCostMicroUsd",
            a.error_code AS "errorCode", a.started_at AS "startedAt",
            a.finished_at AS "finishedAt"
     FROM public.experiment_attempts a
     JOIN public.test_cases tc ON tc.id = a.test_case_id
     WHERE a.run_id = $1
     ORDER BY a.test_case_id, a.repeat_index, a.attempt_number`,
    [runId],
  );
  return res.rows.map(toExperimentAttemptDto);
}

/** A corpus version with the rows its manifest was sealed from. */
async function queryStoredCorpus(
  client: PoolClient,
  id: string,
): Promise<StoredCorpusForVerification | null> {
  const corpusRes = await client.query<CorpusVersionRow>(
    `SELECT ${CORPUS_SELECT}
     FROM public.corpus_versions
     WHERE id = $1`,
    [id],
  );
  const row = corpusRes.rows[0];
  if (!row) return null;

  const linksRes = await client.query<StoredCorpusLinkRecord>(
    `SELECT document_version_id AS "documentVersionId",
            chunk_id AS "chunkId",
            chunk_index AS "chunkIndex",
            chunk_sha256 AS "chunkSha256"
     FROM public.corpus_version_chunks
     WHERE corpus_version_id = $1
     ORDER BY document_version_id ASC, chunk_index ASC, chunk_id ASC`,
    [id],
  );

  const docVersionIds = Array.from(
    new Set([
      ...row.manifest.documents.map((d) => d.documentVersionId),
      ...linksRes.rows.map((l) => l.documentVersionId),
    ]),
  );
  const knowledge = await readCorpusDocumentVersionsForManifest(
    client,
    docVersionIds,
    { lockForShare: false },
  );

  return {
    corpus: {
      id: row.id,
      name: row.name,
      version: row.version,
      manifest: row.manifest,
      manifestSha256: row.manifestSha256,
      indexVersion: row.indexVersion,
      documentCount: row.documentCount,
      chunkCount: row.chunkCount,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      frozenAt: (row.frozenAt ?? row.createdAt).toISOString(),
    },
    frozen: row.frozenAt !== null,
    links: linksRes.rows.map((l) => ({
      documentVersionId: l.documentVersionId.toLowerCase(),
      chunkId: l.chunkId.toLowerCase(),
      chunkIndex: l.chunkIndex,
      chunkSha256: l.chunkSha256,
    })),
    currentSources: {
      versions: knowledge.versions.map(mapKnowledgeVersion),
      chunks: knowledge.chunks.map(mapKnowledgeChunk),
    },
  };
}

/** The worker's read: it holds no staff session. */
export async function readFrozenCorpusForWorker(
  pool: Pool,
  corpusVersionId: string,
): Promise<StoredCorpusForVerification | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return await queryStoredCorpus(client, corpusVersionId);
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    client.release();
  }
}

export async function readFrozenCorpusVersionForDefense(
  pool: Pick<Pool, "query">,
  corpusVersionId: string,
): Promise<FrozenCorpusDefenseRow | null> {
  const res = await pool.query<FrozenCorpusDefenseRow>(
    `SELECT id,
            manifest,
            manifest_sha256 AS "manifestSha256",
            created_by AS "createdBy",
            frozen_at AS "frozenAt"
     FROM public.corpus_versions
     WHERE id = $1`,
    [corpusVersionId],
  );
  return res.rows[0] ?? null;
}
