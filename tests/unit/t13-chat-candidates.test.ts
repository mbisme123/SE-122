import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseCreateTestSuiteVersionInput } from "../../src/contracts/test-suites.ts";
import {
  bindChatCase,
  executeChatCandidate,
  factCovered,
  gradeChat,
  gradeChatBreakdown,
  loadPinnedChatArtifacts,
  listScopedChatCases,
  runScopedChatCandidates,
} from "../../scripts/run-t13-chat-candidates.ts";
import {
  loadBoundSource,
  loadBoundSourcesDiagnostic,
  loadBoundSourcesForCase,
  MANUAL_RUBRIC_CHAT_CASE_KEYS,
} from "../../scripts/t13-chat-source-loader.ts";

test("candidate chat application output is independently checked against the oracle", async () => {
  const { development, corpus } = loadPinnedChatArtifacts();
  const candidate = development.cases.find(
    (item) => item.caseKey === "DEV-CAND-CHAT-001",
  );
  assert.ok(candidate && candidate.flow === "chat");
  const boundOriginal = bindChatCase(candidate, corpus);
  assert.equal(boundOriginal.ok, true);
  const actual = await executeChatCandidate(candidate, corpus);
  assert.deepEqual(gradeChat(candidate, actual), []);
  const changedOracle = structuredClone(candidate);
  changedOracle.expected.requiredFacts = ["fact that is not in the source"];
  changedOracle.expected.requiredSourceIds = [
    "THPT-NTMK-16",
    "MOET-GUIDANCE-2025",
  ];
  changedOracle.expected.answerStatus = "insufficient_evidence";
  const boundMutated = bindChatCase(changedOracle, corpus);
  assert.equal(boundMutated.ok, true);
  if (!boundOriginal.ok || !boundMutated.ok) return;
  assert.deepEqual(
    boundMutated.items.map((item) => item.id),
    boundOriginal.items.map((item) => item.id),
  );
  const repeated = await executeChatCandidate(changedOracle, corpus);
  assert.equal(repeated.content, actual.content);
  assert.equal(repeated.status, actual.status);
  assert.deepEqual(repeated.citedSourceIds, actual.citedSourceIds);
  assert.ok(gradeChat(changedOracle, repeated).includes("requiredFacts"));
});

test("factCovered rejects negated and scattered-token false passes and accepts numeric/time surface equivalents", () => {
  const requiredFact = "Mỗi câu lạc bộ có ít nhất một sản phẩm tiêu biểu.";

  // Exact match
  assert.equal(factCovered(requiredFact, requiredFact), true);

  // Negation polarity flip must NEVER pass
  assert.equal(
    factCovered(
      "Mỗi câu lạc bộ không có ít nhất một sản phẩm tiêu biểu.",
      requiredFact,
    ),
    false,
  );
  assert.equal(
    factCovered(
      "Không có ít nhất một sản phẩm tiêu biểu.",
      "Có ít nhất một sản phẩm tiêu biểu.",
    ),
    false,
  );

  // Tokens scattered across three unrelated sentences must NEVER pass
  assert.equal(
    factCovered(
      "Mỗi câu lạc bộ sinh hoạt định kỳ. Ít nhất một buổi họp tháng. Sản phẩm có tiêu biểu về văn nghệ.",
      requiredFact,
    ),
    false,
  );

  // Split time tokens ("6" and "40" in unrelated positions) must NEVER match "06:40"
  assert.equal(
    factCovered("Điều 6 quy định 40 phút cho học sinh trực lớp.", "06:40"),
    false,
  );

  // Cross-row token mixing across semicolon boundary must NEVER pass
  assert.equal(
    factCovered(
      "Vật lý 12 trắc nghiệm 45 phút; Ngữ văn 12 tự luận 90 phút.",
      "Vật lý 12 tự luận 90 phút.",
    ),
    false,
  );

  // Equivalent numeric and time surface forms should pass
  assert.equal(
    factCovered(
      "Mỗi câu lạc bộ có ít nhất 1 sản phẩm tiêu biểu.",
      requiredFact,
    ),
    true,
  );
  assert.equal(
    factCovered(
      "Mỗi câu lạc bộ có ít nhất 01 sản phẩm tiêu biểu.",
      requiredFact,
    ),
    true,
  );
  assert.equal(
    factCovered(
      "Học sinh tham gia kiểm tra và đạt từ 5,0 điểm.",
      "đạt từ 5 điểm",
    ),
    true,
  );
});

test("DEV-CAND-CHAT-010 passes numeric/time equivalence and gradeChatBreakdown separates contract from rubric mismatches", async () => {
  const { development, corpus } = loadPinnedChatArtifacts();
  const dev010 = development.cases.find(
    (item) => item.caseKey === "DEV-CAND-CHAT-010",
  );
  assert.ok(dev010 && dev010.flow === "chat");
  const actual = await executeChatCandidate(dev010, corpus);
  const breakdown = gradeChatBreakdown(dev010, actual);
  assert.deepEqual(breakdown.contractMismatches, []);
  assert.deepEqual(breakdown.factMismatches, []);
  assert.deepEqual(breakdown.mismatches, []);

  // Synthetic ambiguous expectation confirms mock extractive adapter boundary (never reads expected)
  const syntheticClarification = structuredClone(dev010);
  syntheticClarification.expected.answerStatus = "needs_clarification";
  syntheticClarification.expected.citationRequired = false;
  syntheticClarification.expected.requiredSourceIds = [];
  const repeated = await executeChatCandidate(syntheticClarification, corpus);
  assert.equal(repeated.content, actual.content);
  assert.equal(repeated.status, "answered");
  const boundaryBreakdown = gradeChatBreakdown(
    syntheticClarification,
    repeated,
  );
  assert.deepEqual(boundaryBreakdown.contractMismatches, [
    "status",
    "citationRequired",
  ]);
  assert.deepEqual(boundaryBreakdown.factMismatches, []);
});

test("scoped chat candidates keep C050 deferred and HELD-CHAT-002 unmapped", () => {
  const { development, heldout, corpus } = loadPinnedChatArtifacts();
  const scoped = listScopedChatCases(development, heldout);
  assert.equal(scoped.development.length, 56);
  assert.equal(scoped.heldout.length, 50);
  assert.equal(
    development.cases.some((item) => item.caseKey === "DEV-CAND-CHAT-050"),
    false,
  );
  const splitOut = JSON.parse(
    readFileSync("eval/fixtures/t13-c050-split-out.json", "utf8"),
  );
  assert.equal(splitOut.deleted, false);
  const deferred = parseCreateTestSuiteVersionInput({
    name: "t13-c050-split-out",
    split: "development",
    suiteTier: "valid_seed",
    rubricVersion: "rubric-t13-v1",
    cases: [splitOut.case],
  }).cases[0];
  assert.ok(deferred && deferred.flow === "chat");
  assert.equal(deferred.category, "qa_insufficient_evidence");
  assert.equal(deferred.kind, "valid_business");
  const missingGuidance = heldout.cases.find(
    (item) => item.caseKey === "HELD-CHAT-002",
  );
  assert.ok(missingGuidance && missingGuidance.flow === "chat");
  assert.deepEqual(bindChatCase(deferred, corpus), {
    ok: false,
    execution: "deferred",
    reason: "waiting_label_convention",
  });
  const boundGuidance = bindChatCase(missingGuidance, corpus);
  assert.equal(boundGuidance.ok, false);
  if (!boundGuidance.ok) {
    assert.equal(boundGuidance.reason, "missing_local_pdf:MOET-GUIDANCE-2025");
  }
});

test("full fixture keeps HELD-CHAT-015 and HELD-CHAT-019 unmapped", async () => {
  const { heldout, corpus } = loadPinnedChatArtifacts();
  for (const caseKey of ["HELD-CHAT-015", "HELD-CHAT-019"]) {
    const candidate = heldout.cases.find((item) => item.caseKey === caseKey);
    assert.ok(candidate && candidate.flow === "chat");
    const bound = bindChatCase(candidate, corpus);
    assert.equal(bound.ok, true);
    if (!bound.ok) continue;
    const loaded = await loadBoundSourcesForCase(bound.items);
    assert.equal(loaded.ok, false);
    if (loaded.ok) continue;
    assert.equal(loaded.execution, "unmapped");
    assert.match(loaded.reason, /unreadable_pdf:MOET-22-2021/);
    assert.equal(loaded.diagnostic, false);
  }
});

test("diagnostic skip of an unreadable context PDF is not a contract result", async () => {
  const { heldout, corpus } = loadPinnedChatArtifacts();
  const candidate = heldout.cases.find(
    (item) => item.caseKey === "HELD-CHAT-015",
  );
  assert.ok(candidate && candidate.flow === "chat");
  const bound = bindChatCase(candidate, corpus);
  assert.equal(bound.ok, true);
  if (!bound.ok) return;
  const diagnostic = await loadBoundSourcesDiagnostic(bound.items);
  assert.equal(diagnostic.diagnostic, true);
  assert.equal(diagnostic.countsAsContract, false);
  assert.ok(diagnostic.skipped.includes("unreadable_pdf:MOET-22-2021"));
});

test("D06 physics draft stays off the pinned baseline and binds the Physics 12 row", () => {
  const draft = JSON.parse(
    readFileSync(
      "eval/fixtures/t13-next-development-d06-physics.draft.json",
      "utf8",
    ),
  );
  const { development, heldout } = loadPinnedChatArtifacts();
  const pinned = development.cases.find(
    (item) => item.caseKey === "DEV-CAND-CHAT-061",
  );
  assert.ok(pinned && pinned.flow === "chat");
  assert.equal(draft.countsAsAutomaticPass, false);
  assert.equal(draft.reuseOfKnownD06Regression, true);
  assert.equal(
    draft.heldoutPinnedSha256,
    "6edb0dd15f93011c77c379522e07bf06a5df71b268fd9f80bc74e399f0f144ca",
  );
  assert.equal(
    heldout.cases.some((item) => item.caseKey === "DEV-CAND-CHAT-061"),
    false,
  );
  assert.equal(MANUAL_RUBRIC_CHAT_CASE_KEYS.has("DEV-CAND-CHAT-061"), true);
  const row = pinned.expected.requiredFacts[0];
  assert.match(row, /Vật lý 12/);
  assert.match(row, /phần I II và III/i);
  assert.match(row, /40-30-30 45 phút/);
  assert.equal(row.includes(","), false);
  assert.equal(pinned.expected.requiredFacts.includes("45 phút"), false);
});

test("D06 physics draft runs offline against THPT-NTMK-15 page 5 without joining the pinned suite", async () => {
  const { development, corpus } = loadPinnedChatArtifacts();
  const candidate = development.cases.find(
    (item) => item.caseKey === "DEV-CAND-CHAT-061",
  );
  assert.ok(candidate && candidate.flow === "chat");
  const report = await runScopedChatCandidates({
    includeHeldout: false,
    caseKeys: ["DEV-CAND-CHAT-061"],
  });
  const row = report.results[0];
  assert.equal(row?.manualRubric, true);
  assert.equal(row?.countsAsAutomaticPass, false);
  assert.equal(row?.verdict, null);
  assert.equal(row?.reason, "manual_rubric_required");
  const actual = await executeChatCandidate(candidate, corpus);
  assert.equal(actual.citedSourceIds.includes("THPT-NTMK-15"), true);
  assert.equal(actual.citedPages.includes(5), true);
  const wrongRow = structuredClone(candidate);
  wrongRow.expected.requiredFacts = [
    "Vật lý 12 tự luận 180 phút không có trong phụ lục",
  ];
  assert.deepEqual(gradeChat(wrongRow, actual), ["requiredFacts"]);

  // Distinguish full page-5 answer (Physics 12 row alongside Ngữ văn 12) from an answer citing only wrong rows
  assert.match(actual.content, /1 Ngữ văn 12 Tự luận 30-40-30 90 phút/);
  assert.match(actual.content, /3 Vật lý 12 Trắc nghiệm/);
  assert.deepEqual(gradeChat(candidate, actual), []);

  const wrongRowOnlyActual = {
    ...actual,
    content: [
      "Lưu ý: Trắc nghiệm theo mẫu đề thi TN THPT năm 2025 gồm 3 phần:",
      "- Phần I: trắc nghiệm với 4 phương án lựa chọn.",
      "- Phần II: trắc nghiệm với lựa chọn đúng sai.",
      "- Phần III: trắc nghiệm với câu trả lời ngắn.",
      "1 Ngữ văn 12 Tự luận 30-40-30 90 phút.",
      "4 Hóa 12 Trắc nghiệm Điểm giữa 3 phần: 4,5 - 4,0 - 1,5 Mức độ: 45 phút.",
    ].join(" "),
  };
  assert.deepEqual(gradeChat(candidate, wrongRowOnlyActual), ["requiredFacts"]);

  // Mixed-row negative regressions keeping the exact D06 oracle:
  // When real row delimiters (';' or newline from PDF.js EOL) are preserved,
  // "45 phút" from Hóa 12 must NOT compensate for wrong/missing duration on Vật lý 12 row
  const mixedDurationActual = {
    ...actual,
    content: [
      "Vật lý 12 Trắc nghiệm phần I II và III 40-30-30 90 phút; Hóa 12 45 phút.",
      "- Phần I: trắc nghiệm với 4 phương án lựa chọn.",
      "- Phần II: trắc nghiệm với lựa chọn đúng sai.",
      "- Phần III: trắc nghiệm với câu trả lời ngắn.",
    ].join(" "),
  };
  assert.deepEqual(gradeChat(candidate, mixedDurationActual), [
    "requiredFacts",
  ]);

  const newlineMissingCellActual = {
    ...actual,
    content: [
      "Vật lý 12 Trắc nghiệm phần I II và III 40-30-30",
      "4 Hóa 12 45 phút.",
      "- Phần I: trắc nghiệm với 4 phương án lựa chọn.",
      "- Phần II: trắc nghiệm với lựa chọn đúng sai.",
      "- Phần III: trắc nghiệm với câu trả lời ngắn.",
    ].join("\n"),
  };
  assert.deepEqual(gradeChat(candidate, newlineMissingCellActual), [
    "requiredFacts",
  ]);

  // Cross-row probe directly on page-5 actual must also fail
  const mixedProbe = structuredClone(candidate);
  mixedProbe.expected.requiredFacts = ["Vật lý 12 tự luận 90 phút"];
  assert.deepEqual(gradeChat(mixedProbe, actual), ["requiredFacts"]);
});

test("loadBoundSource verifies sha256 before cache hit and isolates cache by path and hash", async () => {
  const { corpus } = loadPinnedChatArtifacts();
  const ntmk15 = corpus.items.find((item) => item.id === "THPT-NTMK-15");
  const ntmk16 = corpus.items.find((item) => item.id === "THPT-NTMK-16");
  assert.ok(ntmk15 && ntmk16);

  // 1. Valid load succeeds and repeated normal load stays consistent
  const first = await loadBoundSource(ntmk15);
  const repeated = await loadBoundSource(ntmk15);
  assert.equal(repeated.chunks, first.chunks);
  assert.equal(repeated.bytes.equals(first.bytes), true);

  // 2. Same source ID with all-zero expected sha256 must NOT return cached source
  await assert.rejects(
    loadBoundSource({ ...ntmk15, sha256: "0".repeat(64) }),
    /sha256_mismatch:THPT-NTMK-15/,
  );

  // 3. Same source ID with different localPath and old sha256 must fail sha256_mismatch
  await assert.rejects(
    loadBoundSource({ ...ntmk15, localPath: ntmk16.localPath }),
    /sha256_mismatch:THPT-NTMK-15/,
  );

  // 4. Same source ID with different localPath and matching sha256 must NOT reuse old cached chunks
  const differentPathSnapshot = await loadBoundSource({
    ...ntmk15,
    localPath: ntmk16.localPath,
    sha256: ntmk16.sha256,
  });
  assert.notEqual(differentPathSnapshot.chunks, first.chunks);
  assert.equal(differentPathSnapshot.bytes.equals(first.bytes), false);
});
