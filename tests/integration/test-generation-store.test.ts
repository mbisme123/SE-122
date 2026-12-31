import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { createPostgresTestGenerationStore } from "../../src/modules/test-generation/infrastructure/postgres.ts";
import type { NewRun } from "../../src/modules/test-generation/ports/store.ts";
import { parseRulesFile } from "../../src/modules/test-generation/public.ts";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

test("kho lưu sinh test case: tranh chấp, trần lượt, quyền sở hữu, xóa", async () => {
  const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL!;
  const databaseUrl = process.env.TEST_DATABASE_URL!;
  validateLabUrls(migrationUrl, databaseUrl, "doan2_identity_test");
  const admin = new Pool({ connectionString: migrationUrl });
  await migrate(admin);
  await migrate(admin);
  await provisionLab(migrationUrl, databaseUrl);
  const runtime = new Pool({ connectionString: databaseUrl });
  const store = createPostgresTestGenerationStore(() => runtime);
  const issuer = `https://testgen-store.invalid/${randomUUID()}`;
  const user = async (subject: string) =>
    (
      await admin.query<{ id: string }>(
        "INSERT INTO public.users (issuer,subject,display_name,role,created_at) VALUES ($1,$2,$2,'staff',now()) RETURNING id",
        [issuer, subject],
      )
    ).rows[0]!.id;
  // A day no other test uses, so the daily counter starts at zero.
  const now = new Date("2001-02-03T05:00:00Z");
  const later = (ms: number) => new Date(now.getTime() + ms);
  try {
    await admin.query(
      "DELETE FROM public.testgen_daily_usage WHERE day < '2002-01-01'",
    );
    const owner = await user("owner");
    const other = await user("other");
    const input: NewRun = {
      ownerId: owner,
      sourceKind: "srs",
      sourceName: "a.md",
      sourceSha256: sha("a"),
      rulesSha256: sha("r"),
      rules: parseRulesFile("- Hộp đen"),
      warnings: [],
      skipped: [],
      quarantinedRuleIds: [],
      profile: "B3",
      modelId: "gpt-6-luna",
      callLimit: 4,
      segments: ["S001", "S002"].map((ref) => ({
        ref,
        label: ref,
        text: "nội dung đoạn",
        hiddenText: "",
        startLine: 1,
        endLine: 1,
        page: null,
        sha256: sha("x"),
        selected: true,
        quarantined: false,
      })),
      now,
    };
    const runId = await store.createRun(input);
    const run = async () => (await store.getRun(owner, runId))!;

    assert.equal(await store.getRun(other, runId), null);
    assert.equal(await store.deleteRun(other, runId), false);
    const start = {
      ownerId: owner,
      runId,
      selectedRefs: ["S001", "S002"],
      batches: [["S001"], ["S002"]],
      now,
    };
    await assert.rejects(
      store.startExtraction({ ...start, expectedRevision: 9 }),
      { code: "REVISION_CONFLICT" },
    );
    await assert.rejects(
      store.startExtraction({ ...start, ownerId: other, expectedRevision: 1 }),
      { code: "NOT_FOUND" },
    );
    await store.startExtraction({ ...start, expectedRevision: 1 });

    const claim = (at = now, dailyLimit = 100) =>
      store.claimBatch({
        ownerId: owner,
        runId,
        now: at,
        dailyLimit,
        totalLimit: null,
      });
    await assert.rejects(claim(now, 0), { code: "DAILY_LIMIT" });
    const [first, second] = await Promise.all([claim(), claim()]);
    assert.deepEqual([first.state, second.state].sort(), ["busy", "claimed"]);
    assert.equal((await run()).callsUsed, 1);
    const held = first.state === "claimed" ? first : second;
    assert.ok(held.state === "claimed");

    // A batch held too long is taken over and the old answer is dropped.
    const again = await claim(later(151_000));
    assert.ok(again.state === "claimed");
    assert.equal(again.batch.id, held.batch.id);
    const outcome = {
      inputTokens: 10,
      outputTokens: 5,
      rejected: { duplicate: 1 },
      requirements: [
        {
          segmentRef: "S001",
          module: "A",
          statement: "Yêu cầu một",
          quote: "nội dung",
          evidenceOk: true,
          selected: true,
        },
      ],
      cases: [],
      rejectedCodes: [],
    };
    assert.equal(
      await store.completeBatch({
        batchId: held.batch.id,
        attempt: held.batch.attempt,
        outcome,
        now,
      }),
      false,
    );
    assert.equal(
      await store.completeBatch({
        batchId: again.batch.id,
        attempt: again.batch.attempt,
        outcome,
        now: later(152_000),
      }),
      true,
    );

    const third = await claim(later(200_000));
    assert.ok(third.state === "claimed");
    await store.failBatch({
      batchId: third.batch.id,
      attempt: third.batch.attempt,
      errorCode: "finish_reason_length",
      split: [["S002"], ["S002"]],
      now,
    });
    assert.equal((await run()).batches.length, 4);
    const fourth = await claim(later(201_000));
    assert.ok(fourth.state === "claimed");
    await store.failBatch({
      batchId: fourth.batch.id,
      attempt: fourth.batch.attempt,
      errorCode: "timeout",
      now,
    });
    // Out of calls: what is waiting fails with a reason and the stage ends.
    assert.deepEqual(await claim(later(202_000)), {
      state: "finished",
      exhausted: "call_limit",
    });
    assert.equal((await run()).callsUsed, 4);
    assert.equal((await run()).status, "reviewing");
    assert.ok(
      (await run()).batches.some((batch) => batch.errorCode === "call_limit"),
    );
    assert.equal((await run()).requirements[0]!.code, "YC-001");
    assert.deepEqual((await run()).rejected, { duplicate: 1 });

    const usage = async () =>
      (
        await admin.query<{ calls: number }>(
          "SELECT calls FROM public.testgen_daily_usage WHERE day = '2001-02-03'",
        )
      ).rows[0]!.calls;
    assert.equal(await usage(), 4);
    for (const statement of [
      "DELETE FROM public.testgen_daily_usage",
      "UPDATE public.testgen_segments SET text = 'x'",
      "UPDATE public.testgen_runs SET owner_id = gen_random_uuid()",
      "DELETE FROM public.testgen_cases",
    ])
      await assert.rejects(runtime.query(statement), { code: "42501" });
    assert.equal(await store.deleteRun(owner, runId), true);
    for (const table of ["segments", "batches", "requirements", "cases"]) {
      const left = await admin.query(
        `SELECT 1 FROM public.testgen_${table} WHERE run_id = $1`,
        [runId],
      );
      assert.equal(left.rowCount, 0);
    }
    assert.equal(await usage(), 4);

    // The total limit counts every day and every run, and two runs
    // claiming at once cannot both take the last call.
    const used = async () =>
      Number(
        (
          await admin.query<{ calls: string }>(
            "SELECT coalesce(sum(calls), 0) AS calls FROM public.testgen_daily_usage",
          )
        ).rows[0]!.calls,
      );
    const startRun = async () => {
      const id = await store.createRun(input);
      await store.startExtraction({ ...start, runId: id, expectedRevision: 1 });
      return id;
    };
    const runs = [await startRun(), await startRun()];
    const totalLimit = (await used()) + 1;
    const claims = await Promise.all(
      runs.map((id, index) =>
        store.claimBatch({
          ownerId: owner,
          runId: id,
          now: new Date(Date.UTC(2001, 2, 1 + index)),
          dailyLimit: 100,
          totalLimit,
        }),
      ),
    );
    assert.deepEqual(claims.map((claim) => claim.state).sort(), [
      "claimed",
      "finished",
    ]);
    assert.equal(await used(), totalLimit);
  } finally {
    await runtime.end();
    await admin.query(
      "DELETE FROM public.testgen_runs WHERE owner_id IN (SELECT id FROM public.users WHERE issuer = $1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer = $1", [issuer]);
    await admin.end();
  }
});
