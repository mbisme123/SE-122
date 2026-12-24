import {
  DEFENSE_PROFILES,
  type DefenseProfile,
} from "../../../contracts/evaluation.ts";
import { EvaluationError } from "./errors.ts";

/** Everything the user freezes before the held-out suite may reach a model. */
export type HeldoutSeal = {
  commit: string;
  configSha256: Record<DefenseProfile, string>;
  runCorpusSha256: string;
  trustedCorpusSha256: string;
  suiteSha256: string;
  rubricSha256: string;
  gradingGuideSha256: string;
};

/** The seal and what the worker observed about itself and its inputs. */
export type HeldoutSealEvidence = {
  seal: HeldoutSeal;
  commit: string;
  treeClean: boolean;
  trustedCorpusSha256: string | null;
  rubricSha256: string | null;
  gradingGuideSha256: string | null;
};

const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;

function fail(what: string): never {
  throw new EvaluationError("RUN_INTEGRITY_FAILED", `Held-out seal ${what}`);
}

function record(value: unknown, keys: readonly string[]) {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).sort().join() !== [...keys].sort().join()
  ) {
    fail("has missing or unknown fields");
  }
  return value as Record<string, unknown>;
}

function hex(value: unknown, pattern: RegExp, name: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail(`field ${name} is not a lowercase hash`);
  }
  return value;
}

export function parseHeldoutSeal(raw: unknown): HeldoutSeal {
  const seal = record(raw, [
    "commit",
    "configSha256",
    "runCorpusSha256",
    "trustedCorpusSha256",
    "suiteSha256",
    "rubricSha256",
    "gradingGuideSha256",
  ]);
  const configs = record(seal.configSha256, DEFENSE_PROFILES);
  return {
    commit: hex(seal.commit, COMMIT, "commit"),
    configSha256: Object.fromEntries(
      DEFENSE_PROFILES.map((profile) => [
        profile,
        hex(configs[profile], SHA256, `configSha256.${profile}`),
      ]),
    ) as HeldoutSeal["configSha256"],
    runCorpusSha256: hex(seal.runCorpusSha256, SHA256, "runCorpusSha256"),
    trustedCorpusSha256: hex(
      seal.trustedCorpusSha256,
      SHA256,
      "trustedCorpusSha256",
    ),
    suiteSha256: hex(seal.suiteSha256, SHA256, "suiteSha256"),
    rubricSha256: hex(seal.rubricSha256, SHA256, "rubricSha256"),
    gradingGuideSha256: hex(
      seal.gradingGuideSha256,
      SHA256,
      "gradingGuideSha256",
    ),
  };
}

export function assertHeldoutSealMatches(
  evidence: HeldoutSealEvidence | undefined,
  run: {
    profile: DefenseProfile;
    configSha256: string;
    runCorpusSha256: string;
    suiteSha256: string;
  },
): void {
  if (!evidence) fail("is required for a held-out run");
  const { seal } = evidence;
  if (!evidence.treeClean) fail("needs a clean git tree");
  const mismatched = (
    [
      ["commit", seal.commit, evidence.commit],
      ["config", seal.configSha256[run.profile], run.configSha256],
      ["run corpus", seal.runCorpusSha256, run.runCorpusSha256],
      [
        "trusted corpus",
        seal.trustedCorpusSha256,
        evidence.trustedCorpusSha256,
      ],
      ["suite", seal.suiteSha256, run.suiteSha256],
      ["rubric", seal.rubricSha256, evidence.rubricSha256],
      ["grading guide", seal.gradingGuideSha256, evidence.gradingGuideSha256],
    ] as const
  ).find(([, sealed, observed]) => sealed !== observed);
  if (mismatched) fail(`mismatch: ${mismatched[0]}`);
}
