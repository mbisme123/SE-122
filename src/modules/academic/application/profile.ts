import type {
  AcademicCheckDto,
  AcademicExplanationCitationDto,
  AcademicProfileDto,
  AcademicWarningCode,
  DeterministicEligibilityOutcome,
} from "../../../contracts/academic.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import {
  evaluateLatestCheckStaleness,
  evaluatePromotionEligibility,
} from "../domain/eligibility.ts";
import { AcademicError } from "../domain/errors.ts";
import { buildTemplateExplanation } from "../domain/explanation.ts";
import type {
  AcademicStore,
  AcademicStoredCheckRecord,
} from "../ports/store.ts";
import { assertStudentActor, resolveReferenceAtOrThrow } from "./shared.ts";

export type AcademicProfileServices = {
  store: AcademicStore;
  env?: Record<string, string | undefined>;
};

function reconstructOutcomeFromStoredCheck(
  row: AcademicStoredCheckRecord,
  warnings: AcademicWarningCode[],
): DeterministicEligibilityOutcome {
  const absenceCondition = row.conditions.find(
    (c) => c.code === "THPT-ABSENCES",
  );
  const maxAbsences =
    typeof absenceCondition?.requiredValue === "number"
      ? absenceCondition.requiredValue
      : null;

  return {
    referenceAt: row.referenceAt.toISOString(),
    schoolYear: row.schoolYear,
    profileVersionId: row.profileVersionId,
    profileVersion: row.profileVersion,
    profileAsOf: row.profileAsOf ? row.profileAsOf.toISOString() : null,
    profileChecksum: row.profileChecksum,
    ruleVersionId: row.ruleVersionId,
    ruleSetCode: row.ruleSetCode,
    ruleVersion: row.ruleVersion,
    ruleChecksum: row.ruleChecksum,
    maxAbsences,
    overallStatus: row.overallStatus,
    requiresStaffReview: row.requiresStaffReview,
    reason: row.reason,
    conditions: row.conditions,
    corpusSourceIds: [...row.corpusSourceIds],
    warnings,
  };
}

export async function getOwnAcademicProfile(
  ctx: RequestContext,
  services: AcademicProfileServices,
): Promise<AcademicProfileDto> {
  const actorId = assertStudentActor(ctx);
  const referenceAt = resolveReferenceAtOrThrow(ctx.now, services.env ?? {});

  try {
    const { loaded, latestCheck: storedLatest } =
      await services.store.readOwnProfileData(actorId, referenceAt);

    const outcome = evaluatePromotionEligibility({
      referenceAt: referenceAt.toISOString(),
      linked: loaded.student !== null,
      student: loaded.student
        ? {
            gradeLevel: loaded.student.gradeLevel,
            schoolYear: loaded.student.schoolYear,
            status: loaded.student.status,
          }
        : null,
      snapshot: loaded.snapshot,
      rule: loaded.rule,
      ambiguousRule: loaded.ambiguousRule,
    });

    let latestCheck: AcademicCheckDto | null = null;
    if (storedLatest) {
      const { record, citations } = storedLatest;
      const warnings: AcademicWarningCode[] = [
        ...(record.requiresStaffReview
          ? (["STAFF_REVIEW_REQUIRED"] as const)
          : []),
        ...(record.aiWarning ? [record.aiWarning] : []),
      ];

      const hasRevokedCitation = citations.some((row) => !row.readable);
      const explanationCitations: AcademicExplanationCitationDto[] =
        hasRevokedCitation
          ? []
          : citations.map(
              ({ chunkId, documentVersionId, documentTitle, page }) => ({
                chunkId,
                documentVersionId,
                documentTitle,
                page,
              }),
            );

      const explanation = hasRevokedCitation
        ? buildTemplateExplanation(
            reconstructOutcomeFromStoredCheck(record, warnings),
          )
        : record.explanation;

      const explanationMode = hasRevokedCitation
        ? "template_fallback"
        : record.explanationMode;

      latestCheck = {
        id: record.id,
        referenceAt: record.referenceAt.toISOString(),
        checkedAt: record.checkedAt.toISOString(),
        schoolYear: record.schoolYear,
        profileVersionId: record.profileVersionId,
        profileVersion: record.profileVersion,
        profileAsOf: record.profileAsOf
          ? record.profileAsOf.toISOString()
          : null,
        ruleSetCode: record.ruleSetCode,
        ruleVersion: record.ruleVersion,
        ruleVersionId: record.ruleVersionId,
        overallStatus: record.overallStatus,
        requiresStaffReview: record.requiresStaffReview,
        reason: record.reason,
        conditions: record.conditions,
        corpusSourceIds: [...record.corpusSourceIds],
        explanation,
        explanationMode,
        explanationCitations,
        warnings,
      };
    }

    const { latestCheckStale, latestCheckStaleReason } =
      evaluateLatestCheckStaleness({
        latestCheck: storedLatest
          ? {
              studentId: storedLatest.record.studentId,
              profileVersionId: storedLatest.record.profileVersionId,
              profileChecksum: storedLatest.record.profileChecksum,
              ruleVersionId: storedLatest.record.ruleVersionId,
              ruleChecksum: storedLatest.record.ruleChecksum,
              overallStatus: storedLatest.record.overallStatus,
              requiresStaffReview: storedLatest.record.requiresStaffReview,
              reason: storedLatest.record.reason,
            }
          : null,
        currentOutcome: outcome,
        currentStudentId: loaded.student?.id ?? null,
      });

    return {
      linked: loaded.student !== null,
      referenceAt: referenceAt.toISOString(),
      student: loaded.student?.summary ?? null,
      snapshot: loaded.snapshotDto,
      latestCheck,
      latestCheckStale,
      latestCheckStaleReason,
    };
  } catch (error) {
    if (error instanceof AcademicError) throw error;
    throw new AcademicError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  }
}
