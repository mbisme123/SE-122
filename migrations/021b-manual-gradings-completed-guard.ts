export const version = "021b-manual-gradings-completed-guard";
export const sql = `
CREATE OR REPLACE FUNCTION public.manual_grading_audits_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  tr_run_id uuid;
  tr_execution_status text;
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

  SELECT run_id, execution_status, verdict
    INTO tr_run_id, tr_execution_status, tr_verdict
  FROM public.test_results
  WHERE id = NEW.test_result_id;

  IF tr_run_id IS NULL THEN
    RAISE EXCEPTION 'Manual grading audit references missing test result';
  END IF;

  IF tr_execution_status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'Manual grading audits require a completed test result';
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
`;
