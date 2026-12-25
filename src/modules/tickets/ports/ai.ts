import type { RequestContext } from "../../../contracts/identity.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";
import type {
  DefaultStaffTarget,
  TicketDraftAiInput,
  TicketDraftAiResult,
  TicketDraftSelectedMessage,
  TicketReplyAiInput,
  TicketReplyAiResult,
  TicketReplySourceInput,
} from "../domain/rules.ts";

export type {
  DefaultStaffTarget,
  TicketDraftAiInput,
  TicketDraftAiResult,
  TicketDraftSelectedMessage,
  TicketReplyAiInput,
  TicketReplyAiResult,
  TicketReplySourceInput,
};

export type TicketDraftProvider = {
  countTokens(input: TicketDraftAiInput, signal?: AbortSignal): Promise<number>;
  generateDraft(
    input: TicketDraftAiInput,
    signal?: AbortSignal,
  ): Promise<TicketDraftAiResult>;
};

export type TicketReplyProvider = {
  countTokens(input: TicketReplyAiInput, signal?: AbortSignal): Promise<number>;
  generateReply(
    input: TicketReplyAiInput,
    signal?: AbortSignal,
  ): Promise<TicketReplyAiResult>;
};

export type TicketSourceRetriever = (
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  signal?: AbortSignal,
  deadlineAt?: number,
  documentVersionId?: string,
) => Promise<RetrievedChunk[]>;

export type TicketPermitPort = {
  acquire(): (() => void) | null;
};

export type TicketStaffConfigPort = () => DefaultStaffTarget | null;
