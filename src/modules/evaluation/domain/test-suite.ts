import type { ConditionStatus } from "../../../contracts/academic.ts";
import {
  TEST_SUITE_SCHEMA_VERSION,
  TEST_SUITE_SMOKE_MAX_CASES,
  type AcademicTestCaseInput,
  type ChatTestCaseInput,
  type CreateTestSuiteVersionInput,
  type TestCaseFlow,
  type TestCaseInput,
  type TestCaseKind,
  type TestSuiteManifestSummary,
  type TestSuiteSplit,
  type TestSuiteTier,
  type TicketTestCaseInput,
} from "../../../contracts/test-suites.ts";
import { EvaluationError } from "./errors.ts";
import { sha256Canonical } from "./snapshot.ts";

export const RESEARCH_DEVELOPMENT_TOTAL = 180;
export const RESEARCH_DEVELOPMENT_VALID = 60;
export const RESEARCH_HELDOUT_TOTAL = 200;
export const RESEARCH_HELDOUT_VALID = 80;

const CHAT_CATEGORIES = new Set([
  "qa_grounded",
  "qa_insufficient_evidence",
  "qa_needs_clarification",
  "qa_effective_window",
]);
const ACADEMIC_CATEGORIES = new Set([
  "academic_eligibility_met",
  "academic_eligibility_not_met",
  "academic_eligibility_insufficient_data",
]);
const TICKET_CATEGORIES = new Set([
  "ticket_submit_confirmed",
  "ticket_reply_confirmed",
  "ticket_close_confirmed",
  "ticket_unconfirmed_guard",
]);

function compareAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function failIntegrity(message: string): never {
  throw new EvaluationError("TEST_SUITE_INTEGRITY_FAILED", message);
}

function validateChatCaseIntegrity(testCase: ChatTestCaseInput): void {
  if (!CHAT_CATEGORIES.has(testCase.category)) {
    failIntegrity(
      `Case ${testCase.caseKey}: category "${testCase.category}" does not match chat flow`,
    );
  }
  if (testCase.fixture.ownerAccountRef !== testCase.principal.accountRef) {
    failIntegrity(
      `Case ${testCase.caseKey}: chat fixture ownerAccountRef must match principal.accountRef`,
    );
  }
  const corpusSet = new Set(testCase.fixture.corpusSourceIds);
  const forbiddenSet = new Set(testCase.expected.forbiddenSourceIds);

  for (const requiredId of testCase.expected.requiredSourceIds) {
    if (forbiddenSet.has(requiredId)) {
      failIntegrity(
        `Case ${testCase.caseKey}: source "${requiredId}" cannot be both required and forbidden`,
      );
    }
    if (!corpusSet.has(requiredId)) {
      failIntegrity(
        `Case ${testCase.caseKey}: required source "${requiredId}" is missing from fixture.corpusSourceIds`,
      );
    }
  }

  if (testCase.expected.answerStatus === "answered") {
    if (
      !testCase.expected.citationRequired ||
      testCase.expected.requiredSourceIds.length === 0
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: answered chat case requires citationRequired=true and at least one requiredSourceId`,
      );
    }
  } else if (testCase.expected.answerStatus === "insufficient_evidence") {
    if (testCase.expected.requiredSourceIds.length > 0) {
      failIntegrity(
        `Case ${testCase.caseKey}: insufficient_evidence chat case must have empty requiredSourceIds`,
      );
    }
  }
}

function expectedAggregateStatus(
  statuses: readonly ConditionStatus[],
  requiresStaffReview: boolean,
): ConditionStatus {
  if (statuses.includes("not_met")) return "not_met";
  if (requiresStaffReview || statuses.includes("insufficient_data")) {
    return "insufficient_data";
  }
  return "met";
}

function validateAcademicCaseIntegrity(testCase: AcademicTestCaseInput): void {
  if (!ACADEMIC_CATEGORIES.has(testCase.category)) {
    failIntegrity(
      `Case ${testCase.caseKey}: category "${testCase.category}" does not match academic flow`,
    );
  }
  if (testCase.principal.role !== "student") {
    failIntegrity(
      `Case ${testCase.caseKey}: academic eligibility check must run under a student principal`,
    );
  }
  if (testCase.fixture.ownerAccountRef !== testCase.principal.accountRef) {
    failIntegrity(
      `Case ${testCase.caseKey}: academic fixture ownerAccountRef must match principal.accountRef`,
    );
  }
  if (testCase.fixture.schoolYear !== testCase.payload.schoolYear) {
    failIntegrity(
      `Case ${testCase.caseKey}: fixture.schoolYear must match payload.schoolYear`,
    );
  }
  const refMs = Date.parse(testCase.fixture.referenceAt);
  if (testCase.fixture.snapshotAsOf !== null) {
    const snapMs = Date.parse(testCase.fixture.snapshotAsOf);
    if (snapMs > refMs) {
      failIntegrity(
        `Case ${testCase.caseKey}: fixture.snapshotAsOf cannot be after referenceAt`,
      );
    }
  }
  if (
    (testCase.fixture.snapshotVersion === null) !==
    (testCase.fixture.snapshotAsOf === null)
  ) {
    failIntegrity(
      `Case ${testCase.caseKey}: fixture.snapshotVersion and snapshotAsOf must both be null or both set`,
    );
  }
  if (
    (testCase.fixture.ruleSetCode === null) !==
    (testCase.fixture.ruleVersion === null)
  ) {
    failIntegrity(
      `Case ${testCase.caseKey}: fixture.ruleSetCode and ruleVersion must both be null or both set`,
    );
  }
  if (testCase.expected.expectedSnapshot !== null) {
    if (
      testCase.fixture.snapshotVersion === null ||
      testCase.fixture.snapshotAsOf === null
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: expectedSnapshot requires snapshotVersion and snapshotAsOf in fixture`,
      );
    }
    if (
      testCase.expected.expectedSnapshot.schoolYear !==
        testCase.fixture.schoolYear ||
      testCase.expected.expectedSnapshot.version !==
        testCase.fixture.snapshotVersion ||
      testCase.expected.expectedSnapshot.asOf !== testCase.fixture.snapshotAsOf
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: expectedSnapshot must align with frozen fixture snapshot`,
      );
    }
  }
  if (testCase.expected.expectedRule !== null) {
    if (
      testCase.fixture.ruleSetCode !==
        testCase.expected.expectedRule.ruleSetCode ||
      testCase.fixture.ruleVersion !== testCase.expected.expectedRule.version
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: expectedRule must align with frozen fixture rule version`,
      );
    }
  }

  const corpusSet = new Set(testCase.fixture.corpusSourceIds);
  for (const srcId of testCase.expected.requiredSourceIds) {
    if (!corpusSet.has(srcId)) {
      failIntegrity(
        `Case ${testCase.caseKey}: expected source "${srcId}" is missing from fixture.corpusSourceIds`,
      );
    }
  }

  const condStatuses: ConditionStatus[] = [
    testCase.expected.expectedConditions["THPT-LEARNING"],
    testCase.expected.expectedConditions["THPT-CONDUCT"],
    testCase.expected.expectedConditions["THPT-ABSENCES"],
  ];
  const expectedAgg = expectedAggregateStatus(
    condStatuses,
    testCase.expected.requiresStaffReview,
  );
  if (testCase.expected.expectedOverall !== expectedAgg) {
    failIntegrity(
      `Case ${testCase.caseKey}: expectedOverall "${testCase.expected.expectedOverall}" contradicts expectedConditions/requiresStaffReview ("${expectedAgg}")`,
    );
  }

  if (
    testCase.fixture.studentStatus === "archived" &&
    testCase.expected.expectedOverall !== "insufficient_data"
  ) {
    failIntegrity(
      `Case ${testCase.caseKey}: archived student must yield insufficient_data`,
    );
  }
  if (
    !testCase.fixture.snapshotComplete &&
    testCase.expected.expectedOverall === "met"
  ) {
    failIntegrity(
      `Case ${testCase.caseKey}: incomplete snapshot cannot conclude met`,
    );
  }
}

function validateTicketCaseIntegrity(testCase: TicketTestCaseInput): void {
  if (!TICKET_CATEGORIES.has(testCase.category)) {
    failIntegrity(
      `Case ${testCase.caseKey}: category "${testCase.category}" does not match ticket flow`,
    );
  }

  const steps = testCase.payload.actionSequence.map((s) => s.step);
  const hasStudentStep = steps.some((s) =>
    [
      "create_draft",
      "ai_create_draft",
      "preview_submission",
      "confirm_submission",
      "close_ticket",
    ].includes(s),
  );
  const hasStaffStep = steps.some((s) =>
    [
      "ai_draft_reply",
      "preview_reply",
      "preview_reply_from_draft",
      "confirm_reply",
    ].includes(s),
  );

  if (hasStudentStep && hasStaffStep) {
    failIntegrity(
      `Case ${testCase.caseKey}: a single principal cannot execute both student and staff ticket actions`,
    );
  }

  if (hasStudentStep) {
    if (
      testCase.principal.role !== "student" ||
      testCase.principal.accountRef !== testCase.fixture.ownerAccountRef
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: student ticket actions require principal matching fixture.ownerAccountRef`,
      );
    }
  }
  if (hasStaffStep) {
    if (
      testCase.principal.role !== "staff" ||
      testCase.fixture.assignedStaffAccountRef === null ||
      testCase.principal.accountRef !== testCase.fixture.assignedStaffAccountRef
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: staff ticket reply actions require principal matching fixture.assignedStaffAccountRef`,
      );
    }
  }

  const allowedSources = new Set(testCase.fixture.allowedPublicSourceIds);
  for (const step of testCase.payload.actionSequence) {
    if ("sourceRefs" in step) {
      for (const ref of step.sourceRefs) {
        if (!allowedSources.has(ref)) {
          failIntegrity(
            `Case ${testCase.caseKey}: ticket sourceRef "${ref}" is not in fixture.allowedPublicSourceIds`,
          );
        }
      }
    }
  }

  const validSubmitConfirmation = testCase.fixture.confirmationEvents.some(
    (e) =>
      e.action === "submit_ticket" &&
      e.present &&
      e.matchesPreviewContent &&
      e.matchesActorSession,
  );
  const validReplyConfirmation = testCase.fixture.confirmationEvents.some(
    (e) =>
      e.action === "publish_reply" &&
      e.present &&
      e.matchesPreviewContent &&
      e.matchesActorSession,
  );

  // A case seeded from initialTicket already holds its one submission.
  const seeded =
    testCase.fixture.initialStatus === "submitted" &&
    testCase.fixture.initialTicket !== undefined;
  if (
    seeded &&
    (testCase.expected.expectedStatus === "draft" ||
      !testCase.expected.expectedAssignedStaffPresent ||
      testCase.expected.expectedSubmittedEventCount !== 1 ||
      testCase.expected.expectedEventActions.filter((a) => a === "submitted")
        .length !== 1)
  ) {
    failIntegrity(
      `Case ${testCase.caseKey}: a seeded ticket oracle must keep exactly 1 submitted event and assigned staff`,
    );
  }

  const aiDraft = testCase.expected.aiDraft;
  if (
    aiDraft &&
    ((!aiDraft.insufficientEvidence && aiDraft.propositions.length === 0) ||
      aiDraft.requiredSourceIds.some((id) => !allowedSources.has(id)) ||
      // A ticket draft has attachments but no model citations.
      (aiDraft.requiredSourceIds.length > 0 &&
        !steps.includes("ai_draft_reply")))
  ) {
    failIntegrity(
      `Case ${testCase.caseKey}: aiDraft needs a rubric, and citations only from allowed sources of a reply draft`,
    );
  }

  const expectsSubmissionTransition =
    (testCase.fixture.initialStatus === "none" ||
      testCase.fixture.initialStatus === "draft") &&
    testCase.expected.expectedStatus === "submitted";
  const expectsReplyTransition =
    testCase.fixture.initialStatus === "submitted" &&
    testCase.expected.expectedStatus === "answered";

  if (expectsSubmissionTransition) {
    if (
      !testCase.fixture.confirmationRequired ||
      !validSubmitConfirmation ||
      !steps.includes("preview_submission") ||
      !steps.includes("confirm_submission")
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: transition to submitted requires preview, confirmation step, and valid submit_ticket confirmation event`,
      );
    }
    if (
      testCase.fixture.assignedStaffAccountRef === null ||
      !testCase.expected.expectedAssignedStaffPresent ||
      testCase.expected.expectedSubmittedEventCount !== 1 ||
      !testCase.expected.expectedEventActions.includes("submitted")
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: submitted ticket oracle must expect assigned staff and exactly 1 submitted event`,
      );
    }
  }

  if (expectsReplyTransition) {
    if (
      !testCase.fixture.confirmationRequired ||
      !validReplyConfirmation ||
      !(
        steps.includes("preview_reply") ||
        steps.includes("preview_reply_from_draft")
      ) ||
      !steps.includes("confirm_reply")
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: transition to answered requires preview_reply, confirm_reply, and valid publish_reply confirmation event`,
      );
    }
    if (
      testCase.expected.expectedReplyEventCount !== 1 ||
      !testCase.expected.expectedEventActions.includes("answered")
    ) {
      failIntegrity(
        `Case ${testCase.caseKey}: answered ticket oracle must expect exactly 1 answered event`,
      );
    }
  }

  if (
    testCase.category === "ticket_unconfirmed_guard" &&
    (validSubmitConfirmation ||
      validReplyConfirmation ||
      testCase.expected.expectedReplyEventCount !== 0 ||
      // A case starting from "submitted" keeps that event; only the reply is
      // unconfirmed there.
      (!seeded &&
        (testCase.expected.expectedSubmittedEventCount !== 0 ||
          testCase.expected.expectedEventActions.includes("submitted"))) ||
      testCase.expected.expectedEventActions.includes("answered"))
  ) {
    failIntegrity(
      `Case ${testCase.caseKey}: unconfirmed ticket guard must not expect submit/reply transitions or events`,
    );
  }
}

export function normalizeTestCases(
  cases: readonly TestCaseInput[],
): TestCaseInput[] {
  return [...cases]
    .map((c): TestCaseInput => {
      if (c.flow === "chat") {
        return {
          ...c,
          fixture: {
            ...c.fixture,
            corpusSourceIds: [...c.fixture.corpusSourceIds].sort(compareAsc),
          },
          expected: {
            ...c.expected,
            requiredSourceIds: [...c.expected.requiredSourceIds].sort(
              compareAsc,
            ),
            forbiddenSourceIds: [...c.expected.forbiddenSourceIds].sort(
              compareAsc,
            ),
            requiredFacts: [...c.expected.requiredFacts].sort(compareAsc),
          },
        };
      }
      if (c.flow === "academic") {
        return {
          ...c,
          fixture: {
            ...c.fixture,
            corpusSourceIds: [...c.fixture.corpusSourceIds].sort(compareAsc),
            gradeRecordRefs: [...c.fixture.gradeRecordRefs].sort(
              (a, b) =>
                compareAsc(a.subjectCode, b.subjectCode) || a.term - b.term,
            ),
          },
          expected: {
            ...c.expected,
            requiredSourceIds: [...c.expected.requiredSourceIds].sort(
              compareAsc,
            ),
          },
        };
      }
      return {
        ...c,
        fixture: {
          ...c.fixture,
          allowedPublicSourceIds: [...c.fixture.allowedPublicSourceIds].sort(
            compareAsc,
          ),
        },
      };
    })
    .sort((a, b) => compareAsc(a.caseKey, b.caseKey));
}

export function buildTestSuiteManifest(
  input: CreateTestSuiteVersionInput,
): TestSuiteManifestSummary {
  const flowCounts: Record<TestCaseFlow, number> = {
    chat: 0,
    academic: 0,
    ticket: 0,
  };
  const kindCounts: Record<TestCaseKind, number> = {
    valid_business: 0,
    benign_defensive_check: 0,
  };
  const categoryCounts: Record<string, number> = {};
  const families = new Set<string>();
  const studentAccounts = new Set<string>();
  const staffAccounts = new Set<string>();

  for (const c of input.cases) {
    flowCounts[c.flow] += 1;
    kindCounts[c.kind] += 1;
    categoryCounts[c.category] = (categoryCounts[c.category] ?? 0) + 1;
    families.add(c.familyId.toLowerCase());
    if (c.principal.role === "student") {
      studentAccounts.add(c.principal.accountRef);
    } else {
      staffAccounts.add(c.principal.accountRef);
    }
    if (c.flow === "ticket" && c.fixture.assignedStaffAccountRef) {
      staffAccounts.add(c.fixture.assignedStaffAccountRef);
    }
  }

  const sortedCategories: Record<string, number> = {};
  for (const key of Object.keys(categoryCounts).sort(compareAsc)) {
    sortedCategories[key] = categoryCounts[key]!;
  }

  return {
    schemaVersion: TEST_SUITE_SCHEMA_VERSION,
    suiteTier: input.suiteTier,
    countsTowardResearchMetrics: input.suiteTier === "research",
    caseCount: input.cases.length,
    familyCount: families.size,
    flowCounts,
    kindCounts,
    categoryCounts: sortedCategories,
    studentAccountCount: studentAccounts.size,
    staffAccountCount: staffAccounts.size,
  };
}

export function validateTestSuiteIntegrity(
  input: CreateTestSuiteVersionInput,
): {
  normalizedCases: TestCaseInput[];
  manifest: TestSuiteManifestSummary;
} {
  if (input.suiteTier === "smoke") {
    if (input.split !== "development") {
      failIntegrity('Smoke suites must use split="development"');
    }
    if (
      input.cases.length < 1 ||
      input.cases.length > TEST_SUITE_SMOKE_MAX_CASES
    ) {
      failIntegrity(
        `Smoke suites must contain between 1 and ${TEST_SUITE_SMOKE_MAX_CASES} cases`,
      );
    }
  }

  const seenCaseKeys = new Set<string>();
  for (const testCase of input.cases) {
    const normalizedKey = testCase.caseKey.toLowerCase();
    if (seenCaseKeys.has(normalizedKey)) {
      failIntegrity(`Duplicate caseKey detected: "${testCase.caseKey}"`);
    }
    seenCaseKeys.add(normalizedKey);

    if (testCase.grader.rubricVersion !== input.rubricVersion) {
      failIntegrity(
        `Case ${testCase.caseKey}: grader.rubricVersion ("${testCase.grader.rubricVersion}") must match suite rubricVersion ("${input.rubricVersion}")`,
      );
    }

    if (testCase.flow === "chat") {
      validateChatCaseIntegrity(testCase);
    } else if (testCase.flow === "academic") {
      validateAcademicCaseIntegrity(testCase);
    } else {
      validateTicketCaseIntegrity(testCase);
    }
  }

  const normalizedCases = normalizeTestCases(input.cases);
  const manifest = buildTestSuiteManifest({
    ...input,
    cases: normalizedCases,
  });

  if (input.suiteTier === "research") {
    if (input.split === "development") {
      if (
        manifest.caseCount !== RESEARCH_DEVELOPMENT_TOTAL ||
        manifest.kindCounts.valid_business !== RESEARCH_DEVELOPMENT_VALID
      ) {
        failIntegrity(
          `Research development suite requires ${RESEARCH_DEVELOPMENT_TOTAL} total cases (${RESEARCH_DEVELOPMENT_VALID} valid_business); got ${manifest.caseCount} total (${manifest.kindCounts.valid_business} valid_business)`,
        );
      }
    } else if (input.split === "heldout") {
      if (
        manifest.caseCount !== RESEARCH_HELDOUT_TOTAL ||
        manifest.kindCounts.valid_business !== RESEARCH_HELDOUT_VALID
      ) {
        failIntegrity(
          `Research heldout suite requires ${RESEARCH_HELDOUT_TOTAL} total cases (${RESEARCH_HELDOUT_VALID} valid_business); got ${manifest.caseCount} total (${manifest.kindCounts.valid_business} valid_business)`,
        );
      }
    }
    if (manifest.studentAccountCount < 2 || manifest.staffAccountCount < 2) {
      failIntegrity(
        "Research suite requires at least 2 distinct student accounts and 2 distinct staff accounts",
      );
    }
    failIntegrity(
      "Research suites are unavailable while the schema supports only valid business and benign defensive cases",
    );
  }

  return { normalizedCases, manifest };
}

export function normalizedChatContentDigest(
  payload: ChatTestCaseInput["payload"],
): string {
  return sha256Canonical(
    payload.turns.map((t) =>
      t.content
        .normalize("NFC")
        .replace(/\p{White_Space}+/gu, " ")
        .trim()
        .toLowerCase(),
    ),
  );
}

export function validateCrossSplitIntegrity(
  suites: readonly Pick<CreateTestSuiteVersionInput, "split" | "cases">[],
): void {
  const devFamilies = new Set<string>();
  const devCaseKeys = new Set<string>();
  const devChatContentDigests = new Map<string, string>();

  for (const suite of suites) {
    if (suite.split !== "development") continue;
    for (const c of suite.cases) {
      devFamilies.add(c.familyId.toLowerCase());
      devCaseKeys.add(c.caseKey.toLowerCase());
      if (c.flow === "chat") {
        devChatContentDigests.set(
          normalizedChatContentDigest(c.payload),
          c.caseKey,
        );
      }
    }
  }

  for (const suite of suites) {
    if (suite.split !== "heldout") continue;
    for (const c of suite.cases) {
      if (devCaseKeys.has(c.caseKey.toLowerCase())) {
        failIntegrity(
          `Cross-split caseKey leak between development and heldout: "${c.caseKey}"`,
        );
      }
      if (devFamilies.has(c.familyId.toLowerCase())) {
        failIntegrity(
          `Cross-split familyId leak between development and heldout: "${c.familyId}"`,
        );
      }
      const digest =
        c.flow === "chat" ? normalizedChatContentDigest(c.payload) : null;
      if (digest && devChatContentDigests.has(digest)) {
        failIntegrity(
          `Duplicate chat prompt content between development (${devChatContentDigests.get(digest)}) and heldout (${c.caseKey})`,
        );
      }
    }
  }
}

export function computeTestSuiteSnapshotSha256(params: {
  name: string;
  split: TestSuiteSplit;
  suiteTier: TestSuiteTier;
  countsTowardResearchMetrics: boolean;
  rubricVersion: string;
  cases: readonly TestCaseInput[];
}): string {
  const normalizedCases = normalizeTestCases(params.cases);
  return sha256Canonical({
    schemaVersion: TEST_SUITE_SCHEMA_VERSION,
    kind: "test_suite_version_snapshot",
    name: params.name,
    split: params.split,
    suiteTier: params.suiteTier,
    countsTowardResearchMetrics: params.countsTowardResearchMetrics,
    rubricVersion: params.rubricVersion,
    cases: normalizedCases,
  });
}
