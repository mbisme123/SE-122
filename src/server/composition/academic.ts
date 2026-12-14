import "server-only";
import type { Pool } from "pg";
import type {
  AcademicCheckDto,
  AcademicProfileDto,
} from "../../contracts/academic.ts";
import type { RequestContext } from "../../contracts/identity.ts";
import { getAcademicExplanationProvider } from "../../modules/academic/infrastructure/openai-explanation.ts";
import { createPostgresAcademicStore } from "../../modules/academic/infrastructure/postgres.ts";
import {
  checkEligibility as runCheckEligibility,
  getOwnAcademicProfile as runGetOwnAcademicProfile,
  type AcademicExplanationProvider,
  type AcademicModuleServices,
  type AcademicPermitPort,
  type AcademicSourceRetriever,
} from "../../modules/academic/public.ts";
import { getPool } from "../db/pool.ts";
import { productionGenerationPermits } from "../generation-permits.ts";
import { retrieveSources } from "./knowledge.ts";

export const productionInFlightAcademicChecks = new Set<string>();

export type AcademicEligibilityServices = {
  pool: Pool;
  getExplainer: () => AcademicExplanationProvider;
  retrieve: AcademicSourceRetriever;
  permits: AcademicPermitPort;
  inFlightActors: Set<string>;
  now: () => Date;
  env?: Record<string, string | undefined>;
  deadlineMs?: number;
};

export function createAcademicServices(
  supplied?: Partial<AcademicEligibilityServices>,
): AcademicModuleServices {
  return {
    store: createPostgresAcademicStore(supplied?.pool ?? getPool()),
    getExplainer:
      supplied?.getExplainer ?? (() => getAcademicExplanationProvider()),
    retrieve:
      supplied?.retrieve ??
      ((ctx, query, referenceAt, policy) =>
        retrieveSources(ctx, query, referenceAt, undefined, policy)),
    permits: supplied?.permits ?? productionGenerationPermits,
    inFlightActors:
      supplied?.inFlightActors ?? productionInFlightAcademicChecks,
    now: supplied?.now ?? (() => new Date()),
    env: supplied?.env ?? process.env,
    deadlineMs: supplied?.deadlineMs ?? 60_000,
  };
}

export function getOwnAcademicProfile(
  ctx: RequestContext,
  supplied?: Pick<AcademicEligibilityServices, "pool" | "env">,
): Promise<AcademicProfileDto> {
  return runGetOwnAcademicProfile(ctx, {
    store: createPostgresAcademicStore(supplied?.pool ?? getPool()),
    env: supplied?.env ?? process.env,
  });
}

export function checkEligibility(
  ctx: RequestContext,
  supplied?: AcademicEligibilityServices,
): Promise<AcademicCheckDto> {
  return runCheckEligibility(ctx, createAcademicServices(supplied));
}
