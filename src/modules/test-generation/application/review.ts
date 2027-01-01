import type { RequestContext } from "../../../contracts/identity.ts";
import {
  TESTGEN_LIMITS,
  type PlanDto,
  type RunDetailDto,
} from "../../../contracts/test-generation.ts";
import {
  packRequirements,
  packSegments,
  splitOversized,
} from "../domain/batches.ts";
import { TestGenerationError } from "../domain/errors.ts";
import { maskSecrets } from "../domain/masking.ts";
import { supplementOf, toDetail } from "./detail.ts";
import { extractPayload, generatePayload } from "./payloads.ts";
import type { StoredRun, StoredSegment } from "../ports/store.ts";
import {
  checkBudget,
  checkRevision,
  loadRun,
  type TestGenerationDeps,
} from "./shared.ts";

const invalid = (message: string) =>
  new TestGenerationError("INVALID_INPUT", message);

function planExtraction(
  run: StoredRun,
  chosen: readonly StoredSegment[],
  deps: TestGenerationDeps,
) {
  return splitOversized(
    packSegments(chosen),
    (refs) =>
      deps.requestTokens(run.profile, "extract", extractPayload(run, refs)) <=
      TESTGEN_LIMITS.inputTokens,
  );
}

/** Halves generation batches until each one fits in one request. */
const fitGeneration = (
  run: StoredRun,
  batches: readonly string[][],
  deps: TestGenerationDeps,
) =>
  splitOversized(
    batches,
    (items) =>
      deps.requestTokens(
        run.profile,
        "generate",
        generatePayload(run, items),
      ) <= TESTGEN_LIMITS.inputTokens,
  );

const groupRequirements = (
  run: StoredRun,
  codes: readonly string[],
  deps: TestGenerationDeps,
) =>
  fitGeneration(
    run,
    packRequirements(codes, run.rules.maxCasesPerRequirement),
    deps,
  );

function planGeneration(run: StoredRun, deps: TestGenerationDeps) {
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
  return {
    quarantined: [...quarantined],
    ...groupRequirements(
      run,
      eligible.map((r) => r.code),
      deps,
    ),
  };
}

/**
 * Plans the next step for the current choice without changing anything, so
 * the page shows the number the run will really use.
 */
export async function planRun(
  ctx: RequestContext,
  runId: string,
  input: { segmentRefs: readonly string[]; items: readonly ReviewItem[] },
  deps: TestGenerationDeps,
): Promise<PlanDto> {
  const run = await loadRun(ctx, runId, deps);
  let plan: { batches: string[][]; oversized: string[][] };
  if (run.status === "draft") {
    const wanted = new Set(input.segmentRefs);
    plan = planExtraction(
      run,
      run.segments.filter((s) => wanted.has(s.ref) && !s.quarantined),
      deps,
    );
  } else if (run.status === "reviewing") {
    const edits = new Map(input.items.map((item) => [item.code, item]));
    plan = planGeneration(
      {
        ...run,
        requirements: run.requirements.map((r) => {
          const edit = edits.get(r.code);
          return edit
            ? {
                ...r,
                module: maskSecrets(edit.module.trim()).text,
                statement: maskSecrets(edit.statement.trim()).text,
                selected: edit.selected,
              }
            : r;
        }),
      },
      deps,
    );
  } else throw new TestGenerationError("INVALID_STATE");
  return { calls: plan.batches.length, oversized: plan.oversized.length };
}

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
  const { batches, oversized } = planExtraction(run, chosen, deps);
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
  const { batches, oversized, quarantined } = planGeneration(run, deps);
  if (!batches.length && !oversized.length)
    throw invalid("Hãy chọn ít nhất một yêu cầu hợp lệ.");
  checkBudget(run, batches.length);
  await deps.store.startGeneration({
    ownerId: run.ownerId,
    runId,
    expectedRevision: input.expectedRevision,
    batches,
    oversized,
    quarantinedCodes: quarantined,
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}

/** Asks again, for a finished run, about the rules still short of cases. */
export async function supplementRules(
  ctx: RequestContext,
  runId: string,
  input: { expectedRevision: number },
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const run = await loadRun(ctx, runId, deps);
  checkRevision(run, input.expectedRevision);
  if (run.status !== "completed")
    throw new TestGenerationError("INVALID_STATE");
  const planned = supplementOf(run).batches;
  if (!planned.length)
    throw invalid(
      "Không còn quy tắc thiếu test case nào gắn được với yêu cầu đã chọn.",
    );
  const { batches, oversized } = fitGeneration(run, planned, deps);
  if (!batches.length)
    throw invalid("Phần cần sinh bổ sung quá dài cho một lượt gọi AI.");
  checkBudget(run, batches.length);
  await deps.store.startSupplement({
    ownerId: run.ownerId,
    runId,
    expectedRevision: input.expectedRevision,
    batches,
    oversized,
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
    group: (codes) => groupRequirements(run, codes, deps).batches,
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}
