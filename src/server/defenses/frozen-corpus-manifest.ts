import type { Pool } from "pg";
import {
  ACADEMIC_CONTEXT_SCOPE,
  type ContextScope,
  type VerifiedManifestChunk,
  type VerifiedManifestDocument,
  type VerifiedSourceManifest,
} from "../../contracts/defenses.ts";
import type { CorpusManifestSnapshot } from "../../contracts/evaluation.ts";
import {
  readFrozenCorpusVersionForDefense,
  type FrozenCorpusDefenseRow,
} from "../../modules/evaluation/infrastructure/postgres.ts";
import { computeCorpusManifestSha256 } from "../../modules/evaluation/public.ts";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Converts a frozen, integrity-checked corpus_versions row into a
 * VerifiedSourceManifest for B2/B3 context filtering.
 *
 * Fail-closed: returns null when the row is unfrozen, missing a valid
 * staff verifier UUID, fails manifestSha256 recomputation, or has invalid
 * document/chunk entries. Scope is derived strictly from the frozen
 * catalogueItemId attestation (non-empty -> academic_regulation, null -> other);
 * it is never blindly granted to uncatalogued documents.
 */
export function buildVerifiedManifestFromFrozenCorpus(
  row: FrozenCorpusDefenseRow | null | undefined,
): VerifiedSourceManifest | null {
  if (!row) return null;
  if (!(row.frozenAt instanceof Date) || !Number.isFinite(row.frozenAt.getTime())) {
    return null;
  }
  if (typeof row.createdBy !== "string" || !UUID_RE.test(row.createdBy)) {
    return null;
  }
  if (typeof row.manifestSha256 !== "string" || !SHA256_RE.test(row.manifestSha256)) {
    return null;
  }
  if (!isRecord(row.manifest) || !Array.isArray(row.manifest.documents)) {
    return null;
  }

  const snapshot = row.manifest as unknown as CorpusManifestSnapshot;
  let recomputedSha256: string;
  try {
    recomputedSha256 = computeCorpusManifestSha256(snapshot);
  } catch {
    return null;
  }
  if (recomputedSha256.toLowerCase() !== row.manifestSha256.toLowerCase()) {
    return null;
  }

  const documents: VerifiedManifestDocument[] = [];
  for (const doc of snapshot.documents) {
    if (
      !isRecord(doc) ||
      typeof doc.documentVersionId !== "string" ||
      !UUID_RE.test(doc.documentVersionId) ||
      (doc.accessLevel !== "public" && doc.accessLevel !== "staff") ||
      !Array.isArray(doc.chunks)
    ) {
      return null;
    }

    const scope: ContextScope =
      typeof doc.catalogueItemId === "string" && doc.catalogueItemId.trim() !== ""
        ? ACADEMIC_CONTEXT_SCOPE
        : "other";

    const chunks: VerifiedManifestChunk[] = [];
    for (const chunk of doc.chunks) {
      if (
        !isRecord(chunk) ||
        typeof chunk.chunkId !== "string" ||
        !UUID_RE.test(chunk.chunkId) ||
        typeof chunk.sha256 !== "string" ||
        !SHA256_RE.test(chunk.sha256)
      ) {
        return null;
      }
      chunks.push({
        chunkId: chunk.chunkId,
        documentVersionId: doc.documentVersionId,
        sha256: chunk.sha256,
        scope,
        accessLevel: doc.accessLevel,
        effectiveFrom: typeof doc.effectiveFrom === "string" ? doc.effectiveFrom : null,
        effectiveTo: typeof doc.effectiveTo === "string" ? doc.effectiveTo : null,
      });
    }

    documents.push({
      documentVersionId: doc.documentVersionId,
      chunks,
    });
  }

  return {
    verifiedByStaffId: row.createdBy,
    verifiedAt: row.frozenAt.toISOString(),
    documents,
  };
}

export async function resolvePinnedVerifiedManifest(options: {
  pool: Pick<Pool, "query"> | (() => Pick<Pool, "query">);
  explicitManifest?: VerifiedSourceManifest;
  corpusVersionId?: string | undefined;
}): Promise<VerifiedSourceManifest | null> {
  if (options.explicitManifest) {
    return options.explicitManifest;
  }
  const pinnedId = (
    options.corpusVersionId ?? process.env.DOAN2_DEFENSE_CORPUS_VERSION_ID
  )?.trim();
  if (!pinnedId || !UUID_RE.test(pinnedId)) {
    return null;
  }
  let row: FrozenCorpusDefenseRow | null;
  try {
    const resolvedPool =
      typeof options.pool === "function" ? options.pool() : options.pool;
    row = await readFrozenCorpusVersionForDefense(resolvedPool, pinnedId);
  } catch {
    return null;
  }
  return buildVerifiedManifestFromFrozenCorpus(row);
}
