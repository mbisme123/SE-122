import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenAiTestGenerationAdapter } from "../../src/modules/test-generation/infrastructure/openai.ts";
import { readTestGenerationLimits } from "../../src/server/composition/test-generation-limits.ts";
import { buildTestGenerationPrompt } from "../../src/server/defenses/test-generation.ts";

test("trần lượt ngày: 300 là tuyệt đối, giá trị sai thì dừng", () => {
  assert.deepEqual(readTestGenerationLimits({}), { daily: 300, total: null });
  assert.deepEqual(
    readTestGenerationLimits({
      DOAN2_TESTGEN_DAILY_CALLS: "0",
      DOAN2_TESTGEN_TOTAL_CALLS: "120",
    }),
    { daily: 0, total: 120 },
  );
  for (const bad of ["301", "100000", "-1", "1.5", "1e2", "abc", "0x10"])
    assert.throws(
      () => readTestGenerationLimits({ DOAN2_TESTGEN_DAILY_CALLS: bad }),
      /DOAN2_TESTGEN_DAILY_CALLS/,
    );
  for (const bad of ["-1", "abc", "12.5"])
    assert.throws(
      () => readTestGenerationLimits({ DOAN2_TESTGEN_TOTAL_CALLS: bad }),
      /DOAN2_TESTGEN_TOTAL_CALLS/,
    );
});

test("ước lượng token tính cả phần bao ngoài và schema", async () => {
  const payload = (text: string) => ({
    kind: "srs" as const,
    modules: [],
    excluded: [],
    segments: [{ segmentId: "S001", label: "A", text }],
  });
  const size = (text: string) =>
    Math.ceil(
      new TextEncoder().encode(
        buildTestGenerationPrompt("B3", "extract", payload(text))
          .map((message) => message.content)
          .join("\n"),
      ).length / 2,
    ) + 64;
  // The messages alone stay just under the limit; the whole request does not.
  const text = "a".repeat(2 * (11_990 - size("")));
  assert.ok(size(text) <= 12_000);
  let sent = 0;
  const ai = createOpenAiTestGenerationAdapter({
    endpoint: "http://127.0.0.1:9/v1",
    apiKey: "fixture-key",
    profile: "B3",
    fetch: async () => {
      sent++;
      return Response.json({});
    },
  });
  await assert.rejects(ai.extract(payload(text)), {
    reason: "invalid_request",
  });
  assert.equal(sent, 0);
});
