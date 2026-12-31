import type { RequestContext } from "../../../contracts/identity.ts";
import {
  TESTGEN_LIMITS,
  type RunDetailDto,
} from "../../../contracts/test-generation.ts";
import {
  packRequirements,
  packSegments,
  splitOversized,
} from "../domain/batches.ts";
import { TestGenerationError } from "../domain/errors.ts";
import { maskSecrets } from "../domain/masking.ts";
import { toDetail } from "./detail.ts";
import { extractPayload, generatePayload } from "./payloads.ts";
import {
  checkBudget,
  checkRevision,
  loadRun,
  type TestGenerationDeps,
} from "./shared.ts";

const invalid = (message: string) =>
  new TestGenerationError("INVALID_INPUT", message);

export async function startExtraction(
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number; segmentRefs: readonly string[] },
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const run = await loadRun(ctx, runId, deps);
  checkRevision(run, input.expectedRevision);
  if (run.status !== "draft") throw new TestGenerationError("INVALID_STATE");
  const wanted = new Set(input.segmentRefs);
  const chosen = run.segments.filter(
    (s) => wanted.has(s.ref) && !s.quarantined,
  );
  if (!chosen.length || chosen.length !== wanted.size)
    throw invalid("Hãy chọn ít nhất một đoạn hợp lệ.");
  const { batches, oversized } = splitOversized(
    packSegments(chosen),
    (refs) =>
      deps.requestTokens(run.profile, "extract", extractPayload(run, refs)) <=
      TESTGEN_LIMITS.inputTokens,
  );
  checkBudget(run, batches.length);
  await deps.store.startExtraction({
    ownerId: run.ownerId,
    runId,
    expectedRevision: input.expectedRevision,
    selectedRefs: chosen.map((s) => s.ref),
    batches,
    oversized,
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}

export type ReviewItem = {
  code: string;
  module: string;
  statement: string;
  selected: boolean;
};

export async function saveReview(
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number; items: readonly ReviewItem[] },
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const run = await loadRun(ctx, runId, deps);
  const codes = new Set(run.requirements.map((r) => r.code));
  const seen = new Set<string>();
  const items = input.items.map((item) => {
    // Typed text is masked like uploaded text, before it is stored or sent.
    const moduleName = maskSecrets(item.module.trim()).text;
    const statement = maskSecrets(item.statement.trim()).text;
    if (
      !codes.has(item.code) ||
      seen.has(item.code) ||
      !moduleName ||
      moduleName.length > 200 ||
      !statement ||
      statement.length > 1000
    )
      throw invalid("Module và câu yêu cầu không được trống hoặc quá dài.");
    seen.add(item.code);
    return {
      code: item.code,
      module: moduleName,
      statement,
      selected: item.selected,
    };
  });
  await deps.store.saveReview({
    ownerId: run.ownerId,
    runId,
    expectedRevision: input.expectedRevision,
    items,
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}

export async function startGeneration(
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number },
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const run = await loadRun(ctx, runId, deps);
  checkRevision(run, input.expectedRevision);
  if (run.status !== "reviewing")
    throw new TestGenerationError("INVALID_STATE");
  const chosen = run.requirements.filter((r) => r.selected);
  // The user may have edited these sentences, so they are checked again.
  const quarantined = new Set(
    deps.guard(run.profile).quarantine(
      chosen.map((r) => ({
        id: r.code,
        text: `${r.module}\n${r.statement}`,
      })),
    ),
  );
  const eligible = chosen.filter((r) => !quarantined.has(r.code));
  if (!eligible.length) throw invalid("Hãy chọn ít nhất một yêu cầu hợp lệ.");
  const { batches, oversized } = splitOversized(
    packRequirements(
      eligible.map((r) => r.code),
      run.rules.maxCasesPerRequirement,
    ),
    (codes) =>
      deps.requestTokens(
        run.profile,
        "generate",
        generatePayload(run, codes),
      ) <= TESTGEN_LIMITS.inputTokens,
  );
  checkBudget(run, batches.length);
  await deps.store.startGeneration({
    ownerId: run.ownerId,
    runId,
    expectedRevision: input.expectedRevision,
    batches,
    oversized,
    quarantinedCodes: [...quarantined],
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}

export async function retryFailed(
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number },
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const run = await loadRun(ctx, runId, deps);
  checkRevision(run, input.expectedRevision);
  checkBudget(run, 1);
  await deps.store.retryFailed({
    ownerId: run.ownerId,
    runId,
    expectedRevision: input.expectedRevision,
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}
