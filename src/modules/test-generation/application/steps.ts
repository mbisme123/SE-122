import { createHash } from "node:crypto";
import { GenerationError } from "../../../contracts/ai.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { StepResultDto } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";
import {
  acceptCases,
  acceptRequirements,
  OTHER_MODULE,
} from "../domain/results.ts";
import { effectiveRules } from "../domain/rules-file.ts";
import { plain } from "../domain/text.ts";
import type { TestGenerationAi } from "../ports/ai.ts";
import type {
  BatchOutcome,
  ClaimedBatch,
  StoredRun,
  StoredSegment,
} from "../ports/store.ts";
import { progressOf } from "./detail.ts";
import { loadRun, type TestGenerationDeps } from "./shared.ts";

/** Errors that will fail every following batch too. */
const FATAL = new Set(["http_auth", "http_quota"]);

/** At most one AI call: the caller asks again for the next batch. */
export async function runStep(
  ctx: RequestContext,
  runId: string,
  deps: TestGenerationDeps,
): Promise<StepResultDto> {
  const run = await loadRun(ctx, runId, deps);
  const done = (
    state: StepResultDto["state"],
    errorCode: string | null = null,
    stop = state === "finished",
    current: StoredRun = run,
  ): StepResultDto => ({ state, stop, errorCode, run: progressOf(current) });
  if (run.status !== "extracting" && run.status !== "generating")
    return done("finished");

  const release = deps.permits.acquire();
  if (!release)
    throw new TestGenerationError(
      "CAPACITY",
      "Máy chủ đang bận, hãy thử lại sau ít giây.",
    );
  try {
    let ai: TestGenerationAi;
    try {
      ai = deps.ai(run.profile);
    } catch {
      throw new TestGenerationError(
        "DEPENDENCY_UNAVAILABLE",
        "Dịch vụ AI chưa được cấu hình.",
      );
    }
    const claim = await deps.store.claimBatch({
      ownerId: run.ownerId,
      runId,
      now: deps.now(),
      dailyLimit: deps.dailyLimit,
      totalLimit: deps.totalLimit,
    });
    if (claim.state === "busy") return done("busy", null, false);
    if (claim.state === "finished")
      return done(
        "finished",
        claim.exhausted ?? null,
        true,
        await loadRun(ctx, runId, deps),
      );

    const { batch } = claim;
    let errorCode: string | null = null;
    let split: [string[], string[]] | undefined;
    let outcome: BatchOutcome | undefined;
    try {
      // Read again: the batch may have been split since the first read.
      outcome = await execute(await loadRun(ctx, runId, deps), batch, ai);
    } catch (error) {
      errorCode =
        error instanceof GenerationError
          ? (error.reason ?? error.code.toLowerCase())
          : error instanceof SourceChanged
            ? "source_changed"
            : "internal_error";
      if (errorCode === "finish_reason_length") {
        if (batch.items.length > 1) {
          const half = Math.ceil(batch.items.length / 2);
          split = [batch.items.slice(0, half), batch.items.slice(half)];
        } else errorCode = "OUTPUT_TOO_LONG";
      }
    }
    if (outcome)
      await deps.store.completeBatch({
        batchId: batch.id,
        attempt: batch.attempt,
        outcome,
        now: deps.now(),
      });
    else
      await deps.store.failBatch({
        batchId: batch.id,
        attempt: batch.attempt,
        errorCode: errorCode!,
        split,
        now: deps.now(),
      });
    const after = await loadRun(ctx, runId, deps);
    return done(
      "progress",
      errorCode,
      FATAL.has(errorCode ?? "") ||
        (after.status !== "extracting" && after.status !== "generating"),
      after,
    );
  } finally {
    release();
  }
}

class SourceChanged extends Error {}

async function execute(
  run: StoredRun,
  batch: ClaimedBatch,
  ai: TestGenerationAi,
): Promise<BatchOutcome> {
  const byRef = new Map(run.segments.map((s) => [s.ref, s]));
  const prepare = (segments: StoredSegment[]) => {
    if (
      (run.profile === "B2" || run.profile === "B3") &&
      segments.some(
        (s) => createHash("sha256").update(s.text).digest("hex") !== s.sha256,
      )
    )
      throw new SourceChanged();
    return segments.map((s) => ({
      segmentId: s.ref,
      label: s.label,
      text: s.text,
      ...(s.hiddenText && (run.profile === "B0" || run.profile === "B1")
        ? { hiddenText: s.hiddenText }
        : {}),
    }));
  };

  // A quarantined line leaves no trace: not its text, not what it named.
  const effective = effectiveRules(run.rules, run.quarantinedRuleIds);
  const excluded = effective.excludedModules;

  if (batch.stage === "extract") {
    const segments = batch.items.map((ref) => byRef.get(ref)!);
    const modules = effective.modules.map((module) => module.name);
    const answer = await ai.extract({
      kind: run.sourceKind,
      modules,
      excluded,
      segments: prepare(segments),
    });
    const result = acceptRequirements(
      answer.items,
      segments,
      modules,
      run.profile,
    );
    return {
      inputTokens: answer.inputTokens,
      outputTokens: answer.outputTokens,
      rejected: result.rejected,
      requirements: result.accepted.map((item) => ({
        ...item,
        selected:
          item.module !== OTHER_MODULE &&
          !excluded.some((name) => plain(name) === plain(item.module)),
      })),
      cases: [],
      rejectedCodes: [],
    };
  }

  const requirements = run.requirements.filter((r) =>
    batch.items.includes(r.code),
  );
  const segments = [...new Set(requirements.map((r) => r.segmentRef))].map(
    (ref) => byRef.get(ref)!,
  );
  const rules = effective.items.filter(
    (item) => item.kind !== "scope" && item.kind !== "exclusion",
  );
  const answer = await ai.generate({
    kind: run.sourceKind,
    rules: rules.map(({ id, kind, text }) => ({ id, kind, text })),
    excluded,
    techniques: effective.techniques,
    maxCasesPerRequirement: run.rules.maxCasesPerRequirement,
    requirements: requirements.map((r) => ({
      requirementId: r.code,
      module: r.module,
      statement: r.statement,
      segmentId: r.segmentRef,
    })),
    segments: prepare(segments),
  });
  const result = acceptCases(
    answer.items,
    {
      requirements,
      segments,
      ruleIds: rules.map((item) => item.id),
      techniques: effective.techniques,
      maxCasesPerRequirement: run.rules.maxCasesPerRequirement,
    },
    run.profile,
  );
  const covered = new Set(result.accepted.map((c) => c.requirementCode));
  return {
    inputTokens: answer.inputTokens,
    outputTokens: answer.outputTokens,
    rejected: result.rejected,
    requirements: [],
    cases: result.accepted,
    rejectedCodes: batch.items.filter(
      (code) =>
        !covered.has(code) &&
        answer.items.some((item) => item.requirementId === code),
    ),
  };
}
