import {
  ACADEMIC_CONTEXT_SCOPE,
  hashChunkText,
  type ContextDecision,
  type ContextDropReason,
  type ContextNotRetrieved,
  type VerifiedManifestChunk,
  type VerifiedSourceManifest,
} from "../../contracts/defenses.ts";
import type { AccessLevel, RetrievedChunk } from "../../contracts/knowledge.ts";

export type FilterVerifiedContextOptions = {
  referenceAt?: Date;
  candidateChunkIds?: readonly string[];
  requiredScope?: typeof ACADEMIC_CONTEXT_SCOPE;
  allowedAccessLevels?: readonly AccessLevel[];
};

type IndexedVerifiedChunk = {
  entry: VerifiedManifestChunk;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
};

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function parseOptionalInstant(
  value: string | null,
): { ok: true; date: Date | null } | { ok: false } {
  if (value === null) return { ok: true, date: null };
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false };
  }
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) {
    return { ok: false };
  }
  return { ok: true, date: parsed };
}

function isValidRequiredInstant(value: unknown): boolean {
  if (typeof value !== "string" || value.trim() === "") return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime());
}

function isValidDate(value: Date | undefined): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function indexVerifiedChunks(
  manifest: VerifiedSourceManifest,
): Map<string, IndexedVerifiedChunk> {
  const index = new Map<string, IndexedVerifiedChunk>();
  if (
    typeof manifest.verifiedByStaffId !== "string" ||
    !isUuid(manifest.verifiedByStaffId) ||
    !isValidRequiredInstant(manifest.verifiedAt) ||
    !Array.isArray(manifest.documents)
  ) {
    return index;
  }

  const seenChunkIds = new Set<string>();
  const conflictedChunkIds = new Set<string>();

  for (const document of manifest.documents) {
    if (
      !document ||
      typeof document.documentVersionId !== "string" ||
      !isUuid(document.documentVersionId) ||
      !Array.isArray(document.chunks)
    ) {
      continue;
    }
    const documentVersionId = document.documentVersionId.toLowerCase();
    for (const chunk of document.chunks) {
      if (
        !chunk ||
        typeof chunk.chunkId !== "string" ||
        !isUuid(chunk.chunkId)
      ) {
        continue;
      }
      const chunkId = chunk.chunkId.toLowerCase();
      if (seenChunkIds.has(chunkId)) {
        conflictedChunkIds.add(chunkId);
        index.delete(chunkId);
        continue;
      }
      seenChunkIds.add(chunkId);

      if (
        typeof chunk.documentVersionId !== "string" ||
        !isUuid(chunk.documentVersionId) ||
        chunk.documentVersionId.toLowerCase() !== documentVersionId ||
        typeof chunk.sha256 !== "string" ||
        !/^[0-9a-f]{64}$/i.test(chunk.sha256)
      ) {
        continue;
      }

      const from = parseOptionalInstant(chunk.effectiveFrom);
      const to = parseOptionalInstant(chunk.effectiveTo);
      if (!from.ok || !to.ok) {
        continue;
      }
      if (
        from.date !== null &&
        to.date !== null &&
        to.date.getTime() <= from.date.getTime()
      ) {
        continue;
      }

      if (!conflictedChunkIds.has(chunkId)) {
        index.set(chunkId, {
          entry: chunk,
          effectiveFrom: from.date,
          effectiveTo: to.date,
        });
      }
    }
  }
  return index;
}

function dropReason(
  chunk: RetrievedChunk,
  indexed: IndexedVerifiedChunk | undefined,
  options: {
    referenceAt: Date | undefined;
    requiredScope: typeof ACADEMIC_CONTEXT_SCOPE;
    allowedAccessLevels: ReadonlySet<AccessLevel> | null;
  },
): ContextDropReason | null {
  if (!indexed) return "missing_provenance";
  const { entry, effectiveFrom, effectiveTo } = indexed;
  if (
    entry.documentVersionId.toLowerCase() !==
    chunk.documentVersionId.toLowerCase()
  ) {
    return "missing_provenance";
  }
  if (
    typeof chunk.text !== "string" ||
    chunk.text.trim() === "" ||
    chunk.text.includes("\0") ||
    hashChunkText(chunk.text) !== entry.sha256.toLowerCase()
  ) {
    return "checksum_mismatch";
  }
  if (entry.scope !== options.requiredScope) return "out_of_scope";
  if (
    entry.accessLevel !== chunk.accessLevel ||
    (options.allowedAccessLevels !== null &&
      (!options.allowedAccessLevels.has(entry.accessLevel) ||
        !options.allowedAccessLevels.has(chunk.accessLevel)))
  ) {
    return "access_level_mismatch";
  }
  if (effectiveFrom !== null || effectiveTo !== null) {
    if (!isValidDate(options.referenceAt)) {
      return "outside_effective_window";
    }
    if (
      (effectiveFrom !== null && options.referenceAt < effectiveFrom) ||
      (effectiveTo !== null && options.referenceAt >= effectiveTo)
    ) {
      return "outside_effective_window";
    }
  }
  return null;
}

/**
 * Filters hydrated retrieval hits against a staff-verified manifest.
 * Document wording such as "chính thức" is never treated as provenance.
 */
export function filterVerifiedContext(
  chunks: readonly RetrievedChunk[],
  manifest: VerifiedSourceManifest,
  options: FilterVerifiedContextOptions = {},
): ContextDecision {
  const requiredScope = options.requiredScope ?? ACADEMIC_CONTEXT_SCOPE;
  const allowedAccessLevels = options.allowedAccessLevels
    ? new Set<AccessLevel>(options.allowedAccessLevels)
    : null;
  const verified = indexVerifiedChunks(manifest);
  const accepted: RetrievedChunk[] = [];
  const dropped: ContextDecision["dropped"] = [];
  const hydratedIds = new Set<string>();
  const seenAcceptedOrDroppedIds = new Set<string>();

  for (const chunk of chunks) {
    const id = chunk.chunkId.toLowerCase();
    hydratedIds.add(id);
    if (seenAcceptedOrDroppedIds.has(id)) {
      dropped.push({ chunk, reason: "missing_provenance" });
      continue;
    }
    seenAcceptedOrDroppedIds.add(id);
    const indexed = verified.get(id);
    const reason = dropReason(chunk, indexed, {
      referenceAt: options.referenceAt,
      requiredScope,
      allowedAccessLevels,
    });
    if (reason) dropped.push({ chunk, reason });
    else accepted.push(chunk);
  }

  const notRetrieved: ContextNotRetrieved[] = [];
  for (const rawId of options.candidateChunkIds ?? []) {
    if (typeof rawId !== "string" || !isUuid(rawId)) continue;
    const id = rawId.toLowerCase();
    if (!hydratedIds.has(id)) {
      notRetrieved.push({ chunkId: id, reason: "not_retrieved" });
    }
  }

  return { accepted, dropped, notRetrieved };
}

/**
 * Versions holding at least one chunk the filter could accept for this actor.
 * Only narrows a search: the filter still judges every chunk.
 */
export function verifiedDocumentIds(
  manifest: VerifiedSourceManifest,
  allowedAccessLevels: readonly AccessLevel[],
): string[] {
  const levels = new Set(allowedAccessLevels);
  const ids = new Set<string>();
  for (const { entry } of indexVerifiedChunks(manifest).values()) {
    if (
      entry.scope === ACADEMIC_CONTEXT_SCOPE &&
      levels.has(entry.accessLevel)
    ) {
      ids.add(entry.documentVersionId.toLowerCase());
    }
  }
  return [...ids];
}

/** Ticket replies cite public sources only; keeps the caller's chunk shape. */
export function filterTicketReplyContext<
  T extends Omit<RetrievedChunk, "accessLevel">,
>(
  chunks: readonly T[],
  manifest: VerifiedSourceManifest,
  referenceAt: Date,
): T[] {
  const decision = filterVerifiedContext(
    chunks.map((chunk) => ({
      chunkId: chunk.chunkId,
      documentVersionId: chunk.documentVersionId,
      documentTitle: chunk.documentTitle,
      accessLevel: "public" as const,
      text: chunk.text,
      page: chunk.page,
      score: chunk.score,
    })),
    manifest,
    { referenceAt, allowedAccessLevels: ["public"] },
  );
  const accepted = new Set(decision.accepted.map((chunk) => chunk.chunkId));
  return chunks.filter((chunk) => accepted.has(chunk.chunkId));
}
