export { TICKET_BODY_MAX_CODE_POINTS } from "../../contracts/tickets.ts";

export { TicketError, type TicketErrorCode } from "./domain/errors.ts";
export {
  sha256Hex,
  buildCanonicalTicketSubmissionSnapshot,
  buildCanonicalTicketReplySnapshot,
  buildActionRequestSha256,
} from "./domain/canonical.ts";
export {
  assertCanEditDraft,
  assertCanSubmitDraft,
  assertCanDraftReply,
  assertCanPublishReply,
  assertCanCloseTicket,
} from "./domain/lifecycle.ts";
export {
  isTicketVersionReadable,
  projectSourceRef,
  buildTicketSummaryDto,
  projectTicketDetail,
  type TicketRecord,
  type TicketSourceRecord,
  type TicketEventRecord,
  type TicketDetailRows,
} from "./domain/redaction.ts";
export {
  TICKET_DRAFT_CONFIG_KEY,
  TICKET_REPLY_CONFIG_KEY,
  TICKET_REPLY_INSTRUCTIONS,
  parseDefaultTicketStaffTarget,
  estimateConservativeTicketPromptTokens,
  verifyTicketDraftOutput,
  buildTicketDraftPrompt,
  verifyTicketReplyOutput,
  buildTicketReplyPrompt,
  type DefaultStaffTarget,
  type TicketDraftSelectedMessage,
  type TicketDraftAiInput,
  type TicketDraftAiResult,
  type TicketReplySourceInput,
  type TicketReplyAiInput,
  type TicketReplyAiResult,
} from "./domain/rules.ts";

export type {
  TicketDraftProvider,
  TicketReplyProvider,
  TicketSourceRetriever,
  TicketPermitPort,
  TicketStaffConfigPort,
} from "./ports/ai.ts";
export type {
  TicketStore,
  TicketWriteSession,
  TicketReadSession,
  TicketConfirmationPruneStore,
  SelectedChatDraftData,
  CandidateReplyChunk,
  LockedVersionState,
  LockedConfirmationRecord,
  ActorLockRequirement,
} from "./ports/store.ts";

export type {
  TicketApplicationDeps,
  TicketReplyContextVerifier,
} from "./application/shared.ts";
export {
  createTicketDraft,
  editTicketDraft,
  type TicketDraftDeps,
} from "./application/drafts.ts";
export {
  listTickets,
  getTicket,
  listSelectablePublicSources,
  listSelectableReplySources,
} from "./application/queries.ts";
export {
  previewSubmission,
  submitTicket,
  type SubmissionDeps,
} from "./application/submission.ts";
export {
  draftTicketReply,
  type ReplyDraftDeps,
} from "./application/reply-drafting.ts";
export {
  previewReply,
  publishReply,
  type ReplyPublicationDeps,
} from "./application/reply-publication.ts";
export { closeTicket } from "./application/closure.ts";
export { pruneExpiredUnconsumedConfirmations } from "./application/maintenance.ts";
