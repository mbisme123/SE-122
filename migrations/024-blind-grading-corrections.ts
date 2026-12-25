export const version = "024-blind-grading-corrections";
export const sql = `
ALTER TABLE public.blind_grading_sessions
  ADD COLUMN closed_at timestamptz,
  ADD CONSTRAINT blind_grading_close_primary_check CHECK (closed_at IS NULL OR mode = 'primary');

ALTER TABLE public.manual_grading_audits
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN correction_reason text,
  ADD CONSTRAINT blind_grading_revision_check CHECK (
    (revision = 0 AND correction_reason IS NULL)
    OR (revision > 0 AND grading_group_id IS NOT NULL
        AND correction_reason IS NOT NULL AND length(btrim(correction_reason)) BETWEEN 3 AND 500)
  );

DROP INDEX public.manual_grading_audits_group_result_uidx;
CREATE UNIQUE INDEX manual_grading_audits_group_result_uidx
  ON public.manual_grading_audits(grading_group_id, test_result_id, revision)
  WHERE grading_group_id IS NOT NULL;

CREATE FUNCTION public.close_blind_grading_session_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF OLD.mode <> 'primary' OR OLD.closed_at IS NOT NULL OR NEW.closed_at IS NULL
     OR (to_jsonb(NEW) - 'closed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'closed_at') THEN
    RAISE EXCEPTION 'A primary grading session can only be closed once';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER blind_grading_sessions_immutable_trigger ON public.blind_grading_sessions;
CREATE TRIGGER blind_grading_sessions_immutable_trigger
  BEFORE DELETE ON public.blind_grading_sessions
  FOR EACH ROW EXECUTE FUNCTION public.blind_grading_immutable_guard();
CREATE TRIGGER blind_grading_sessions_close_trigger
  BEFORE UPDATE ON public.blind_grading_sessions
  FOR EACH ROW EXECUTE FUNCTION public.close_blind_grading_session_guard();

CREATE FUNCTION public.open_blind_grading_session_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE session_closed_at timestamptz;
BEGIN
  IF NEW.grading_group_id IS NOT NULL THEN
    SELECT s.closed_at INTO session_closed_at
    FROM public.blind_grading_sessions s
    JOIN public.blind_grading_groups g ON g.session_id = s.id
    WHERE g.id = NEW.grading_group_id
    FOR SHARE OF s;
    IF session_closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Blind grading session is closed';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER manual_grading_open_session_trigger
  BEFORE INSERT ON public.manual_grading_audits
  FOR EACH ROW EXECUTE FUNCTION public.open_blind_grading_session_guard();
`;
