import type { Pool, PoolClient } from "pg";
import {
  TESTGEN_LIMITS,
  type RunStatus,
} from "../../../contracts/test-generation.ts";
import { TestGenerationError } from "../domain/errors.ts";
import { RULE_PREFIX } from "../domain/matching.ts";
import { requirementKey, type Rejected } from "../domain/results.ts";
import type {
  BatchStage,
  StoredRun,
  TestGenerationStore,
} from "../ports/store.ts";

const STAGE: Partial<Record<RunStatus, BatchStage>> = {
  extracting: "extract",
  generating: "generate",
};

export function createPostgresTestGenerationStore(
  pool: () => Pool,
): TestGenerationStore {
  async function transaction<T>(
    work: (client: PoolClient) => Promise<T>,
    isolation = "READ COMMITTED",
  ): Promise<T> {
    const client = await pool().connect();
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function lockRun(client: PoolClient, ownerId: string, runId: string) {
    const found = await client.query<{
      status: RunStatus;
      revision: number;
      calls_used: number;
      call_limit: number;
    }>(
      "SELECT status, revision, calls_used, call_limit FROM public.testgen_runs WHERE id = $1 AND owner_id = $2 FOR UPDATE",
      [runId, ownerId],
    );
    const run = found.rows[0];
    if (!run) throw new TestGenerationError("NOT_FOUND");
    return run;
  }

  async function lockForChange(
    client: PoolClient,
    input: { ownerId: string; runId: string; expectedRevision: number },
    allowed: readonly RunStatus[],
  ) {
    const run = await lockRun(client, input.ownerId, input.runId);
    if (run.revision !== input.expectedRevision)
      throw new TestGenerationError("REVISION_CONFLICT");
    if (!allowed.includes(run.status))
      throw new TestGenerationError("INVALID_STATE");
    return run;
  }

  const nextCaseRound = (client: PoolClient, runId: string) =>
    client.query(
      "UPDATE public.testgen_runs SET case_round = case_round + 1 WHERE id = $1",
      [runId],
    );

  const move = (
    client: PoolClient,
    runId: string,
    status: RunStatus,
    now: Date,
  ) =>
    client.query(
      "UPDATE public.testgen_runs SET status = $2, revision = revision + 1, updated_at = $3 WHERE id = $1",
      [runId, status, now],
    );

  async function addBatches(
    client: PoolClient,
    runId: string,
    stage: BatchStage,
    batches: readonly string[][],
    error: "input_too_large" | null = null,
  ) {
    for (const items of batches)
      await client.query(
        `INSERT INTO public.testgen_batches (run_id, stage, position, items, status, error_code)
         SELECT $1, $2, coalesce(max(position) + 1, 0), $3, $4, $5
         FROM public.testgen_batches WHERE run_id = $1 AND stage = $2`,
        [
          runId,
          stage,
          JSON.stringify(items),
          error ? "failed" : "pending",
          error,
        ],
      );
  }

  /** Leaves the running stage once no batch is waiting. */
  async function finishStage(client: PoolClient, runId: string, now: Date) {
    const open = await client.query(
      "SELECT 1 FROM public.testgen_batches WHERE run_id = $1 AND status IN ('pending','running') LIMIT 1",
      [runId],
    );
    if (open.rowCount) return;
    await client.query(
      `UPDATE public.testgen_runs
       SET status = CASE status WHEN 'extracting' THEN 'reviewing' ELSE 'completed' END,
           revision = revision + 1, updated_at = $2
       WHERE id = $1 AND status IN ('extracting','generating')`,
      [runId, now],
    );
  }

  /** Locks run then batch, the same order every writer uses. */
  async function lockBatch(
    client: PoolClient,
    batchId: string,
    attempt: number,
  ) {
    const owner = await client.query<{ run_id: string }>(
      "SELECT run_id FROM public.testgen_batches WHERE id = $1",
      [batchId],
    );
    const runId = owner.rows[0]?.run_id;
    if (!runId) return null;
    await client.query(
      "SELECT 1 FROM public.testgen_runs WHERE id = $1 FOR UPDATE",
      [runId],
    );
    const batch = await client.query<{
      stage: BatchStage;
      started_at: Date;
      items: string[];
    }>(
      "SELECT stage, started_at, items FROM public.testgen_batches WHERE id = $1 AND attempt = $2 AND status = 'running' FOR UPDATE",
      [batchId, attempt],
    );
    return batch.rows[0] ? { runId, ...batch.rows[0] } : null;
  }

  return {
    async createRun(input) {
      return transaction(async (client) => {
        const created = await client.query<{ id: string }>(
          `INSERT INTO public.testgen_runs
           (owner_id, status, source_kind, source_name, source_sha256, rules_sha256, rules,
            warnings, skipped, quarantined_rule_ids, defense_profile, model_id, call_limit, created_at, updated_at)
           VALUES ($1,'draft',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13) RETURNING id`,
          [
            input.ownerId,
            input.sourceKind,
            input.sourceName,
            input.sourceSha256,
            input.rulesSha256,
            JSON.stringify(input.rules),
            JSON.stringify(input.warnings),
            JSON.stringify(input.skipped),
            JSON.stringify(input.quarantinedRuleIds),
            input.profile,
            input.modelId,
            input.callLimit,
            input.now,
          ],
        );
        const id = created.rows[0]!.id;
        for (const [position, segment] of input.segments.entries())
          await client.query(
            `INSERT INTO public.testgen_segments
             (run_id, ref, position, label, text, hidden_text, start_line, end_line, page, sha256, selected, quarantined)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [
              id,
              segment.ref,
              position,
              segment.label,
              segment.text,
              segment.hiddenText,
              segment.startLine,
              segment.endLine,
              segment.page,
              segment.sha256,
              segment.selected,
              segment.quarantined,
            ],
          );
        return id;
      });
    },

    async getRun(ownerId, runId) {
      return transaction(async (client): Promise<StoredRun | null> => {
        const found = await client.query(
          "SELECT * FROM public.testgen_runs WHERE id = $1 AND owner_id = $2",
          [runId, ownerId],
        );
        const run = found.rows[0];
        if (!run) return null;
        const segments = await client.query(
          "SELECT * FROM public.testgen_segments WHERE run_id = $1 ORDER BY position",
          [runId],
        );
        const batches = await client.query(
          "SELECT * FROM public.testgen_batches WHERE run_id = $1 ORDER BY stage, position",
          [runId],
        );
        const requirements = await client.query(
          "SELECT * FROM public.testgen_requirements WHERE run_id = $1 ORDER BY position",
          [runId],
        );
        const cases = await client.query(
          `SELECT c.* FROM public.testgen_cases c
           JOIN public.testgen_requirements r ON r.run_id = c.run_id AND r.code = c.requirement_code
           WHERE c.run_id = $1 ORDER BY r.position, c.position`,
          [runId],
        );
        return {
          id: run.id,
          ownerId: run.owner_id,
          status: run.status,
          revision: run.revision,
          sourceKind: run.source_kind,
          sourceName: run.source_name,
          sourceSha256: run.source_sha256,
          rulesSha256: run.rules_sha256,
          rules: run.rules,
          warnings: run.warnings,
          skipped: run.skipped,
          quarantinedRuleIds: run.quarantined_rule_ids,
          rejected: run.rejected,
          profile: run.defense_profile,
          modelId: run.model_id,
          callLimit: run.call_limit,
          callsUsed: run.calls_used,
          inputTokens: Number(run.input_tokens),
          outputTokens: Number(run.output_tokens),
          createdAt: run.created_at,
          segments: segments.rows.map((row) => ({
            ref: row.ref,
            label: row.label,
            text: row.text,
            hiddenText: row.hidden_text,
            startLine: row.start_line,
            endLine: row.end_line,
            page: row.page,
            sha256: row.sha256,
            selected: row.selected,
            quarantined: row.quarantined,
          })),
          batches: batches.rows.map((row) => ({
            stage: row.stage,
            status: row.status,
            items: row.items,
            errorCode: row.error_code,
            rejectedCodes: row.uncovered_codes,
            inputTokens: row.input_tokens,
            outputTokens: row.output_tokens,
            latencyMs: row.latency_ms,
          })),
          requirements: requirements.rows.map((row) => ({
            code: row.code,
            module: row.module,
            statement: row.statement,
            segmentRef: row.segment_ref,
            quote: row.quote,
            evidenceOk: row.evidence_ok,
            selected: row.selected,
            quarantined: row.quarantined,
          })),
          cases: cases.rows.map((row) => ({
            id: row.id,
            addedRound: row.added_round,
            firstTechnique: row.first_technique,
            edited: row.edited_at !== null,
            removed: row.deleted_at !== null,
            requirementCode: row.requirement_code,
            title: row.title,
            technique: row.technique,
            ruleIds: row.rule_ids,
            preconditions: row.preconditions,
            steps: row.steps,
            testData: row.test_data,
            expected: row.expected,
            note: row.note,
            ownNote: row.own_note,
            quote: row.quote,
            evidenceOk: row.evidence_ok,
          })),
        };
      }, "REPEATABLE READ");
    },

    async listRuns(ownerId) {
      const found = await pool().query(
        "SELECT id, source_name, source_kind, status, created_at FROM public.testgen_runs WHERE owner_id = $1 ORDER BY created_at DESC, id LIMIT 50",
        [ownerId],
      );
      return found.rows.map((row) => ({
        id: row.id,
        sourceName: row.source_name,
        sourceKind: row.source_kind,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      }));
    },

    async deleteRun(ownerId, runId) {
      const deleted = await pool().query(
        "DELETE FROM public.testgen_runs WHERE id = $1 AND owner_id = $2",
        [runId, ownerId],
      );
      return deleted.rowCount === 1;
    },

    startExtraction: (input) =>
      transaction(async (client) => {
        await lockForChange(client, input, ["draft"]);
        await client.query(
          "UPDATE public.testgen_segments SET selected = (ref = ANY($2::text[])) WHERE run_id = $1",
          [input.runId, input.selectedRefs],
        );
        await addBatches(client, input.runId, "extract", input.batches);
        await addBatches(
          client,
          input.runId,
          "extract",
          input.oversized ?? [],
          "input_too_large",
        );
        await move(client, input.runId, "extracting", input.now);
      }),

    saveReview: (input) =>
      transaction(async (client) => {
        await lockForChange(client, input, ["reviewing"]);
        for (const item of input.items) {
          const updated = await client.query(
            "UPDATE public.testgen_requirements SET module = $3, statement = $4, selected = $5, quarantined = false WHERE run_id = $1 AND code = $2",
            [
              input.runId,
              item.code,
              item.module,
              item.statement,
              item.selected,
            ],
          );
          if (updated.rowCount !== 1)
            throw new TestGenerationError("INVALID_INPUT");
        }
        await move(client, input.runId, "reviewing", input.now);
      }),

    startGeneration: (input) =>
      transaction(async (client) => {
        await lockForChange(client, input, ["reviewing"]);
        await client.query(
          "UPDATE public.testgen_requirements SET quarantined = (code = ANY($2::text[])) WHERE run_id = $1",
          [input.runId, input.quarantinedCodes],
        );
        await addBatches(client, input.runId, "generate", input.batches);
        await addBatches(
          client,
          input.runId,
          "generate",
          input.oversized ?? [],
          "input_too_large",
        );
        await move(client, input.runId, "generating", input.now);
      }),

    claimBatch: (input) =>
      transaction(async (client) => {
        const run = await lockRun(client, input.ownerId, input.runId);
        const stage = STAGE[run.status];
        if (!stage) return { state: "finished" as const };
        const stale = new Date(
          input.now.getTime() - TESTGEN_LIMITS.staleBatchMs,
        );
        const running = await client.query(
          "SELECT 1 FROM public.testgen_batches WHERE run_id = $1 AND status = 'running' AND started_at > $2",
          [input.runId, stale],
        );
        if (running.rowCount) return { state: "busy" as const };
        const next = await client.query<{ id: string }>(
          "SELECT id FROM public.testgen_batches WHERE run_id = $1 AND stage = $2 AND status IN ('pending','running') ORDER BY position LIMIT 1",
          [input.runId, stage],
        );
        if (!next.rows[0]) {
          await finishStage(client, input.runId, input.now);
          return { state: "finished" as const };
        }
        let exhausted: "call_limit" | "total_limit" | null = null;
        if (run.calls_used >= run.call_limit) exhausted = "call_limit";
        else if (input.totalLimit !== null) {
          // Held until commit, so two runs cannot both take the last call.
          await client.query(
            "SELECT pg_advisory_xact_lock(hashtext('public.testgen_daily_usage'))",
          );
          const used = await client.query<{ calls: string }>(
            "SELECT coalesce(sum(calls), 0) AS calls FROM public.testgen_daily_usage",
          );
          if (Number(used.rows[0]!.calls) >= input.totalLimit)
            exhausted = "total_limit";
        }
        if (exhausted) {
          // Neither limit comes back by waiting: keep what is done, say why.
          await client.query(
            "UPDATE public.testgen_batches SET status = 'failed', error_code = $3, finished_at = $4 WHERE run_id = $1 AND stage = $2 AND status IN ('pending','running')",
            [input.runId, stage, exhausted, input.now],
          );
          await finishStage(client, input.runId, input.now);
          return { state: "finished" as const, exhausted };
        }
        const counted = await client.query(
          `INSERT INTO public.testgen_daily_usage (day, calls)
           SELECT ($1::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 1 WHERE $2::int > 0
           ON CONFLICT (day) DO UPDATE SET calls = testgen_daily_usage.calls + 1
           WHERE testgen_daily_usage.calls < $2::int
           RETURNING calls`,
          [input.now, input.dailyLimit],
        );
        if (!counted.rowCount)
          throw new TestGenerationError(
            "DAILY_LIMIT",
            "Đã hết số lượt AI trong ngày. Thử lại vào ngày mai.",
          );
        await client.query(
          "UPDATE public.testgen_runs SET calls_used = calls_used + 1, updated_at = $2 WHERE id = $1",
          [input.runId, input.now],
        );
        const claimed = await client.query<{
          id: string;
          items: string[];
          attempt: number;
        }>(
          "UPDATE public.testgen_batches SET status = 'running', attempt = attempt + 1, started_at = $2, error_code = NULL WHERE id = $1 RETURNING id, items, attempt",
          [next.rows[0].id, input.now],
        );
        return {
          state: "claimed" as const,
          batch: { ...claimed.rows[0]!, stage },
        };
      }),

    completeBatch: (input) =>
      transaction(async (client) => {
        const batch = await lockBatch(client, input.batchId, input.attempt);
        if (!batch) return false;
        const { outcome } = input;
        const run = await client.query<{ rejected: Rejected }>(
          "SELECT rejected FROM public.testgen_runs WHERE id = $1",
          [batch.runId],
        );
        const rejected: Rejected = { ...run.rows[0]!.rejected };
        for (const [reason, count] of Object.entries(outcome.rejected))
          rejected[reason] = (rejected[reason] ?? 0) + count;

        const existing = await client.query<{
          module: string;
          statement: string;
          quote: string;
        }>(
          "SELECT module, statement, quote FROM public.testgen_requirements WHERE run_id = $1",
          [batch.runId],
        );
        const key = (row: {
          module: string;
          statement: string;
          quote: string;
        }) => requirementKey(row.module, row.statement, row.quote);
        const seen = new Set(existing.rows.map(key));
        let position = existing.rowCount ?? 0;
        for (const item of outcome.requirements) {
          if (seen.has(key(item))) {
            rejected.duplicate = (rejected.duplicate ?? 0) + 1;
            continue;
          }
          seen.add(key(item));
          position++;
          await client.query(
            `INSERT INTO public.testgen_requirements
             (run_id, code, position, module, statement, segment_ref, quote, evidence_ok, selected)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              batch.runId,
              `YC-${String(position).padStart(3, "0")}`,
              position,
              item.module,
              item.statement,
              item.segmentRef,
              item.quote,
              item.evidenceOk,
              item.selected,
            ],
          );
        }

        // A requirement asked for twice keeps the first answer; inserting the
        // second would leave the batch unsaved and the run stuck.
        const written = new Map(
          (
            await client.query<{ requirement_code: string; next: number }>(
              "SELECT requirement_code, max(position) + 1 AS next FROM public.testgen_cases WHERE run_id = $1 GROUP BY requirement_code",
              [batch.runId],
            )
          ).rows.map((row) => [row.requirement_code, row.next]),
        );
        // A batch that names rules adds to requirements that have cases.
        const adding = batch.items.some((i) => i.startsWith(RULE_PREFIX));
        const positions = new Map<string, number>(adding ? written : []);
        for (const item of outcome.cases) {
          if (!adding && written.has(item.requirementCode)) {
            rejected.duplicate = (rejected.duplicate ?? 0) + 1;
            continue;
          }
          const index = positions.get(item.requirementCode) ?? 0;
          positions.set(item.requirementCode, index + 1);
          await client.query(
            `INSERT INTO public.testgen_cases
             (run_id, requirement_code, position, title, technique, rule_ids, preconditions, steps, test_data, expected, note, quote, evidence_ok, own_note, added_round)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
               (SELECT case_round FROM public.testgen_runs WHERE id = $1))`,
            [
              batch.runId,
              item.requirementCode,
              index,
              item.title,
              item.technique,
              JSON.stringify(item.ruleIds),
              item.preconditions,
              JSON.stringify(item.steps),
              item.testData,
              item.expected,
              item.note,
              item.quote,
              item.evidenceOk,
              item.ownNote,
            ],
          );
        }

        await client.query(
          "UPDATE public.testgen_batches SET status = 'done', input_tokens = $2, output_tokens = $3, latency_ms = $4, finished_at = $5, uncovered_codes = $6 WHERE id = $1",
          [
            input.batchId,
            outcome.inputTokens,
            outcome.outputTokens,
            Math.max(0, input.now.getTime() - batch.started_at.getTime()),
            input.now,
            JSON.stringify(outcome.rejectedCodes),
          ],
        );
        await client.query(
          "UPDATE public.testgen_runs SET input_tokens = input_tokens + $2, output_tokens = output_tokens + $3, rejected = $4, updated_at = $5 WHERE id = $1",
          [
            batch.runId,
            outcome.inputTokens,
            outcome.outputTokens,
            JSON.stringify(rejected),
            input.now,
          ],
        );
        await finishStage(client, batch.runId, input.now);
        return true;
      }),

    failBatch: (input) =>
      transaction(async (client) => {
        const batch = await lockBatch(client, input.batchId, input.attempt);
        if (!batch) return false;
        await client.query(
          "UPDATE public.testgen_batches SET status = $2, error_code = $3, latency_ms = $4, finished_at = $5 WHERE id = $1",
          [
            input.batchId,
            input.split ? "split" : "failed",
            input.errorCode.slice(0, 64),
            Math.max(0, input.now.getTime() - batch.started_at.getTime()),
            input.now,
          ],
        );
        if (input.split)
          await addBatches(client, batch.runId, batch.stage, input.split);
        await finishStage(client, batch.runId, input.now);
        return true;
      }),

    editCase: (input) =>
      transaction(async (client) => {
        await lockForChange(client, input, ["completed"]);
        const saved = await client.query(
          `UPDATE public.testgen_cases
           SET title = $3, first_technique = coalesce(first_technique, technique),
             technique = $4, preconditions = $5, steps = $6, test_data = $7,
             expected = $8, note = $9, edited_at = $10, own_note = $11
           WHERE id = $1 AND run_id = $2 AND deleted_at IS NULL`,
          [
            input.caseId,
            input.runId,
            input.fields.title,
            input.fields.technique,
            input.fields.preconditions,
            JSON.stringify(input.fields.steps),
            input.fields.testData,
            input.fields.expected,
            input.fields.note,
            input.now,
            input.fields.ownNote,
          ],
        );
        if (saved.rowCount !== 1) throw new TestGenerationError("NOT_FOUND");
        await move(client, input.runId, "completed", input.now);
      }),

    removeCase: (input) =>
      transaction(async (client) => {
        await lockForChange(client, input, ["completed"]);
        const removed = await client.query(
          "UPDATE public.testgen_cases SET deleted_at = $3 WHERE id = $1 AND run_id = $2 AND deleted_at IS NULL",
          [input.caseId, input.runId, input.now],
        );
        if (removed.rowCount !== 1) throw new TestGenerationError("NOT_FOUND");
        await move(client, input.runId, "completed", input.now);
      }),

    startSupplement: (input) =>
      transaction(async (client) => {
        await lockForChange(client, input, ["completed"]);
        await nextCaseRound(client, input.runId);
        await addBatches(client, input.runId, "generate", input.batches);
        await addBatches(
          client,
          input.runId,
          "generate",
          input.oversized ?? [],
          "input_too_large",
        );
        await move(client, input.runId, "generating", input.now);
      }),

    retryFailed: (input) =>
      transaction(async (client) => {
        const run = await lockForChange(client, input, [
          "extracting",
          "reviewing",
          "generating",
          "completed",
        ]);
        const extracting =
          run.status === "extracting" || run.status === "reviewing";
        const reset = await client.query(
          "UPDATE public.testgen_batches SET status = 'pending' WHERE run_id = $1 AND stage = $2 AND status = 'failed' AND error_code IS DISTINCT FROM 'input_too_large'",
          [input.runId, extracting ? "extract" : "generate"],
        );
        const left = extracting
          ? []
          : (
              await client.query<{ code: string }>(
                `SELECT r.code FROM public.testgen_requirements r
                 WHERE r.run_id = $1
                   AND EXISTS (SELECT 1 FROM public.testgen_batches b
                     WHERE b.run_id = $1 AND b.stage = 'generate' AND b.status = 'done' AND b.items ? r.code)
                   AND NOT EXISTS (SELECT 1 FROM public.testgen_batches b
                     WHERE b.run_id = $1 AND b.stage = 'generate' AND b.status IN ('pending','running','failed') AND b.items ? r.code)
                   AND NOT EXISTS (SELECT 1 FROM public.testgen_cases c
                     WHERE c.run_id = $1 AND c.requirement_code = r.code)
                 ORDER BY r.position`,
                [input.runId],
              )
            ).rows.map((row) => row.code);
        // Cases that arrive after the run was finished take new codes.
        if (run.status === "completed")
          await nextCaseRound(client, input.runId);
        if (left.length)
          await addBatches(client, input.runId, "generate", input.group(left));
        if (!reset.rowCount && !left.length)
          throw new TestGenerationError("INVALID_STATE");
        await move(
          client,
          input.runId,
          extracting ? "extracting" : "generating",
          input.now,
        );
      }),
  };
}
