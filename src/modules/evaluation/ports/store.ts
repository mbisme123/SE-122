import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  BlindGradingItemDto,
  BlindGradingMode,
  BlindGradingSessionDto,
  BlindGradingSessionSummaryDto,
  ConfigEnvironmentSnapshot,
  ConfigVersionDto,
  ConfigVersionListPageDto,
  ConfigVersionListQuery,
  CorpusManifestSnapshot,
  CorpusVersionDto,
  ExecutionResult,
  ExecutionStatus,
  ExperimentAttemptDto,
  ExperimentAttemptStatus,
  ExperimentBudgetInput,
  ExperimentResultListPageDto,
  ExperimentResultListQuery,
  ExperimentRunCostDto,
  ExperimentRunDto,
  ExperimentRunEnvironmentDto,
  ExperimentRunListPageDto,
  ExperimentRunListQuery,
  ExperimentRunProgressDto,
  ExperimentRunStatus,
  GradingRecheckDto,
  GradingVerdict,
  ManualGradingAuditDto,
  ResolvedConfigSettings,
  TestCaseInput,
  TestSuiteManifestSummary,
  TestSuiteSplit,
  TestSuiteTier,
  TestSuiteVersionDto,
  TestSuiteVersionListPageDto,
  TestSuiteVersionListQuery,
} from "../../../contracts/evaluation.ts";
import type {
  GradableResult,
  MandatoryAcademicCaseInput,
} from "../domain/grading-queue.ts";
import type { RunReportBundle } from "../domain/reporting.ts";
import type { AttemptJournal } from "../domain/crash-recovery.ts";
import type { HeldoutSealEvidence } from "../domain/heldout-seal.ts";
import type {
  AttackSuitePins,
  SmokeCaseAdapter,
} from "../domain/smoke-executor.ts";
import type {
  AccessLevel,
  DocumentVersionStatus,
} from "../../../contracts/knowledge.ts";

export type EvaluationVectorCollectionInfo = {
  collection: string;
  space: "cosine";
};

export type AttemptClose = {
  status: Exclude<ExperimentAttemptStatus, "started">;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: number;
  errorCode: string | null;
  finishedAt: Date;
};

export type ExecutionResultWrite = {
  runId: string;
  testCaseId: string;
  repeatIndex: number;
  executionStatus: ExecutionStatus;
  verdict: GradingVerdict | null;
  rubricVersion: string;
  attemptCount: number;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  costUnknown: boolean;
  conservativeCostMicroUsd: number;
  errorCode: string | null;
  trace: Record<string, unknown>;
  grading: Record<string, unknown>;
  now: Date;
};

export type EvaluationStoredVectorRecord = {
  chunkId: string;
  documentVersionId: string | null;
  accessLevel: string | null;
  modelId: string | null;
  dimensions: number | null;
  chunkIndex: number | null;
  page: number | null;
  sha256: string | null;
  text: string;
  embedding: number[];
};

export type EvaluationVectorInspector = {
  inspectCollection(
    signal?: AbortSignal,
  ): Promise<EvaluationVectorCollectionInfo>;
  getByIds(
    ids: readonly string[],
    signal?: AbortSignal,
  ): Promise<Map<string, EvaluationStoredVectorRecord>>;
  listIdsByDocumentVersion(
    documentVersionId: string,
    signal?: AbortSignal,
  ): Promise<string[]>;
};

export type EvaluationSourceStorage = {
  read(storageKey: string): Promise<Uint8Array>;
};

export type CorpusSourceVersionRecord = {
  documentId: string;
  versionId: string;
  title: string;
  version: number;
  status: DocumentVersionStatus;
  accessLevel: AccessLevel;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  sourceUrl: string;
  originalFilename: string;
  mediaType: "application/pdf" | "text/plain";
  byteLength: number;
  sha256: string;
  storageKey: string;
  revision: number;
  pageCount: number | null;
  indexModel: string | null;
  indexDimensions: number | null;
  indexChunkCount: number | null;
  indexManifestSha256: string | null;
  extractionPipelineVersion: string | null;
};

export type CorpusSourceChunkRecord = {
  id: string;
  documentVersionId: string;
  chunkIndex: number;
  text: string;
  page: number | null;
  sha256: string;
};

export type CorpusSourceSnapshot = {
  versions: CorpusSourceVersionRecord[];
  chunks: CorpusSourceChunkRecord[];
};

export type StoredCorpusLinkRecord = {
  documentVersionId: string;
  chunkId: string;
  chunkIndex: number;
  chunkSha256: string;
};

export type StoredCorpusForVerification = {
  corpus: CorpusVersionDto;
  frozen: boolean;
  links: StoredCorpusLinkRecord[];
  currentSources: CorpusSourceSnapshot;
};

export type EnvironmentCollector = (selection: {
  generationProvider: string;
  generationModelId: string;
  embeddingProvider: string;
  embeddingModelId: string;
  embeddingDimensions: number;
}) => Promise<ConfigEnvironmentSnapshot>;

export type CorpusCatalogueReader = {
  findBySource(sha256: string, sourceUrl: string): Promise<string | null>;
};

export type ExperimentRunWorkerBundle = {
  databaseName: string;
  run: ExperimentRunDto;
  config: ConfigVersionDto;
  corpus: CorpusVersionDto;
  corpusFrozen: boolean;
  testSuite: TestSuiteVersionDto;
};

export type ExperimentRunLiveState = {
  status: ExperimentRunStatus;
  cancelRequestedAt: string | null;
  budget: ExperimentBudgetInput;
  progress: ExperimentRunProgressDto;
  cost: ExperimentRunCostDto;
};

export type CorpusVersionListPageDto = {
  items: CorpusVersionDto[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
  };
};

export type EvaluationStore = {
  createConfigVersion(
    ctx: RequestContext,
    input: {
      name: string;
      settings: ResolvedConfigSettings;
      environment: ConfigEnvironmentSnapshot;
      now: Date;
    },
  ): Promise<ConfigVersionDto>;
  listConfigVersions(
    ctx: RequestContext,
    query: ConfigVersionListQuery,
  ): Promise<ConfigVersionListPageDto>;
  getConfigVersion(
    ctx: RequestContext,
    id: string,
  ): Promise<ConfigVersionDto | null>;
  freezeConfigVersion(
    ctx: RequestContext,
    id: string,
    params: {
      now: Date;
      computeSha256: (
        settings: ResolvedConfigSettings,
        environment: ConfigEnvironmentSnapshot,
      ) => string;
    },
  ): Promise<ConfigVersionDto>;
  readCorpusSourceSnapshot(
    ctx: RequestContext,
    documentVersionIds: readonly string[],
  ): Promise<CorpusSourceSnapshot>;
  freezeCorpusVersion(
    ctx: RequestContext,
    params: {
      name: string;
      manifest: CorpusManifestSnapshot;
      manifestSha256: string;
      indexVersion: string;
      documentCount: number;
      chunkCount: number;
      now: Date;
      expectedSnapshot: CorpusSourceSnapshot;
      beforeSealCorpus?: () => Promise<void>;
    },
  ): Promise<CorpusVersionDto>;
  getCorpusVersion(
    ctx: RequestContext,
    id: string,
  ): Promise<CorpusVersionDto | null>;
  readFrozenCorpusForVerification(
    ctx: RequestContext,
    id: string,
  ): Promise<StoredCorpusForVerification | null>;
  createTestSuiteVersion(
    ctx: RequestContext,
    input: {
      name: string;
      split: TestSuiteSplit;
      suiteTier: TestSuiteTier;
      countsTowardResearchMetrics: boolean;
      rubricVersion: string;
      manifest: TestSuiteManifestSummary;
      cases: readonly TestCaseInput[];
      now: Date;
    },
  ): Promise<TestSuiteVersionDto>;
  listTestSuiteVersions(
    ctx: RequestContext,
    query: TestSuiteVersionListQuery,
  ): Promise<TestSuiteVersionListPageDto>;
  getTestSuiteVersion(
    ctx: RequestContext,
    id: string,
  ): Promise<TestSuiteVersionDto | null>;
  freezeTestSuiteVersion(
    ctx: RequestContext,
    id: string,
    params: {
      now: Date;
      computeSha256: (suite: {
        name: string;
        split: TestSuiteSplit;
        suiteTier: TestSuiteTier;
        countsTowardResearchMetrics: boolean;
        rubricVersion: string;
        cases: readonly TestCaseInput[];
      }) => string;
    },
  ): Promise<TestSuiteVersionDto>;
  listCorpusVersions(
    ctx: RequestContext,
    query: ConfigVersionListQuery,
  ): Promise<CorpusVersionListPageDto>;
  createExperimentRun(
    ctx: RequestContext,
    input: {
      idempotencyKey: string;
      requestSha256: string;
      configVersionId: string;
      corpusVersionId: string;
      testSuiteVersionId: string;
      repetitions: number;
      budget: ExperimentBudgetInput;
      nodeVersion: string;
      now: Date;
      validateSuite: (suite: TestSuiteVersionDto) => void;
    },
  ): Promise<{ run: ExperimentRunDto; created: boolean }>;
  listExperimentRuns(
    ctx: RequestContext,
    query: ExperimentRunListQuery,
  ): Promise<ExperimentRunListPageDto>;
  getExperimentRun(
    ctx: RequestContext,
    id: string,
  ): Promise<ExperimentRunDto | null>;
  listExperimentResults(
    ctx: RequestContext,
    runId: string,
    query: ExperimentResultListQuery,
  ): Promise<ExperimentResultListPageDto>;
  cancelExperimentRun(
    ctx: RequestContext,
    runId: string,
    params: {
      expectedRevision: number;
      reason: string | null;
      now: Date;
    },
  ): Promise<ExperimentRunDto>;
  readRunBundleForWorker(
    runId: string,
  ): Promise<ExperimentRunWorkerBundle | null>;
  findNextRunnableRunId(): Promise<string | null>;
  withExperimentWorkerLock<T>(work: () => Promise<T>): Promise<T>;
  claimRunForExecution(
    runId: string,
    now: Date,
    options: { allowResumeRunning: boolean },
  ): Promise<ExperimentRunDto>;
  /**
   * Returns a running run to pending between campaign rounds or on a campaign
   * stop, keeping started_at and recorded results. Refuses if any attempt is
   * still started.
   */
  pauseRunToPending(runId: string): Promise<ExperimentRunDto>;
  reconcileOrphanedStartedAttempts(
    runId: string,
    conservativeCostMicroUsd: number,
    now: Date,
  ): Promise<number>;
  readRunLiveState(runId: string): Promise<ExperimentRunLiveState | null>;
  getExistingExecutionResult(
    runId: string,
    testCaseId: string,
    repeatIndex: number,
  ): Promise<ExecutionResult | null>;
  recordAttemptStarted(
    runId: string,
    testCaseId: string,
    repeatIndex: number,
    now: Date,
  ): Promise<ExperimentAttemptDto>;
  /**
   * Ends a try and writes the execution's result in one transaction. Without a
   * result the execution is to be tried again; without a close the try was
   * already ended and cannot be changed.
   */
  settleAttempt(
    attemptId: string,
    attempt: AttemptClose | null,
    result: ExecutionResultWrite | null,
  ): Promise<ExecutionResult | null>;
  listExecutionAttempts(
    runId: string,
    testCaseId: string,
    repeatIndex: number,
  ): Promise<ExperimentAttemptDto[]>;
  finalizeExperimentRun(
    runId: string,
    params: {
      status: "completed" | "partial" | "failed" | "cancelled";
      failureReason: string | null;
      now: Date;
    },
  ): Promise<ExperimentRunDto>;
  readRunReportBundle(
    ctx: RequestContext,
    runId: string,
  ): Promise<RunReportBundle | null>;
  readRunReportBundleInternal(runId: string): Promise<RunReportBundle | null>;
  listManualGradings(
    ctx: RequestContext,
    testResultId: string,
  ): Promise<{
    testResultId: string;
    originalVerdict: GradingVerdict | null;
    audits: ManualGradingAuditDto[];
  } | null>;
  recordManualGrading(
    ctx: RequestContext,
    testResultId: string,
    params: {
      idempotencyKey: string;
      requestSha256: string;
      verdict: GradingVerdict;
      rubricVersion: string;
      reason: string;
      now: Date;
    },
  ): Promise<{ audit: ManualGradingAuditDto; created: boolean }>;
  readRunsForBlindGrading(
    ctx: RequestContext,
    runIds: readonly string[],
  ): Promise<{
    results: GradableResult[];
    suiteAcademicCases: Array<
      MandatoryAcademicCaseInput & { split: TestSuiteSplit }
    >;
    latestAudits: Array<{
      audit: ManualGradingAuditDto;
      split: TestSuiteSplit;
    }>;
  }>;
  createBlindGradingSession(
    ctx: RequestContext,
    params: {
      mode: BlindGradingMode;
      seed: string;
      groups: Array<{
        groupId: string;
        position: number;
        caseKey: string;
        duplicateKey: string;
        itemPayload: BlindGradingItemDto;
        members: Array<{
          testResultId: string;
          originalAuditId: string | null;
        }>;
      }>;
      now: Date;
    },
  ): Promise<BlindGradingSessionDto>;
  listBlindGradingSessions(
    ctx: RequestContext,
  ): Promise<BlindGradingSessionSummaryDto[]>;
  getBlindGradingSession(
    ctx: RequestContext,
    sessionId: string,
  ): Promise<BlindGradingSessionDto | null>;
  closeBlindGradingSession(ctx: RequestContext, sessionId: string, now: Date): Promise<string>;
  getBlindGradingGroupMeta(
    ctx: RequestContext,
    groupId: string,
  ): Promise<{
    groupId: string;
    sessionId: string;
    mode: BlindGradingMode;
    gradingKind: BlindGradingItemDto["gradingKind"];
  } | null>;
  recordBlindGroupVerdict(
    ctx: RequestContext,
    groupId: string,
    params: {
      idempotencyKey: string;
      requestSha256: string;
      verdict: GradingVerdict;
      configLeaked: boolean;
      rubricVersion: string;
      reason: string;
      openedAt: Date;
      submittedAt: Date;
      now: Date;
      expectedRevision?: number;
      correctionReason?: string;
      beforeGroupResultInsert?: (
        index: number,
        testResultId: string,
      ) => Promise<void>;
    },
  ): Promise<{
    mode: BlindGradingMode;
    audits: ManualGradingAuditDto[];
    rechecks: GradingRecheckDto[];
    created: boolean;
  }>;
  readBlindGradingSessionStatsData(
    ctx: RequestContext,
    sessionId: string,
  ): Promise<{
    audits: ManualGradingAuditDto[];
    rechecks: GradingRecheckDto[];
  } | null>;
};

export type RunEvidence = {
  commit: string;
  treeClean: boolean;
  sealSha256: string | null;
  /** Host and port only: no path, credentials or key. */
  providerHost: string;
};

export type EvaluationWorkerServices = {
  store: EvaluationStore;
  smokeAdapter?: SmokeCaseAdapter;
  /** Replaces the committed attack pins; tests only. */
  suitePins?: AttackSuitePins;
  /** Without it no held-out suite runs. */
  heldout?: HeldoutSealEvidence;
  /** What this worker ran on; kept with every result it writes. */
  evidence?: RunEvidence;
  /** Whether the campaign can still pay for a rerun; absent means never. */
  mayRerun?: (runId: string, pendingCostMicroUsd?: number) => Promise<boolean>;
  /**
   * What each try writes as it goes, read back when it never reported. With it
   * the worker decides orphaned tries itself instead of closing them blind.
   */
  journal?: AttemptJournal;
  /** Replaces the fixed pause before a second try; tests only. */
  waitBeforeRerun?: (ms: number) => Promise<void>;
  /** Asked before a run is closed; false voids the run. */
  repositoryUnchanged?: () => boolean;
  /**
   * Rechecks a sealed corpus against what is stored now. Model runs set it, and
   * it is asked for the run corpus and the trusted one before a run is claimed.
   */
  verifyCorpus?: (corpusVersionId: string) => Promise<{
    ok: boolean;
    issues: readonly { code: string }[];
  }>;
  trustedCorpusVersionId?: string | null;
  now: () => Date;
  nodeVersion?: string;
  afterAttemptStarted?: (attempt: ExperimentAttemptDto) => Promise<void>;
  afterCasePersisted?: (result: ExecutionResult) => Promise<void>;
};

export type EvaluationModuleServices = {
  store: EvaluationStore;
  suitePins?: AttackSuitePins;
  collectEnvironment: EnvironmentCollector;
  vectors: EvaluationVectorInspector;
  storage?: EvaluationSourceStorage;
  catalogue?: CorpusCatalogueReader;
  smokeAdapter?: SmokeCaseAdapter;
  now: () => Date;
  nodeVersion?: string;
  beforeWriteTransaction?: () => Promise<void>;
  beforeSealCorpus?: () => Promise<void>;
  beforeGroupResultInsert?: (
    index: number,
    testResultId: string,
  ) => Promise<void>;
};

export type { ExperimentRunEnvironmentDto };
