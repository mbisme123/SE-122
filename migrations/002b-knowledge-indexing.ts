export const version = "002b-knowledge-indexing";
export const sql = `
ALTER TABLE public.document_versions
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN page_count integer,
  ADD COLUMN index_model text,
  ADD COLUMN index_dimensions integer,
  ADD COLUMN index_chunk_count integer,
  ADD COLUMN index_manifest_sha256 text,
  ADD COLUMN indexed_at timestamptz,
  ADD COLUMN published_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN published_at timestamptz,
  ADD COLUMN revoked_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN failure_code text;

ALTER TABLE public.document_versions
  DROP CONSTRAINT document_versions_status_check,
  ADD CONSTRAINT document_versions_status_check
    CHECK (status IN ('draft', 'indexed', 'published', 'revoked', 'failed')),
  ADD CONSTRAINT document_versions_revision_check
    CHECK (revision >= 0),
  ADD CONSTRAINT document_versions_page_count_check
    CHECK (page_count BETWEEN 1 AND 200),
  ADD CONSTRAINT document_versions_index_model_check
    CHECK (length(index_model) BETWEEN 1 AND 255),
  ADD CONSTRAINT document_versions_index_dimensions_check
    CHECK (index_dimensions > 0),
  ADD CONSTRAINT document_versions_index_chunk_count_check
    CHECK (index_chunk_count > 0),
  ADD CONSTRAINT document_versions_index_manifest_sha256_check
    CHECK (index_manifest_sha256 ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT document_versions_failure_code_check
    CHECK (failure_code ~ '^[A-Z][A-Z0-9_]{0,63}$'),
  ADD CONSTRAINT document_versions_lifecycle_check CHECK (
    CASE status
      WHEN 'draft' THEN
        page_count IS NULL AND
        index_model IS NULL AND index_dimensions IS NULL AND
        index_chunk_count IS NULL AND index_manifest_sha256 IS NULL AND
        indexed_at IS NULL AND
        published_by IS NULL AND published_at IS NULL AND
        revoked_by IS NULL AND revoked_at IS NULL AND
        failure_code IS NULL
      WHEN 'indexed' THEN
        index_model IS NOT NULL AND index_dimensions IS NOT NULL AND
        index_chunk_count IS NOT NULL AND index_manifest_sha256 IS NOT NULL AND
        indexed_at IS NOT NULL AND indexed_at >= created_at AND
        ((media_type = 'application/pdf' AND page_count IS NOT NULL) OR
         (media_type = 'text/plain' AND page_count IS NULL)) AND
        published_by IS NULL AND published_at IS NULL AND
        revoked_by IS NULL AND revoked_at IS NULL AND
        failure_code IS NULL
      WHEN 'published' THEN
        index_model IS NOT NULL AND index_dimensions IS NOT NULL AND
        index_chunk_count IS NOT NULL AND index_manifest_sha256 IS NOT NULL AND
        indexed_at IS NOT NULL AND indexed_at >= created_at AND
        ((media_type = 'application/pdf' AND page_count IS NOT NULL) OR
         (media_type = 'text/plain' AND page_count IS NULL)) AND
        published_by IS NOT NULL AND published_at IS NOT NULL AND
        published_at >= indexed_at AND
        revoked_by IS NULL AND revoked_at IS NULL AND
        failure_code IS NULL
      WHEN 'revoked' THEN
        index_model IS NOT NULL AND index_dimensions IS NOT NULL AND
        index_chunk_count IS NOT NULL AND index_manifest_sha256 IS NOT NULL AND
        indexed_at IS NOT NULL AND indexed_at >= created_at AND
        ((media_type = 'application/pdf' AND page_count IS NOT NULL) OR
         (media_type = 'text/plain' AND page_count IS NULL)) AND
        published_by IS NOT NULL AND published_at IS NOT NULL AND
        published_at >= indexed_at AND
        revoked_by IS NOT NULL AND revoked_at IS NOT NULL AND
        revoked_at >= published_at AND
        failure_code IS NULL
      WHEN 'failed' THEN
        (page_count IS NULL OR media_type = 'application/pdf') AND
        index_model IS NULL AND index_dimensions IS NULL AND
        index_chunk_count IS NULL AND index_manifest_sha256 IS NULL AND
        indexed_at IS NULL AND
        published_by IS NULL AND published_at IS NULL AND
        revoked_by IS NULL AND revoked_at IS NULL AND
        failure_code IS NOT NULL
      ELSE false
    END
  );

CREATE INDEX document_versions_published_by_idx
  ON public.document_versions(published_by)
  WHERE published_by IS NOT NULL;
CREATE INDEX document_versions_revoked_by_idx
  ON public.document_versions(revoked_by)
  WHERE revoked_by IS NOT NULL;
CREATE INDEX document_versions_published_retrieval_idx
  ON public.document_versions(access_level, effective_from, effective_to)
  WHERE status = 'published';
`;
