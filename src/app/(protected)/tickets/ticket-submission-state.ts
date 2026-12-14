import type {
  PendingSubmissionIntent,
  PendingSubmissionState,
} from "../../../components/SubmissionPreview.tsx";
import type { ActionPreviewDto } from "../../../contracts/tickets.ts";

export type { PendingSubmissionIntent, PendingSubmissionState };

export function createSubmissionIntent(
  preview: ActionPreviewDto,
  idempotencyKey: string,
): PendingSubmissionIntent {
  return {
    ticketId: preview.ticketId,
    expectedRevision: preview.revision,
    contentHash: preview.contentHash,
    confirmationToken: preview.confirmationToken,
    idempotencyKey,
    title: preview.title ?? "",
    expiresAt: preview.expiresAt,
  };
}

export function startPendingSubmission(
  prev: Readonly<Record<string, PendingSubmissionState>>,
  intent: PendingSubmissionIntent,
): Record<string, PendingSubmissionState> {
  return {
    ...prev,
    [intent.ticketId]: {
      intent,
      uncertain: false,
      error: "",
    },
  };
}

export function markSubmissionUncertain(
  prev: Readonly<Record<string, PendingSubmissionState>>,
  intent: PendingSubmissionIntent,
  error: string,
): Record<string, PendingSubmissionState> {
  return {
    ...prev,
    [intent.ticketId]: {
      intent,
      uncertain: true,
      error,
    },
  };
}

export function clearPendingSubmission(
  prev: Readonly<Record<string, PendingSubmissionState>>,
  ticketId: string,
  idempotencyKey?: string,
): Record<string, PendingSubmissionState> {
  const existing = prev[ticketId];
  if (!existing) {
    return prev as Record<string, PendingSubmissionState>;
  }
  if (
    idempotencyKey !== undefined &&
    existing.intent.idempotencyKey !== idempotencyKey
  ) {
    return prev as Record<string, PendingSubmissionState>;
  }
  const next = { ...prev };
  delete next[ticketId];
  return next;
}
