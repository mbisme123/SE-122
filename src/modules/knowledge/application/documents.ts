import { createHash } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import type {
  DocumentUploadInput,
  DocumentVersionDto,
} from "../../../contracts/knowledge.ts";
import { KnowledgeError } from "../domain/errors.ts";
import {
  isValidUuid,
  validateDocumentUploadInput,
} from "../domain/lifecycle.ts";
import type { DocumentStorage } from "../ports/storage.ts";
import type { KnowledgeStore } from "../ports/store.ts";

export type DocumentDraftModuleServices = {
  store: KnowledgeStore;
  storage: DocumentStorage;
};

export async function createDocument(
  ctx: RequestContext,
  input: DocumentUploadInput,
  services: DocumentDraftModuleServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new Error("Forbidden");
  if (!(ctx.now instanceof Date) || !Number.isFinite(ctx.now.getTime())) {
    throw new KnowledgeError("INVALID_DOCUMENT");
  }
  const value = validateDocumentUploadInput(input);
  const sha256 = createHash("sha256").update(value.bytes).digest("hex");
  const storageKey = await services.storage.write(value.bytes);
  return services.store.createDocument({
    title: value.title,
    accessLevel: value.accessLevel,
    effectiveFrom: value.effectiveFrom,
    effectiveTo: value.effectiveTo,
    sourceUrl: value.sourceUrl,
    originalFilename: value.originalFilename,
    mediaType: value.mediaType,
    byteLength: value.bytes.byteLength,
    sha256,
    storageKey,
    actorId: ctx.actor.id,
    now: ctx.now,
    onRollback: () => services.storage.remove(storageKey).catch(() => {}),
  });
}

export async function createDocumentVersion(
  ctx: RequestContext,
  documentId: string,
  input: DocumentUploadInput,
  services: DocumentDraftModuleServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new KnowledgeError("FORBIDDEN");
  if (!isValidUuid(documentId)) {
    throw new KnowledgeError("INVALID_DOCUMENT");
  }
  if (!(ctx.now instanceof Date) || !Number.isFinite(ctx.now.getTime())) {
    throw new KnowledgeError("INVALID_DOCUMENT");
  }
  const value = validateDocumentUploadInput(input);
  const bytes = new Uint8Array(value.bytes);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let storageKey: string;
  try {
    storageKey = await services.storage.write(bytes);
  } catch {
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
  try {
    return await services.store.createDocumentVersion({
      documentId,
      title: value.title,
      accessLevel: value.accessLevel,
      effectiveFrom: value.effectiveFrom,
      effectiveTo: value.effectiveTo,
      sourceUrl: value.sourceUrl,
      originalFilename: value.originalFilename,
      mediaType: value.mediaType,
      byteLength: value.bytes.byteLength,
      sha256,
      storageKey,
      actorId: ctx.actor.id,
      now: ctx.now,
      onRollback: () => services.storage.remove(storageKey).catch(() => {}),
    });
  } catch (error) {
    if (error instanceof KnowledgeError) throw error;
    throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
  }
}
