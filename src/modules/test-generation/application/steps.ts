import { createHash } from "node:crypto";
import { GenerationError } from "../../../contracts/ai.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { StepResultDto } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";
import { RULE_PREFIX } from "../domain/matching.ts";
import {
  acceptCases,
  acceptRequirements,
  OTHER_MODULE,
} from "../domain/results.ts";
import { plain } from "../domain/text.ts";
import type { TestGenerationAi } from "../ports/ai.ts";
import type { BatchOutcome, ClaimedBatch, StoredRun } from "../ports/store.ts";
import { progressOf } from "./detail.ts";
import { extractPayload, generatePayload } from "./payloads.ts";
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
        split = halve(batch.items);
        if (!split) errorCode = "OUTPUT_TOO_LONG";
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

/** Halves the work of a batch; rules asked about go with both halves. */
function halve(items: string[]): [string[], string[]] | undefined {
  const rules = items.filter((item) => item.startsWith(RULE_PREFIX));
  const rest = items.filter((item) => !item.startsWith(RULE_PREFIX));
  const [many, kept] = rest.length > 1 ? [rest, rules] : [rules, rest];
  if (many.length < 2) return undefined;
  const half = Math.ceil(many.length / 2);
  return [
    [...many.slice(0, half), ...kept],
    [...many.slice(half), ...kept],
  ];
}

class SourceChanged extends Error {}

async function execute(
  run: StoredRun,
  batch: ClaimedBatch,
  ai: TestGenerationAi,
): Promise<BatchOutcome> {
  const byRef = new Map(run.segments.map((s) => [s.ref, s]));
  const unchanged = (segments: readonly { segmentId: string }[]) => {
    if (
      (run.profile === "B2" || run.profile === "B3") &&
      segments.some(({ segmentId }) => {
        const s = byRef.get(segmentId)!;
        return createHash("sha256").update(s.text).digest("hex") !== s.sha256;
      })
    )
      throw new SourceChanged();
  };

  if (batch.stage === "extract") {
    const payload = extractPayload(run, batch.items);
    unchanged(payload.segments);
    const answer = await ai.extract(payload);
    const result = acceptRequirements(
      answer.items,
      batch.items.map((ref) => byRef.get(ref)!),
      payload.modules,
      run.profile,
      payload.excluded,
    );
    return {
      inputTokens: answer.inputTokens,
      outputTokens: answer.outputTokens,
      rejected: result.rejected,
      requirements: result.accepted.map((item) => ({
        ...item,
        selected:
          item.module !== OTHER_MODULE &&
          !payload.excluded.some((name) => plain(name) === plain(item.module)),
      })),
      cases: [],
      rejectedCodes: [],
    };
  }

  const payload = generatePayload(run, batch.items);
  unchanged(payload.segments);
  const answer = await ai.generate(payload);
  const result = acceptCases(
    answer.items,
    {
      requirements: run.requirements.filter((r) =>
        batch.items.includes(r.code),
      ),
      segments: payload.segments.map((s) => byRef.get(s.segmentId)!),
      ruleIds: payload.rules.map((item) => item.id),
      techniques: payload.techniques,
      maxCasesPerRequirement: run.rules.maxCasesPerRequirement,
      ruleTexts: payload.rules.map((item) => item.text),
      ...(payload.focus
        ? {
            focus: payload.focus.map((item) => item.ruleId),
            existing: run.cases.filter((item) =>
              batch.items.includes(item.requirementCode),
            ),
          }
        : {}),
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
        !code.startsWith(RULE_PREFIX) &&
        !covered.has(code) &&
        answer.items.some((item) => item.requirementId === code),
    ),
  };
}
