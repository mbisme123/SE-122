import type { RequestContext } from "../../../contracts/identity.ts";
import type { TestGenProfile } from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";
import type {
  ExtractPayload,
  GeneratePayload,
  TestGenerationAi,
  TestGenerationGuard,
} from "../ports/ai.ts";
import type { SourceReader } from "../ports/reader.ts";
import type { StoredRun, TestGenerationStore } from "../ports/store.ts";

export type TestGenerationDeps = {
  store: TestGenerationStore;
  reader: SourceReader;
  /** Profile and model given to new runs; a run keeps its own. */
  profile: TestGenProfile;
  modelId: string;
  guard(profile: TestGenProfile): TestGenerationGuard;
  /** Built only when a batch is about to run, so uploads need no API key. */
  ai(profile: TestGenProfile): TestGenerationAi;
  /** Size of the whole request, known without an API key. */
  requestTokens(
    profile: TestGenProfile,
    stage: "extract" | "generate",
    payload: ExtractPayload | GeneratePayload,
  ): number;
  permits: { acquire(): (() => void) | null };
  dailyLimit: number;
  /** Cap on all calls ever kept in the database; null when not set. */
  totalLimit: number | null;
  now(): Date;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function authorize(ctx: RequestContext): string {
  if (ctx.actor.role !== "teacher" && ctx.actor.role !== "staff")
    throw new TestGenerationError("FORBIDDEN");
  return ctx.actor.id;
}

export async function loadRun(
  ctx: RequestContext,
  runId: string,
  deps: TestGenerationDeps,
): Promise<StoredRun> {
  const ownerId = authorize(ctx);
  const run = UUID.test(runId) ? await deps.store.getRun(ownerId, runId) : null;
  if (!run) throw new TestGenerationError("NOT_FOUND");
  return run;
}

export function checkRevision(run: StoredRun, expected: number): void {
  if (run.revision !== expected)
    throw new TestGenerationError("REVISION_CONFLICT");
}

export function checkBudget(run: StoredRun, needed: number): void {
  const left = run.callLimit - run.callsUsed;
  if (needed > left)
    throw new TestGenerationError(
      "CALL_LIMIT",
      `Cần ${needed} lượt AI nhưng lượt chạy này chỉ còn ${left}. Hãy bỏ chọn bớt.`,
    );
}
