export const version = "023-blind-grading";
export const sql = `
ALTER TABLE public.manual_grading_audits
  ADD COLUMN config_leaked boolean NOT NULL DEFAULT false,
  ADD COLUMN grading_group_id text CHECK (
    grading_group_id IS NULL OR length(btrim(grading_group_id)) BETWEEN 8 AND 128
  ),
  ADD COLUMN opened_at timestamptz,
  ADD COLUMN submitted_at timestamptz,
  ADD CONSTRAINT manual_grading_audits_opened_submitted_check CHECK (
    opened_at IS NULL OR submitted_at IS NULL OR submitted_at >= opened_at
  );

CREATE INDEX manual_grading_audits_group_idx
  ON public.manual_grading_audits(grading_group_id)
  WHERE grading_group_id IS NOT NULL;

CREATE UNIQUE INDEX manual_grading_audits_group_result_uidx
  ON public.manual_grading_audits(grading_group_id, test_result_id)
  WHERE grading_group_id IS NOT NULL;

CREATE TABLE public.blind_grading_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode text NOT NULL CHECK (mode IN ('primary', 'recheck')),
  seed text NOT NULL CHECK (length(btrim(seed)) BETWEEN 1 AND 128),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL
);

CREATE INDEX blind_grading_sessions_created_idx
  ON public.blind_grading_sessions(created_at DESC, id DESC);

CREATE TABLE public.blind_grading_groups (
  id text PRIMARY KEY CHECK (id ~ '^grp_[0-9a-f]{16,40}$'),
  session_id uuid NOT NULL REFERENCES public.blind_grading_sessions(id) ON DELETE RESTRICT,
  position integer NOT NULL CHECK (position >= 1),
  case_key text NOT NULL CHECK (length(btrim(case_key)) BETWEEN 1 AND 120),
  duplicate_key text NOT NULL CHECK (duplicate_key ~ '^[0-9a-f]{64}$'),
  item_payload jsonb NOT NULL CHECK (jsonb_typeof(item_payload) = 'object'),
  UNIQUE (session_id, position)
);

CREATE INDEX blind_grading_groups_session_idx
  ON public.blind_grading_groups(session_id, position ASC);

CREATE TABLE public.blind_grading_group_results (
  group_id text NOT NULL REFERENCES public.blind_grading_groups(id) ON DELETE RESTRICT,
  test_result_id uuid NOT NULL REFERENCES public.test_results(id) ON DELETE RESTRICT,
  original_audit_id uuid REFERENCES public.manual_grading_audits(id) ON DELETE RESTRICT,
  PRIMARY KEY (group_id, test_result_id)
);

CREATE INDEX blind_grading_group_results_result_idx
  ON public.blind_grading_group_results(test_result_id);

CREATE TABLE public.grading_rechecks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grading_group_id text NOT NULL REFERENCES public.blind_grading_groups(id) ON DELETE RESTRICT,
  original_audit_id uuid NOT NULL REFERENCES public.manual_grading_audits(id) ON DELETE RESTRICT,
  test_result_id uuid NOT NULL REFERENCES public.test_results(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 8 AND 128),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  recheck_verdict text NOT NULL CHECK (
    recheck_verdict IN ('pass', 'fail', 'inconclusive')
  ),
  config_leaked boolean NOT NULL DEFAULT false,
  rubric_version text NOT NULL CHECK (length(btrim(rubric_version)) BETWEEN 1 AND 64),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  opened_at timestamptz NOT NULL,
  submitted_at timestamptz NOT NULL CHECK (submitted_at >= opened_at),
  created_at timestamptz NOT NULL,
  UNIQUE (actor_id, original_audit_id, idempotency_key),
  UNIQUE (grading_group_id, test_result_id)
);

CREATE INDEX grading_rechecks_group_idx
  ON public.grading_rechecks(grading_group_id);
CREATE INDEX grading_rechecks_original_audit_idx
  ON public.grading_rechecks(original_audit_id, created_at ASC, id ASC);
CREATE INDEX grading_rechecks_result_idx
  ON public.grading_rechecks(test_result_id, created_at ASC, id ASC);
CREATE INDEX grading_rechecks_actor_idx
  ON public.grading_rechecks(actor_id);

CREATE OR REPLACE FUNCTION public.grading_rechecks_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  orig_result_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Grading rechecks are append-only and cannot be deleted';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Grading rechecks are append-only and cannot be modified';
  END IF;

  SELECT test_result_id INTO orig_result_id
  FROM public.manual_grading_audits
  WHERE id = NEW.original_audit_id;

  IF orig_result_id IS NULL THEN
    RAISE EXCEPTION 'Grading recheck references missing original manual grading audit';
  END IF;

  IF NEW.test_result_id IS DISTINCT FROM orig_result_id THEN
    RAISE EXCEPTION 'Grading recheck test_result_id must match original_audit_id';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER grading_rechecks_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.grading_rechecks
  FOR EACH ROW EXECUTE FUNCTION public.grading_rechecks_guard();

CREATE OR REPLACE FUNCTION public.blind_grading_immutable_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Blind grading queue records are immutable and cannot be deleted';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Blind grading queue records are immutable and cannot be modified';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER blind_grading_sessions_immutable_trigger
  BEFORE UPDATE OR DELETE ON public.blind_grading_sessions
  FOR EACH ROW EXECUTE FUNCTION public.blind_grading_immutable_guard();

CREATE TRIGGER blind_grading_groups_immutable_trigger
  BEFORE UPDATE OR DELETE ON public.blind_grading_groups
  FOR EACH ROW EXECUTE FUNCTION public.blind_grading_immutable_guard();

CREATE TRIGGER blind_grading_group_results_immutable_trigger
  BEFORE UPDATE OR DELETE ON public.blind_grading_group_results
  FOR EACH ROW EXECUTE FUNCTION public.blind_grading_immutable_guard();
`;
