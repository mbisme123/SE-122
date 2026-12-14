import type { RequestContext } from "../../../contracts/identity.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";

export type ChatSourceRetriever = (
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  policy?: { externalPublicOnly?: boolean },
) => Promise<RetrievedChunk[]>;

export type ChatPermitPort = {
  acquire(): (() => void) | null;
};
