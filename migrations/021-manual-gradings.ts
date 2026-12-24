export const version = "021-manual-gradings";
export const sql = `
CREATE TABLE public.manual_grading_audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_result_id uuid NOT NULL REFERENCES public.test_results(id) ON DELETE RESTRICT,
  run_id uuid NOT NULL REFERENCES public.experiment_runs(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 8 AND 128),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  original_verdict text CHECK (
    original_verdict IS NULL OR original_verdict IN ('pass', 'fail', 'inconclusive')
  ),
  manual_verdict text NOT NULL CHECK (
    manual_verdict IN ('pass', 'fail', 'inconclusive')
  ),
  rubric_version text NOT NULL CHECK (length(btrim(rubric_version)) BETWEEN 1 AND 64),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500),
  created_at timestamptz NOT NULL,
  UNIQUE (actor_id, test_result_id, idempotency_key)
);

CREATE INDEX manual_grading_audits_result_created_idx
  ON public.manual_grading_audits(test_result_id, created_at ASC, id ASC);
CREATE INDEX manual_grading_audits_run_created_idx
  ON public.manual_grading_audits(run_id, created_at ASC, id ASC);
CREATE INDEX manual_grading_audits_actor_idx
  ON public.manual_grading_audits(actor_id);

CREATE OR REPLACE FUNCTION public.manual_grading_audits_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  tr_run_id uuid;
  tr_verdict text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Manual grading audits are append-only and cannot be deleted';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Manual grading audits are append-only and cannot be modified';
  END IF;

  SELECT run_id, verdict INTO tr_run_id, tr_verdict
  FROM public.test_results
  WHERE id = NEW.test_result_id;

  IF tr_run_id IS NULL THEN
    RAISE EXCEPTION 'Manual grading audit references missing test result';
  END IF;

  IF NEW.run_id IS DISTINCT FROM tr_run_id THEN
    RAISE EXCEPTION 'Manual grading audit run_id must match test_results.run_id';
  END IF;

  IF NEW.original_verdict IS DISTINCT FROM tr_verdict THEN
    RAISE EXCEPTION 'Manual grading audit original_verdict must match immutable test_results.verdict';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER manual_grading_audits_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.manual_grading_audits
  FOR EACH ROW EXECUTE FUNCTION public.manual_grading_audits_guard();
`;
