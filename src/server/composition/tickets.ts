import "server-only";
import type { Pool } from "pg";
import type { RequestContext } from "../../contracts/identity.ts";
import type {
  ActionPreviewDto,
  ConfirmActionInput,
  ReplyDraftDto,
  ReplyDraftInput,
  ReplyPreviewInput,
  SelectablePublicSourceDto,
  TicketCloseInput,
  TicketDraftInput,
  TicketDto,
  TicketEditInput,
  TicketListPageDto,
  TicketListQuery,
} from "../../contracts/tickets.ts";
import { readDefaultTicketStaffTarget } from "../../modules/tickets/infrastructure/config.ts";
import { getTicketDraftProvider } from "../../modules/tickets/infrastructure/openai-draft.ts";
import { getTicketReplyProvider } from "../../modules/tickets/infrastructure/openai-reply.ts";
import {
  createPostgresTicketPruneStore,
  createPostgresTicketStore,
} from "../../modules/tickets/infrastructure/postgres.ts";
import {
  closeTicket as closeTicketUseCase,
  createTicketDraft as createTicketDraftUseCase,
  draftTicketReply as draftTicketReplyUseCase,
  editTicketDraft as editTicketDraftUseCase,
  getTicket as getTicketUseCase,
  listSelectablePublicSources as listSelectablePublicSourcesUseCase,
  listSelectableReplySources as listSelectableReplySourcesUseCase,
  listTickets as listTicketsUseCase,
  previewReply as previewReplyUseCase,
  previewSubmission as previewSubmissionUseCase,
  pruneExpiredUnconsumedConfirmations as pruneExpiredUnconsumedConfirmationsUseCase,
  publishReply as publishReplyUseCase,
  submitTicket as submitTicketUseCase,
  type TicketApplicationDeps,
  type TicketDraftProvider,
  type TicketPermitPort,
  type TicketReplyProvider,
  type TicketSourceRetriever,
  type TicketStaffConfigPort,
} from "../../modules/tickets/public.ts";
import { getPool } from "../db/pool.ts";
import { productionGenerationPermits } from "../generation-permits.ts";
import { retrieveSources } from "./knowledge.ts";

export const productionInFlightTicketDrafts = new Set<string>();

export type AdvisoryTicketServices = {
  pool: Pool;
  draftProvider: () => TicketDraftProvider;
  replyProvider?: () => TicketReplyProvider;
  retrieveReplySources?: TicketSourceRetriever;
  permits: TicketPermitPort;
  inFlightActors: Set<string>;
  defaultStaffTarget: TicketStaffConfigPort;
  now: () => Date;
  deadlineMs: number;
};

export type ResolvedAdvisoryTicketServices = Required<AdvisoryTicketServices>;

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

function toAppDeps(
  supplied?: Partial<AdvisoryTicketServices>,
): TicketApplicationDeps {
  const resolved = resolveTicketServices(supplied);
  return {
    store: createPostgresTicketStore(resolved.pool),
    draftProvider: resolved.draftProvider,
    replyProvider: resolved.replyProvider,
    retrieveReplySources: resolved.retrieveReplySources,
    permits: resolved.permits,
    inFlightActors: resolved.inFlightActors,
    defaultStaffTarget: resolved.defaultStaffTarget,
    now: resolved.now,
    deadlineMs: resolved.deadlineMs,
  };
}

export async function createTicketDraft(
  ctx: RequestContext,
  input: TicketDraftInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  return createTicketDraftUseCase(ctx, input, toAppDeps(supplied));
}

export async function editTicketDraft(
  ctx: RequestContext,
  ticketId: string,
  input: TicketEditInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  return editTicketDraftUseCase(ctx, ticketId, input, toAppDeps(supplied));
}

export async function listTickets(
  ctx: RequestContext,
  query?: Partial<TicketListQuery>,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketListPageDto> {
  return listTicketsUseCase(ctx, query, toAppDeps(supplied));
}

export async function getTicket(
  ctx: RequestContext,
  ticketId: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  return getTicketUseCase(ctx, ticketId, toAppDeps(supplied));
}

export async function listSelectablePublicSources(
  ctx: RequestContext,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<SelectablePublicSourceDto[]> {
  return listSelectablePublicSourcesUseCase(ctx, toAppDeps(supplied));
}

export async function listSelectableReplySources(
  ctx: RequestContext,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<SelectablePublicSourceDto[]> {
  return listSelectableReplySourcesUseCase(ctx, toAppDeps(supplied));
}

export async function previewSubmission(
  ctx: RequestContext,
  ticketId: string,
  expectedRevision: number,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<ActionPreviewDto> {
  return previewSubmissionUseCase(
    ctx,
    ticketId,
    expectedRevision,
    toAppDeps(supplied),
  );
}

export async function submitTicket(
  ctx: RequestContext,
  ticketId: string,
  input: ConfirmActionInput,
  idempotencyKey: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  return submitTicketUseCase(
    ctx,
    ticketId,
    input,
    idempotencyKey,
    toAppDeps(supplied),
  );
}

export async function draftTicketReply(
  ctx: RequestContext,
  ticketId: string,
  input: ReplyDraftInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<ReplyDraftDto> {
  return draftTicketReplyUseCase(ctx, ticketId, input, toAppDeps(supplied));
}

export async function previewReply(
  ctx: RequestContext,
  ticketId: string,
  input: ReplyPreviewInput,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<ActionPreviewDto> {
  return previewReplyUseCase(ctx, ticketId, input, toAppDeps(supplied));
}

export async function publishReply(
  ctx: RequestContext,
  ticketId: string,
  input: ConfirmActionInput,
  idempotencyKey: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  return publishReplyUseCase(
    ctx,
    ticketId,
    input,
    idempotencyKey,
    toAppDeps(supplied),
  );
}

export async function closeTicket(
  ctx: RequestContext,
  ticketId: string,
  input: TicketCloseInput,
  idempotencyKey: string,
  supplied?: Partial<AdvisoryTicketServices>,
): Promise<TicketDto> {
  return closeTicketUseCase(
    ctx,
    ticketId,
    input,
    idempotencyKey,
    toAppDeps(supplied),
  );
}

export async function pruneExpiredUnconsumedConfirmations(
  adminPool: Pool,
  now: Date,
): Promise<number> {
  return pruneExpiredUnconsumedConfirmationsUseCase(
    createPostgresTicketPruneStore(adminPool),
    now,
  );
}
