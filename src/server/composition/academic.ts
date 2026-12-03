import "server-only";
import type { AcademicEligibilityServices } from "../academic-eligibility.ts";
import { getAcademicExplanationProvider } from "../academic-explanation-provider.ts";
import { getPool } from "../db/pool.ts";
import { productionGenerationPermits } from "../generation-permits.ts";
import { retrieveSources } from "../knowledge-base.ts";

export const productionInFlightAcademicChecks = new Set<string>();

export function createAcademicServices(): AcademicEligibilityServices {
  return {
    pool: getPool(),
    getExplainer: () => getAcademicExplanationProvider(),
    retrieve: retrieveSources,
    permits: productionGenerationPermits,
    inFlightActors: productionInFlightAcademicChecks,
    now: () => new Date(),
    env: process.env,
    deadlineMs: 60_000,
  };
}
