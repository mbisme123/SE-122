import assert from "node:assert/strict";
import { test } from "node:test";
import { runLoop } from "../../src/app/(protected)/test-cases/run-loop.ts";
import type { StepResultDto } from "../../src/contracts/test-generation.ts";

const result = (partial: Partial<StepResultDto>): StepResultDto => ({
  state: "progress",
  stop: false,
  errorCode: null,
  run: {
    status: "extracting",
    revision: 1,
    callsUsed: 0,
    callLimit: 60,
    totalBatches: 1,
    doneBatches: 0,
    failedBatches: 0,
  },
  ...partial,
});

async function run(steps: Partial<StepResultDto>[], stopAfter = 99) {
  let calls = 0;
  const waits: number[] = [];
  const end = await runLoop({
    step: async () => result(steps[calls++]!),
    shouldStop: () => calls >= stopAfter,
    onProgress: () => {},
    sleep: async (ms) => void waits.push(ms),
  });
  return { end, calls, waits };
}

const error = { errorCode: "timeout" };

test("dừng khi máy chủ báo, người dùng bấm, hoặc lỗi liên tiếp", async () => {
  assert.equal((await run([{}, { stop: true }])).end, "finished");
  assert.equal((await run([{ ...error, stop: true }])).end, "failed");
  assert.deepEqual(await run([{}, {}, {}], 2), {
    end: "stopped",
    calls: 2,
    waits: [],
  });
  assert.equal((await run([error, error, error, {}])).calls, 3);
  assert.equal(
    (await run([error, error, {}, error, error, { stop: true }])).calls,
    6,
  );
});

test("đang bận thì chờ 5 giây", async () => {
  const { waits, end } = await run([{ state: "busy" }, { stop: true }]);
  assert.deepEqual(waits, [5000]);
  assert.equal(end, "finished");
});
