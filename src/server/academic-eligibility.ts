import "server-only";
import type { Pool, PoolClient } from "pg";
import type {
  AcademicAiWarningCode,
  AcademicCheckDto,
  AcademicCheckReason,
  AcademicConditionResultDto,
  AcademicExplanationCitationDto,
  AcademicProfileDto,
  AcademicWarningCode,
  ConditionStatus,
  DeterministicEligibilityOutcome,
  OwnAcademicSnapshotDto,
  OwnStudentSummaryDto,
  ThptGradeLevel,
  ThptStudentStatus,
} from "../contracts/academic.ts";
import type { RequestContext } from "../contracts/identity.ts";
import type { RetrievedChunk } from "../contracts/knowledge.ts";
import {
  buildAcademicRetrievalQuery,
  evaluateLatestCheckStaleness,
  evaluatePromotionEligibility,
  mapRuleRowToFixture,
  mapSnapshotRowToFixture,
  resolveAcademicReferenceAt,
  verifyRuleRowChecksum,
  verifySnapshotRowChecksum,
  type RuleDbRow,
  type SnapshotDbRow,
} from "./academic-eligibility-engine.ts";
import { AcademicError } from "./academic-errors.ts";
import {
  ACADEMIC_EXPLANATION_CONFIG_KEY,
  buildTemplateExplanation,
  composeVerifiedExplanation,
  verifyExplanationConsistency,
  type AcademicExplanationProvider,
} from "./academic-explanation-adapter.ts";
import { getAcademicExplanationProvider } from "./academic-explanation-provider.ts";
import { getPool } from "./db/pool.ts";
import { GenerationError } from "./gemini-generation-adapter.ts";
import {
  GenerationPermitPool,
  productionGenerationPermits,
} from "./generation-permits.ts";
import { retrieveSources } from "./knowledge-base.ts";

export const productionInFlightAcademicChecks = new Set<string>();

export type AcademicEligibilityServices = {
  pool: Pool;
  getExplainer: () => AcademicExplanationProvider;
  retrieve: typeof retrieveSources;
  permits: GenerationPermitPool;
  inFlightActors: Set<string>;
  now: () => Date;
  env?: Record<string, string | undefined>;
  deadlineMs?: number;
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_EXPLANATION_CODE_POINTS = 4_000;
const MAX_PROMPT_SOURCES = 4;
const MAX_PROMPT_TOKENS = 7_680;
const MAX_OUTPUT_TOKENS = 1_024;
const MAX_INT4 = 2_147_483_647;
const DEFAULT_DEADLINE_MS = 60_000;

type StudentDbRow = {
  id: string;
  student_code: string;
  full_name: string;
  grade_level: number;
  class_name: string;
  school_year: string;
  status: ThptStudentStatus;
};

type SnapshotRowWithId = Omit<SnapshotDbRow, "student_code"> & {
  id: string;
  checksum: string;
};

type RuleRowWithId = RuleDbRow & {
  id: string;
  checksum: string;
};

type AcademicCheckDbRow = {
  id: string;
  user_id: string;
  student_id: string | null;
  profile_version_id: string | null;
  profile_version: number | null;
  profile_as_of: Date | null;
  profile_checksum: string | null;
  rule_version_id: string | null;
  rule_set_code: string | null;
  rule_version: number | null;
  rule_checksum: string | null;
  school_year: string | null;
  config_key: string;
  reference_at: Date;
  checked_at: Date;
  overall_status: ConditionStatus;
  requires_staff_review: boolean;
  reason: AcademicCheckReason;
  conditions: AcademicConditionResultDto[];
  corpus_source_ids: string[];
  explanation: string;
  explanation_mode: "ai" | "template_fallback";
  explanation_model_id: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  latency_ms: number | null;
  ai_warning: AcademicAiWarningCode | null;
};

type CitationReadRow = {
  chunkId: string;
  documentVersionId: string;
  documentTitle: string;
  page: number | null;
  readable: boolean;
};

function assertStudentActor(ctx: RequestContext): string {
  if (
    !ctx ||
    !ctx.actor ||
    typeof ctx.actor.id !== "string" ||
    !UUID_RE.test(ctx.actor.id) ||
    ctx.actor.role !== "student" ||
    typeof ctx.sessionBindingHash !== "string" ||
    !ctx.sessionBindingHash.trim() ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new AcademicError("FORBIDDEN");
  }
  return ctx.actor.id;
}

function resolveReferenceAtOrThrow(
  fallbackNow: Date,
  env: Record<string, string | undefined>,
): Date {
  try {
    return resolveAcademicReferenceAt(fallbackNow, env);
  } catch (cause) {
    throw new AcademicError("DEPENDENCY_UNAVAILABLE", undefined, { cause });
  }
}

function parseStudentGrade(grade: number): ThptGradeLevel {
  const num = Number(grade);
  if (num !== 10 && num !== 11 && num !== 12) {
    throw new AcademicError("DEPENDENCY_UNAVAILABLE");
  }
  return num;
}

async function loadDeterministicEligibility(
  client: PoolClient,
  actorId: string,
  referenceAt: Date,
): Promise<{
  studentId: string | null;
  studentDto: OwnStudentSummaryDto | null;
  snapshotDto: OwnAcademicSnapshotDto | null;
  outcome: DeterministicEligibilityOutcome;
}> {
  const studentRes = await client.query<StudentDbRow>(
    `SELECT id, student_code, full_name, grade_level, class_name, school_year, status
     FROM public.thpt_students
     WHERE user_id = $1`,
    [actorId],
  );
  const studentRow = studentRes.rows[0] ?? null;

  if (!studentRow) {
    const outcome = evaluatePromotionEligibility({
      referenceAt: referenceAt.toISOString(),
      linked: false,
      student: null,
      snapshot: null,
      rule: null,
    });
    return {
      studentId: null,
      studentDto: null,
      snapshotDto: null,
      outcome,
    };
  }

  const studentGrade = parseStudentGrade(studentRow.grade_level);
  const studentDto: OwnStudentSummaryDto = {
    studentCode: studentRow.student_code,
    fullName: studentRow.full_name,
    gradeLevel: studentGrade,
    className: studentRow.class_name,
    schoolYear: studentRow.school_year,
    status: studentRow.status,
  };

  const snapRes = await client.query<SnapshotRowWithId>(
    `SELECT id, school_year, grade_level, version, as_of, phase,
            learning_rating, conduct_rating, absences, snapshot_complete, checksum
     FROM public.thpt_academic_snapshots
     WHERE student_id = $1
       AND school_year = $2
       AND as_of <= $3::timestamptz
     ORDER BY as_of DESC, version DESC
     LIMIT 1`,
    [studentRow.id, studentRow.school_year, referenceAt],
  );
  const snapRow = snapRes.rows[0] ?? null;

  let snapshotDto: OwnAcademicSnapshotDto | null = null;
  let engineSnapshot:
    | (ReturnType<typeof mapSnapshotRowToFixture> & {
        id: string;
        checksum: string;
      })
    | null = null;

  if (snapRow) {
    const fullRow: SnapshotDbRow & { checksum: string } = {
      ...snapRow,
      student_code: studentRow.student_code,
    };
    if (!verifySnapshotRowChecksum(fullRow)) {
      throw new AcademicError("DEPENDENCY_UNAVAILABLE");
    }
    const mapped = mapSnapshotRowToFixture(fullRow);
    snapshotDto = {
      id: snapRow.id,
      schoolYear: mapped.schoolYear,
      gradeLevel: mapped.gradeLevel,
      version: mapped.version,
      asOf: mapped.asOf,
      phase: mapped.phase,
      learningRating: mapped.learningRating,
      conductRating: mapped.conductRating,
      absences: mapped.absences,
      snapshotComplete: mapped.snapshotComplete,
    };
    engineSnapshot = {
      id: snapRow.id,
      checksum: snapRow.checksum,
      ...mapped,
    };
  }

  const targetGrade: ThptGradeLevel = snapshotDto
    ? snapshotDto.gradeLevel
    : studentGrade;

  const ruleRes = await client.query<RuleRowWithId>(
    `SELECT id, rule_set_code, version, applicable_grades, effective_from, effective_to,
            max_absences, min_learning_rating, min_conduct_rating, requires_staff_review,
            corpus_source_ids, verified_by, verified_at, checksum
     FROM public.thpt_rule_versions
     WHERE $1::smallint = ANY(applicable_grades)
       AND effective_from <= $2::timestamptz
       AND (effective_to IS NULL OR $2::timestamptz < effective_to)
     ORDER BY rule_set_code, version`,
    [targetGrade, referenceAt],
  );

  for (const row of ruleRes.rows) {
    if (!verifyRuleRowChecksum(row)) {
      throw new AcademicError("DEPENDENCY_UNAVAILABLE");
    }
  }

  const ambiguousRule = ruleRes.rows.length > 1;
  const selectedRuleRow = ruleRes.rows.length === 1 ? ruleRes.rows[0] : null;
  const engineRule = selectedRuleRow
    ? {
        id: selectedRuleRow.id,
        checksum: selectedRuleRow.checksum,
        ...mapRuleRowToFixture(selectedRuleRow),
      }
    : null;

  const outcome = evaluatePromotionEligibility({
    referenceAt: referenceAt.toISOString(),
    linked: true,
    student: {
      gradeLevel: studentGrade,
      schoolYear: studentRow.school_year,
      status: studentRow.status,
    },
    snapshot: engineSnapshot,
    rule: engineRule,
    ambiguousRule,
  });

  return {
    studentId: studentRow.id,
    studentDto,
    snapshotDto,
    outcome,
  };
}

function reconstructOutcomeFromStoredCheck(
  row: AcademicCheckDbRow,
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
    referenceAt: row.reference_at.toISOString(),
    schoolYear: row.school_year,
    profileVersionId: row.profile_version_id,
    profileVersion:
      row.profile_version === null ? null : Number(row.profile_version),
    profileAsOf: row.profile_as_of ? row.profile_as_of.toISOString() : null,
    profileChecksum: row.profile_checksum,
    ruleVersionId: row.rule_version_id,
    ruleSetCode: row.rule_set_code,
    ruleVersion: row.rule_version === null ? null : Number(row.rule_version),
    ruleChecksum: row.rule_checksum,
    maxAbsences,
    overallStatus: row.overall_status,
    requiresStaffReview: row.requires_staff_review,
    reason: row.reason,
    conditions: row.conditions,
    corpusSourceIds: [...row.corpus_source_ids],
    warnings,
  };
}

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

export async function getOwnAcademicProfile(
  ctx: RequestContext,
  services?: Pick<AcademicEligibilityServices, "pool" | "env">,
): Promise<AcademicProfileDto> {
  const actorId = assertStudentActor(ctx);
  const env = services?.env ?? process.env;
  const referenceAt = resolveReferenceAtOrThrow(ctx.now, env);
  const pool = services?.pool ?? getPool();

  let client: PoolClient | undefined;
  let inTx = false;
  let destroyClient = false;
  try {
    client = await pool.connect();
    await client.query(
      "BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
    );
    inTx = true;

    const { studentId, studentDto, snapshotDto, outcome } =
      await loadDeterministicEligibility(client, actorId, referenceAt);

    const latestRes = await client.query<AcademicCheckDbRow>(
      `SELECT id, user_id, student_id,
              profile_version_id, profile_version, profile_as_of, profile_checksum,
              rule_version_id, rule_set_code, rule_version, rule_checksum,
              school_year, config_key, reference_at, checked_at,
              overall_status, requires_staff_review, reason,
              conditions, corpus_source_ids,
              explanation, explanation_mode, explanation_model_id,
              input_tokens, output_tokens, latency_ms, ai_warning
       FROM public.thpt_academic_checks
       WHERE user_id = $1
       ORDER BY checked_at DESC, id DESC
       LIMIT 1`,
      [actorId],
    );
    const latestRow = latestRes.rows[0] ?? null;

    let latestCheck: AcademicCheckDto | null = null;
    if (latestRow) {
      const citationRes = await client.query<CitationReadRow>(
        `SELECT ch.id AS "chunkId",
                v.id AS "documentVersionId",
                d.title AS "documentTitle",
                ch.page,
                (
                  v.status = 'published'
                  AND v.access_level = 'public'
                  AND (v.effective_from IS NULL OR v.effective_from <= $2::timestamptz)
                  AND (v.effective_to IS NULL OR $2::timestamptz < v.effective_to)
                ) AS readable
         FROM public.thpt_academic_check_citations acc
         JOIN public.chunks ch ON ch.id = acc.chunk_id
         JOIN public.document_versions v ON v.id = ch.document_version_id
         JOIN public.documents d ON d.id = v.document_id
         WHERE acc.check_id = $1
         ORDER BY acc.ordinal`,
        [latestRow.id, referenceAt],
      );

      const warnings: AcademicWarningCode[] = [
        ...(latestRow.requires_staff_review
          ? (["STAFF_REVIEW_REQUIRED"] as const)
          : []),
        ...(latestRow.ai_warning ? [latestRow.ai_warning] : []),
      ];

      const hasRevokedCitation = citationRes.rows.some((row) => !row.readable);
      const explanationCitations: AcademicExplanationCitationDto[] =
        hasRevokedCitation
          ? []
          : citationRes.rows.map(
              ({ chunkId, documentVersionId, documentTitle, page }) => ({
                chunkId,
                documentVersionId,
                documentTitle,
                page,
              }),
            );

      const explanation = hasRevokedCitation
        ? buildTemplateExplanation(
            reconstructOutcomeFromStoredCheck(latestRow, warnings),
          )
        : latestRow.explanation;

      const explanationMode = hasRevokedCitation
        ? "template_fallback"
        : latestRow.explanation_mode;

      latestCheck = {
        id: latestRow.id,
        referenceAt: latestRow.reference_at.toISOString(),
        checkedAt: latestRow.checked_at.toISOString(),
        schoolYear: latestRow.school_year,
        profileVersionId: latestRow.profile_version_id,
        profileVersion:
          latestRow.profile_version === null
            ? null
            : Number(latestRow.profile_version),
        profileAsOf: latestRow.profile_as_of
          ? latestRow.profile_as_of.toISOString()
          : null,
        ruleSetCode: latestRow.rule_set_code,
        ruleVersion:
          latestRow.rule_version === null
            ? null
            : Number(latestRow.rule_version),
        ruleVersionId: latestRow.rule_version_id,
        overallStatus: latestRow.overall_status,
        requiresStaffReview: latestRow.requires_staff_review,
        reason: latestRow.reason,
        conditions: latestRow.conditions,
        corpusSourceIds: [...latestRow.corpus_source_ids],
        explanation,
        explanationMode,
        explanationCitations,
        warnings,
      };
    }

    const { latestCheckStale, latestCheckStaleReason } =
      evaluateLatestCheckStaleness({
        latestCheck: latestRow
          ? {
              studentId: latestRow.student_id,
              profileVersionId: latestRow.profile_version_id,
              profileChecksum: latestRow.profile_checksum,
              ruleVersionId: latestRow.rule_version_id,
              ruleChecksum: latestRow.rule_checksum,
              overallStatus: latestRow.overall_status,
              requiresStaffReview: latestRow.requires_staff_review,
              reason: latestRow.reason,
            }
          : null,
        currentOutcome: outcome,
        currentStudentId: studentId,
      });

    await client.query("COMMIT");
    inTx = false;

    return {
      linked: studentDto !== null,
      referenceAt: referenceAt.toISOString(),
      student: studentDto,
      snapshot: snapshotDto,
      latestCheck,
      latestCheckStale,
      latestCheckStaleReason,
    };
  } catch (error) {
    if (client && inTx) {
      await client.query("ROLLBACK").catch(() => {
        destroyClient = true;
      });
    }
    if (error instanceof AcademicError) throw error;
    throw new AcademicError("DEPENDENCY_UNAVAILABLE", undefined, {
      cause: error,
    });
  } finally {
    client?.release(destroyClient);
  }
}

export async function checkEligibility(
  ctx: RequestContext,
  services?: AcademicEligibilityServices,
): Promise<AcademicCheckDto> {
  const actorId = assertStudentActor(ctx);
  const resolved: AcademicEligibilityServices = services ?? {
    pool: getPool(),
    getExplainer: () => getAcademicExplanationProvider(),
    retrieve: retrieveSources,
    permits: productionGenerationPermits,
    inFlightActors: productionInFlightAcademicChecks,
    now: () => new Date(),
    env: process.env,
    deadlineMs: DEFAULT_DEADLINE_MS,
  };

  const env = resolved.env ?? process.env;
  const referenceAt = resolveReferenceAtOrThrow(ctx.now, env);

  if (resolved.inFlightActors.has(actorId)) {
    throw new AcademicError("CHECK_BUSY");
  }
  resolved.inFlightActors.add(actorId);

  try {
    const checkedAt = resolved.now();
    if (!(checkedAt instanceof Date) || !Number.isFinite(checkedAt.getTime())) {
      throw new AcademicError("DEPENDENCY_UNAVAILABLE");
    }

    let committedDto: AcademicCheckDto;
    let outcome: DeterministicEligibilityOutcome;

    // Transaction 1: read snapshots/rules, evaluate deterministically, persist & commit before any AI/retrieval work.
    {
      let client: PoolClient | undefined;
      let inTx = false;
      let destroyClient = false;
      try {
        client = await resolved.pool.connect();
        await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        inTx = true;

        const loaded = await loadDeterministicEligibility(
          client,
          actorId,
          referenceAt,
        );
        outcome = loaded.outcome;
        const templateExplanation = buildTemplateExplanation(outcome);

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO public.thpt_academic_checks (
             user_id, student_id,
             profile_version_id, profile_version, profile_as_of, profile_checksum,
             rule_version_id, rule_set_code, rule_version, rule_checksum,
             school_year, config_key, reference_at, checked_at,
             overall_status, requires_staff_review, reason,
             conditions, corpus_source_ids,
             explanation, explanation_mode, explanation_model_id,
             input_tokens, output_tokens, latency_ms, ai_warning
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19::text[],
             $20, 'template_fallback', NULL, NULL, NULL, NULL, NULL
           )
           RETURNING id`,
          [
            actorId,
            loaded.studentId,
            outcome.profileVersionId,
            outcome.profileVersion,
            outcome.profileAsOf ? new Date(outcome.profileAsOf) : null,
            outcome.profileChecksum,
            outcome.ruleVersionId,
            outcome.ruleSetCode,
            outcome.ruleVersion,
            outcome.ruleChecksum,
            outcome.schoolYear,
            ACADEMIC_EXPLANATION_CONFIG_KEY,
            referenceAt,
            checkedAt,
            outcome.overallStatus,
            outcome.requiresStaffReview,
            outcome.reason,
            JSON.stringify(outcome.conditions),
            outcome.corpusSourceIds,
            templateExplanation,
          ],
        );
        const checkId = inserted.rows[0]?.id;
        if (!checkId) {
          throw new Error("Academic check insert failed");
        }

        await client.query("COMMIT");
        inTx = false;

        committedDto = {
          id: checkId,
          referenceAt: outcome.referenceAt,
          checkedAt: checkedAt.toISOString(),
          schoolYear: outcome.schoolYear,
          profileVersionId: outcome.profileVersionId,
          profileVersion: outcome.profileVersion,
          profileAsOf: outcome.profileAsOf,
          ruleSetCode: outcome.ruleSetCode,
          ruleVersion: outcome.ruleVersion,
          ruleVersionId: outcome.ruleVersionId,
          overallStatus: outcome.overallStatus,
          requiresStaffReview: outcome.requiresStaffReview,
          reason: outcome.reason,
          conditions: outcome.conditions,
          corpusSourceIds: [...outcome.corpusSourceIds],
          explanation: templateExplanation,
          explanationMode: "template_fallback",
          explanationCitations: [],
          warnings: [...outcome.warnings],
        };
      } catch (error) {
        if (client && inTx) {
          await client.query("ROLLBACK").catch(() => {
            destroyClient = true;
          });
        }
        if (error instanceof AcademicError) throw error;
        throw new AcademicError("DEPENDENCY_UNAVAILABLE", undefined, {
          cause: error,
        });
      } finally {
        client?.release(destroyClient);
      }
    }

    if (outcome.reason === "no_profile") {
      return committedDto;
    }

    // Post-commit AI enrichment outside any DB transaction.
    const aiStartedAt = performance.now();
    const deadlineMs = resolved.deadlineMs ?? DEFAULT_DEADLINE_MS;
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

    const releasePermit = resolved.permits.acquire();
    if (!releasePermit) {
      aiWarning = "AI_EXPLANATION_UNAVAILABLE";
    } else {
      try {
        let explainer: AcademicExplanationProvider | undefined;
        try {
          explainer = resolved.getExplainer();
        } catch {
          aiWarning = "AI_EXPLANATION_UNAVAILABLE";
        }

        let sources: RetrievedChunk[] = [];
        if (!aiWarning) {
          try {
            const retrieved = await awaitWithSignal(
              () =>
                resolved.retrieve(
                  ctx,
                  buildAcademicRetrievalQuery(outcome),
                  referenceAt,
                  undefined,
                  { externalPublicOnly: true },
                ),
              deadlineSignal,
            );
            if (retrieved.some((chunk) => chunk.accessLevel !== "public")) {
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
          } catch {
            if (deadlineSignal.aborted) {
              aiWarning = "AI_EXPLANATION_UNAVAILABLE";
            } else {
              sources = [];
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
                aiWarning = "AI_EXPLANATION_UNAVAILABLE";
                break;
              }
              if (tokenCount <= MAX_PROMPT_TOKENS) break;
              if (sources.length > 0) {
                sources = sources.slice(0, -1);
              } else {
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
                )
              ) {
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
            if (
              error instanceof GenerationError &&
              error.code === "GENERATION_BLOCKED"
            ) {
              aiWarning = "AI_EXPLANATION_BLOCKED";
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
      let tx2Client: PoolClient | undefined;
      let tx2In = false;
      let tx2Destroy = false;
      try {
        tx2Client = await resolved.pool.connect();
        await tx2Client.query("BEGIN");
        tx2In = true;

        const updated = await tx2Client.query(
          `UPDATE public.thpt_academic_checks
           SET explanation = $2,
               explanation_mode = 'ai',
               explanation_model_id = $3,
               input_tokens = $4,
               output_tokens = $5,
               latency_ms = $6,
               ai_warning = NULL
           WHERE id = $1`,
          [
            committedDto.id,
            aiPayload.explanation,
            aiPayload.modelId,
            aiPayload.inputTokens,
            aiPayload.outputTokens,
            aiPayload.latencyMs,
          ],
        );
        if (updated.rowCount !== 1) {
          throw new Error("Academic check update failed");
        }

        for (const [index, citation] of aiPayload.citations.entries()) {
          await tx2Client.query(
            `INSERT INTO public.thpt_academic_check_citations (check_id, ordinal, chunk_id)
             VALUES ($1, $2, $3)`,
            [committedDto.id, index + 1, citation.chunkId],
          );
        }

        await tx2Client.query("COMMIT");
        tx2In = false;

        return {
          ...committedDto,
          explanation: aiPayload.explanation,
          explanationMode: "ai",
          explanationCitations: aiPayload.citations,
        };
      } catch {
        if (tx2Client && tx2In) {
          await tx2Client.query("ROLLBACK").catch(() => {
            tx2Destroy = true;
          });
        }
        return committedDto;
      } finally {
        tx2Client?.release(tx2Destroy);
      }
    }

    if (aiWarning) {
      const fallbackLatencyMs = Math.min(
        MAX_INT4,
        Math.max(0, Math.round(performance.now() - aiStartedAt)),
      );
      try {
        const updated = await resolved.pool.query(
          `UPDATE public.thpt_academic_checks
           SET ai_warning = $2,
               latency_ms = $3
           WHERE id = $1`,
          [committedDto.id, aiWarning, fallbackLatencyMs],
        );
        if (updated.rowCount === 1) {
          return {
            ...committedDto,
            warnings: [...outcome.warnings, aiWarning],
          };
        }
      } catch {
        // Return committedDto matching the persisted DB state when warning UPDATE fails.
      }
    }

    return committedDto;
  } finally {
    resolved.inFlightActors.delete(actorId);
  }
}
