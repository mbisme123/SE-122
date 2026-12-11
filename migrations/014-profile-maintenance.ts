export const version = "014-profile-maintenance";
export const sql = `
ALTER TABLE public.student_class_transfer_logs
  DROP CONSTRAINT student_class_transfer_logs_source_check;

ALTER TABLE public.student_class_transfer_logs
  ADD CONSTRAINT student_class_transfer_logs_source_check CHECK (
    source IN ('single', 'csv_import', 'removal')
  ),
  ADD COLUMN reason text CHECK (
    reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500
  );

ALTER TABLE public.thpt_students
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN archive_reason text CHECK (
    archive_reason IS NULL OR length(btrim(archive_reason)) BETWEEN 1 AND 500
  );

CREATE TABLE public.student_account_deactivations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL UNIQUE REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  target_issuer text NOT NULL CHECK (length(btrim(target_issuer)) BETWEEN 1 AND 2048),
  keycloak_subject text NOT NULL CHECK (length(btrim(keycloak_subject)) BETWEEN 1 AND 255),
  status text NOT NULL CHECK (status IN ('pending', 'processing', 'locked', 'retry_required', 'failed')),
  requested_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_error_code text CHECK (
    last_error_code IS NULL OR length(btrim(last_error_code)) BETWEEN 1 AND 64
  ),
  next_retry_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX student_account_deactivations_queue_idx
  ON public.student_account_deactivations (status, next_retry_at)
  WHERE status IN ('pending', 'retry_required');

ALTER TABLE public.student_management_audit_logs
  DROP CONSTRAINT student_management_audit_logs_action_check;

ALTER TABLE public.student_management_audit_logs
  ADD CONSTRAINT student_management_audit_logs_action_check CHECK (
    action IN (
      'student_created',
      'import_previewed',
      'import_confirmed',
      'import_expired',
      'account_provision_started',
      'account_provisioned',
      'account_provision_retry_required',
      'account_provision_conflict',
      'homeroom_teacher_assigned',
      'student_class_assigned',
      'student_class_transferred',
      'roster_import_previewed',
      'roster_import_confirmed',
      'profile_updated',
      'student_class_removed',
      'profile_archived',
      'account_keycloak_lock_queued',
      'account_keycloak_locked',
      'account_keycloak_lock_retry_required',
      'account_keycloak_lock_failed'
    )
  );

CREATE OR REPLACE FUNCTION public.archive_thpt_student_profile(
  p_student_id uuid,
  p_expected_revision integer,
  p_actor_user_id uuid,
  p_reason text,
  p_now timestamptz
)
RETURNS TABLE (
  id uuid,
  revision integer,
  status text,
  archived_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_reason text;
  v_actor_ok boolean;
  v_current_status text;
  v_current_revision integer;
  v_has_homeroom boolean;
BEGIN
  v_reason := btrim(COALESCE(p_reason, ''));
  IF length(v_reason) < 1 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Archive reason must be 1 to 500 characters'
      USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.user_permissions up ON up.user_id = u.id
    WHERE u.id = p_actor_user_id
      AND u.role = 'staff'
      AND u.active = true
      AND up.permission = 'students:manage'
  )
  INTO v_actor_ok;

  IF NOT v_actor_ok THEN
    RAISE EXCEPTION 'Actor lacks students:manage permission'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.status, s.revision
    INTO v_current_status, v_current_revision
  FROM public.thpt_students s
  WHERE s.id = p_student_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_current_status <> 'active' THEN
    RAISE EXCEPTION 'Profile is already archived'
      USING ERRCODE = '22023';
  END IF;

  IF v_current_revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Profile revision conflict'
      USING ERRCODE = '40001';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.class_homeroom_assignments ha
    JOIN public.thpt_classes c ON c.id = ha.class_id
    WHERE ha.teacher_id = p_student_id
      AND c.active = true
  )
  INTO v_has_homeroom;

  IF v_has_homeroom THEN
    RAISE EXCEPTION 'Teacher is still assigned to an active homeroom class'
      USING ERRCODE = '23503';
  END IF;

  RETURN QUERY
  UPDATE public.thpt_students s
     SET status = 'archived',
         revision = s.revision + 1,
         archived_at = p_now,
         archived_by = p_actor_user_id,
         archive_reason = v_reason
   WHERE s.id = p_student_id
  RETURNING s.id, s.revision, s.status, s.archived_at;
END;
$$;

REVOKE ALL ON FUNCTION public.archive_thpt_student_profile(uuid, integer, uuid, text, timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.deactivate_archived_profile_user(
  p_user_id uuid,
  p_actor_user_id uuid
)
RETURNS TABLE (
  issuer text,
  subject text,
  was_active boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_actor_ok boolean;
  v_issuer text;
  v_subject text;
  v_role text;
  v_active boolean;
  v_has_permissions boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM public.users u
    JOIN public.user_permissions up ON up.user_id = u.id
    WHERE u.id = p_actor_user_id
      AND u.role = 'staff'
      AND u.active = true
      AND up.permission = 'students:manage'
  )
  INTO v_actor_ok;

  IF NOT v_actor_ok THEN
    RAISE EXCEPTION 'Actor lacks students:manage permission'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id = p_actor_user_id THEN
    RAISE EXCEPTION 'Cannot deactivate active actor account'
      USING ERRCODE = '42501';
  END IF;

  SELECT u.issuer, u.subject, u.role, u.active
    INTO v_issuer, v_subject, v_role, v_active
  FROM public.users u
  WHERE u.id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked user account not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_permissions up WHERE up.user_id = p_user_id
  )
  INTO v_has_permissions;

  IF v_role = 'staff' OR v_has_permissions THEN
    RAISE EXCEPTION 'Cannot deactivate privileged staff account'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.users u
     SET active = false
   WHERE u.id = p_user_id;

  DELETE FROM public.auth_sessions s
   WHERE s.user_id = p_user_id;

  RETURN QUERY SELECT v_issuer, v_subject, v_active;
END;
$$;

REVOKE ALL ON FUNCTION public.deactivate_archived_profile_user(uuid, uuid) FROM PUBLIC;
`;
