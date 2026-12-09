import type {
  PendingReplyIntent,
  PendingReplyState,
} from "../../../components/ReplyPreview.tsx";
import type { ActionPreviewDto } from "../../../contracts/tickets.ts";

export type { PendingReplyIntent, PendingReplyState };

export function nextComposerGeneration(
  previous: number,
  nowMs = Date.now(),
): number {
  return Math.max(nowMs, previous + 1);
}

export function createReplyIntent(
  preview: ActionPreviewDto,
  idempotencyKey: string,
): PendingReplyIntent {
  return {
    ticketId: preview.ticketId,
    expectedRevision: preview.revision,
    contentHash: preview.contentHash,
    confirmationToken: preview.confirmationToken,
    idempotencyKey,
    body: preview.body,
    expiresAt: preview.expiresAt,
  };
}

export function startPendingReply(
  prev: Readonly<Record<string, PendingReplyState>>,
  intent: PendingReplyIntent,
): Record<string, PendingReplyState> {
  return {
    ...prev,
    [intent.ticketId]: {
      intent,
      uncertain: false,
      error: "",
    },
  };
}

export function markReplyUncertain(
  prev: Readonly<Record<string, PendingReplyState>>,
  intent: PendingReplyIntent,
  error: string,
): Record<string, PendingReplyState> {
  return {
    ...prev,
    [intent.ticketId]: {
      intent,
      uncertain: true,
      error,
    },
  };
}

export function clearPendingReply(
  prev: Readonly<Record<string, PendingReplyState>>,
  ticketId: string,
  idempotencyKey?: string,
): Record<string, PendingReplyState> {
  const existing = prev[ticketId];
  if (!existing) {
    return prev as Record<string, PendingReplyState>;
  }
  if (
    idempotencyKey !== undefined &&
    existing.intent.idempotencyKey !== idempotencyKey
  ) {
    return prev as Record<string, PendingReplyState>;
  }
  const next = { ...prev };
  delete next[ticketId];
  return next;
}
