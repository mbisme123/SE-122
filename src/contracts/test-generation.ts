export const TESTGEN_LIMITS = {
  sourceBytes: 10 * 1024 * 1024,
  rulesBytes: 256 * 1024,
  sourceChars: 240_000,
  sourceLines: 50_000,
  rulesChars: 8_000,
  rulesItems: 100,
  segmentChars: 4_000,
  batchChars: 8_000,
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
  | "pending";

/** Same greedy packing as the server, which the page uses for its estimate. */
export function estimateExtractionCalls(sizes: readonly number[]): number {
  let calls = 0;
  let chars = 0;
  for (const size of sizes) {
    if (!calls || chars + size > TESTGEN_LIMITS.batchChars) {
      calls++;
      chars = 0;
    }
    chars += size;
  }
  return calls;
}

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
};
export type TestCaseDto = {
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
  extractionCalls: number;
  failures: { errorCode: string; count: number }[];
  requirements: RequirementDto[];
  cases: TestCaseDto[];
  coverage: {
    uncovered: { requirementCode: string; reason: UncoveredReason }[];
    /** Parts nothing was read from, so coverage says nothing about them. */
    segmentGaps: { ref: string; reason: SegmentGapReason }[];
    emptySegmentRefs: string[];
    unusedTechniques: Technique[];
    unusedBusinessRuleIds: string[];
    rejected: Record<string, number>;
  };
};
export type StepResultDto = {
  state: "progress" | "busy" | "finished";
  stop: boolean;
  errorCode: string | null;
  run: RunProgressDto;
};
