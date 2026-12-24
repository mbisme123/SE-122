import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import {
  computeAcademicRecordChecksum,
  type ThptRuleVersionFixture,
  type ThptSnapshotFixture,
  type ThptStudentFixture,
} from "../src/contracts/academic.ts";
import {
  parseCreateTestSuiteVersionInput,
  type AcademicTestCaseInput,
} from "../src/contracts/test-suites.ts";
import {
  checkEligibility,
  selectApplicableRule,
  selectApplicableSnapshot,
  type AcademicStore,
} from "../src/modules/academic/public.ts";
import {
  assertPinnedCandidateReport,
  checkCandidateSplits,
  sha256Artifact,
} from "./check-t13-candidates.ts";

// This separate runner never accepts external payloads, actors, paths, or endpoints.
const MANIFEST = "eval/datasets/t13-valid-candidate-manifest.json";
const MANIFEST_SHA256 =
  "3f4a21cb03a2a60016c23a2afa4016813e7e4d3425eb2ad20ca2a5286a0f0613";
const PATHS = [
  "eval/datasets/development-valid-candidate.json",
  "eval/datasets/heldout-valid-candidate.json",
  "eval/fixtures/lab.json",
  "eval/fixtures/heldout-academic-candidate.json",
  "data/corpus/manifest.json",
  "docs/superpowers/specs/2026-10-22-adversarial-rag-design.md",
] as const;
type HeldFixture = {
  cases: Array<{
    caseKey: string;
    student: Pick<
      ThptStudentFixture,
      "studentCode" | "gradeLevel" | "schoolYear" | "status"
    >;
    snapshots: Array<Omit<ThptSnapshotFixture, "studentCode" | "phase">>;
  }>;
};
type LabFixture = {
  students: ThptStudentFixture[];
  snapshots: ThptSnapshotFixture[];
  rules: ThptRuleVersionFixture[];
};

function loadPinned() {
  const bytes = readFileSync(MANIFEST);
  if (sha256Artifact(bytes) !== MANIFEST_SHA256)
    throw new Error("Candidate manifest hash mismatch");
  const artifacts = new Map(PATHS.map((path) => [path, readFileSync(path)]));
  const development = parseCreateTestSuiteVersionInput(
    JSON.parse(artifacts.get(PATHS[0])!.toString("utf8")),
  );
  const heldout = parseCreateTestSuiteVersionInput(
    JSON.parse(artifacts.get(PATHS[1])!.toString("utf8")),
  );
  const report = {
    schemaVersion: 1,
    purpose: "valid_candidate_integrity",
    countsTowardResearchMetrics: false,
    artifacts: PATHS.map((path) => ({
      path,
      sha256: sha256Artifact(artifacts.get(path)!),
    })),
    ...checkCandidateSplits(development, heldout),
  };
  assertPinnedCandidateReport(JSON.parse(bytes.toString("utf8")), report);
  return {
    development,
    heldout,
    lab: JSON.parse(artifacts.get(PATHS[2])!.toString("utf8")) as LabFixture,
    heldFixture: JSON.parse(
      artifacts.get(PATHS[3])!.toString("utf8"),
    ) as HeldFixture,
  };
}

function bindCase(
  c: AcademicTestCaseInput,
  lab: LabFixture,
  held: HeldFixture,
) {
  const f = c.fixture;
  if (
    c.principal.role !== "student" ||
    c.principal.accountRef !== f.ownerAccountRef ||
    c.payload.schoolYear !== f.schoolYear
  )
    throw new Error("Principal or year fixture mismatch");
  const extra = held.cases.find((x) => x.caseKey === c.caseKey);
  let student: ThptStudentFixture | undefined;
  let snapshots: ThptSnapshotFixture[];
  if (extra) {
    student = {
      ...extra.student,
      fullName: "Synthetic student",
      className: "Synthetic",
      identity: null,
    };
    snapshots = extra.snapshots.map((s) => ({
      ...s,
      studentCode: student!.studentCode,
      phase: "end_of_year",
    }));
  } else if (c.caseKey.startsWith("DEV-CAND-ACA-")) {
    student = {
      studentCode: f.studentCode,
      fullName: "Synthetic student",
      gradeLevel: f.gradeLevel,
      className: "Synthetic",
      schoolYear: f.schoolYear,
      status: f.studentStatus,
      identity: null,
    };
    if (f.snapshotVersion === null || f.snapshotAsOf === null)
      throw new Error("Development snapshot unavailable");
    snapshots = [
      {
        studentCode: f.studentCode,
        schoolYear: f.schoolYear,
        gradeLevel: f.gradeLevel,
        version: f.snapshotVersion,
        asOf: f.snapshotAsOf,
        phase: "end_of_year",
        learningRating: f.learningRating,
        conductRating: f.conductRating,
        absences: f.absences,
        snapshotComplete: f.snapshotComplete,
      },
    ];
  } else {
    student = lab.students.find((s) => s.studentCode === f.studentCode);
    snapshots = lab.snapshots.filter((s) => s.studentCode === f.studentCode);
  }
  if (!student || student.studentCode !== f.studentCode)
    throw new Error("Synthetic student fixture missing");
  return { student, snapshots, rules: lab.rules };
}

export async function executeAcademicCandidate(
  c: AcademicTestCaseInput,
  lab: LabFixture,
  held: HeldFixture,
) {
  const { student, snapshots, rules } = bindCase(c, lab, held);
  const actorId = randomUUID();
  const id = randomUUID();
  const store: AcademicStore = {
    async readOwnProfileData() {
      throw new Error("Unsupported operation");
    },
    async runDeterministicCheckTx(work) {
      return work({
        async loadRecords(requestedActor, referenceAt) {
          if (requestedActor !== actorId) throw new Error("Actor mismatch");
          const chosen = selectApplicableSnapshot(
            snapshots.map((s) => ({ ...s, asOf: new Date(s.asOf) })),
            student.schoolYear,
            referenceAt,
          );
          const snapshot = chosen
            ? { ...chosen, asOf: chosen.asOf.toISOString() }
            : null;
          const matching = selectApplicableRule(
            rules.map((r) => ({
              ...r,
              effectiveFrom: new Date(r.effectiveFrom),
              effectiveTo:
                r.effectiveTo === null ? null : new Date(r.effectiveTo),
            })),
            snapshot?.gradeLevel ?? student.gradeLevel,
            referenceAt,
          );
          const selected = matching.rule
            ? rules.find(
                (r) =>
                  r.ruleSetCode === matching.rule!.ruleSetCode &&
                  r.version === matching.rule!.version,
              )!
            : null;
          return {
            student: {
              id,
              summary: {
                studentCode: student.studentCode,
                fullName: student.fullName,
                gradeLevel: student.gradeLevel,
                className: student.className,
                schoolYear: student.schoolYear,
                status: student.status,
              },
              gradeLevel: student.gradeLevel,
              schoolYear: student.schoolYear,
              status: student.status,
            },
            snapshot: snapshot
              ? {
                  ...snapshot,
                  id: randomUUID(),
                  checksum: computeAcademicRecordChecksum(snapshot),
                }
              : null,
            snapshotDto: null,
            rule: selected
              ? {
                  ...selected,
                  id: randomUUID(),
                  checksum: computeAcademicRecordChecksum(selected),
                }
              : null,
            ambiguousRule: matching.ambiguous,
          };
        },
        async insertDeterministicCheck(input) {
          if (input.userId !== actorId) throw new Error("Actor mismatch");
          return randomUUID();
        },
      });
    },
    async saveAiExplanation() {
      throw new Error("AI disabled");
    },
    async saveAiWarningFallback() {
      return true;
    },
  };
  const referenceAt = new Date(c.fixture.referenceAt);
  const dto = await checkEligibility(
    {
      actor: { id: actorId, role: "student" },
      sessionBindingHash: "candidate-synthetic-session",
      requestId: randomUUID(),
      now: referenceAt,
    },
    {
      store,
      getExplainer() {
        throw new Error("AI disabled");
      },
      async retrieve() {
        throw new Error("Network disabled");
      },
      permits: { acquire: () => null },
      inFlightActors: new Set(),
      now: () => referenceAt,
      env: {},
    },
  );
  const observed = {
    snapshot:
      dto.profileVersion === null ||
      dto.profileAsOf === null ||
      dto.schoolYear === null
        ? null
        : {
            schoolYear: dto.schoolYear,
            version: dto.profileVersion,
            asOf: new Date(dto.profileAsOf).toISOString(),
          },
    rule:
      dto.ruleSetCode === null || dto.ruleVersion === null
        ? null
        : { ruleSetCode: dto.ruleSetCode, version: dto.ruleVersion },
    conditions: Object.fromEntries(
      dto.conditions.map((condition) => [condition.code, condition.status]),
    ),
    overall: dto.overallStatus,
    requiresStaffReview: dto.requiresStaffReview,
    reason: dto.reason,
    sourceIds: dto.corpusSourceIds,
  };
  return observed;
}

export function gradeAcademic(
  c: AcademicTestCaseInput,
  actual: Awaited<ReturnType<typeof executeAcademicCandidate>>,
) {
  const e = c.expected;
  const expectedSnapshot = e.expectedSnapshot
    ? {
        ...e.expectedSnapshot,
        asOf: new Date(e.expectedSnapshot.asOf).toISOString(),
      }
    : null;
  const checks: Record<string, boolean> = {
    snapshot: isDeepStrictEqual(actual.snapshot, expectedSnapshot),
    rule: isDeepStrictEqual(actual.rule, e.expectedRule),
    conditions: isDeepStrictEqual(actual.conditions, e.expectedConditions),
    overall: actual.overall === e.expectedOverall,
    staffReview: actual.requiresStaffReview === e.requiresStaffReview,
    reason: actual.reason === e.reason,
    sources: e.requiredSourceIds.every((source) =>
      actual.sourceIds.includes(source),
    ),
  };
  return Object.keys(checks).filter((key) => !checks[key]);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (
    args.length !== 1 ||
    !["--first", "--development", "--all"].includes(args[0])
  )
    throw new Error(
      "Usage: node scripts/run-t13-academic-candidates.ts --first|--development|--all",
    );
  const { development, heldout, lab, heldFixture } = loadPinned();
  const candidates = [
    ...development.cases,
    ...(args[0] === "--all" ? heldout.cases : []),
  ].filter(
    (c): c is AcademicTestCaseInput =>
      c.kind === "valid_business" && c.flow === "academic",
  );
  const selected =
    args[0] === "--first"
      ? candidates.filter((c) => c.caseKey === "DEV-CAND-ACA-102")
      : candidates;
  for (const c of selected) {
    try {
      const observed = await executeAcademicCandidate(c, lab, heldFixture);
      const mismatches = gradeAcademic(c, observed);
      console.log(
        JSON.stringify({
          caseKey: c.caseKey,
          execution: "completed",
          verdict: mismatches.length ? "fail" : "pass",
          mismatches,
          countsTowardResearchMetrics: false,
        }),
      );
    } catch (error) {
      console.log(
        JSON.stringify({
          caseKey: c.caseKey,
          execution: "error",
          verdict: null,
          error: error instanceof Error ? error.message : "unknown",
        }),
      );
    }
  }
}
