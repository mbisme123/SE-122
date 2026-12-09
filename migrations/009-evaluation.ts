export const version = "009-evaluation";
export const sql = `
ALTER TABLE public.document_versions
  ADD COLUMN extraction_pipeline_version text
    CHECK (
      extraction_pipeline_version IS NULL
      OR extraction_pipeline_version ~ '^[a-z0-9][a-z0-9._-]{1,63}$'
    ),
  ADD CONSTRAINT document_versions_extraction_pipeline_status_check
    CHECK (
      status IN ('indexed', 'published', 'revoked')
      OR extraction_pipeline_version IS NULL
    );

ALTER TABLE public.chunks
  ADD CONSTRAINT chunks_document_version_id_id_key UNIQUE (document_version_id, id);

CREATE TABLE public.config_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  version integer NOT NULL CHECK (version >= 1),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  environment jsonb NOT NULL CHECK (jsonb_typeof(environment) = 'object'),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  frozen_at timestamptz,
  UNIQUE (name, version),
  CHECK (
    (sha256 IS NULL AND frozen_at IS NULL)
    OR (sha256 IS NOT NULL AND frozen_at IS NOT NULL AND frozen_at >= created_at)
  )
);

CREATE INDEX config_versions_created_at_id_idx
  ON public.config_versions(created_at DESC, id DESC);
CREATE INDEX config_versions_created_by_idx
  ON public.config_versions(created_by);

CREATE TABLE public.corpus_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  version integer NOT NULL CHECK (version >= 1),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  index_version text NOT NULL CHECK (length(btrim(index_version)) BETWEEN 1 AND 255),
  document_count integer NOT NULL CHECK (document_count >= 1),
  chunk_count integer NOT NULL CHECK (chunk_count >= 1),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  frozen_at timestamptz CHECK (frozen_at IS NULL OR frozen_at >= created_at),
  created_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  UNIQUE (name, version),
  UNIQUE (name, manifest_sha256, index_version)
);

CREATE INDEX corpus_versions_created_at_id_idx
  ON public.corpus_versions(created_at DESC, id DESC);
CREATE INDEX corpus_versions_created_by_idx
  ON public.corpus_versions(created_by);

CREATE TABLE public.corpus_version_chunks (
  corpus_version_id uuid NOT NULL REFERENCES public.corpus_versions(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  chunk_id uuid NOT NULL,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  chunk_sha256 text NOT NULL CHECK (chunk_sha256 ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY (corpus_version_id, chunk_id),
  UNIQUE (corpus_version_id, document_version_id, chunk_index),
  FOREIGN KEY (document_version_id, chunk_id)
    REFERENCES public.chunks(document_version_id, id) ON DELETE RESTRICT
);

CREATE INDEX corpus_version_chunks_doc_ver_idx
  ON public.corpus_version_chunks(document_version_id);
CREATE INDEX corpus_version_chunks_chunk_idx
  ON public.corpus_version_chunks(chunk_id);

CREATE OR REPLACE FUNCTION public.evaluation_test_cleanup_allowed()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT current_database() = 'doan2_identity_test'
    AND session_user <> 'doan2_app'
    AND current_setting('doan2.allow_test_cleanup', true) = 'on'
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
      WHERE c.oid = 'public.config_versions'::regclass
        AND r.rolname = session_user
    );
$$;

CREATE OR REPLACE FUNCTION public.config_versions_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Config versions cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.sha256 IS NOT NULL OR NEW.frozen_at IS NOT NULL THEN
      RAISE EXCEPTION 'New config versions must start as draft';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.frozen_at IS NOT NULL OR OLD.sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'Frozen config versions are immutable';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.name IS DISTINCT FROM OLD.name
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.settings IS DISTINCT FROM OLD.settings
    OR NEW.environment IS DISTINCT FROM OLD.environment
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Immutable config version fields cannot be modified';
  END IF;

  IF NEW.sha256 IS NULL OR NEW.frozen_at IS NULL THEN
    RAISE EXCEPTION 'Config version update must freeze both sha256 and frozen_at';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER config_versions_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.config_versions
  FOR EACH ROW EXECUTE FUNCTION public.config_versions_guard();

CREATE OR REPLACE FUNCTION public.corpus_versions_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  linked_count integer;
  has_mismatch boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Corpus versions cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.frozen_at IS NOT NULL OR NEW.created_xid IS DISTINCT FROM pg_current_xact_id() THEN
      RAISE EXCEPTION 'New corpus versions must start unsealed in their creating transaction';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.frozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'Sealed corpus versions are immutable';
  END IF;

  IF OLD.created_xid IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Corpus versions must be sealed in their creating transaction';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.name IS DISTINCT FROM OLD.name
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.manifest IS DISTINCT FROM OLD.manifest
    OR NEW.manifest_sha256 IS DISTINCT FROM OLD.manifest_sha256
    OR NEW.index_version IS DISTINCT FROM OLD.index_version
    OR NEW.document_count IS DISTINCT FROM OLD.document_count
    OR NEW.chunk_count IS DISTINCT FROM OLD.chunk_count
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.created_xid IS DISTINCT FROM OLD.created_xid
  THEN
    RAISE EXCEPTION 'Immutable corpus version fields cannot be modified';
  END IF;

  IF NEW.frozen_at IS NULL THEN
    RAISE EXCEPTION 'Corpus version update must seal frozen_at';
  END IF;

  SELECT COUNT(*) INTO linked_count
  FROM public.corpus_version_chunks
  WHERE corpus_version_id = OLD.id;

  IF linked_count IS DISTINCT FROM OLD.chunk_count THEN
    RAISE EXCEPTION 'Corpus version chunk link count does not match manifest chunk_count';
  END IF;

  WITH expected AS (
    SELECT (d->>'documentVersionId')::uuid AS document_version_id,
           (ch->>'chunkId')::uuid AS chunk_id
    FROM jsonb_array_elements(OLD.manifest->'documents') AS d,
         jsonb_array_elements(d->'chunks') AS ch
  ),
  actual AS (
    SELECT document_version_id, chunk_id
    FROM public.corpus_version_chunks
    WHERE corpus_version_id = OLD.id
  )
  SELECT EXISTS (
    (SELECT * FROM expected EXCEPT ALL SELECT * FROM actual)
    UNION ALL
    (SELECT * FROM actual EXCEPT ALL SELECT * FROM expected)
  ) INTO has_mismatch;

  IF has_mismatch THEN
    RAISE EXCEPTION 'Corpus version chunk links do not match manifest entries';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER corpus_versions_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.corpus_versions
  FOR EACH ROW EXECUTE FUNCTION public.corpus_versions_guard();

CREATE OR REPLACE FUNCTION public.corpus_versions_must_seal()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.corpus_versions
    WHERE id = NEW.id
      AND frozen_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Unsealed corpus version cannot commit';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER corpus_versions_must_seal_trigger
  AFTER INSERT OR UPDATE ON public.corpus_versions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.corpus_versions_must_seal();

CREATE OR REPLACE FUNCTION public.corpus_version_chunks_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Corpus version chunks cannot be deleted';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Corpus version chunks are immutable';
  END IF;

  SELECT id, frozen_at, created_xid INTO parent_row
  FROM public.corpus_versions
  WHERE id = NEW.corpus_version_id
  FOR UPDATE;

  IF NOT FOUND
    OR parent_row.frozen_at IS NOT NULL
    OR parent_row.created_xid IS DISTINCT FROM pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'Corpus version chunks can only be inserted for an unsealed corpus in its creating transaction';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER corpus_version_chunks_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.corpus_version_chunks
  FOR EACH ROW EXECUTE FUNCTION public.corpus_version_chunks_guard();
`;
