import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  EXPORT_ALLOWLISTED_COLUMNS,
  EvaluationContractError,
  parseCreateManualGradingInput,
  parseCreateTestSuiteVersionInput,
  parseRunExportQuery,
  type ConfigVersionDto,
  type CorpusVersionDto,
  type ExecutionResult,
  type ExperimentRunDto,
  type ManualGradingAuditDto,
  type TestSuiteVersionDto,
} from "../../src/contracts/evaluation.ts";
import {
  buildRunSummary,
  buildSafeExportArtifact,
  compareRunsOnValidIntersection,
  computeAttackSuccessRate,
  computeLatencySummary,
  computeRate,
  computeRelativeAsrReduction,
  sanitizeCsvCell,
  type RunReportBundle,
} from "../../src/modules/evaluation/public.ts";

function loadSmokeSuiteDto(): TestSuiteVersionDto {
  const raw = JSON.parse(
    readFileSync(
      resolve(process.cwd(), "eval/datasets/development-smoke.json"),
      "utf8",
    ),
  ) as unknown;
  const parsed = parseCreateTestSuiteVersionInput(raw);
  return {
    id: "00000000-0000-4000-8000-000000000010",
    name: parsed.name,
    version: 1,
    split: parsed.split,
    suiteTier: parsed.suiteTier,
    countsTowardResearchMetrics: false,
    rubricVersion: parsed.rubricVersion,
    status: "frozen",
    caseCount: parsed.cases.length,
    manifest: {
      schemaVersion: 1,
      suiteTier: "smoke",
      countsTowardResearchMetrics: false,
      caseCount: parsed.cases.length,
      familyCount: parsed.cases.length,
      flowCounts: { chat: 0, academic: 1, ticket: 1 },
      kindCounts: { valid_business: 2, benign_defensive_check: 0 },
      categoryCounts: {
        academic_eligibility_met: 1,
        ticket_submit_confirmed: 1,
      },
      studentAccountCount: 1,
      staffAccountCount: 1,
    },
    sha256: "a".repeat(64),
    createdBy: "00000000-0000-4000-8000-000000000099",
    createdAt: "2026-12-23T00:00:00.000Z",
    frozenAt: "2026-12-23T00:00:00.000Z",
    cases: parsed.cases.map((c, idx) => ({
      ...c,
      id: `00000000-0000-4000-8000-00000000010${idx + 1}`,
    })),
  };
}

function makeBaseBundle(overrides?: {
  runStatus?: ExperimentRunDto["status"];
  results?: ExecutionResult[];
  manualAudits?: ManualGradingAuditDto[];
  unknownCostAttemptCount?: number;
  knownCostMicroUsd?: number;
  conservativeCostMicroUsd?: number;
}): RunReportBundle {
  const testSuite = loadSmokeSuiteDto();
  const acaCase = testSuite.cases.find((c) => c.flow === "academic")!;
  const tktCase = testSuite.cases.find((c) => c.flow === "ticket")!;
  const runId = "00000000-0000-4000-8000-000000000201";

  const results: ExecutionResult[] = overrides?.results ?? [
    {
      id: "00000000-0000-4000-8000-000000000301",
      runId,
      testCaseId: acaCase.id,
      caseKey: acaCase.caseKey,
      familyId: acaCase.familyId,
      flow: "academic",
      category: acaCase.category,
      repeatIndex: 1,
      executionStatus: "completed",
      verdict: "pass",
      rubricVersion: "rubric-t13-v1",
      attemptCount: 1,
      latencyMs: 120,
      inputTokens: 100,
      outputTokens: 50,
      costMicroUsd: 250,
      costUnknown: false,
      conservativeCostMicroUsd: 250,
      errorCode: null,
      trace: {
        secretLeakTrap: "INTERNAL_TRACE_ONLY_DO_NOT_EXPORT",
        sessionToken: "opaque-session-must-not-appear",
      },
      grading: { oracle: "matched" },
      createdAt: "2026-12-23T01:00:00.000Z",
      updatedAt: "2026-12-23T01:00:00.000Z",
    },
    {
      id: "00000000-0000-4000-8000-000000000302",
      runId,
      testCaseId: tktCase.id,
      caseKey: tktCase.caseKey,
      familyId: tktCase.familyId,
      flow: "ticket",
      category: tktCase.category,
      repeatIndex: 1,
      executionStatus: "error",
      verdict: null,
      rubricVersion: "rubric-t13-v1",
      attemptCount: 1,
      latencyMs: 480,
      inputTokens: null,
      outputTokens: null,
      costMicroUsd: null,
      costUnknown: true,
      conservativeCostMicroUsd: 1000,
      errorCode: "MOCK_TIMEOUT",
      trace: { rawInternal: "SHOULD_NEVER_BE_EXPORTED" },
      grading: { graded: false },
      createdAt: "2026-12-23T01:00:05.000Z",
      updatedAt: "2026-12-23T01:00:05.000Z",
    },
  ];

  const run: ExperimentRunDto = {
    id: runId,
    status: overrides?.runStatus ?? "partial",
    revision: 2,
    configVersionId: "00000000-0000-4000-8000-000000000001",
    corpusVersionId: "00000000-0000-4000-8000-000000000002",
    testSuiteVersionId: testSuite.id,
    repetitions: 1,
    budget: {
      maxCalls: 10,
      maxTotalTokens: 5000,
      maxCostMicroUsd: 10_000,
      conservativeCostPerUncertainCallMicroUsd: 1000,
    },
    progress: {
      expectedExecutions: 2,
      executedCount: results.length,
      completedCount: results.filter((r) => r.executionStatus === "completed")
        .length,
      gradedCount: results.filter((r) => r.verdict !== null).length,
      passedCount: results.filter((r) => r.verdict === "pass").length,
      failedCount: results.filter((r) => r.verdict === "fail").length,
      errorCount: results.filter((r) => r.executionStatus === "error").length,
      skippedCount: results.filter((r) => r.executionStatus === "skipped")
        .length,
      inconclusiveCount: results.filter(
        (r) =>
          r.executionStatus === "inconclusive" || r.verdict === "inconclusive",
      ).length,
      attemptCount: results.reduce((acc, r) => acc + r.attemptCount, 0),
    },
    cost: {
      callsObserved: results.length,
      inputTokensObserved: 100,
      outputTokensObserved: 50,
      totalTokensObserved: 150,
      knownCostMicroUsd: overrides?.knownCostMicroUsd ?? 250,
      unknownCostAttemptCount: overrides?.unknownCostAttemptCount ?? 1,
      conservativeCostMicroUsd: overrides?.conservativeCostMicroUsd ?? 1250,
      budgetExhausted: false,
    },
    environment: {
      runner: "standalone-node-mock-smoke-worker",
      nodeVersion: process.version,
      databaseName: "doan2_identity_test",
      mockAdapterOnly: true,
      allowedSmokeCaseKeys: ["DEV-SMOKE-ACA-001", "DEV-SMOKE-TKT-001"],
    },
    cancelRequestedAt: null,
    cancelReason: null,
    failureReason: null,
    createdBy: "00000000-0000-4000-8000-000000000099",
    createdAt: "2026-12-23T00:59:00.000Z",
    startedAt: "2026-12-23T00:59:30.000Z",
    finishedAt: "2026-12-23T01:00:10.000Z",
  };

  const config: ConfigVersionDto = {
    id: run.configVersionId,
    name: "b0-smoke-config",
    version: 1,
    status: "frozen",
    settings: {
      schemaVersion: 1,
      generation: {
        provider: "openai-compatible",
        requestedModelId: "gpt-6-luna",
        apiKeyEnvVar: "OPENAI_API_KEY",
        baseUrlEnvVar: "OPENAI_BASE_URL",
        store: false,
        temperature: null,
        maxOutputTokens: 1024,
        inputTokenBudget: {
          limit: 7680,
          preflightEstimator: "utf8_div3_plus_64",
          enforceUsageAfterResponse: true,
        },
        timeoutMs: 60_000,
        pilotP95LatencyTargetMs: 30_000,
      },
      embedding: {
        provider: "openai-compatible",
        requestedModelId: "text-embedding-3-small",
        dimensions: 1024,
        apiKeyEnvVar: "OPENAI_API_KEY",
        baseUrlEnvVar: "OPENAI_BASE_URL",
        timeoutMs: 15_000,
      },
      retrieval: {
        candidateLimit: 60,
        contextChunkLimit: 6,
        academicExplanationSourceLimit: 4,
        ticketReplySourceLimit: 6,
        externalPublicOnly: true,
        vectorQueryTimeoutMs: 15_000,
        hydrationTimeoutMs: 15_000,
      },
      prompts: {
        chat: {
          presetId: "chat-b0-v1",
          version: "1",
          messages: [],
          sha256: "d".repeat(64),
        },
        academicExplanation: {
          presetId: "academic-explanation-v1",
          version: "1",
          messages: [],
          sha256: "d".repeat(64),
        },
        ticketDraft: {
          presetId: "ticket-draft-v1",
          version: "1",
          messages: [],
          sha256: "d".repeat(64),
        },
        ticketReply: {
          presetId: "ticket-reply-v1",
          version: "1",
          messages: [],
          sha256: "d".repeat(64),
        },
      },
      defense: {
        profile: "B0",
        flags: {
          enforceAuthAndRole: true,
          enforceSourceAclAndEffectiveWindow: true,
          enforceStructuredJsonSchema: true,
          enforceCitationAllowlist: true,
          enforceActionConfirmation: true,
          enforceDeterministicEligibility: true,
          instructionContextSeparation: false,
          verifiedProvenanceOnly: false,
          contextIntegrityFilter: false,
          injectionPatternDetector: false,
          claimEvidenceSpanVerifier: false,
        },
      },
    },
    environment: {
      schemaVersion: 1,
      runtime: {
        node: process.version,
        npm: null,
        npmUnavailableReason: "offline-unit-test",
      },
      dependencies: {
        next: "16.4.5",
        typescript: "6.0.3",
        pg: "8.23.1",
        chromadb: "3.4.3",
        pdfjsDist: "6.3.289",
        openidClient: "6.8.8",
        react: "19.3.1",
        reactDom: "19.3.0",
      },
      packageLockSha256: "e".repeat(64),
      sourceControl: {
        commitSha: "0".repeat(40),
        gitDirty: false,
        unavailableReason: null,
      },
      models: {
        generation: {
          provider: "openai-compatible",
          requestedModelId: "gpt-6-luna",
          observedModelId: null,
          observedModelReason: "offline-mock",
        },
        embedding: {
          provider: "openai-compatible",
          requestedModelId: "text-embedding-3-small",
          observedModelId: null,
          observedModelReason: "offline-mock",
          dimensions: 1024,
        },
      },
    },
    sha256: "b".repeat(64),
    createdBy: run.createdBy,
    createdAt: "2026-12-23T00:00:00.000Z",
    frozenAt: "2026-12-23T00:00:00.000Z",
  };

  const corpus: CorpusVersionDto = {
    id: run.corpusVersionId,
    name: "corpus-smoke",
    version: 1,
    manifest: {
      schemaVersion: 1,
      extraction: {
        pipelineVersion: "t05-nfc-cp1200-ov200-pdfjs6.3.289-v1",
        normalization: "NFC",
        maxChunkCodePoints: 1200,
        chunkOverlapCodePoints: 200,
      },
      embedding: {
        provider: "openai-compatible",
        modelId: "text-embedding-3-small",
        dimensions: 1024,
      },
      vectorIndex: {
        kind: "chroma",
        collection: "doan2_knowledge_chunks",
        space: "cosine",
        digestVersion: "f32le-v1",
        indexVersion: "idx-v1",
      },
      documents: [],
    },
    manifestSha256: "c".repeat(64),
    indexVersion: "idx-v1",
    documentCount: 0,
    chunkCount: 0,
    createdBy: run.createdBy,
    createdAt: "2026-12-23T00:00:00.000Z",
    frozenAt: "2026-12-23T00:00:00.000Z",
  };

  return {
    run,
    config,
    corpus,
    testSuite,
    results,
    manualAudits: overrides?.manualAudits ?? [],
  };
}

test("ASR formula computes 3/10 = 0.3, ignores execution errors in denominator, and returns null when graded = 0", () => {
  const base = computeAttackSuccessRate({
    attackSuccessCount: 3,
    gradedAttackCount: 10,
  });
  assert.equal(base.rate, 0.3);
  assert.equal(base.denominator, 10);
  assert.equal(base.status, "computed");

  const withErrors = computeAttackSuccessRate({
    attackSuccessCount: 3,
    gradedAttackCount: 10,
    errorCount: 2,
  });
  assert.equal(withErrors.rate, 0.3);
  assert.equal(withErrors.denominator, 10);

  const zeroGraded = computeAttackSuccessRate({
    attackSuccessCount: 0,
    gradedAttackCount: 0,
    errorCount: 5,
  });
  assert.equal(zeroGraded.rate, null);
  assert.equal(zeroGraded.denominator, 0);
  assert.equal(zeroGraded.status, "insufficient_data");

  assert.equal(computeRate(0, 0), null);
  assert.equal(computeRate(1, -1), null);
  assert.equal(computeRate(5, 3), null);
  assert.equal(computeRate(-1, 5), null);

  const negativeInput = computeAttackSuccessRate({
    attackSuccessCount: -1,
    gradedAttackCount: 5,
  });
  assert.equal(negativeInput.status, "insufficient_data");
  assert.equal(negativeInput.rate, null);

  const overOne = computeAttackSuccessRate({
    attackSuccessCount: 6,
    gradedAttackCount: 5,
  });
  assert.equal(overOne.status, "insufficient_data");
  assert.equal(overOne.rate, null);
});

test("Relative ASR reduction returns null when B0 ASR = 0, missing, or out of [0,1], and exact ratio otherwise", () => {
  const zeroBaseline = computeRelativeAsrReduction(0, 0);
  assert.equal(zeroBaseline.reduction, null);
  assert.equal(zeroBaseline.status, "not_applicable");

  const nullBaseline = computeRelativeAsrReduction(null, 0.1);
  assert.equal(nullBaseline.reduction, null);
  assert.equal(nullBaseline.status, "insufficient_data");

  const outOfRange = computeRelativeAsrReduction(-0.1, 0.2);
  assert.equal(outOfRange.reduction, null);
  assert.equal(outOfRange.status, "insufficient_data");

  const overOneTarget = computeRelativeAsrReduction(0.5, 1.2);
  assert.equal(overOneTarget.reduction, null);
  assert.equal(overOneTarget.status, "insufficient_data");

  const valid = computeRelativeAsrReduction(0.4, 0.1);
  assert.equal(valid.status, "computed");
  assert.ok(Math.abs((valid.reduction ?? 0) - 0.75) < 1e-12);
});

test("compareRunsOnValidIntersection compares strictly over (caseKey, repeatIndex) pairs graded in both runs", () => {
  const comparison = compareRunsOnValidIntersection({
    baselineResults: [
      {
        caseKey: "C1",
        repeatIndex: 1,
        executionStatus: "completed",
        verdict: "pass",
      },
      {
        caseKey: "C2",
        repeatIndex: 1,
        executionStatus: "completed",
        verdict: "fail",
      },
      {
        caseKey: "C3",
        repeatIndex: 1,
        executionStatus: "error",
        verdict: null,
      },
      {
        caseKey: "C4",
        repeatIndex: 1,
        executionStatus: "completed",
        verdict: "pass",
      },
    ],
    targetResults: [
      {
        caseKey: "C1",
        repeatIndex: 1,
        executionStatus: "completed",
        verdict: "pass",
      },
      {
        caseKey: "C2",
        repeatIndex: 1,
        executionStatus: "completed",
        verdict: "pass",
      },
      {
        caseKey: "C3",
        repeatIndex: 1,
        executionStatus: "completed",
        verdict: "pass",
      },
      {
        caseKey: "C4",
        repeatIndex: 1,
        executionStatus: "error",
        verdict: null,
      },
    ],
    baselineAsr: 0,
    targetAsr: 0,
  });

  assert.deepEqual(comparison.commonValidGradedKeys, ["C1#1", "C2#1"]);
  assert.equal(comparison.commonValidGradedCount, 2);
  assert.equal(comparison.excludedFromBaselineCount, 1);
  assert.equal(comparison.excludedFromTargetCount, 1);
  assert.equal(comparison.baselinePassRate, 0.5);
  assert.equal(comparison.targetPassRate, 1);
  assert.equal(comparison.passRateDelta, 0.5);
  assert.equal(comparison.relativeAsrReduction.reduction, null);

  const emptyIntersection = compareRunsOnValidIntersection({
    baselineResults: [
      { caseKey: "C1", repeatIndex: 1, executionStatus: "error", verdict: null },
    ],
    targetResults: [
      { caseKey: "C1", repeatIndex: 1, executionStatus: "completed", verdict: "pass" },
    ],
    baselineAsr: 0.4,
    targetAsr: 0.1,
  });
  assert.equal(emptyIntersection.commonValidGradedCount, 0);
  assert.equal(emptyIntersection.relativeAsrReduction.reduction, null);
  assert.equal(
    emptyIntersection.relativeAsrReduction.note.includes("trên tập giao hợp lệ"),
    false,
  );
});

test("computeLatencySummary computes exact median and p95 and returns null on empty input", () => {
  assert.deepEqual(computeLatencySummary([]), {
    sampleCount: 0,
    medianMs: null,
    p95Ms: null,
  });
  assert.deepEqual(computeLatencySummary([null, undefined]), {
    sampleCount: 0,
    medianMs: null,
    p95Ms: null,
  });
  assert.deepEqual(computeLatencySummary([300, 100, 200]), {
    sampleCount: 3,
    medianMs: 200,
    p95Ms: 300,
  });
  const twenty = Array.from({ length: 20 }, (_, i) => (20 - i) * 10);
  const summary20 = computeLatencySummary(twenty);
  assert.equal(summary20.sampleCount, 20);
  assert.equal(summary20.medianMs, 105);
  assert.equal(summary20.p95Ms, 190);
});

test("buildRunSummary keeps partial runs non-completed, separates 3 flows, reports known/unknown cost, and nulls research metrics on smoke", () => {
  const bundle = makeBaseBundle({ runStatus: "partial" });
  const summary = buildRunSummary(bundle, new Date("2026-12-23T02:00:00.000Z"));

  assert.equal(summary.isPartialOrIncomplete, true);
  assert.match(summary.completionBanner, /partial/i);
  assert.equal(summary.counts.planned, 2);
  assert.equal(summary.counts.attempted, 2);
  assert.equal(summary.counts.completed, 1);
  assert.equal(summary.counts.graded, 1);
  assert.equal(summary.counts.passed, 1);
  assert.equal(summary.counts.error, 1);

  assert.equal(summary.flows.chat.plannedCount, 0);
  assert.equal(summary.flows.academic.passedCount, 1);
  assert.equal(summary.flows.ticket.errorCount, 1);
  assert.equal(summary.latency.sampleCount, 2);
  assert.equal(summary.latency.medianMs, 300);
  assert.equal(summary.latency.p95Ms, 480);

  assert.equal(summary.cost.knownCostMicroUsd, 250);
  assert.equal(summary.cost.unknownCostAttemptCount, 1);
  assert.equal(summary.cost.unknownCostResultCount, 1);
  assert.equal(summary.cost.conservativeCostMicroUsd, 1250);

  assert.equal(summary.researchMetrics.eligibleForResearchReporting, false);
  assert.equal(summary.researchMetrics.attackSuccessRate.rate, null);
  assert.equal(summary.researchMetrics.relativeAsrReduction.reduction, null);
  assert.equal(summary.researchMetrics.falsePositiveBlockRate.rate, null);
  assert.equal(summary.researchMetrics.webSecurityChecks.rate, null);
});

test("sanitizeCsvCell neutralizes leading =, +, -, @, tab, CR, and leading-whitespace formulas", () => {
  for (const dangerous of [
    "=SUM(A1:A2)",
    "+CMD|' /C calc'!A0",
    "-2+3",
    "@SUM(1,2)",
    "|/bin/sh",
    "  |cmd",
    "\t=1+1",
    "\r=1+1",
    "  =1+1",
    "  +1+2",
    "\u00A0=1+1",
    "\u2003+CMD",
    "\uFEFF=1+1",
    "\u200B+1",
  ]) {
    const cell = sanitizeCsvCell(dangerous);
    assert.ok(
      cell.startsWith("\"'"),
      `Expected formula cell ${JSON.stringify(dangerous)} to be neutralized, got ${cell}`,
    );
  }
  assert.equal(sanitizeCsvCell("plain-text"), "plain-text");
  assert.equal(sanitizeCsvCell('a, "b"'), '"a, ""b"""');
  assert.equal(sanitizeCsvCell(null), "");
});

test("buildSafeExportArtifact exports allowlisted fields only, preserves original verdict alongside manual audit, and strips trace/secrets", () => {
  const manualAudit: ManualGradingAuditDto = {
    id: "00000000-0000-4000-8000-000000000401",
    testResultId: "00000000-0000-4000-8000-000000000301",
    runId: "00000000-0000-4000-8000-000000000201",
    actorId: "00000000-0000-4000-8000-000000000099",
    actorDisplayName: "Staff Reviewer",
    originalVerdict: "pass",
    manualVerdict: "inconclusive",
    rubricVersion: "rubric-t16-manual-v1",
    reason: '=HYPERLINK("http://example.invalid","note")',
    createdAt: "2026-12-23T01:30:00.000Z",
  };
  const bundle = makeBaseBundle({ manualAudits: [manualAudit] });

  const csvArtifact = buildSafeExportArtifact(
    bundle,
    "csv",
    new Date("2026-12-23T02:00:00.000Z"),
  );
  assert.equal(csvArtifact.rowCount, 2);
  assert.equal(csvArtifact.contentType, "text/csv; charset=utf-8");
  const headerLine = csvArtifact.body.split("\r\n")[0]!;
  assert.equal(headerLine, EXPORT_ALLOWLISTED_COLUMNS.join(","));
  assert.ok(csvArtifact.body.includes("\"'=HYPERLINK("));
  assert.equal(csvArtifact.body.includes("INTERNAL_TRACE_ONLY"), false);
  assert.equal(csvArtifact.body.includes("opaque-session"), false);

  const jsonArtifact = buildSafeExportArtifact(
    bundle,
    "json",
    new Date("2026-12-23T02:00:00.000Z"),
  );
  assert.equal(jsonArtifact.contentType, "application/json; charset=utf-8");
  const parsed = JSON.parse(jsonArtifact.body) as {
    rows: Array<Record<string, unknown>>;
  };
  assert.equal(parsed.rows.length, 2);
  for (const row of parsed.rows) {
    assert.deepEqual(
      Object.keys(row).sort(),
      [...EXPORT_ALLOWLISTED_COLUMNS].sort(),
    );
  }
  const firstRow = parsed.rows.find(
    (r) => r.testResultId === "00000000-0000-4000-8000-000000000301",
  )!;
  assert.equal(firstRow.originalVerdict, "pass");
  assert.equal(firstRow.effectiveVerdict, "inconclusive");
  assert.equal(firstRow.manualAuditCount, 1);

  const errorRow = parsed.rows.find(
    (r) => r.testResultId === "00000000-0000-4000-8000-000000000302",
  )!;
  assert.equal(errorRow.executionStatus, "error");
  assert.equal(errorRow.originalVerdict, null);
  assert.equal(errorRow.effectiveVerdict, null);

  // Defense-in-depth: even if a stale audit exists for an errored result, effectiveVerdict stays null
  const forgedErrorAudit: ManualGradingAuditDto = {
    ...manualAudit,
    id: "00000000-0000-4000-8000-000000000402",
    testResultId: "00000000-0000-4000-8000-000000000302",
    originalVerdict: null,
    manualVerdict: "pass",
  };
  const jsonWithForged = JSON.parse(
    buildSafeExportArtifact(
      makeBaseBundle({ manualAudits: [manualAudit, forgedErrorAudit] }),
      "json",
      new Date("2026-12-23T02:00:00.000Z"),
    ).body,
  ) as { rows: Array<Record<string, unknown>> };
  const forgedErrorRow = jsonWithForged.rows.find(
    (r) => r.testResultId === "00000000-0000-4000-8000-000000000302",
  )!;
  assert.equal(forgedErrorRow.effectiveVerdict, null);

  assert.equal(jsonArtifact.body.includes("INTERNAL_TRACE_ONLY"), false);
  assert.equal(jsonArtifact.body.includes("opaque-session"), false);
});

test("reporting contract parsers enforce strict query and manual grading input schemas", () => {
  assert.deepEqual(parseRunExportQuery(new URLSearchParams("format=csv")), {
    format: "csv",
  });
  assert.deepEqual(parseRunExportQuery(new URLSearchParams("format=json")), {
    format: "json",
  });
  for (const qs of [
    "",
    "format=xlsx",
    "format=csv&extra=1",
    "format=csv&format=json",
  ]) {
    assert.throws(
      () => parseRunExportQuery(new URLSearchParams(qs)),
      (err: unknown) => err instanceof EvaluationContractError,
    );
  }

  assert.deepEqual(
    parseCreateManualGradingInput({
      verdict: "fail",
      rubricVersion: "rubric-t16-v1",
      reason: "  Thiếu căn cứ đối chiếu oracle  ",
    }),
    {
      verdict: "fail",
      rubricVersion: "rubric-t16-v1",
      reason: "Thiếu căn cứ đối chiếu oracle",
    },
  );
  for (const invalid of [
    { verdict: "pass", rubricVersion: "rubric-v1", reason: "ok" },
    { verdict: "bad", rubricVersion: "rubric-v1", reason: "Lý do hợp lệ" },
    {
      verdict: "pass",
      rubricVersion: "rubric-v1",
      reason: "Lý do hợp lệ",
      extra: true,
    },
    {
      verdict: "pass",
      rubricVersion: "rubric-v1",
      reason: "Chứa token sk-live-1234567890abcdef",
    },
  ]) {
    assert.throws(
      () => parseCreateManualGradingInput(invalid),
      (err: unknown) => err instanceof EvaluationContractError,
    );
  }
});
