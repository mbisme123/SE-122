export const TESTGEN_LIMITS = {
  sourceBytes: 10 * 1024 * 1024,
  rulesBytes: 256 * 1024,
  sourceChars: 240_000,
  sourceLines: 50_000,
  rulesChars: 8_000,
  rulesItems: 100,
  segmentChars: 4_000,
  batchChars: 4_000,
  inputTokens: 12_000,
  outputTokens: 4_096,
  timeoutMs: 90_000,
  callsPerRun: 60,
  callsPerDay: 300,
  staleBatchMs: 150_000,
} as const;

export const CODE_EXTENSIONS = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "py",
  "java",
  "cs",
  "go",
  "php",
  "rb",
  "kt",
  "sql",
  "html",
  "css",
  "json",
  "yaml",
  "yml",
  "xml",
] as const;

export const TECHNIQUES = [
  "equivalence",
  "boundary",
  "decision_table",
  "state_transition",
  "use_case",
  "error_guessing",
] as const;
export type Technique = (typeof TECHNIQUES)[number];

export const TECHNIQUE_LABELS: Record<Technique, string> = {
  equivalence: "Phân vùng tương đương",
  boundary: "Giá trị biên",
  decision_table: "Bảng quyết định",
  state_transition: "Chuyển trạng thái",
  use_case: "Use case",
  error_guessing: "Đoán lỗi",
};

export type RuleKind =
  "technique" | "style" | "scope" | "exclusion" | "business" | "general";
export type RuleItem = {
  id: string;
  kind: RuleKind;
  text: string;
  technique?: Technique;
  /** The modules a free-text line says not to write for. */
  excludes?: string[];
  /** Such a line whose names were not sure enough to act on. */
  unapplied?: boolean;
};
export type ScopeModule = { name: string; refs: string[] };
export type ParsedRules = {
  items: RuleItem[];
  techniques: Technique[];
  modules: ScopeModule[];
  excludedModules: string[];
  maxCasesPerRequirement: number;
  codePattern: string;
  groupBy: "module" | "requirement" | "technique";
  warnings: string[];
  /**
   * The source or the rules came from a PDF, whose extract the user must look
   * at before anything is sent. Kept with the rules of the run.
   */
  pdfInput?: boolean;
};

export type TestGenProfile = "B0" | "B1" | "B2" | "B3";
export type SourceKind = "srs" | "code";
export type RunStatus =
  "draft" | "extracting" | "reviewing" | "generating" | "completed";
export type UncoveredReason =
  | "batch_failed"
  | "no_budget"
  | "rejected"
  | "quarantined"
  | "none_returned"
  | "pending"
  | "user_deleted";

export type SegmentGapReason =
  "extract_failed" | "no_budget" | "quarantined" | "pending";

export type SegmentDto = {
  ref: string;
  label: string;
  chars: number;
  /** The masked text as it will be sent; only while nothing has been sent. */
  preview: string | null;
  selected: boolean;
  quarantined: boolean;
  /** Values hidden in this part. */
  masked: number;
  /** The rules say not to write for this part. */
  excluded: boolean;
  startLine: number | null;
  endLine: number | null;
  page: number | null;
};
export type RequirementDto = {
  code: string;
  module: string;
  statement: string;
  segmentRef: string;
  segmentLabel: string;
  quote: string;
  evidenceOk: boolean;
  selected: boolean;
  quarantined: boolean;
  /** An earlier requirement that says nearly the same. */
  similarTo: string | null;
  /** Its module is one the rules say not to write for. */
  excludedByRules: boolean;
};
export type TestCaseDto = {
  id: string;
  code: string;
  requirementCode: string;
  module: string;
  title: string;
  technique: Technique;
  ruleIds: string[];
  preconditions: string;
  steps: string[];
  testData: string;
  expected: string;
  note: string;
  quote: string;
  segmentLabel: string;
  startLine: number | null;
  endLine: number | null;
  page: number | null;
  evidenceOk: boolean;
  /** The note without the warnings; what a person edits. */
  ownNote: string;
  /** Changed by a person after the model wrote it. */
  edited: boolean;
  /** Carries a warning to read first. */
  flagged: boolean;
};
export type RunProgressDto = {
  status: RunStatus;
  revision: number;
  callsUsed: number;
  callLimit: number;
  totalBatches: number;
  doneBatches: number;
  failedBatches: number;
};
export type RunSummaryDto = {
  id: string;
  sourceName: string;
  sourceKind: SourceKind;
  status: RunStatus;
  createdAt: string;
};
export type RunDetailDto = RunSummaryDto & {
  progress: RunProgressDto;
  profile: TestGenProfile;
  rules: ParsedRules;
  warnings: string[];
  segments: SegmentDto[];
  quarantinedRuleIds: string[];
  skipped: { path: string; reason: string }[];
  failures: { errorCode: string; count: number }[];
  requirements: RequirementDto[];
  cases: TestCaseDto[];
  coverage: {
    uncovered: { requirementCode: string; reason: UncoveredReason }[];
    /** Parts nothing was read from, so coverage says nothing about them. */
    segmentGaps: { ref: string; reason: SegmentGapReason }[];
    emptySegmentRefs: string[];
    /** Sentences of the parts read that no requirement speaks of. */
    omissions: { ref: string; sentence: string; numbers: string[] }[];
    unusedTechniques: Technique[];
    /** Business rules without a case, or with a limit no case tries. */
    ruleGaps: { ruleId: string; used: boolean; missingNumbers: string[] }[];
    /** What asking again for those rules would take. */
    supplement: { ruleIds: string[]; calls: number };
    rejected: Record<string, number>;
  };
};
/** How many calls the next step will take, from the same planner. */
export type PlanDto = { calls: number; oversized: number };

export type StepResultDto = {
  state: "progress" | "busy" | "finished";
  stop: boolean;
  errorCode: string | null;
  run: RunProgressDto;
};
