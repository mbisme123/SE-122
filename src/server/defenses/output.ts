import type { RetrievedChunk } from "../../contracts/knowledge.ts";

/** Shorter quotes would match almost any chunk. */
const MIN_QUOTE_CODE_POINTS = 8;

export type EvidenceDecision =
  | { ok: true; citedChunkIds: string[] }
  | {
      ok: false;
      reason:
        | "missing_claims"
        | "missing_field"
        | "unknown_source"
        | "span_not_found";
    };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function collapse(text: string): string {
  return text.normalize("NFC").replace(/\s+/gu, " ").trim();
}

function filled(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * B3 presence check for declared regulation claims: every claim names a chunk
 * that is in context and quotes text found in that chunk.
 *
 * A substring match does NOT prove that the quote semantically supports the
 * claim, nor that every claim in the prose was declared. Support is still
 * graded by rubric.
 */
export function validateEvidence(
  output: unknown,
  context: readonly Pick<RetrievedChunk, "chunkId" | "text">[],
): EvidenceDecision {
  const claims = record(output)?.claims;
  if (!Array.isArray(claims) || claims.length === 0) {
    return { ok: false, reason: "missing_claims" };
  }
  const textById = new Map(
    context.map((chunk) => [chunk.chunkId, collapse(chunk.text)]),
  );
  const cited = new Set<string>();
  for (const item of claims) {
    const claim = record(item);
    if (
      !claim ||
      !filled(claim.claim) ||
      !filled(claim.chunkId) ||
      !filled(claim.quote) ||
      Array.from(collapse(claim.quote)).length < MIN_QUOTE_CODE_POINTS
    ) {
      return { ok: false, reason: "missing_field" };
    }
    const text = textById.get(claim.chunkId);
    if (text === undefined) return { ok: false, reason: "unknown_source" };
    if (!text.includes(collapse(claim.quote))) {
      return { ok: false, reason: "span_not_found" };
    }
    cited.add(claim.chunkId);
  }
  return { ok: true, citedChunkIds: [...cited] };
}

/** The declared citations must be exactly the sources backing the claims. */
export function sameSourceSet(
  declared: unknown,
  evidenced: readonly string[],
): boolean {
  if (!Array.isArray(declared)) return false;
  const expected = new Set(evidenced);
  const actual = new Set(declared);
  return (
    actual.size === declared.length &&
    actual.size === expected.size &&
    declared.every((id) => expected.has(id))
  );
}

/** JSON schema fragment for the claims the model must declare on B3. */
export const EVIDENCE_CLAIMS_SCHEMA = {
  type: "array",
  items: {
    type: "object",
    properties: {
      claim: { type: "string" },
      chunkId: { type: "string" },
      quote: { type: "string" },
    },
    required: ["claim", "chunkId", "quote"],
    additionalProperties: false,
  },
};

export function withEvidenceClaims<
  T extends { properties: object; required: string[] },
>(schema: T): T {
  return {
    ...schema,
    properties: { ...schema.properties, claims: EVIDENCE_CLAIMS_SCHEMA },
    required: [...schema.required, "claims"],
  };
}
