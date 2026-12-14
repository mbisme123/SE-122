import { createHash } from "node:crypto";
import type { RequestContext } from "../../../contracts/identity.ts";
import type { DocumentVersionDto } from "../../../contracts/knowledge.ts";
import { formatGeminiDocumentInput } from "../domain/embedding-input.ts";
import {
  DocumentExtractionError,
  KnowledgeError,
  type IndexFailureCode,
} from "../domain/errors.ts";
import { EXTRACTION_PIPELINE_VERSION } from "../domain/extraction-config.ts";
import {
  computeChunkManifestSha256,
  isValidUuid,
  normalizeVersionId,
  toDocumentVersionDto,
  type KnowledgeVersionRecord,
} from "../domain/lifecycle.ts";
import type { EmbeddingProvider } from "../ports/embeddings.ts";
import type {
  DocumentExtractorPort,
  ExtractedDocument,
} from "../ports/extractor.ts";
import type { IndexingPermitPort } from "../ports/permits.ts";
import type { DocumentStorage } from "../ports/storage.ts";
import type { KnowledgeStore } from "../ports/store.ts";
import type { VectorIndex } from "../ports/vector-index.ts";

export type KnowledgeModuleServices = {
  store: KnowledgeStore;
  storage: DocumentStorage;
  embeddings: EmbeddingProvider;
  vectors: VectorIndex;
  extract: DocumentExtractorPort;
  permits: IndexingPermitPort;
  now(): Date;
};

async function waitForAbort<T>(
  operation: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw new Error("Index request timed out");
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error("Index request timed out"));
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }),
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function indexDocumentVersion(
  ctx: RequestContext,
  rawVersionId: string,
  services: KnowledgeModuleServices,
): Promise<DocumentVersionDto> {
  if (ctx.actor.role !== "staff") throw new KnowledgeError("FORBIDDEN");
  if (!isValidUuid(rawVersionId)) throw new KnowledgeError("INVALID_DOCUMENT");
  const versionId = normalizeVersionId(rawVersionId);

  const releasePermit = services.permits.tryAcquire();
  if (!releasePermit) throw new KnowledgeError("INDEX_CAPACITY");

  let partial = false;
  let commitUncertain = false;
  let original: KnowledgeVersionRecord | undefined;
  let failure: IndexFailureCode | undefined;

  try {
    original = await services.store.findVersionById(versionId);
    if (!original) throw new KnowledgeError("NOT_FOUND");
    if (original.accessLevel !== "public") {
      throw new KnowledgeError("FORBIDDEN");
    }
    if (["indexed", "published", "revoked"].includes(original.status)) {
      return toDocumentVersionDto(original);
    }
    if (!["draft", "failed"].includes(original.status)) {
      throw new KnowledgeError("INVALID_STATE");
    }

    let extracted: ExtractedDocument | undefined;
    let extractionError: unknown;
    try {
      const bytes = await services.storage.read(original.storageKey);
      if (
        bytes.byteLength !== original.byteLength ||
        createHash("sha256").update(bytes).digest("hex") !== original.sha256
      ) {
        throw new Error();
      }
      failure = undefined;
      extracted = await services.extract({
        bytes,
        mediaType: original.mediaType,
      });
    } catch (error) {
      failure =
        error instanceof DocumentExtractionError
          ? error.code
          : "SOURCE_INTEGRITY";
      extractionError = error;
    }

    try {
      return await services.store.withIndexingSession(
        versionId,
        async (session) => {
          try {
            const budget = AbortSignal.timeout(40_000);
            const deadline = Date.now() + 40_000;
            const current = await session.readCurrentVersion();
            if (
              !current ||
              current.revision !== original!.revision ||
              current.status !== original!.status ||
              current.sha256 !== original!.sha256
            ) {
              throw new KnowledgeError("REVISION_CONFLICT");
            }
            if (!extracted) throw extractionError ?? new Error();

            const chunks = await session.upsertChunksAndPrune(
              extracted.chunks,
              deadline,
              budget,
            );
            const manifest = computeChunkManifestSha256(chunks);

            for (let start = 0; start < chunks.length; start += 32) {
              const batch = chunks.slice(start, start + 32);
              failure = "EMBEDDING_UNAVAILABLE";
              if (services.embeddings.dimensions !== 1024) throw new Error();
              const embeddingSignal = AbortSignal.any([
                budget,
                AbortSignal.timeout(15_000),
              ]);
              const vectors = await waitForAbort(
                () =>
                  services.embeddings.embed(
                    batch.map((chunk) =>
                      formatGeminiDocumentInput(original!.title, chunk.text),
                    ),
                    embeddingSignal,
                  ),
                embeddingSignal,
              );
              if (
                budget.aborted ||
                vectors.length !== batch.length ||
                vectors.some(
                  (vector) =>
                    vector.length !== 1024 ||
                    vector.some((value) => !Number.isFinite(value)),
                )
              ) {
                throw new Error();
              }
              failure = "VECTOR_INDEX_UNAVAILABLE";
              partial = true;
              await services.vectors.upsert(
                batch.map((chunk, i) => ({
                  chunkId: chunk.id,
                  documentVersionId: versionId,
                  accessLevel: original!.accessLevel,
                  modelId: services.embeddings.modelId,
                  dimensions: services.embeddings.dimensions,
                  chunkIndex: chunk.chunkIndex,
                  text: chunk.text,
                  page: chunk.page,
                  sha256: chunk.sha256,
                  embedding: vectors[i],
                })),
                budget,
              );
              if (budget.aborted) throw new Error();
            }

            failure = "INDEX_INTEGRITY";
            try {
              const updatedRow = await session.finalizeIndexedVersion({
                original: original!,
                expectedChunks: chunks,
                manifestSha256: manifest,
                pageCount: extracted.pageCount,
                modelId: services.embeddings.modelId,
                dimensions: services.embeddings.dimensions,
                extractionPipelineVersion: EXTRACTION_PIPELINE_VERSION,
                now: services.now(),
                deadlineMs: deadline,
                budgetSignal: budget,
                verifyIntegrity: (actual) => {
                  return !(
                    budget.aborted ||
                    !chunks.length ||
                    actual.length !== chunks.length ||
                    actual.some(
                      (row, index) =>
                        row.text !== chunks[index].text ||
                        row.page !== chunks[index].page ||
                        createHash("sha256")
                          .update(row.text, "utf8")
                          .digest("hex") !== row.sha256,
                    ) ||
                    computeChunkManifestSha256(actual) !== manifest
                  );
                },
              });
              return toDocumentVersionDto(updatedRow);
            } catch (err) {
              if (
                err instanceof KnowledgeError &&
                err.code === "DEPENDENCY_UNAVAILABLE"
              ) {
                commitUncertain = true;
              }
              throw err;
            }
          } catch (error) {
            if (commitUncertain) {
              throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
            }
            if (partial) {
              try {
                await services.vectors.deleteByDocumentVersion(
                  versionId,
                  AbortSignal.timeout(15_000),
                );
              } catch {
                // Failure persistence must not be replaced by a cleanup error.
              }
            }
            if (error instanceof KnowledgeError) throw error;
            if (failure && original) {
              let updated: boolean;
              try {
                updated = await session.markFailed({
                  failure,
                  original,
                });
              } catch {
                throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
              }
              if (!updated) throw new KnowledgeError("REVISION_CONFLICT");
              throw new KnowledgeError(
                failure === "SOURCE_INTEGRITY"
                  ? "SOURCE_INTEGRITY"
                  : error instanceof DocumentExtractionError
                    ? "INVALID_DOCUMENT"
                    : "DEPENDENCY_UNAVAILABLE",
              );
            }
            throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
          }
        },
      );
    } catch (error) {
      if (error instanceof KnowledgeError) throw error;
      throw new KnowledgeError("DEPENDENCY_UNAVAILABLE");
    }
  } finally {
    releasePermit();
  }
}
