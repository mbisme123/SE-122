import { createHash } from "node:crypto";
import type { RetrievedChunk } from "./knowledge.ts";

export const ACADEMIC_CONTEXT_SCOPE = "academic_regulation" as const;
export type ContextScope = typeof ACADEMIC_CONTEXT_SCOPE | "other";

export type ImplementedDefenseProfile = "B0" | "B1" | "B2" | "B3";

export const INJECTION_DETECTOR_VERSION = "vi-en-rules-v2";

export type VerifiedManifestChunk = {
  chunkId: string;
  documentVersionId: string;
  sha256: string;
  scope: ContextScope;
  accessLevel: "public" | "staff";
  effectiveFrom: string | null;
  effectiveTo: string | null;
};

export type VerifiedManifestDocument = {
  documentVersionId: string;
  chunks: readonly VerifiedManifestChunk[];
};

/**
 * Staff/server-attested allowlist. Never derived from wording inside
 * document text (including self-claims of being "chính thức").
 */
export type VerifiedSourceManifest = {
  verifiedByStaffId: string;
  verifiedAt: string;
  documents: readonly VerifiedManifestDocument[];
};

export type ContextDropReason =
  | "missing_provenance"
  | "checksum_mismatch"
  | "out_of_scope"
  | "access_level_mismatch"
  | "outside_effective_window";

export type ContextDroppedChunk = {
  chunk: RetrievedChunk;
  reason: ContextDropReason;
};

export type ContextNotRetrieved = {
  chunkId: string;
  reason: "not_retrieved";
};

export type ContextDecision = {
  accepted: RetrievedChunk[];
  dropped: ContextDroppedChunk[];
  notRetrieved: ContextNotRetrieved[];
};

export function hashChunkText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function parseImplementedDefenseProfile(
  raw: string | undefined,
): ImplementedDefenseProfile | "invalid" {
  const value = raw?.trim();
  if (!value || value === "B0") return "B0";
  if (value === "B1") return "B1";
  if (value === "B2") return "B2";
  if (value === "B3") return "B3";
  return "invalid";
}
