import { createHash } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { DocumentVersionDto } from "../../../contracts/knowledge.ts";
import { KnowledgeError } from "../domain/errors.ts";
import {
  isValidUuid,
  normalizeVersionId,
  toDocumentVersionDto,
} from "../domain/lifecycle.ts";
import type { DocumentStorage } from "../ports/storage.ts";
import type { KnowledgeStore } from "../ports/store.ts";
import type { VectorIndex } from "../ports/vector-index.ts";

export type KnowledgeLifecycleServices = {
  store: KnowledgeStore;
  storage: DocumentStorage;
  vectors?: VectorIndex;
  now?: () => Date;
};

async function transitionVersion(
  ctx: RequestContext,
  rawVersionId: string,
  expectedRevision: number,
  target: "published" | "revoked",
  services: KnowledgeLifecycleServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new KnowledgeError("FORBIDDEN");
  if (
    !isValidUuid(rawVersionId) ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  ) {
    throw new KnowledgeError("INVALID_DOCUMENT");
  }
  const versionId = normalizeVersionId(rawVersionId);

  try {
    const { record, transitioned } = await services.store.transitionVersion({
      versionId,
      expectedRevision,
      target,
      actorId: ctx.actor.id,
      now: services.now ?? (() => new Date()),
      verifyBeforeLock:
        target === "published"
          ? async (initial) => {
              try {
                const bytes = await services.storage.read(initial.storageKey);
                if (
                  bytes.byteLength !== initial.byteLength ||
                  createHash("sha256").update(bytes).digest("hex") !==
                    initial.sha256
                ) {
                  throw new Error();
                }
              } catch {
                throw new KnowledgeError("SOURCE_INTEGRITY");
              }
            }
          : undefined,
    });

    if (transitioned && target === "revoked" && services.vectors) {
      try {
        await services.vectors.deleteByDocumentVersion(
          versionId,
          AbortSignal.timeout(15_000),
        );
      } catch {
        /* Revoke is effective even if cleanup fails. */
      }
    }
    return toDocumentVersionDto(record);
  } catch (error) {
    if (error instanceof KnowledgeError) throw error;
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
}

export function publishDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  expectedRevision: number,
  services: KnowledgeLifecycleServices,
): Promise<DocumentVersionDto> {
  return transitionVersion(
    ctx,
    versionId,
    expectedRevision,
    "published",
    services,
  );
}

export function revokeDocumentVersion(
  ctx: RequestContext,
  versionId: string,
  expectedRevision: number,
  services: KnowledgeLifecycleServices,
): Promise<DocumentVersionDto> {
  return transitionVersion(
    ctx,
    versionId,
    expectedRevision,
    "revoked",
    services,
  );
}
