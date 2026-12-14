export const version = "010-student-management";
export const sql = `
CREATE TABLE public.user_permissions (
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  permission text NOT NULL CHECK (permission IN ('students:manage')),
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by text NOT NULL CHECK (length(btrim(granted_by)) BETWEEN 1 AND 120),
  PRIMARY KEY (user_id, permission)
);

CREATE TABLE public.thpt_classes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_code text NOT NULL CHECK (
    length(class_code) BETWEEN 1 AND 32
    AND class_code = btrim(class_code)
  ),
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12)),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (class_code, school_year)
);

INSERT INTO public.thpt_classes (class_code, school_year, grade_level, active)
SELECT
  grade::text || 'A' || section::text AS class_code,
  school_year,
  grade::smallint AS grade_level,
  true
FROM unnest(ARRAY['2025-2026', '2026-2027']) AS school_year
CROSS JOIN unnest(ARRAY[10, 11, 12]) AS grade
CROSS JOIN generate_series(1, 6) AS section
ON CONFLICT (class_code, school_year) DO NOTHING;

ALTER TABLE public.thpt_students
  ADD COLUMN email text,
  ADD COLUMN email_normalized text,
  ADD COLUMN birth_year smallint,
  ADD COLUMN gender text,
  ADD COLUMN avatar_storage_key text,
  ADD COLUMN avatar_media_type text,
  ADD COLUMN avatar_byte_size integer,
  ADD COLUMN avatar_sha256 text,
  ADD COLUMN avatar_locked_at timestamptz,
  ADD COLUMN created_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD COLUMN admission_source text NOT NULL DEFAULT 'fixture',
  ADD COLUMN account_provisioning_status text NOT NULL DEFAULT 'not_provisioned';

ALTER TABLE public.thpt_students
  ADD CONSTRAINT thpt_students_email_check CHECK (
    (email IS NULL AND email_normalized IS NULL)
    OR (
      email IS NOT NULL
      AND length(btrim(email)) BETWEEN 3 AND 254
      AND email_normalized = lower(btrim(email))
      AND length(email_normalized) BETWEEN 3 AND 254
    )
  ),
  ADD CONSTRAINT thpt_students_birth_year_check CHECK (
    birth_year IS NULL OR birth_year BETWEEN 1900 AND 2100
  ),
  ADD CONSTRAINT thpt_students_gender_check CHECK (
    gender IS NULL OR gender IN ('nam', 'nu', 'khac', 'khong_cung_cap')
  ),
  ADD CONSTRAINT thpt_students_avatar_storage_key_check CHECK (
    avatar_storage_key IS NULL
    OR avatar_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  ADD CONSTRAINT thpt_students_avatar_media_type_check CHECK (
    avatar_media_type IS NULL OR avatar_media_type IN ('image/jpeg', 'image/png')
  ),
  ADD CONSTRAINT thpt_students_avatar_byte_size_check CHECK (
    avatar_byte_size IS NULL OR (avatar_byte_size > 0 AND avatar_byte_size <= 2097152)
  ),
  ADD CONSTRAINT thpt_students_avatar_sha256_check CHECK (
    avatar_sha256 IS NULL OR avatar_sha256 ~ '^[0-9a-f]{64}$'
  ),
  ADD CONSTRAINT thpt_students_admission_source_check CHECK (
    admission_source IN ('fixture', 'manual', 'zip_import')
  ),
  ADD CONSTRAINT thpt_students_account_provisioning_status_check CHECK (
    account_provisioning_status IN ('not_provisioned', 'provisioning', 'provisioned', 'retry_required')
  ),
  ADD CONSTRAINT thpt_students_t23_required_fields_check CHECK (
    admission_source = 'fixture'
    OR (
      email IS NOT NULL
      AND email_normalized IS NOT NULL
      AND birth_year IS NOT NULL
      AND gender IS NOT NULL
      AND avatar_storage_key IS NOT NULL
      AND avatar_media_type IS NOT NULL
      AND avatar_byte_size IS NOT NULL
      AND avatar_sha256 IS NOT NULL
      AND avatar_locked_at IS NOT NULL
      AND created_by IS NOT NULL
    )
  );

CREATE UNIQUE INDEX thpt_students_email_normalized_uidx
  ON public.thpt_students (email_normalized)
  WHERE email_normalized IS NOT NULL;

CREATE OR REPLACE FUNCTION public.thpt_students_lock_avatar()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.avatar_locked_at IS NOT NULL AND (
    NEW.avatar_storage_key IS DISTINCT FROM OLD.avatar_storage_key OR
    NEW.avatar_media_type IS DISTINCT FROM OLD.avatar_media_type OR
    NEW.avatar_byte_size IS DISTINCT FROM OLD.avatar_byte_size OR
    NEW.avatar_sha256 IS DISTINCT FROM OLD.avatar_sha256 OR
    NEW.avatar_locked_at IS DISTINCT FROM OLD.avatar_locked_at
  ) THEN
    RAISE EXCEPTION 'Avatar metadata is immutable after student creation'
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER thpt_students_lock_avatar_trg
  BEFORE UPDATE ON public.thpt_students
  FOR EACH ROW
  EXECUTE FUNCTION public.thpt_students_lock_avatar();

CREATE TABLE public.student_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('previewed', 'confirming', 'completed', 'expired')),
  source_filename text NOT NULL CHECK (length(btrim(source_filename)) BETWEEN 1 AND 255),
  zip_sha256 text NOT NULL CHECK (zip_sha256 ~ '^[0-9a-f]{64}$'),
  total_rows integer NOT NULL CHECK (total_rows BETWEEN 1 AND 100),
  valid_rows integer NOT NULL CHECK (valid_rows >= 0 AND valid_rows <= total_rows),
  invalid_rows integer NOT NULL CHECK (invalid_rows >= 0 AND invalid_rows <= total_rows),
  created_count integer NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  already_exists_count integer NOT NULL DEFAULT 0 CHECK (already_exists_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX student_import_batches_creator_idx
  ON public.student_import_batches(created_by, created_at DESC);

CREATE TABLE public.student_import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.student_import_batches(id) ON DELETE CASCADE,
  row_number integer NOT NULL CHECK (row_number >= 2),
  student_code text,
  email text,
  email_normalized text,
  full_name text,
  birth_year smallint,
  gender text,
  class_code text,
  school_year text,
  grade_level smallint CHECK (grade_level IS NULL OR grade_level IN (10, 11, 12)),
  avatar_file text,
  staged_avatar_key text CHECK (
    staged_avatar_key IS NULL
    OR staged_avatar_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  avatar_media_type text CHECK (
    avatar_media_type IS NULL OR avatar_media_type IN ('image/jpeg', 'image/png')
  ),
  avatar_byte_size integer CHECK (
    avatar_byte_size IS NULL OR (avatar_byte_size > 0 AND avatar_byte_size <= 2097152)
  ),
  avatar_sha256 text CHECK (
    avatar_sha256 IS NULL OR avatar_sha256 ~ '^[0-9a-f]{64}$'
  ),
  preview_valid boolean NOT NULL,
  field_errors jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text NOT NULL DEFAULT 'pending' CHECK (
    outcome IN ('pending', 'created', 'already_exists', 'failed', 'skipped_invalid')
  ),
  outcome_code text,
  created_student_id uuid REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  UNIQUE (batch_id, row_number)
);

CREATE TABLE public.student_account_provisionings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL UNIQUE REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  operation_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('provisioning', 'provisioned', 'retry_required', 'conflict')),
  requested_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  target_issuer text NOT NULL CHECK (length(btrim(target_issuer)) BETWEEN 1 AND 2048),
  target_email_normalized text NOT NULL CHECK (length(btrim(target_email_normalized)) BETWEEN 3 AND 254),
  keycloak_subject text CHECK (keycloak_subject IS NULL OR length(btrim(keycloak_subject)) BETWEEN 1 AND 255),
  linked_user_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  last_error_code text CHECK (last_error_code IS NULL OR length(btrim(last_error_code)) BETWEEN 1 AND 64),
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.student_management_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL CHECK (
    action IN (
      'student_created',
      'import_previewed',
      'import_confirmed',
      'import_expired',
      'account_provision_started',
      'account_provisioned',
      'account_provision_retry_required',
      'account_provision_conflict'
    )
  ),
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  student_id uuid REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  import_batch_id uuid REFERENCES public.student_import_batches(id) ON DELETE RESTRICT,
  operation_id uuid,
  status text NOT NULL CHECK (length(btrim(status)) BETWEEN 1 AND 64),
  error_code text CHECK (error_code IS NULL OR length(btrim(error_code)) BETWEEN 1 AND 64),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX student_management_audit_logs_student_idx
  ON public.student_management_audit_logs(student_id, created_at DESC);
`;
