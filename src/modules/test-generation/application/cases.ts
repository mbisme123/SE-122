import type { RequestContext } from "../../../contracts/identity.ts";
import type { RunDetailDto } from "../../../contracts/test-generation.ts";
import { editedCase, type CaseFields } from "../domain/case-edit.ts";
import { TestGenerationError } from "../domain/errors.ts";
import { effectiveRules } from "../domain/rules-file.ts";
import { toDetail } from "./detail.ts";
import { checkRevision, loadRun, type TestGenerationDeps } from "./shared.ts";

type Change = { expectedRevision: number };

/** Cases change only in a finished run, by its owner. */
async function loadCase(
  ctx: RequestContext,
  runId: string,
  caseId: string,
  input: Change,
  deps: TestGenerationDeps,
) {
  const run = await loadRun(ctx, runId, deps);
  checkRevision(run, input.expectedRevision);
  if (run.status !== "completed")
    throw new TestGenerationError("INVALID_STATE");
  const item = run.cases.find((c) => c.id === caseId && !c.removed);
  if (!item)
    throw new TestGenerationError("NOT_FOUND", "Không tìm thấy test case.");
  return { run, item };
}

export async function editCase(
  ctx: RequestContext,
  runId: string,
  caseId: string,
  input: Change & { fields: CaseFields },
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const { run, item } = await loadCase(ctx, runId, caseId, input, deps);
  const rules = effectiveRules(run.rules, run.quarantinedRuleIds);
  const requirement = run.requirements.find(
    (r) => r.code === item.requirementCode,
  )!;
  const fields = editedCase(input.fields, {
    techniques: rules.techniques,
    segmentText: run.segments.find((s) => s.ref === requirement.segmentRef)!
      .text,
    ruleTexts: rules.items
      .filter((r) => r.kind !== "scope" && r.kind !== "exclusion")
      .map((r) => r.text),
  });
  await deps.store.editCase({
    ownerId: run.ownerId,
    runId,
    caseId,
    expectedRevision: input.expectedRevision,
    fields,
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}

export async function deleteCase(
  ctx: RequestContext,
  runId: string,
  caseId: string,
  input: Change,
  deps: TestGenerationDeps,
): Promise<RunDetailDto> {
  const { run } = await loadCase(ctx, runId, caseId, input, deps);
  await deps.store.removeCase({
    ownerId: run.ownerId,
    runId,
    caseId,
    expectedRevision: input.expectedRevision,
    now: deps.now(),
  });
  return toDetail(await loadRun(ctx, runId, deps));
}
