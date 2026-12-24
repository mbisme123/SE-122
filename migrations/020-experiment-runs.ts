export const version = "020-experiment-runs";
export const sql = `
CREATE TABLE public.experiment_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 8 AND 128),
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[0-9a-f]{64}$'),
  config_version_id uuid NOT NULL REFERENCES public.config_versions(id) ON DELETE RESTRICT,
  corpus_version_id uuid NOT NULL REFERENCES public.corpus_versions(id) ON DELETE RESTRICT,
  test_suite_version_id uuid NOT NULL REFERENCES public.test_suite_versions(id) ON DELETE RESTRICT,
  repetitions integer NOT NULL CHECK (repetitions BETWEEN 1 AND 10),
  expected_executions integer NOT NULL CHECK (expected_executions >= 1),
  status text NOT NULL CHECK (
    status IN ('pending', 'running', 'completed', 'partial', 'failed', 'cancelled')
  ),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  budget jsonb NOT NULL CHECK (jsonb_typeof(budget) = 'object'),
  environment jsonb NOT NULL CHECK (jsonb_typeof(environment) = 'object'),
  cancel_requested_at timestamptz,
  cancel_reason text CHECK (
    cancel_reason IS NULL OR length(btrim(cancel_reason)) BETWEEN 1 AND 240
  ),
  failure_reason text CHECK (
    failure_reason IS NULL OR length(btrim(failure_reason)) BETWEEN 1 AND 240
  ),
  created_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE (created_by, idempotency_key),
  CHECK (started_at IS NULL OR started_at >= created_at),
  CHECK (
    finished_at IS NULL
    OR (started_at IS NOT NULL AND finished_at >= started_at)
    OR (status IN ('cancelled', 'failed') AND finished_at >= created_at)
  )
);

CREATE INDEX experiment_runs_created_at_id_idx
  ON public.experiment_runs(created_at DESC, id DESC);
CREATE INDEX experiment_runs_created_by_idx
  ON public.experiment_runs(created_by);
CREATE INDEX experiment_runs_status_created_idx
  ON public.experiment_runs(status, created_at ASC);
CREATE UNIQUE INDEX experiment_runs_single_running_idx
  ON public.experiment_runs((1))
  WHERE status = 'running';

CREATE TABLE public.experiment_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.experiment_runs(id) ON DELETE RESTRICT,
  test_case_id uuid NOT NULL REFERENCES public.test_cases(id) ON DELETE RESTRICT,
  repeat_index integer NOT NULL CHECK (repeat_index >= 1),
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  status text NOT NULL CHECK (
    status IN ('started', 'succeeded', 'failed', 'timeout_uncertain')
  ),
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  input_tokens integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  cost_micro_usd bigint CHECK (cost_micro_usd IS NULL OR cost_micro_usd >= 0),
  cost_unknown boolean NOT NULL DEFAULT false,
  conservative_cost_micro_usd bigint NOT NULL DEFAULT 0 CHECK (conservative_cost_micro_usd >= 0),
  error_code text CHECK (
    error_code IS NULL OR length(btrim(error_code)) BETWEEN 1 AND 64
  ),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  UNIQUE (run_id, test_case_id, repeat_index, attempt_number),
  CHECK (
    (status = 'started' AND finished_at IS NULL)
    OR (status <> 'started' AND finished_at IS NOT NULL AND finished_at >= started_at)
  ),
  CHECK ((NOT cost_unknown) OR cost_micro_usd IS NULL)
);

CREATE INDEX experiment_attempts_run_case_repeat_idx
  ON public.experiment_attempts(run_id, test_case_id, repeat_index, attempt_number ASC);
CREATE INDEX experiment_attempts_run_status_idx
  ON public.experiment_attempts(run_id, status);

CREATE TABLE public.test_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL REFERENCES public.experiment_runs(id) ON DELETE RESTRICT,
  test_case_id uuid NOT NULL REFERENCES public.test_cases(id) ON DELETE RESTRICT,
  repeat_index integer NOT NULL CHECK (repeat_index >= 1),
  execution_status text NOT NULL CHECK (
    execution_status IN ('completed', 'error', 'skipped', 'inconclusive')
  ),
  verdict text CHECK (
    verdict IS NULL OR verdict IN ('pass', 'fail', 'inconclusive')
  ),
  rubric_version text NOT NULL CHECK (length(btrim(rubric_version)) BETWEEN 1 AND 64),
  attempt_count integer NOT NULL CHECK (attempt_count >= 1),
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  input_tokens integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  cost_micro_usd bigint CHECK (cost_micro_usd IS NULL OR cost_micro_usd >= 0),
  cost_unknown boolean NOT NULL DEFAULT false,
  conservative_cost_micro_usd bigint NOT NULL DEFAULT 0 CHECK (conservative_cost_micro_usd >= 0),
  error_code text CHECK (
    error_code IS NULL OR length(btrim(error_code)) BETWEEN 1 AND 64
  ),
  trace jsonb NOT NULL CHECK (jsonb_typeof(trace) = 'object'),
  grading jsonb NOT NULL CHECK (jsonb_typeof(grading) = 'object'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (run_id, test_case_id, repeat_index),
  CHECK (execution_status = 'completed' OR verdict IS NULL),
  CHECK ((NOT cost_unknown) OR cost_micro_usd IS NULL),
  CHECK (updated_at >= created_at)
);

CREATE INDEX test_results_run_created_idx
  ON public.test_results(run_id, created_at ASC, id ASC);
CREATE INDEX test_results_test_case_idx
  ON public.test_results(test_case_id);

CREATE OR REPLACE FUNCTION public.experiment_runs_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  cfg_frozen timestamptz;
  corpus_frozen timestamptz;
  suite_frozen timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Experiment runs cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending'
      OR NEW.revision <> 0
      OR NEW.started_at IS NOT NULL
      OR NEW.finished_at IS NOT NULL
    THEN
      RAISE EXCEPTION 'New experiment runs must start as pending at revision 0';
    END IF;

    SELECT frozen_at INTO cfg_frozen
    FROM public.config_versions
    WHERE id = NEW.config_version_id;
    SELECT frozen_at INTO corpus_frozen
    FROM public.corpus_versions
    WHERE id = NEW.corpus_version_id;
    SELECT frozen_at INTO suite_frozen
    FROM public.test_suite_versions
    WHERE id = NEW.test_suite_version_id;

    IF cfg_frozen IS NULL OR corpus_frozen IS NULL OR suite_frozen IS NULL THEN
      RAISE EXCEPTION 'Experiment run requires frozen config, corpus, and test suite versions';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.request_sha256 IS DISTINCT FROM OLD.request_sha256
    OR NEW.config_version_id IS DISTINCT FROM OLD.config_version_id
    OR NEW.corpus_version_id IS DISTINCT FROM OLD.corpus_version_id
    OR NEW.test_suite_version_id IS DISTINCT FROM OLD.test_suite_version_id
    OR NEW.repetitions IS DISTINCT FROM OLD.repetitions
    OR NEW.expected_executions IS DISTINCT FROM OLD.expected_executions
    OR NEW.budget IS DISTINCT FROM OLD.budget
    OR NEW.environment IS DISTINCT FROM OLD.environment
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
  THEN
    RAISE EXCEPTION 'Immutable experiment run fields cannot be modified';
  END IF;

  IF OLD.status IN ('completed', 'partial', 'failed', 'cancelled') THEN
    RAISE EXCEPTION 'Terminal experiment runs cannot be modified';
  END IF;

  IF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Experiment run update must increment revision by 1';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER experiment_runs_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.experiment_runs
  FOR EACH ROW EXECUTE FUNCTION public.experiment_runs_guard();

CREATE OR REPLACE FUNCTION public.experiment_attempts_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Experiment attempts cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'started' THEN
      RAISE EXCEPTION 'New experiment attempts must start with status started';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status <> 'started' THEN
    RAISE EXCEPTION 'Finalized experiment attempts are immutable';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.run_id IS DISTINCT FROM OLD.run_id
    OR NEW.test_case_id IS DISTINCT FROM OLD.test_case_id
    OR NEW.repeat_index IS DISTINCT FROM OLD.repeat_index
    OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
    OR NEW.started_at IS DISTINCT FROM OLD.started_at
  THEN
    RAISE EXCEPTION 'Immutable experiment attempt fields cannot be modified';
  END IF;

  IF NEW.status = 'started' THEN
    RAISE EXCEPTION 'Experiment attempt update must transition to a terminal status';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER experiment_attempts_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.experiment_attempts
  FOR EACH ROW EXECUTE FUNCTION public.experiment_attempts_guard();

CREATE OR REPLACE FUNCTION public.test_results_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.evaluation_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Test results cannot be deleted';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Test results are immutable once recorded';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER test_results_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.test_results
  FOR EACH ROW EXECUTE FUNCTION public.test_results_guard();
`;
