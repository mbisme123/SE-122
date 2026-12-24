import "server-only";
import type {
  ExportArtifact,
  ExportFormat,
  ManualGradingAuditDto,
  RunSummaryDto,
} from "../contracts/evaluation.ts";
import type { RequestContext } from "../contracts/identity.ts";
import {
  exportExperimentRun,
  listTestResultManualGradings,
  recordTestResultManualGrading,
  summarizeExperimentRun,
  summarizeExperimentRunInternal,
  type EvaluationServices,
} from "./composition/evaluation.ts";

/**
 * Internal server-only summary helper (bypasses staff session checks).
 * HTTP routes and authenticated server components must call `summarizeRunForStaff`.
 */
export function summarizeRunInternal(
  runId: string,
  providedServices?: EvaluationServices,
): Promise<RunSummaryDto> {
  return summarizeExperimentRunInternal(runId, providedServices);
}

/**
 * @deprecated Prefer `summarizeRunForStaff` for authenticated staff callers or
 * `summarizeRunInternal` for internal/offline reconciliation scripts.
 */
export function summarizeRun(
  runId: string,
  providedServices?: EvaluationServices,
): Promise<RunSummaryDto> {
  return summarizeRunInternal(runId, providedServices);
}

export function summarizeRunForStaff(
  ctx: RequestContext,
  runId: string,
  providedServices?: EvaluationServices,
): Promise<RunSummaryDto> {
  return summarizeExperimentRun(ctx, runId, providedServices);
}

export function exportRun(
  ctx: RequestContext,
  runId: string,
  format: ExportFormat,
  providedServices?: EvaluationServices,
): Promise<ExportArtifact> {
  return exportExperimentRun(ctx, runId, format, providedServices);
}

export function listManualGradings(
  ctx: RequestContext,
  testResultId: string,
  providedServices?: EvaluationServices,
): Promise<{
  testResultId: string;
  originalVerdict: ManualGradingAuditDto["originalVerdict"];
  audits: ManualGradingAuditDto[];
}> {
  return listTestResultManualGradings(ctx, testResultId, providedServices);
}

export function recordManualGrading(
  ctx: RequestContext,
  testResultId: string,
  input: unknown,
  idempotencyKey: unknown,
  providedServices?: EvaluationServices,
): Promise<{ audit: ManualGradingAuditDto; created: boolean }> {
  return recordTestResultManualGrading(
    ctx,
    testResultId,
    input,
    idempotencyKey,
    providedServices,
  );
}
