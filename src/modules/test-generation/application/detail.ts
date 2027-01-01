import {
  TECHNIQUES,
  type RunDetailDto,
  type RunProgressDto,
  type SegmentGapReason,
  type TestCaseDto,
  type UncoveredReason,
} from "../../../contracts/test-generation.ts";
import { MASK } from "../domain/masking.ts";
import {
  planSupplement,
  ruleGaps,
  similarRequirements,
} from "../domain/matching.ts";
import { effectiveRules, isExcludedModule } from "../domain/rules-file.ts";
import { matchScope } from "../domain/segments.ts";
import { plain } from "../domain/text.ts";
import type { StoredRequirement, StoredRun } from "../ports/store.ts";

export function progressOf(run: StoredRun): RunProgressDto {
  const stage =
    run.status === "extracting" || run.status === "reviewing"
      ? "extract"
      : "generate";
  const batches = run.batches.filter(
    (batch) => batch.stage === stage && batch.status !== "split",
  );
  return {
    status: run.status,
    revision: run.revision,
    callsUsed: run.callsUsed,
    callLimit: run.callLimit,
    totalBatches: batches.length,
    doneBatches: batches.filter((batch) => batch.status === "done").length,
    failedBatches: batches.filter((batch) => batch.status === "failed").length,
  };
}

const slug = (value: string) =>
  plain(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 30) || "CHUNG";

/** Ordered as the rules ask, then numbered so that no code repeats. */
export function numberedCases(run: StoredRun): TestCaseDto[] {
  const requirements = new Map(run.requirements.map((r) => [r.code, r]));
  const segments = new Map(run.segments.map((s) => [s.ref, s]));
  const modules = run.rules.modules.map((module) => module.name);
  for (const requirement of run.requirements)
    if (!modules.includes(requirement.module)) modules.push(requirement.module);
  const rank = (item: StoredRun["cases"][number]) =>
    run.rules.groupBy === "module"
      ? modules.indexOf(requirements.get(item.requirementCode)!.module)
      : run.rules.groupBy === "technique"
        ? TECHNIQUES.indexOf(item.technique)
        : 0;
  const counters = new Map<string, number>();
  return run.cases
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index)
    .map(({ item }) => {
      const requirement = requirements.get(item.requirementCode)!;
      const segment = segments.get(requirement.segmentRef)!;
      const prefix = run.rules.codePattern
        .replaceAll("{MODULE}", slug(requirement.module))
        .replaceAll("{YC}", requirement.code);
      const number = (counters.get(prefix) ?? 0) + 1;
      counters.set(prefix, number);
      return {
        ...item,
        code: prefix.replaceAll("{STT}", String(number).padStart(3, "0")),
        module: requirement.module,
        segmentLabel: segment.label,
        startLine: segment.startLine,
        endLine: segment.endLine,
        page: segment.page,
      };
    });
}

const NO_BUDGET = new Set(["call_limit", "total_limit"]);

function uncoveredReason(
  run: StoredRun,
  requirement: StoredRequirement,
): UncoveredReason {
  if (requirement.quarantined) return "quarantined";
  const batches = run.batches.filter(
    (batch) =>
      batch.stage === "generate" &&
      batch.status !== "split" &&
      batch.items.includes(requirement.code),
  );
  if (batches.some((b) => b.status === "pending" || b.status === "running"))
    return "pending";
  const failed = batches.filter((b) => b.status === "failed");
  if (failed.length)
    return failed.every((b) => NO_BUDGET.has(b.errorCode ?? ""))
      ? "no_budget"
      : "batch_failed";
  return batches.some((b) => b.rejectedCodes.includes(requirement.code))
    ? "rejected"
    : "none_returned";
}

function segmentGaps(run: StoredRun) {
  return run.segments.flatMap(
    (segment): { ref: string; reason: SegmentGapReason }[] => {
      const gap = (reason: SegmentGapReason) => [{ ref: segment.ref, reason }];
      if (segment.quarantined) return gap("quarantined");
      if (!segment.selected || run.status === "draft") return [];
      const batches = run.batches.filter(
        (batch) =>
          batch.stage === "extract" &&
          batch.status !== "split" &&
          batch.items.includes(segment.ref),
      );
      if (batches.some((batch) => batch.status === "done")) return [];
      if (batches.some((batch) => batch.status !== "failed"))
        return gap("pending");
      return gap(
        batches.every((batch) => NO_BUDGET.has(batch.errorCode ?? ""))
          ? "no_budget"
          : "extract_failed",
      );
    },
  );
}

/** The business rules still short of cases, and the batches that would ask. */
export function supplementOf(run: StoredRun) {
  const business = effectiveRules(
    run.rules,
    run.quarantinedRuleIds,
  ).items.filter((item) => item.kind === "business");
  const gaps = ruleGaps(business, run.cases);
  const short = new Set(gaps.map((gap) => gap.ruleId));
  const plan = planSupplement(
    business.filter((item) => short.has(item.id)),
    run.requirements.filter((r) => r.selected && !r.quarantined),
    new Map(
      gaps.map(({ ruleId }) => [
        ruleId,
        run.cases
          .filter((item) => item.ruleIds.includes(ruleId))
          .map((item) => item.requirementCode),
      ]),
    ),
  );
  return {
    gaps,
    batches: plan.batches,
    ruleIds: [...short].filter((id) => !plan.skipped.includes(id)),
  };
}

export function toDetail(run: StoredRun): RunDetailDto {
  const cases = numberedCases(run);
  const rules = effectiveRules(run.rules, run.quarantinedRuleIds);
  const excluded = new Set(matchScope(run.segments, rules).excluded);
  const covered = new Set(cases.map((item) => item.requirementCode));
  const started = run.status === "generating" || run.status === "completed";
  const labels = new Map(run.segments.map((s) => [s.ref, s.label]));
  const extracted = new Set(
    run.batches
      .filter((b) => b.stage === "extract" && b.status === "done")
      .flatMap((b) => b.items),
  );
  const withRequirement = new Set(run.requirements.map((r) => r.segmentRef));
  const failures = new Map<string, number>();
  for (const batch of run.batches)
    if (batch.status === "failed")
      failures.set(
        batch.errorCode ?? "unknown",
        (failures.get(batch.errorCode ?? "unknown") ?? 0) + 1,
      );
  const similar = similarRequirements(run.requirements);
  const supplement =
    run.status === "completed"
      ? supplementOf(run)
      : { gaps: [], batches: [], ruleIds: [] };
  return {
    id: run.id,
    sourceName: run.sourceName,
    sourceKind: run.sourceKind,
    status: run.status,
    createdAt: run.createdAt.toISOString(),
    progress: progressOf(run),
    profile: run.profile,
    // Every line is shown; what is drawn from the lines follows the filter.
    rules: { ...rules, items: run.rules.items },
    warnings: run.warnings,
    segments: run.segments.map((s) => ({
      ref: s.ref,
      label: s.label,
      chars: s.text.length + s.hiddenText.length,
      preview:
        run.status !== "draft" || s.quarantined
          ? null
          : (run.profile === "B0" || run.profile === "B1") && s.hiddenText
            ? `${s.text}\n${s.hiddenText}`
            : s.text,
      selected: s.selected,
      quarantined: s.quarantined,
      masked: s.text.split(MASK).length - 1,
      excluded: excluded.has(s.ref),
      startLine: s.startLine,
      endLine: s.endLine,
      page: s.page,
    })),
    quarantinedRuleIds: run.quarantinedRuleIds,
    skipped: run.skipped,
    failures: [...failures].map(([errorCode, count]) => ({ errorCode, count })),
    requirements: run.requirements.map((r) => ({
      code: r.code,
      module: r.module,
      statement: r.statement,
      segmentRef: r.segmentRef,
      segmentLabel: labels.get(r.segmentRef) ?? "",
      quote: r.quote,
      evidenceOk: r.evidenceOk,
      selected: r.selected,
      quarantined: r.quarantined,
      similarTo: similar.get(r.code) ?? null,
      excludedByRules: isExcludedModule(rules.excludedModules, r.module),
    })),
    cases,
    coverage: {
      uncovered: started
        ? run.requirements
            .filter((r) => r.selected && !covered.has(r.code))
            .map((r) => ({
              requirementCode: r.code,
              reason: uncoveredReason(run, r),
            }))
        : [],
      segmentGaps: segmentGaps(run),
      emptySegmentRefs: run.segments
        .filter((s) => extracted.has(s.ref) && !withRequirement.has(s.ref))
        .map((s) => s.ref),
      unusedTechniques: rules.techniques.filter(
        (technique) => !cases.some((item) => item.technique === technique),
      ),
      ruleGaps: supplement.gaps,
      supplement: {
        ruleIds: supplement.ruleIds,
        calls: supplement.batches.length,
      },
      rejected: run.rejected,
    },
  };
}
