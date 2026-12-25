import {
  isValidUuid,
  parseCreateManualGradingInput,
  parseExperimentIdempotencyKey,
  parseRunExportQuery,
  type ExportArtifact,
  type ExportFormat,
  type ManualGradingAuditDto,
  type RunSummaryDto,
} from "../../../contracts/evaluation.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { EvaluationError } from "../domain/errors.ts";
import {
  buildRunSummary,
  buildSafeExportArtifact,
  type RunReportOptions,
} from "../domain/reporting.ts";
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

export async function summarizeExperimentRun(
  ctx: RequestContext,
  runId: string,
  services: Pick<EvaluationModuleServices, "store" | "now">,
  options?: RunReportOptions,
): Promise<RunSummaryDto> {
  requireStaff(ctx);
  if (!isValidUuid(runId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const bundle = await services.store.readRunReportBundle(
    ctx,
    runId.toLowerCase(),
  );
  if (!bundle) {
    throw new EvaluationError("NOT_FOUND", "Experiment run not found");
  }
  return buildRunSummary(bundle, services.now(), options);
}

export async function summarizeExperimentRunInternal(
  runId: string,
  services: Pick<EvaluationModuleServices, "store" | "now">,
  options?: RunReportOptions,
): Promise<RunSummaryDto> {
  if (!isValidUuid(runId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const bundle = await services.store.readRunReportBundleInternal(
    runId.toLowerCase(),
  );
  if (!bundle) {
    throw new EvaluationError("NOT_FOUND", "Experiment run not found");
  }
  return buildRunSummary(bundle, services.now(), options);
}

export async function exportExperimentRun(
  ctx: RequestContext,
  runId: string,
  format: ExportFormat,
  services: Pick<EvaluationModuleServices, "store" | "now">,
  options?: RunReportOptions,
): Promise<ExportArtifact> {
  requireStaff(ctx);
  if (!isValidUuid(runId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid experiment run ID");
  }
  const parsedQuery = parseRunExportQuery(new URLSearchParams({ format }));
  const bundle = await services.store.readRunReportBundle(
    ctx,
    runId.toLowerCase(),
  );
  if (!bundle) {
    throw new EvaluationError("NOT_FOUND", "Experiment run not found");
  }
  return buildSafeExportArtifact(
    bundle,
    parsedQuery.format,
    services.now(),
    options,
  );
}

export async function listTestResultManualGradings(
  ctx: RequestContext,
  testResultId: string,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<{
  testResultId: string;
  originalVerdict: ManualGradingAuditDto["originalVerdict"];
  audits: ManualGradingAuditDto[];
}> {
  requireStaff(ctx);
  if (!isValidUuid(testResultId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid test result ID");
  }
  const data = await services.store.listManualGradings(
    ctx,
    testResultId.toLowerCase(),
  );
  if (!data) {
    throw new EvaluationError("NOT_FOUND", "Test result not found");
  }
  return data;
}

export async function recordTestResultManualGrading(
  ctx: RequestContext,
  testResultId: string,
  rawInput: unknown,
  rawIdempotencyKey: unknown,
  services: Pick<EvaluationModuleServices, "store" | "now">,
): Promise<{ audit: ManualGradingAuditDto; created: boolean }> {
  requireStaff(ctx);
  if (!isValidUuid(testResultId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid test result ID");
  }
  const idempotencyKey = parseExperimentIdempotencyKey(rawIdempotencyKey);
  const input = parseCreateManualGradingInput(rawInput);
  const canonicalResultId = testResultId.toLowerCase();
  const requestSha256 = sha256Canonical({
    kind: "manual_grading_audit_create",
    testResultId: canonicalResultId,
    verdict: input.verdict,
    rubricVersion: input.rubricVersion,
    reason: input.reason,
  });

  return services.store.recordManualGrading(ctx, canonicalResultId, {
    idempotencyKey,
    requestSha256,
    verdict: input.verdict,
    rubricVersion: input.rubricVersion,
    reason: input.reason,
    now: services.now(),
  });
}
