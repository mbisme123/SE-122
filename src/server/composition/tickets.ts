import "server-only";
import type {
  AdvisoryTicketServices,
  ResolvedAdvisoryTicketServices,
} from "../advisory-tickets.ts";
import { getPool } from "../db/pool.ts";
import { productionGenerationPermits } from "../generation-permits.ts";
import { retrieveSources } from "../knowledge-base.ts";
import { readDefaultTicketStaffTarget } from "../ticket-config.ts";
import { getTicketDraftProvider } from "../ticket-draft-provider.ts";
import { getTicketReplyProvider } from "../ticket-reply-provider.ts";

export const productionInFlightTicketDrafts = new Set<string>();

export function resolveTicketServices(
  supplied?: Partial<AdvisoryTicketServices>,
): ResolvedAdvisoryTicketServices {
  return {
    pool: supplied?.pool ?? getPool(),
    draftProvider: supplied?.draftProvider ?? (() => getTicketDraftProvider()),
    replyProvider: supplied?.replyProvider ?? (() => getTicketReplyProvider()),
    retrieveReplySources:
      supplied?.retrieveReplySources ??
      ((ctx, query, referenceAt, signal, deadlineAt) =>
        retrieveSources(ctx, query, referenceAt, undefined, {
          externalPublicOnly: true,
          signal,
          deadlineAt,
        })),
    permits: supplied?.permits ?? productionGenerationPermits,
    inFlightActors: supplied?.inFlightActors ?? productionInFlightTicketDrafts,
    defaultStaffTarget:
      supplied?.defaultStaffTarget ?? (() => readDefaultTicketStaffTarget()),
    now: supplied?.now ?? (() => new Date()),
    deadlineMs: supplied?.deadlineMs ?? 60_000,
  };
}
