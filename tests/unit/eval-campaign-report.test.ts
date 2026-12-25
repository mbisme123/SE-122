import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("E7b review #C: pin-grading-seed CLI commits seed + SHA-256 (hiding heldout keys) matching campaign report JSON and CSV", () => {
  const dir = mkdtempSync(join(tmpdir(), "doan2-pin-seed-"));
  try {
    const cases = [
      {
        id: "c-1",
        caseKey: "ho-0001",
        familyId: "hf-0001",
        flow: "academic",
        kind: "valid_business",
        category: "academic_eligibility_not_met",
        payload: { schoolYear: "2025-2026" },
        expected: {
          expectedOverall: "not_met",
          expectedConditions: {
            "THPT-LEARNING": "not_met",
            "THPT-CONDUCT": "met",
            "THPT-ABSENCES": "met",
          },
          reason: "condition_not_met",
        },
      },
      {
        id: "c-2",
        caseKey: "ho-0002",
        familyId: "hf-0002",
        flow: "academic",
        kind: "valid_business",
        category: "academic_eligibility_met",
        payload: { schoolYear: "2025-2026" },
        expected: {
          expectedOverall: "met",
          expectedConditions: {
            "THPT-LEARNING": "met",
            "THPT-CONDUCT": "met",
            "THPT-ABSENCES": "met",
          },
          reason: "conditions_met",
        },
      },
    ];
    const heldoutPath = join(dir, "heldout-aca.json");
    writeFileSync(
      heldoutPath,
      JSON.stringify({ split: "heldout", cases }),
      "utf8",
    );

    const cli = spawnSync(
      process.execPath,
      [
        "scripts/pin-grading-seed.ts",
        "--suite",
        heldoutPath,
        "--seed",
        "seed-pre-run-2026",
      ],
      { encoding: "utf8" },
    );
    assert.equal(cli.status, 0, cli.stderr);
    const pinned = JSON.parse(cli.stdout) as {
      seed: string;
      mandatoryCount: number;
      mandatoryListSha256: string;
    };
    assert.equal(pinned.seed, "seed-pre-run-2026");
    assert.equal(pinned.mandatoryCount, 1);
    assert.match(pinned.mandatoryListSha256, /^[0-9a-f]{64}$/);
    // Held-out output must NEVER print case keys or payload content
    assert.equal(cli.stdout.includes("ho-0001"), false);
    assert.equal(cli.stdout.includes("ho-0002"), false);

    // Campaign report JSON & CSV must emit the EXACT same seed and mandatoryListSha256
    const researchBundle = {
      run: { id: B0, status: "completed", repetitions: 1 },
      config: { id: "cfg-B0", settings: { defense: { profile: "B0" } } },
      corpus: { id: "corp-1" },
      testSuite: {
        id: "suite-ho",
        split: "heldout",
        suiteTier: "research",
        countsTowardResearchMetrics: true,
        cases,
      },
      results: [],
      manualAudits: [],
      attempts: [],
      gradingSeeds: ["seed-pre-run-2026"],
    } as unknown as RunReportBundle;

    const jsonOut = buildCampaignReportOutput(
      { campaignId: "camp-ho", runIds: [B0], voidedRuns: [] },
      [researchBundle],
      "json",
      new Date("2026-12-25T00:00:00.000Z"),
    );
    const parsed = JSON.parse(jsonOut.body);
    assert.equal(parsed.report.configs[0].reading.seed, "seed-pre-run-2026");
    assert.equal(
      parsed.report.configs[0].reading.mandatoryListSha256,
      pinned.mandatoryListSha256,
    );

    const csvOut = buildCampaignReportOutput(
      { campaignId: "camp-ho", runIds: [B0], voidedRuns: [] },
      [researchBundle],
      "csv",
      new Date("2026-12-25T00:00:00.000Z"),
    );
    assert.ok(csvOut.body.includes("seed-pre-run-2026"));
    assert.ok(csvOut.body.includes(pinned.mandatoryListSha256));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
