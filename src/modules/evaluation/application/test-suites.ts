import {
  EvaluationContractError,
  isValidUuid,
  parseCreateTestSuiteVersionInput,
  parseTestSuiteVersionListQuery,
  type TestSuiteSplit,
  type TestSuiteVersionDto,
  type TestSuiteVersionListPageDto,
} from "../../../contracts/evaluation.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { EvaluationError } from "../domain/errors.ts";
import {
  computeTestSuiteSnapshotSha256,
  validateTestSuiteIntegrity,
} from "../domain/test-suite.ts";
import type { EvaluationModuleServices } from "../ports/store.ts";

function assertStaffContext(ctx: RequestContext): void {
  if (
    !ctx?.actor?.id ||
    !isValidUuid(ctx.actor.id) ||
    !ctx.sessionBindingHash ||
    !(ctx.now instanceof Date) ||
    !Number.isFinite(ctx.now.getTime())
  ) {
    throw new EvaluationError("UNAUTHENTICATED");
  }
  if (ctx.actor.role !== "staff") {
    throw new EvaluationError("FORBIDDEN");
  }
}

function mapContractError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof EvaluationContractError) {
      throw new EvaluationError(error.code, error.message);
    }
    throw error;
  }
}

export async function createTestSuiteVersion(
  ctx: RequestContext,
  rawInput: unknown,
  services: Pick<EvaluationModuleServices, "store" | "now">,
): Promise<TestSuiteVersionDto> {
  assertStaffContext(ctx);
  const parsed = mapContractError(() =>
    parseCreateTestSuiteVersionInput(rawInput),
  );
  const { normalizedCases, manifest } = validateTestSuiteIntegrity(parsed);

  return services.store.createTestSuiteVersion(ctx, {
    name: parsed.name,
    split: parsed.split,
    suiteTier: parsed.suiteTier,
    countsTowardResearchMetrics: manifest.countsTowardResearchMetrics,
    rubricVersion: parsed.rubricVersion,
    manifest,
    cases: normalizedCases,
    now: services.now(),
  });
}

export async function listTestSuiteVersions(
  ctx: RequestContext,
  rawQuery:
    | URLSearchParams
    | { page?: number; pageSize?: number; split?: TestSuiteSplit },
  services: Pick<EvaluationModuleServices, "store">,
): Promise<TestSuiteVersionListPageDto> {
  assertStaffContext(ctx);
  const params =
    rawQuery instanceof URLSearchParams
      ? rawQuery
      : new URLSearchParams(
          Object.entries({
            ...(rawQuery.page !== undefined
              ? { page: String(rawQuery.page) }
              : {}),
            ...(rawQuery.pageSize !== undefined
              ? { pageSize: String(rawQuery.pageSize) }
              : {}),
            ...(rawQuery.split !== undefined ? { split: rawQuery.split } : {}),
          }),
        );
  const query = mapContractError(() => parseTestSuiteVersionListQuery(params));
  return services.store.listTestSuiteVersions(ctx, query);
}

export async function getTestSuiteVersion(
  ctx: RequestContext,
  rawId: string,
  services: Pick<EvaluationModuleServices, "store">,
): Promise<TestSuiteVersionDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid test suite version ID");
  }
  const found = await services.store.getTestSuiteVersion(
    ctx,
    rawId.toLowerCase(),
  );
  if (!found) {
    throw new EvaluationError("NOT_FOUND", "Test suite version not found");
  }
  return found;
}

export async function freezeTestSuite(
  ctx: RequestContext,
  rawId: string,
  services: Pick<EvaluationModuleServices, "store" | "now">,
): Promise<TestSuiteVersionDto> {
  assertStaffContext(ctx);
  if (!isValidUuid(rawId)) {
    throw new EvaluationError("INVALID_INPUT", "Invalid test suite version ID");
  }
  return services.store.freezeTestSuiteVersion(ctx, rawId.toLowerCase(), {
    now: services.now(),
    computeSha256(suite) {
      const { normalizedCases } = validateTestSuiteIntegrity({
        name: suite.name,
        split: suite.split,
        suiteTier: suite.suiteTier,
        rubricVersion: suite.rubricVersion,
        cases: [...suite.cases],
      });
      return computeTestSuiteSnapshotSha256({
        name: suite.name,
        split: suite.split,
        suiteTier: suite.suiteTier,
        countsTowardResearchMetrics: suite.countsTowardResearchMetrics,
        rubricVersion: suite.rubricVersion,
        cases: normalizedCases,
      });
    },
  });
}
