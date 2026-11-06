export const version = "002-knowledge";
export const sql = `
CREATE TABLE public.documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200 AND position(chr(0) IN title) = 0),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL
);

CREATE TABLE public.document_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.documents(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version >= 1),
  status text NOT NULL CHECK (status = 'draft'),
  access_level text NOT NULL CHECK (access_level IN ('public', 'staff')),
  effective_from timestamptz,
  effective_to timestamptz,
  source_url text NOT NULL CHECK (length(source_url) BETWEEN 1 AND 2048 AND position(chr(0) IN source_url) = 0),
  original_filename text NOT NULL CHECK (length(original_filename) BETWEEN 1 AND 255 AND position(chr(0) IN original_filename) = 0),
  media_type text NOT NULL CHECK (media_type IN ('application/pdf', 'text/plain')),
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key uuid NOT NULL UNIQUE,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  UNIQUE (document_id, version),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to > effective_from)
);
CREATE INDEX document_versions_document_id_idx ON public.document_versions(document_id);
CREATE INDEX document_versions_created_at_idx ON public.document_versions(created_at DESC);

CREATE TABLE public.chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  text text NOT NULL CHECK (length(text) > 0 AND position(chr(0) IN text) = 0),
  page integer CHECK (page IS NULL OR page >= 1),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE (document_version_id, chunk_index)
);
CREATE INDEX chunks_document_version_id_idx ON public.chunks(document_version_id);
`;
