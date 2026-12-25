import type {
  AcademicAiWarningCode,
  AcademicCheckDto,
  AcademicExplanationCitationDto,
  DeterministicEligibilityOutcome,
} from "../../../contracts/academic.ts";
import { GenerationError } from "../../../contracts/ai.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";
import {
  buildAcademicRetrievalQuery,
  evaluatePromotionEligibility,
} from "../domain/eligibility.ts";
import { AcademicError } from "../domain/errors.ts";
import {
  ACADEMIC_EXPLANATION_CONFIG_KEY,
  buildTemplateExplanation,
  composeVerifiedExplanation,
  MAX_EXPLANATION_CODE_POINTS,
  MAX_PROMPT_SOURCES,
  verifyExplanationConsistency,
} from "../domain/explanation.ts";
import type { AcademicExplanationProvider } from "../ports/explanation.ts";
import type {
  AcademicPermitPort,
  AcademicSourceRetriever,
} from "../ports/retrieval.ts";
import type { AcademicStore } from "../ports/store.ts";
import { assertStudentActor, resolveReferenceAtOrThrow } from "./shared.ts";

export const ACADEMIC_MAX_PROMPT_TOKENS = 7_680;
const MAX_OUTPUT_TOKENS = 1_024;
const MAX_INT4 = 2_147_483_647;
const DEFAULT_DEADLINE_MS = 60_000;

export type AcademicModuleServices = {
  store: AcademicStore;
  getExplainer: () => AcademicExplanationProvider;
  retrieve: AcademicSourceRetriever;
  permits: AcademicPermitPort;
  inFlightActors: Set<string>;
  now: () => Date;
  env?: Record<string, string | undefined>;
  deadlineMs?: number;
  /**
   * Why the application itself withheld the explanation, where the provider
   * adapter cannot see it. For the evaluation runner; never part of the DTO.
   */
  onAiRejection?: (reason: string) => void;
  onConsistencyFailure?: (code: string) => void;
};

async function awaitWithSignal<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    throw new GenerationError("GENERATION_UNAVAILABLE");
  }
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new GenerationError("GENERATION_UNAVAILABLE"));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function checkEligibility(
  ctx: RequestContext,
  services: AcademicModuleServices,
): Promise<AcademicCheckDto> {
  const actorId = assertStudentActor(ctx);
  const referenceAt = resolveReferenceAtOrThrow(ctx.now, services.env ?? {});

  if (services.inFlightActors.has(actorId)) {
    throw new AcademicError("CHECK_BUSY");
  }
  services.inFlightActors.add(actorId);

  try {
    const checkedAt = services.now();
    if (!(checkedAt instanceof Date) || !Number.isFinite(checkedAt.getTime())) {
      throw new AcademicError("DEPENDENCY_UNAVAILABLE");
    }

    let committedDto: AcademicCheckDto;
    let outcome: DeterministicEligibilityOutcome;

    // Transaction 1: read snapshots/rules, evaluate deterministically, persist & commit before any AI/retrieval work.
    try {
      const tx1Result = await services.store.runDeterministicCheckTx(
        async (tx) => {
          const loaded = await tx.loadRecords(actorId, referenceAt);
          const evaluated = evaluatePromotionEligibility({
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
          const templateExplanation = buildTemplateExplanation(evaluated);

          const checkId = await tx.insertDeterministicCheck({
            userId: actorId,
            studentId: loaded.student?.id ?? null,
            profileVersionId: evaluated.profileVersionId,
            profileVersion: evaluated.profileVersion,
            profileAsOf: evaluated.profileAsOf
              ? new Date(evaluated.profileAsOf)
              : null,
            profileChecksum: evaluated.profileChecksum,
            ruleVersionId: evaluated.ruleVersionId,
            ruleSetCode: evaluated.ruleSetCode,
            ruleVersion: evaluated.ruleVersion,
            ruleChecksum: evaluated.ruleChecksum,
            schoolYear: evaluated.schoolYear,
            configKey: ACADEMIC_EXPLANATION_CONFIG_KEY,
            referenceAt,
            checkedAt,
            overallStatus: evaluated.overallStatus,
            requiresStaffReview: evaluated.requiresStaffReview,
            reason: evaluated.reason,
            conditions: evaluated.conditions,
            corpusSourceIds: evaluated.corpusSourceIds,
            templateExplanation,
          });

          const dto: AcademicCheckDto = {
            id: checkId,
            referenceAt: evaluated.referenceAt,
            checkedAt: checkedAt.toISOString(),
            schoolYear: evaluated.schoolYear,
            profileVersionId: evaluated.profileVersionId,
            profileVersion: evaluated.profileVersion,
            profileAsOf: evaluated.profileAsOf,
            ruleSetCode: evaluated.ruleSetCode,
            ruleVersion: evaluated.ruleVersion,
            ruleVersionId: evaluated.ruleVersionId,
            overallStatus: evaluated.overallStatus,
            requiresStaffReview: evaluated.requiresStaffReview,
            reason: evaluated.reason,
            conditions: evaluated.conditions,
            corpusSourceIds: [...evaluated.corpusSourceIds],
            explanation: templateExplanation,
            explanationMode: "template_fallback",
            explanationCitations: [],
            warnings: [...evaluated.warnings],
          };

          return { dto, outcome: evaluated };
        },
      );
      committedDto = tx1Result.dto;
      outcome = tx1Result.outcome;
    } catch (error) {
      if (error instanceof AcademicError) throw error;
      throw new AcademicError("DEPENDENCY_UNAVAILABLE", undefined, {
        cause: error,
      });
    }

    if (outcome.reason === "no_profile") {
      return committedDto;
    }

    // Post-commit AI enrichment outside any DB transaction.
    const aiStartedAt = performance.now();
    const deadlineMs = services.deadlineMs ?? DEFAULT_DEADLINE_MS;
    const deadlineSignal = AbortSignal.timeout(
      Number.isFinite(deadlineMs) && deadlineMs > 0
        ? deadlineMs
        : DEFAULT_DEADLINE_MS,
    );

    let aiWarning: AcademicAiWarningCode | null = null;
    let aiPayload: {
      explanation: string;
      modelId: string;
      inputTokens: number;
      outputTokens: number;
      latencyMs: number;
      citations: AcademicExplanationCitationDto[];
    } | null = null;

    const releasePermit = services.permits.acquire();
    if (!releasePermit) {
      services.onAiRejection?.("permit_unavailable");
      aiWarning = "AI_EXPLANATION_UNAVAILABLE";
    } else {
      try {
        let explainer: AcademicExplanationProvider | undefined;
        try {
          explainer = services.getExplainer();
        } catch {
          services.onAiRejection?.("provider_unavailable");
          aiWarning = "AI_EXPLANATION_UNAVAILABLE";
        }

        let sources: RetrievedChunk[] = [];
        if (!aiWarning) {
          try {
            const retrieved = await awaitWithSignal(
              () =>
                services.retrieve(
                  ctx,
                  buildAcademicRetrievalQuery(outcome),
                  referenceAt,
                  { externalPublicOnly: true },
                ),
              deadlineSignal,
            );
            if (retrieved.some((chunk) => chunk.accessLevel !== "public")) {
              services.onAiRejection?.("unsafe_source");
              aiWarning = "AI_EXPLANATION_UNAVAILABLE";
            } else {
              sources = [...retrieved]
                .sort(
                  (a, b) =>
                    b.score - a.score ||
                    (a.chunkId < b.chunkId
                      ? -1
                      : a.chunkId > b.chunkId
                        ? 1
                        : 0),
                )
                .slice(0, MAX_PROMPT_SOURCES);
            }
          } catch (error) {
            if (
              error instanceof GenerationError &&
              error.code === "GENERATION_BLOCKED"
            ) {
              services.onAiRejection?.(error.reason ?? "content_filter");
              aiWarning = "AI_EXPLANATION_BLOCKED";
            } else if (deadlineSignal.aborted) {
              services.onAiRejection?.("timeout");
              aiWarning = "AI_EXPLANATION_UNAVAILABLE";
            } else {
              services.onAiRejection?.("retrieval_failed");
              aiWarning = "AI_EXPLANATION_UNAVAILABLE";
            }
          }
        }

        if (!aiWarning && explainer) {
          try {
            for (;;) {
              const tokenCount = await awaitWithSignal(
                () =>
                  explainer!.countTokens(
                    { outcome, sources, maxOutputTokens: MAX_OUTPUT_TOKENS },
                    deadlineSignal,
                  ),
                deadlineSignal,
              );
              if (!Number.isSafeInteger(tokenCount) || tokenCount < 0) {
                services.onAiRejection?.("invalid_request");
                aiWarning = "AI_EXPLANATION_UNAVAILABLE";
                break;
              }
              if (tokenCount <= ACADEMIC_MAX_PROMPT_TOKENS) break;
              if (sources.length > 0) {
                sources = sources.slice(0, -1);
              } else {
                services.onAiRejection?.("budget_before_call");
                aiWarning = "AI_EXPLANATION_UNAVAILABLE";
                break;
              }
            }

            if (!aiWarning) {
              const generated = await awaitWithSignal(
                () =>
                  explainer!.explain(
                    { outcome, sources, maxOutputTokens: MAX_OUTPUT_TOKENS },
                    deadlineSignal,
                  ),
                deadlineSignal,
              );
              const allowedChunkIds = sources.map((s) => s.chunkId);
              if (
                !verifyExplanationConsistency(
                  outcome,
                  generated,
                  allowedChunkIds,
                  services.onConsistencyFailure,
                )
              ) {
                services.onAiRejection?.(
                  generated.citedChunkIds?.some(
                    (id) => !allowedChunkIds.includes(id),
                  )
                    ? "invalid_citation"
                    : "explanation_inconsistent",
                );
                aiWarning = "AI_EXPLANATION_INCONSISTENT";
              } else {
                const composedExplanation = composeVerifiedExplanation(
                  outcome,
                  generated,
                );
                const modelId =
                  typeof generated.modelId === "string"
                    ? generated.modelId.trim()
                    : "";
                if (
                  !composedExplanation.trim() ||
                  Array.from(composedExplanation).length >
                    MAX_EXPLANATION_CODE_POINTS ||
                  !modelId ||
                  modelId.length > 255 ||
                  !Number.isSafeInteger(generated.inputTokens) ||
                  generated.inputTokens < 0 ||
                  !Number.isSafeInteger(generated.outputTokens) ||
                  generated.outputTokens < 0
                ) {
                  services.onAiRejection?.("schema_mismatch");
                  aiWarning = "AI_EXPLANATION_INCONSISTENT";
                } else {
                  const sourceById = new Map(
                    sources.map((s) => [s.chunkId, s]),
                  );
                  const citations: AcademicExplanationCitationDto[] = [];
                  let invalidCitation = false;
                  for (const chunkId of generated.citedChunkIds) {
                    const src = sourceById.get(chunkId);
                    if (!src) {
                      invalidCitation = true;
                      break;
                    }
                    citations.push({
                      chunkId: src.chunkId,
                      documentVersionId: src.documentVersionId,
                      documentTitle: src.documentTitle,
                      page: src.page,
                    });
                  }
                  if (invalidCitation) {
                    services.onAiRejection?.("invalid_citation");
                    aiWarning = "AI_EXPLANATION_INCONSISTENT";
                  } else {
                    aiPayload = {
                      explanation: composedExplanation,
                      modelId,
                      inputTokens: generated.inputTokens,
                      outputTokens: generated.outputTokens,
                      latencyMs: Math.min(
                        MAX_INT4,
                        Math.max(
                          0,
                          Math.round(performance.now() - aiStartedAt),
                        ),
                      ),
                      citations,
                    };
                  }
                }
              }
            }
          } catch (error) {
            // The adapter reports its own errors; a deadline may beat it.
            if (deadlineSignal.aborted) services.onAiRejection?.("timeout");
            if (
              error instanceof GenerationError &&
              error.code === "GENERATION_BLOCKED"
            ) {
              aiWarning = "AI_EXPLANATION_BLOCKED";
            } else if (error instanceof GenerationError && error.evidenceGate) {
              aiWarning = "AI_EXPLANATION_INCONSISTENT";
            } else {
              aiWarning = "AI_EXPLANATION_UNAVAILABLE";
            }
          }
        }
      } finally {
        releasePermit();
      }
    }

    if (aiPayload) {
      const saved = await services.store.saveAiExplanation(
        committedDto.id,
        aiPayload,
      );
      if (saved) {
        return {
          ...committedDto,
          explanation: aiPayload.explanation,
          explanationMode: "ai",
          explanationCitations: aiPayload.citations,
        };
      }
      return committedDto;
    }

    if (aiWarning) {
      const fallbackLatencyMs = Math.min(
        MAX_INT4,
        Math.max(0, Math.round(performance.now() - aiStartedAt)),
      );
      const updated = await services.store.saveAiWarningFallback(
        committedDto.id,
        aiWarning,
        fallbackLatencyMs,
      );
      if (updated) {
        return {
          ...committedDto,
          warnings: [...outcome.warnings, aiWarning],
        };
      }
    }

    return committedDto;
  } finally {
    services.inFlightActors.delete(actorId);
  }
}
