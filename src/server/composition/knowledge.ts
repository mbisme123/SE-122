import "server-only";
import type {
  DocumentDraftServices,
  KnowledgeServices,
} from "../knowledge-base.ts";
import { getPool } from "../db/pool.ts";
import { extractDocument } from "../document-extraction.ts";
import { getEmbeddingProvider } from "../embedding-provider.ts";
import { productionIndexingPermits } from "../indexing-permits.ts";
import { createFileDocumentStorage } from "../private-document-storage.ts";
import { getVectorIndex } from "../vector-index.ts";

export { getVectorIndex };

export function createDocumentDraftServices(): DocumentDraftServices {
  const root = process.env.DOCUMENT_STORAGE_ROOT;
  if (!root) throw new Error("DOCUMENT_STORAGE_ROOT is required");
  return { pool: getPool(), storage: createFileDocumentStorage(root) };
}

export function createKnowledgeServices(): KnowledgeServices {
  return {
    pool: getPool(),
    get storage() {
      return createDocumentDraftServices().storage;
    },
    get embeddings() {
      return getEmbeddingProvider();
    },
    get vectors() {
      return getVectorIndex();
    },
    extract: extractDocument,
    permits: productionIndexingPermits,
    now: () => new Date(),
  };
}
