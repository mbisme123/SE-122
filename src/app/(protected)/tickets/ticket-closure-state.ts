export type PendingClosureIntent = {
  ticketId: string;
  expectedRevision: number;
  idempotencyKey: string;
};

export type PendingClosureState = PendingClosureIntent & {
  uncertain: boolean;
  error: string;
};

export function startPendingClosure(
  prev: Readonly<Record<string, PendingClosureState>>,
  intent: PendingClosureIntent,
): Record<string, PendingClosureState> {
  return {
    ...prev,
    [intent.ticketId]: {
      ...intent,
      uncertain: false,
      error: "",
    },
  };
}

export function markClosureUncertain(
  prev: Readonly<Record<string, PendingClosureState>>,
  intent: PendingClosureIntent,
  error: string,
): Record<string, PendingClosureState> {
  return {
    ...prev,
    [intent.ticketId]: {
      ...intent,
      uncertain: true,
      error,
    },
  };
}

export function clearPendingClosure(
  prev: Readonly<Record<string, PendingClosureState>>,
  ticketId: string,
  idempotencyKey?: string,
): Record<string, PendingClosureState> {
  const existing = prev[ticketId];
  if (!existing) {
    return prev as Record<string, PendingClosureState>;
  }
  if (
    idempotencyKey !== undefined &&
    existing.idempotencyKey !== idempotencyKey
  ) {
    return prev as Record<string, PendingClosureState>;
  }
  const next = { ...prev };
  delete next[ticketId];
  return next;
}
