import { TicketError } from "../domain/errors.ts";
import type { TicketConfirmationPruneStore } from "../ports/store.ts";

export async function pruneExpiredUnconsumedConfirmations(
  store: TicketConfirmationPruneStore,
  now: Date,
): Promise<number> {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TicketError("INVALID_INPUT");
  }
  return store.pruneExpiredUnconsumedConfirmations(now);
}
