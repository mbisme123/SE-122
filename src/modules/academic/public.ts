export {
  getOwnAcademicProfile,
  type AcademicProfileServices,
} from "./application/profile.ts";
export {
  ACADEMIC_MAX_PROMPT_TOKENS,
  checkEligibility,
  type AcademicModuleServices,
} from "./application/eligibility-check.ts";
export {
  aggregateEligibility,
  buildAcademicRetrievalQuery,
  evaluateLatestCheckStaleness,
  evaluatePromotionEligibility,
  resolveAcademicReferenceAt,
  selectApplicableRule,
  selectApplicableSnapshot,
  THPT_CONDITION_TITLES,
} from "./domain/eligibility.ts";
export { AcademicError, type AcademicErrorCode } from "./domain/errors.ts";
export {
  ACADEMIC_EXPLANATION_CONFIG_KEY,
  aiPartOfExplanation,
  buildAcademicExplanationPrompt,
  buildTemplateExplanation,
  composeVerifiedExplanation,
  formatHoChiMinhTimestamp,
  verifyExplanationConsistency,
} from "./domain/explanation.ts";
export type {
  AcademicExplanationConditionNote,
  AcademicExplanationInput,
  AcademicExplanationProvider,
  AcademicExplanationResult,
} from "./ports/explanation.ts";
export type {
  AcademicPermitPort,
  AcademicSourceRetriever,
} from "./ports/retrieval.ts";
export type {
  AcademicAiUpdate,
  AcademicCheckInsertInput,
  AcademicDeterministicCheckTx,
  AcademicLoadedRecords,
  AcademicStore,
  AcademicStoredCheckRecord,
  AcademicStoredCitationRecord,
  AcademicStudentRecord,
  OwnProfileStoreData,
} from "./ports/store.ts";
