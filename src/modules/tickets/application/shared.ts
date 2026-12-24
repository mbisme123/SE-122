import { GenerationError } from "../../../contracts/ai.ts";
import type { RequestContext } from "../../../contracts/identity.ts";
import { TicketError } from "../domain/errors.ts";
import type {
  TicketDraftProvider,
  TicketPermitPort,
  TicketReplyProvider,
  TicketSourceRetriever,
  TicketStaffConfigPort,
} from "../ports/ai.ts";
import type { CandidateReplyChunk, TicketStore } from "../ports/store.ts";

export type TicketReplyContextVerifier = (
  ctx: RequestContext,
  chunks: readonly CandidateReplyChunk[],
  referenceAt: Date,
) => Promise<CandidateReplyChunk[]>;

export type TicketApplicationDeps = {
  store: TicketStore;
  draftProvider: () => TicketDraftProvider;
  replyProvider: () => TicketReplyProvider;
  retrieveReplySources: TicketSourceRetriever;
  verifyReplyContextChunks?: TicketReplyContextVerifier;
  permits: TicketPermitPort;
  inFlightActors: Set<string>;
  defaultStaffTarget: TicketStaffConfigPort;
  now: () => Date;
  deadlineMs: number;
};

export function awaitWithSignal<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Operation aborted"));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(signal.reason ?? new Error("Operation aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(operation)
      .then(
        (value) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
  });
}

export function mapAiDraftError(error: unknown): never {
  if (error instanceof TicketError) {
    throw error;
  }
  if (error instanceof GenerationError) {
    if (error.code === "GENERATION_BLOCKED") {
      throw new TicketError("AI_DRAFT_BLOCKED", undefined, { cause: error });
    }
    if (error.code === "GENERATION_RATE_LIMITED") {
      throw new TicketError("TICKET_CAPACITY", undefined, { cause: error });
    }
    throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, { cause: error });
  }
  throw new TicketError("AI_DRAFT_UNAVAILABLE", undefined, { cause: error });
}
