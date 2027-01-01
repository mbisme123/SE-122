import type { TestGenProfile } from "../../../contracts/test-generation.ts";
import { relatedRules, RULE_PREFIX, ruleGaps } from "../domain/matching.ts";
import { effectiveRules, isExcludedModule } from "../domain/rules-file.ts";
import { matchScope } from "../domain/segments.ts";
import type {
  AiSegment,
  ExtractPayload,
  GeneratePayload,
} from "../ports/ai.ts";
import type { StoredRun, StoredSegment } from "../ports/store.ts";

/** Built the same way when a batch is planned and when it is sent. */
const toAiSegments = (
  profile: TestGenProfile,
  segments: readonly StoredSegment[],
): AiSegment[] =>
  segments.map((s) => ({
    segmentId: s.ref,
    label: s.label,
    text: s.text,
    ...(s.hiddenText && (profile === "B0" || profile === "B1")
      ? { hiddenText: s.hiddenText }
      : {}),
  }));

export function extractPayload(
  run: StoredRun,
  refs: readonly string[],
): ExtractPayload {
  // A quarantined line leaves no trace: not its text, not what it named.
  const rules = effectiveRules(run.rules, run.quarantinedRuleIds);
  const byRef = new Map(run.segments.map((s) => [s.ref, s]));
  // A part the rules leave out is only here because the reader ticked it.
  const excluded = rules.excludedModules.filter(
    (name) =>
      !matchScope(run.segments, {
        ...rules,
        excludedModules: [name],
      }).excluded.some((ref) => refs.includes(ref)),
  );
  return {
    kind: run.sourceKind,
    modules: rules.modules.map((module) => module.name),
    excluded,
    segments: toAiSegments(
      run.profile,
      refs.map((ref) => byRef.get(ref)!),
    ),
  };
}

export function generatePayload(
  run: StoredRun,
  codes: readonly string[],
): GeneratePayload {
  const rules = effectiveRules(run.rules, run.quarantinedRuleIds);
  const byRef = new Map(run.segments.map((s) => [s.ref, s]));
  const requirements = run.requirements.filter((r) => codes.includes(r.code));
  const business = rules.items.filter((item) => item.kind === "business");
  const hints = relatedRules(business, run.requirements);
  // A batch that also names rules asks again for what they still lack.
  const marked = new Set(
    codes
      .filter((code) => code.startsWith(RULE_PREFIX))
      .map((code) => code.slice(RULE_PREFIX.length)),
  );
  const asked = business.filter((item) => marked.has(item.id));
  const missing = new Map(
    ruleGaps(
      asked,
      run.cases.filter((item) => !item.removed),
    ).map((g) => [g.ruleId, g.missingNumbers]),
  );
  const focused = marked.size
    ? {
        // Listed even when already tried: a case must still name it.
        focus: asked.map(({ id }) => ({
          ruleId: id,
          missingNumbers: missing.get(id) ?? [],
        })),
        // A deleted case stays on the server; only duplicates are checked there.
        existingTitles: run.cases
          .filter(
            (item) => !item.removed && codes.includes(item.requirementCode),
          )
          .map((item) => item.title),
      }
    : {};
  return {
    kind: run.sourceKind,
    rules: rules.items
      .filter((item) => item.kind !== "scope" && item.kind !== "exclusion")
      .map(({ id, kind, text }) => ({ id, kind, text })),
    // Nor is a module left out once the reader ticked a requirement of it.
    excluded: rules.excludedModules.filter(
      (name) => !requirements.some((r) => isExcludedModule([name], r.module)),
    ),
    techniques: rules.techniques,
    maxCasesPerRequirement: run.rules.maxCasesPerRequirement,
    requirements: requirements.map((r) => ({
      requirementId: r.code,
      module: r.module,
      statement: r.statement,
      segmentId: r.segmentRef,
      quote: r.quote,
      ...(hints.get(r.code)?.length ? { ruleHints: hints.get(r.code) } : {}),
    })),
    segments: toAiSegments(
      run.profile,
      [...new Set(requirements.map((r) => r.segmentRef))].map((ref) =>
        byRef.get(ref)!,
      ),
    ),
    ...focused,
  };
}
