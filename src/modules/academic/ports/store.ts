import type {
  AcademicAiWarningCode,
  AcademicCheckReason,
  AcademicConditionResultDto,
  AcademicExplanationCitationDto,
  ConditionStatus,
  OwnAcademicSnapshotDto,
  OwnStudentSummaryDto,
  ThptGradeLevel,
  ThptRuleVersionFixture,
  ThptSnapshotFixture,
  ThptStudentStatus,
} from "../../../contracts/academic.ts";

export type AcademicStudentRecord = {
  id: string;
  summary: OwnStudentSummaryDto;
  gradeLevel: ThptGradeLevel;
  schoolYear: string;
  status: ThptStudentStatus;
};

export type AcademicLoadedRecords = {
  student: AcademicStudentRecord | null;
  snapshot: (ThptSnapshotFixture & { id: string; checksum: string }) | null;
  snapshotDto: OwnAcademicSnapshotDto | null;
  rule: (ThptRuleVersionFixture & { id: string; checksum: string }) | null;
  ambiguousRule: boolean;
};

export type AcademicStoredCheckRecord = {
  id: string;
  userId: string;
  studentId: string | null;
  profileVersionId: string | null;
  profileVersion: number | null;
  profileAsOf: Date | null;
  profileChecksum: string | null;
  ruleVersionId: string | null;
  ruleSetCode: string | null;
  ruleVersion: number | null;
  ruleChecksum: string | null;
  schoolYear: string | null;
  configKey: string;
  referenceAt: Date;
  checkedAt: Date;
  overallStatus: ConditionStatus;
  requiresStaffReview: boolean;
  reason: AcademicCheckReason;
  conditions: AcademicConditionResultDto[];
  corpusSourceIds: string[];
  explanation: string;
  explanationMode: "ai" | "template_fallback";
  explanationModelId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  latencyMs: number | null;
  aiWarning: AcademicAiWarningCode | null;
};

export type AcademicStoredCitationRecord = AcademicExplanationCitationDto & {
  readable: boolean;
};

export type OwnProfileStoreData = {
  loaded: AcademicLoadedRecords;
  latestCheck: {
    record: AcademicStoredCheckRecord;
    citations: AcademicStoredCitationRecord[];
  } | null;
};

export type AcademicCheckInsertInput = {
  userId: string;
  studentId: string | null;
  profileVersionId: string | null;
  profileVersion: number | null;
  profileAsOf: Date | null;
  profileChecksum: string | null;
  ruleVersionId: string | null;
  ruleSetCode: string | null;
  ruleVersion: number | null;
  ruleChecksum: string | null;
  schoolYear: string | null;
  configKey: string;
  referenceAt: Date;
  checkedAt: Date;
  overallStatus: ConditionStatus;
  requiresStaffReview: boolean;
  reason: AcademicCheckReason;
  conditions: AcademicConditionResultDto[];
  corpusSourceIds: string[];
  templateExplanation: string;
};

export type AcademicAiUpdate = {
  explanation: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  citations: AcademicExplanationCitationDto[];
};

export type AcademicDeterministicCheckTx = {
  loadRecords(
    actorId: string,
    referenceAt: Date,
  ): Promise<AcademicLoadedRecords>;
  insertDeterministicCheck(input: AcademicCheckInsertInput): Promise<string>;
};

export type AcademicStore = {
  readOwnProfileData(
    actorId: string,
    referenceAt: Date,
  ): Promise<OwnProfileStoreData>;
  runDeterministicCheckTx<T>(
    work: (tx: AcademicDeterministicCheckTx) => Promise<T>,
  ): Promise<T>;
  saveAiExplanation(
    checkId: string,
    update: AcademicAiUpdate,
  ): Promise<boolean>;
  saveAiWarningFallback(
    checkId: string,
    warning: AcademicAiWarningCode,
    latencyMs: number,
  ): Promise<boolean>;
};
