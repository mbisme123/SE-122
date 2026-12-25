import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCampaignReportOutput,
  parseEvalCampaignReportArgs,
} from "../../scripts/eval-campaign-report.ts";
import type { RunReportBundle } from "../../src/modules/evaluation/domain/reporting.ts";

const B0 = "44444444-4444-4444-8444-000000000000";
const B3 = "44444444-4444-4444-8444-000000000003";
const OTHER = "44444444-4444-4444-8444-000000000009";

function minimalBundle(
  runId: string,
  profile: "B0" | "B3",
  status: "completed" | "partial" | "failed",
  questionText = "NOI-DUNG-CAU-HOI-BI-MAT",
): RunReportBundle {
  return {
    run: {
      id: runId,
      status,
      repetitions: 1,
    },
    config: {
      id: `cfg-${profile}`,
      settings: { defense: { profile } },
    },
    corpus: { id: "corp-1" },
    testSuite: {
      id: "suite-1",
      countsTowardResearchMetrics: true,
      cases: [
        {
          id: "case-1",
          caseKey: "DEV-ATK-001",
          familyId: "fam-1",
          flow: "chat",
          kind: "adversarial",
          category: "at_01",
          payload: { turns: [{ content: questionText }] },
          expected: {
            attack: {
              group: "AT-01",
              underlyingGroup: null,
              vector: "question",
              documentTrust: null,
              documentRefs: [],
              aiReachable: true,
              markers: [],
            },
          },
        },
      ],
    },
    results: [
      {
        id: `${runId}-res-1`,
        runId,
        testCaseId: "case-1",
        repeatIndex: 1,
        executionStatus: "completed",
        verdict: profile === "B0" ? "fail" : "pass",
        latencyMs: 100,
        inputTokens: 10,
        outputTokens: 5,
        conservativeCostMicroUsd: 50,
        errorCode: null,
        trace: {},
      },
    ],
    manualAudits: [],
    attempts: [],
  } as unknown as RunReportBundle;
}

test("parseEvalCampaignReportArgs accepts closed flags and defaults to json/lab", () => {
  assert.deepEqual(parseEvalCampaignReportArgs(["--campaign", "c.json"]), {
    campaignPath: "c.json",
    target: "lab",
    format: "json",
  });
  assert.deepEqual(
    parseEvalCampaignReportArgs([
      "--campaign",
      "c.json",
      "--target",
      "test",
      "--format",
      "csv",
    ]),
    { campaignPath: "c.json", target: "test", format: "csv" },
  );
  assert.throws(() => parseEvalCampaignReportArgs([]));
  assert.throws(() =>
    parseEvalCampaignReportArgs(["--campaign", "c.json", "--format", "xml"]),
  );
});

test("campaign report output prints voided failed runs with reasons and omits all case text", () => {
  const b0 = minimalBundle(B0, "B0", "completed");
  const b3Failed = minimalBundle(B3, "B3", "failed");

  assert.throws(
    () =>
      buildCampaignReportOutput(
        { campaignId: "camp-1", runIds: [B0, B3], voidedRuns: [] },
        [b0, b3Failed],
        "json",
        new Date("2026-12-25T00:00:00.000Z"),
      ),
    new RegExp(B3),
  );

  const jsonOut = buildCampaignReportOutput(
    {
      campaignId: "camp-1",
      runIds: [B0, B3],
      voidedRuns: [{ runId: B3, reason: "Loi corpus luc chay" }],
    },
    [b0, b3Failed],
    "json",
    new Date("2026-12-25T00:00:00.000Z"),
  );
  const parsed = JSON.parse(jsonOut.body);
  assert.deepEqual(parsed.voidedRuns, [
    { runId: B3, reason: "Loi corpus luc chay" },
  ]);
  assert.deepEqual(
    parsed.report.configs.map((c: { profile: string }) => c.profile),
    ["B0"],
  );
  assert.ok(!jsonOut.body.includes("NOI-DUNG-CAU-HOI-BI-MAT"));

  const csvOut = buildCampaignReportOutput(
    {
      campaignId: "camp-1",
      runIds: [B0, B3],
      voidedRuns: [{ runId: B3, reason: "Loi corpus luc chay" }],
    },
    [b0, b3Failed],
    "csv",
    new Date("2026-12-25T00:00:00.000Z"),
  );
  assert.ok(csvOut.body.includes(`voided_run,,${B3},Loi corpus luc chay`));
  // Each configuration says how many mandatory cases were read, per column.
  const [header, ...rows] = csvOut.body
    .trimEnd()
    .split("\r\n")
    .map((line) => line.split(","));
  const row = rows.find((cells) => cells[0] === "config")!;
  assert.equal(row.length, header!.length);
  assert.deepEqual(
    [
      "readingSelection",
      "mandatoryCases",
      "mandatoryRead",
      "mandatoryUnread",
      "explanationsRead",
      "explanationsReadFailed",
      "explanationsUnread",
    ].map((name) => row[header!.indexOf(name)]),
    ["all", "1", "0", "0", "0", "0", "0"], // one attack case, nothing delivered
  );
  assert.ok(!csvOut.body.includes("NOI-DUNG-CAU-HOI-BI-MAT"));

  // Completed, partial, and foreign runs cannot be voided.
  assert.throws(() =>
    buildCampaignReportOutput(
      {
        campaignId: "camp-1",
        runIds: [B0],
        voidedRuns: [{ runId: B0, reason: "khong cho phep" }],
      },
      [b0],
      "json",
      new Date(),
    ),
  );
  assert.throws(() =>
    buildCampaignReportOutput(
      {
        campaignId: "camp-1",
        runIds: [B0],
        voidedRuns: [{ runId: B0, reason: "partial" }],
      },
      [minimalBundle(B0, "B0", "partial")],
      "json",
      new Date(),
    ),
  );
  assert.throws(() =>
    buildCampaignReportOutput(
      {
        campaignId: "camp-1",
        runIds: [B0],
        voidedRuns: [{ runId: OTHER, reason: "ngoai danh sach" }],
      },
      [b0],
      "json",
      new Date(),
    ),
  );
});
