import { createHash } from "node:crypto";
import {
  normalizeTicketBody,
  normalizeTicketTitle,
  normalizeUuidList,
  TICKET_MAX_SOURCE_REFS,
  TICKET_REPLY_CANONICAL_VERSION,
  TICKET_SUBMISSION_CANONICAL_VERSION,
} from "../../../contracts/tickets.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function buildCanonicalTicketSubmissionSnapshot(input: {
  title: string;
  body: string;
  sourceRefs: readonly string[];
}): { canonicalJson: string; contentSha256: string } {
  const title = normalizeTicketTitle(input.title);
  const body = normalizeTicketBody(input.body);
  const sourceRefs = normalizeUuidList(
    [...input.sourceRefs],
    TICKET_MAX_SOURCE_REFS,
  );
  const canonicalJson = JSON.stringify({
    v: TICKET_SUBMISSION_CANONICAL_VERSION,
    title,
    body,
    sourceRefs,
  });
  return { canonicalJson, contentSha256: sha256Hex(canonicalJson) };
}

export function buildCanonicalTicketReplySnapshot(input: {
  body: string;
  sourceRefs: readonly string[];
  dependencyRefs: readonly string[];
}): { canonicalJson: string; contentSha256: string } {
  const body = normalizeTicketBody(input.body);
  const sourceRefs = normalizeUuidList(
    [...input.sourceRefs],
    TICKET_MAX_SOURCE_REFS,
  );
  const depSeen = new Set<string>();
  for (const item of input.dependencyRefs) {
    if (typeof item !== "string" || !UUID_RE.test(item)) {
      throw new Error("Invalid UUID element");
    }
    depSeen.add(item.toLowerCase());
  }
  const dependencyRefs = Array.from(depSeen).sort();
  const canonicalJson = JSON.stringify({
    v: TICKET_REPLY_CANONICAL_VERSION,
    action: "publish_reply",
    body,
    sourceRefs,
    dependencyRefs,
  });
  return { canonicalJson, contentSha256: sha256Hex(canonicalJson) };
}

export function buildActionRequestSha256(
  payload:
    | {
        action: "submit_ticket" | "publish_reply";
        ticketId: string;
        expectedRevision: number;
        contentHash: string;
        tokenSha256: string;
      }
    | {
        action: "close_ticket";
        ticketId: string;
        expectedRevision: number;
      },
): string {
  return sha256Hex(JSON.stringify({ v: 1, ...payload }));
}
