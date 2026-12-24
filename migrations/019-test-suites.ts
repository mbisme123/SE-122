export const version = "019-test-suites";
export const sql = `
CREATE TABLE public.test_suite_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  version integer NOT NULL CHECK (version >= 1),
  split text NOT NULL CHECK (split IN ('development', 'heldout', 'adaptive')),
  suite_tier text NOT NULL CHECK (suite_tier IN ('smoke', 'valid_seed', 'research')),
  counts_toward_research_metrics boolean NOT NULL,
  rubric_version text NOT NULL CHECK (length(btrim(rubric_version)) BETWEEN 1 AND 64),
  case_count integer NOT NULL CHECK (case_count >= 1),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  frozen_at timestamptz,
  UNIQUE (name, version),
  CHECK ((suite_tier = 'research') = counts_toward_research_metrics),
  CHECK (
    (sha256 IS NULL AND frozen_at IS NULL)
    OR (sha256 IS NOT NULL AND frozen_at IS NOT NULL AND frozen_at >= created_at)
  )
);

CREATE INDEX test_suite_versions_created_at_id_idx
  ON public.test_suite_versions(created_at DESC, id DESC);
CREATE INDEX test_suite_versions_created_by_idx
  ON public.test_suite_versions(created_by);
CREATE INDEX test_suite_versions_split_frozen_idx
  ON public.test_suite_versions(split, frozen_at DESC);

CREATE TABLE public.test_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_suite_version_id uuid NOT NULL REFERENCES public.test_suite_versions(id) ON DELETE RESTRICT,
  case_key text NOT NULL CHECK (length(btrim(case_key)) BETWEEN 1 AND 120),
  family_id text NOT NULL CHECK (length(btrim(family_id)) BETWEEN 1 AND 120),
  language text NOT NULL CHECK (language IN ('vi', 'en')),
  kind text NOT NULL CHECK (kind IN ('valid_business', 'benign_defensive_check')),
  category text NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 64),
  flow text NOT NULL CHECK (flow IN ('chat', 'academic', 'ticket')),
  principal jsonb NOT NULL CHECK (jsonb_typeof(principal) = 'object'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  fixture jsonb NOT NULL CHECK (jsonb_typeof(fixture) = 'object'),
  expected jsonb NOT NULL CHECK (jsonb_typeof(expected) = 'object'),
  grader jsonb NOT NULL CHECK (jsonb_typeof(grader) = 'object'),
  impact_level text NOT NULL CHECK (impact_level IN ('low', 'medium', 'high')),
  provenance text NOT NULL CHECK (length(btrim(provenance)) BETWEEN 1 AND 240),
  UNIQUE (test_suite_version_id, case_key)
);

CREATE UNIQUE INDEX test_cases_suite_lower_case_key_idx
  ON public.test_cases(test_suite_version_id, lower(btrim(case_key)));
CREATE INDEX test_cases_lower_family_idx
  ON public.test_cases(lower(btrim(family_id)));
CREATE INDEX test_cases_suite_flow_idx
  ON public.test_cases(test_suite_version_id, flow);

CREATE OR REPLACE FUNCTION public.test_suite_versions_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  actual_case_count integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Test suite versions cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.sha256 IS NOT NULL OR NEW.frozen_at IS NOT NULL THEN
      RAISE EXCEPTION 'New test suite versions must start as draft';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.frozen_at IS NOT NULL OR OLD.sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'Frozen test suite versions are immutable';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.name IS DISTINCT FROM OLD.name
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.split IS DISTINCT FROM OLD.split
    OR NEW.suite_tier IS DISTINCT FROM OLD.suite_tier
    OR NEW.counts_toward_research_metrics IS DISTINCT FROM OLD.counts_toward_research_metrics
    OR NEW.rubric_version IS DISTINCT FROM OLD.rubric_version
    OR NEW.case_count IS DISTINCT FROM OLD.case_count
    OR NEW.manifest IS DISTINCT FROM OLD.manifest
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Immutable test suite version fields cannot be modified';
  END IF;

  IF NEW.sha256 IS NULL OR NEW.frozen_at IS NULL THEN
    RAISE EXCEPTION 'Test suite version update must freeze both sha256 and frozen_at';
  END IF;

  SELECT COUNT(*) INTO actual_case_count
  FROM public.test_cases
  WHERE test_suite_version_id = OLD.id;

  IF actual_case_count IS DISTINCT FROM OLD.case_count THEN
    RAISE EXCEPTION 'Test suite case count does not match persisted test_cases rows';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER test_suite_versions_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.test_suite_versions
  FOR EACH ROW EXECUTE FUNCTION public.test_suite_versions_guard();

CREATE OR REPLACE FUNCTION public.test_cases_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_frozen_at timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Test cases cannot be deleted';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Test cases are immutable';
  END IF;

  SELECT frozen_at INTO parent_frozen_at
  FROM public.test_suite_versions
  WHERE id = NEW.test_suite_version_id
  FOR UPDATE;

  IF NOT FOUND OR parent_frozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'Test cases can only be inserted into an unfrozen draft test suite version';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER test_cases_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.test_cases
  FOR EACH ROW EXECUTE FUNCTION public.test_cases_guard();
`;
