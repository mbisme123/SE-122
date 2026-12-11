export const version = "015-archive-profile-account-scope";

export const sql = `
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doan2_app') THEN
    REVOKE EXECUTE ON FUNCTION public.archive_thpt_student_profile(uuid, integer, uuid, text, timestamptz) FROM doan2_app;
    REVOKE EXECUTE ON FUNCTION public.deactivate_archived_profile_user(uuid, uuid) FROM doan2_app;
  END IF;
END;
$$;

CREATE FUNCTION public.archive_thpt_profile_with_account(
  p_student_id uuid,
  p_expected_revision integer,
  p_actor_user_id uuid,
  p_reason text,
  p_now timestamptz
)
RETURNS TABLE (issuer text, subject text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  PERFORM public.archive_thpt_student_profile(
    p_student_id, p_expected_revision, p_actor_user_id, p_reason, p_now
  );
  SELECT s.user_id INTO v_user_id
  FROM public.thpt_students s
  WHERE s.id = p_student_id AND s.status = 'archived';

  IF v_user_id IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT u.issuer, u.subject
  FROM public.deactivate_archived_profile_user(v_user_id, p_actor_user_id) u;
END;
$$;

REVOKE ALL ON FUNCTION public.archive_thpt_profile_with_account(uuid, integer, uuid, text, timestamptz) FROM PUBLIC;

DROP INDEX public.student_account_deactivations_queue_idx;
CREATE INDEX student_account_deactivations_queue_idx
  ON public.student_account_deactivations (next_retry_at, created_at)
  WHERE status IN ('pending', 'retry_required');
CREATE INDEX student_account_deactivations_processing_idx
  ON public.student_account_deactivations (updated_at)
  WHERE status = 'processing';
`;
