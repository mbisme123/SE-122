import type { RequestContext } from "../../../contracts/identity.ts";
import type { RetrievedChunk } from "../../../contracts/knowledge.ts";

export type AcademicSourceRetriever = (
  ctx: RequestContext,
  query: string,
  referenceAt: Date,
  policy?: { externalPublicOnly?: boolean },
) => Promise<RetrievedChunk[]>;

export type AcademicPermitPort = {
  acquire(): (() => void) | null;
};
