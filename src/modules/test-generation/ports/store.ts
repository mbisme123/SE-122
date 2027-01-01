import type {
  ParsedRules,
  RunStatus,
  RunSummaryDto,
  SourceKind,
  Technique,
  TestGenProfile,
} from "../../../contracts/test-generation.ts";
import type {
  AcceptedCase,
  AcceptedRequirement,
  Rejected,
} from "../domain/results.ts";
import type { Segment } from "../domain/segments.ts";

export type BatchStage = "extract" | "generate";
export type BatchStatus = "pending" | "running" | "done" | "failed" | "split";

export type StoredSegment = Segment & {
  sha256: string;
  selected: boolean;
  quarantined: boolean;
};
export type StoredRequirement = AcceptedRequirement & {
  code: string;
  selected: boolean;
  quarantined: boolean;
};
export type StoredCase = Omit<AcceptedCase, "ownNote"> & {
  id: string;
  /** null: written before the warnings were kept apart from the note. */
  ownNote: string | null;
  /** 0 for the first generation; cases asked for later count up. */
  addedRound: number;
  /** The technique the code was numbered by, once a person changed it. */
  firstTechnique: Technique | null;
  edited: boolean;
  /** Deleted by a person; kept so that no other code moves. */
  removed: boolean;
};
export type StoredBatch = {
  stage: BatchStage;
  status: BatchStatus;
  items: string[];
  errorCode: string | null;
  /** Requirements whose every returned case was rejected. */
  rejectedCodes: string[];
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
};
export type NewRun = {
  ownerId: string;
  sourceKind: SourceKind;
  sourceName: string;
  sourceSha256: string;
  rulesSha256: string;
  rules: ParsedRules;
  warnings: string[];
  skipped: { path: string; reason: string }[];
  quarantinedRuleIds: string[];
  profile: TestGenProfile;
  modelId: string;
  callLimit: number;
  segments: StoredSegment[];
  now: Date;
};
export type StoredRun = Omit<NewRun, "now"> & {
  id: string;
  status: RunStatus;
  revision: number;
  callsUsed: number;
  inputTokens: number;
  outputTokens: number;
  rejected: Rejected;
  createdAt: Date;
  batches: StoredBatch[];
  requirements: StoredRequirement[];
  cases: StoredCase[];
};
export type ClaimedBatch = {
  id: string;
  stage: BatchStage;
  items: string[];
  attempt: number;
};
export type Claim =
  | { state: "claimed"; batch: ClaimedBatch }
  | { state: "busy" }
  | { state: "finished"; exhausted?: "call_limit" | "total_limit" };
export type BatchOutcome = {
  inputTokens: number;
  outputTokens: number;
  rejected: Rejected;
  requirements: (AcceptedRequirement & { selected: boolean })[];
  cases: AcceptedCase[];
  rejectedCodes: string[];
};

type Target = { ownerId: string; runId: string; expectedRevision: number };

export type TestGenerationStore = {
  createRun(input: NewRun): Promise<string>;
  getRun(ownerId: string, runId: string): Promise<StoredRun | null>;
  listRuns(ownerId: string): Promise<RunSummaryDto[]>;
  deleteRun(ownerId: string, runId: string): Promise<boolean>;
  startExtraction(
    input: Target & {
      selectedRefs: string[];
      batches: string[][];
      /** Too large to send: recorded as failed, never claimed. */
      oversized?: string[][];
      now: Date;
    },
  ): Promise<void>;
  saveReview(
    input: Target & {
      items: {
        code: string;
        module: string;
        statement: string;
        selected: boolean;
      }[];
      now: Date;
    },
  ): Promise<void>;
  startGeneration(
    input: Target & {
      batches: string[][];
      oversized?: string[][];
      quarantinedCodes: string[];
      now: Date;
    },
  ): Promise<void>;
  /** Queues extra batches for a finished run; see planSupplement. */
  startSupplement(
    input: Target & {
      batches: string[][];
      oversized?: string[][];
      now: Date;
    },
  ): Promise<void>;
  claimBatch(input: {
    ownerId: string;
    runId: string;
    now: Date;
    dailyLimit: number;
    totalLimit: number | null;
  }): Promise<Claim>;
  /** false: the batch was taken over, so this answer is dropped. */
  completeBatch(input: {
    batchId: string;
    attempt: number;
    outcome: BatchOutcome;
    now: Date;
  }): Promise<boolean>;
  failBatch(input: {
    batchId: string;
    attempt: number;
    errorCode: string;
    split?: [string[], string[]];
    now: Date;
  }): Promise<boolean>;
  editCase(
    input: Target & {
      caseId: string;
      fields: Pick<
        AcceptedCase,
        | "title"
        | "technique"
        | "preconditions"
        | "steps"
        | "testData"
        | "expected"
        | "note"
        | "ownNote"
      >;
      now: Date;
    },
  ): Promise<void>;
  removeCase(input: Target & { caseId: string; now: Date }): Promise<void>;
  /**
   * Queues failed batches again and, when generating, new batches for the
   * requirements a finished batch left without a test case.
   */
  retryFailed(
    input: Target & {
      group(codes: readonly string[]): string[][];
      now: Date;
    },
  ): Promise<void>;
};
