import { createHash, randomUUID } from "node:crypto";
import {
  MANUAL_GRADING_REASON_MAX_CODE_POINTS,
  countCodePoints,
  isValidBlindGroupId,
  isValidUuid,
  parseCreateBlindGradingSessionInput,
  parseExperimentIdempotencyKey,
  parseSubmitBlindVerdictInput,
  type BlindGradingSessionDto,
  type BlindGradingSessionSummaryDto,
  type GradingRecheckDto,
  type GradingSessionStatsDto,
  type GradingVerdict,
  type ManualGradingAuditDto,
} from "../../../contracts/evaluation.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { EvaluationError } from "../domain/errors.ts";
import {
  buildGradingQueue,
  checkRecheckCoolingOff,
  computeBlindGradingStats,
  drawRecheckSample,
  formatQualityReason,
  resolveVerdictFromQualityScore,
  selectMandatoryAcademicCases,
} from "../domain/grading-queue.ts";
import { sha256Canonical } from "../domain/snapshot.ts";
import type { EvaluationModuleServices } from "../ports/store.ts";

function requireStaff(ctx: RequestContext): void {
  if (!ctx?.actor?.id || !ctx.sessionBindingHash) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (ctx.actor.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

function makeOpaqueGroupId(sessionScope: string, duplicateKey: string): string {
  return `grp_${createHash("sha256")
    .update(`${sessionScope}:${duplicateKey}`, "utf8")
    .digest("hex")
    .slice(0, 24)}`;
}

export async function createBlindGradingSession(
  ctx: RequestContext,
  rawInput: unknown,
  services: Pick<EvaluationModuleServices, "store" | "now">,
): Promise<BlindGradingSessionDto> {
  requireStaff(ctx);
  const input = parseCreateBlindGradingSessionInput(rawInput);
  const now = services.now();

  const loaded = await services.store.readRunsForBlindGrading(
    ctx,
    input.runIds,
  );
  const sessionScope = randomUUID();

  if (input.mode === "recheck") {
    if (loaded.latestAudits.length === 0) {
      throw new EvaluationError(
        "INVALID_INPUT",
        "No primary manual gradings available for recheck",
      );
    }
    const splitByAuditId = new Map(
      loaded.latestAudits.map((entry) => [entry.audit.id, entry.split]),
    );
    const audits = loaded.latestAudits.map((entry) => entry.audit);
    const sampleSize = input.recheckSize ?? Math.min(20, audits.length);
    const sampledIds = drawRecheckSample(audits, sampleSize, input.seed);
    const auditById = new Map(audits.map((a) => [a.id, a]));
    const resultById = new Map(
      loaded.results.map((r) => [r.testResultId, r]),
    );

    const sampledResults = [];
    const auditForResult = new Map<string, string>();
    for (const auditId of sampledIds) {
      const audit = auditById.get(auditId);
      if (!audit) continue;
      const split = splitByAuditId.get(auditId) ?? "heldout";
      const cooling = checkRecheckCoolingOff(audit.createdAt, split, now);
      if (!cooling.eligible) {
        throw new EvaluationError(
          "CONFLICT",
          "Recheck cooling-off period has not elapsed",
        );
      }
      const gradable = resultById.get(audit.testResultId);
      if (!gradable) continue;
      sampledResults.push(gradable);
      auditForResult.set(gradable.testResultId, audit.id);
    }

    const queue = buildGradingQueue(sampledResults, input.seed, {
      includeAllValid: true,
      mode: "recheck",
    });

    const groups = queue.map((group, idx) => {
      const groupId = makeOpaqueGroupId(sessionScope, group.duplicateKey);
      return {
        groupId,
        position: idx + 1,
        caseKey: group.item.caseKey,
        duplicateKey: group.duplicateKey,
        itemPayload: {
          ...group.item,
          groupId,
          position: idx + 1,
          mode: "recheck" as const,
          graded: false,
        },
        members: group.resultIds.map((testResultId) => ({
          testResultId,
          originalAuditId: auditForResult.get(testResultId) ?? null,
        })),
      };
    });

    return services.store.createBlindGradingSession(ctx, {
      mode: "recheck",
      seed: input.seed,
      groups,
      now,
    });
  }

  const mandatoryCaseKeys = input.includeAllValid
    ? undefined
    : selectMandatoryAcademicCases(
        loaded.suiteAcademicCases.filter(
          (item) => item.split === "development" || item.split === "heldout",
        ),
        input.seed,
      );

  const queue = buildGradingQueue(loaded.results, input.seed, {
    includeAllValid: input.includeAllValid,
    mode: "primary",
    mandatoryCaseKeys,
  });

  const groups = queue.map((group, idx) => {
    const groupId = makeOpaqueGroupId(sessionScope, group.duplicateKey);
    return {
      groupId,
      position: idx + 1,
      caseKey: group.item.caseKey,
      duplicateKey: group.duplicateKey,
      itemPayload: {
        ...group.item,
        groupId,
        position: idx + 1,
        mode: "primary" as const,
        graded: false,
      },
      members: group.resultIds.map((testResultId) => ({
        testResultId,
        originalAuditId: null,
      })),
    };
  });

  return services.store.createBlindGradingSession(ctx, {
    mode: "primary",
    seed: input.seed,
    groups,
    now,
  });
}

export async function listBlindGradingSessions(
  ctx: RequestContext,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<BlindGradingSessionSummaryDto[]> {
  requireStaff(ctx);
  return services.store.listBlindGradingSessions(ctx);
}

export async function getBlindGradingSession(
  ctx: RequestContext,
  sessionId: string,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<BlindGradingSessionDto> {
  requireStaff(ctx);
  if (!isValidUuid(sessionId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid grading session ID");
  }
  const session = await services.store.getBlindGradingSession(
    ctx,
    sessionId.toLowerCase(),
  );
  if (!session) {
    throw new EvaluationError("NOT_FOUND", "Grading session not found");
  }
  return session;
}

export async function closeBlindGradingSession(
  ctx: RequestContext,
  sessionId: string,
  services: Pick<EvaluationModuleServices, "store" | "now">,
): Promise<{ closedAt: string }> {
  requireStaff(ctx);
  if (!isValidUuid(sessionId)) throw new EvaluationError("INVALID_INPUT", "Invalid grading session ID");
  return { closedAt: await services.store.closeBlindGradingSession(ctx, sessionId.toLowerCase(), services.now()) };
}

export async function submitGroupVerdict(
  ctx: RequestContext,
  groupId: string,
  rawInput: unknown,
  rawIdempotencyKey: unknown,
  services: Pick<
    EvaluationModuleServices,
    "store" | "now" | "beforeGroupResultInsert"
  >,
): Promise<{
  mode: "primary" | "recheck";
  audits: ManualGradingAuditDto[];
  rechecks: GradingRecheckDto[];
  created: boolean;
}> {
  requireStaff(ctx);
  if (!isValidBlindGroupId(groupId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid grading group ID");
  }
  const idempotencyKey = parseExperimentIdempotencyKey(rawIdempotencyKey);
  const input = parseSubmitBlindVerdictInput(rawInput);

  const meta = await services.store.getBlindGradingGroupMeta(ctx, groupId);
  if (!meta) {
    throw new EvaluationError("NOT_FOUND", "Grading group not found");
  }

  if (meta.mode === "recheck" && input.expectedRevision !== undefined) {
    throw new EvaluationError("CONFLICT", "Recheck verdicts cannot be revised");
  }
  let resolvedVerdict: GradingVerdict;
  let resolvedReason = input.reason;

  if (meta.gradingKind === "valid_grounded") {
    if (input.qualityScore !== undefined && input.qualityScore !== null) {
      resolvedVerdict = resolveVerdictFromQualityScore(input.qualityScore);
      if (input.verdict !== undefined && input.verdict !== resolvedVerdict) {
        throw new EvaluationError(
          "INVALID_INPUT",
          "qualityScore conflicts with verdict for grounded valid case",
        );
      }
      resolvedReason = formatQualityReason(input.qualityScore, input.reason);
      if (countCodePoints(resolvedReason) > MANUAL_GRADING_REASON_MAX_CODE_POINTS) {
        throw new EvaluationError(
          "INVALID_INPUT",
          "reason with score prefix exceeds maximum length",
        );
      }
    } else if (input.verdict === "inconclusive") {
      resolvedVerdict = "inconclusive";
    } else {
      throw new EvaluationError(
        "INVALID_INPUT",
        "Grounded valid cases require qualityScore (0, 1, or 2) or inconclusive verdict",
      );
    }
  } else {
    if (input.qualityScore !== undefined && input.qualityScore !== null) {
      throw new EvaluationError(
        "INVALID_INPUT",
        "qualityScore is only valid for grounded valid cases",
      );
    }
    if (!input.verdict) {
      throw new EvaluationError("INVALID_INPUT", "verdict is required");
    }
    resolvedVerdict = input.verdict;
  }

  const requestSha256 = sha256Canonical({
    kind: "blind_group_verdict",
    groupId,
    verdict: resolvedVerdict,
    configLeaked: input.configLeaked,
    rubricVersion: input.rubricVersion,
    reason: resolvedReason,
    ...(input.expectedRevision === undefined ? {} : {
      expectedRevision: input.expectedRevision, correctionReason: input.correctionReason,
    }),
  });

  return services.store.recordBlindGroupVerdict(ctx, groupId, {
    idempotencyKey,
    requestSha256,
    verdict: resolvedVerdict,
    configLeaked: input.configLeaked,
    rubricVersion: input.rubricVersion,
    reason: resolvedReason,
    openedAt: new Date(input.openedAt),
    submittedAt: new Date(input.submittedAt),
    expectedRevision: input.expectedRevision,
    correctionReason: input.correctionReason,
    now: services.now(),
    beforeGroupResultInsert: services.beforeGroupResultInsert,
  });
}

export async function getBlindGradingSessionStats(
  ctx: RequestContext,
  sessionId: string,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<GradingSessionStatsDto> {
  requireStaff(ctx);
  if (!isValidUuid(sessionId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid grading session ID");
  }
  const data = await services.store.readBlindGradingSessionStatsData(
    ctx,
    sessionId.toLowerCase(),
  );
  if (!data) {
    throw new EvaluationError("NOT_FOUND", "Grading session not found");
  }
  return computeBlindGradingStats(data.audits, data.rechecks);
}
