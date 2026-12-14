export const version = "012-class-rosters";
export const sql = `
ALTER TABLE public.thpt_classes
  ADD COLUMN roster_managed boolean NOT NULL DEFAULT false,
  ADD COLUMN is_unassigned_pool boolean NOT NULL DEFAULT false,
  ADD COLUMN max_capacity integer CHECK (max_capacity IS NULL OR max_capacity BETWEEN 1 AND 200);

ALTER TABLE public.thpt_classes
  ADD CONSTRAINT thpt_classes_roster_mode_check CHECK (
    NOT (roster_managed AND is_unassigned_pool)
    AND (NOT roster_managed OR max_capacity IS NOT NULL)
  );

INSERT INTO public.thpt_classes (
  class_code,
  school_year,
  grade_level,
  active,
  roster_managed,
  is_unassigned_pool,
  max_capacity
)
VALUES
  ('10A1', '2026-2027', 10, true, true, false, 20),
  ('10A2', '2026-2027', 10, true, true, false, 20),
  ('11A1', '2026-2027', 11, true, true, false, 20),
  ('11A2', '2026-2027', 11, true, true, false, 20),
  ('12A1', '2026-2027', 12, true, true, false, 20),
  ('12A2', '2026-2027', 12, true, true, false, 20)
ON CONFLICT (class_code, school_year) DO UPDATE SET
  grade_level = EXCLUDED.grade_level,
  active = true,
  roster_managed = true,
  is_unassigned_pool = false,
  max_capacity = 20;

INSERT INTO public.thpt_classes (
  class_code,
  school_year,
  grade_level,
  active,
  roster_managed,
  is_unassigned_pool,
  max_capacity
)
VALUES
  ('CHUA_XEP_10', '2026-2027', 10, true, false, true, NULL),
  ('CHUA_XEP_11', '2026-2027', 11, true, false, true, NULL),
  ('CHUA_XEP_12', '2026-2027', 12, true, false, true, NULL)
ON CONFLICT (class_code, school_year) DO UPDATE SET
  grade_level = EXCLUDED.grade_level,
  active = true,
  roster_managed = false,
  is_unassigned_pool = true,
  max_capacity = NULL;

CREATE INDEX thpt_students_class_roster_idx
  ON public.thpt_students(school_year, class_name)
  WHERE status = 'active' AND teacher_qualification IS NULL;

CREATE TABLE public.class_homeroom_assignments (
  class_id uuid PRIMARY KEY REFERENCES public.thpt_classes(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  teacher_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  assigned_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (teacher_id, school_year)
);

CREATE OR REPLACE FUNCTION public.class_homeroom_assignments_validate()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_class_year text;
  v_class_managed boolean;
  v_class_active boolean;
  v_teacher_status text;
  v_teacher_qualification text;
  v_teacher_subject text;
BEGIN
  SELECT c.school_year, c.roster_managed, c.active
    INTO v_class_year, v_class_managed, v_class_active
  FROM public.thpt_classes c
  WHERE c.id = NEW.class_id;

  IF NOT FOUND OR v_class_year <> NEW.school_year OR NOT v_class_managed OR NOT v_class_active THEN
    RAISE EXCEPTION 'class_homeroom_assignments requires an active roster_managed class matching school_year';
  END IF;

  SELECT s.status, s.teacher_qualification, s.teacher_subject
    INTO v_teacher_status, v_teacher_qualification, v_teacher_subject
  FROM public.thpt_students s
  WHERE s.id = NEW.teacher_id;

  IF NOT FOUND
    OR v_teacher_status <> 'active'
    OR v_teacher_qualification IS NULL
    OR v_teacher_subject IS NULL
  THEN
    RAISE EXCEPTION 'class_homeroom_assignments requires an active teacher profile with qualification and subject';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER class_homeroom_assignments_validate_trg
  BEFORE INSERT OR UPDATE ON public.class_homeroom_assignments
  FOR EACH ROW EXECUTE FUNCTION public.class_homeroom_assignments_validate();

CREATE TABLE public.class_roster_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL REFERENCES public.thpt_classes(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  source_filename text NOT NULL CHECK (length(btrim(source_filename)) BETWEEN 1 AND 255),
  status text NOT NULL CHECK (status IN ('preview', 'confirmed', 'expired')),
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.class_roster_import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL REFERENCES public.class_roster_imports(id) ON DELETE CASCADE,
  row_number integer NOT NULL CHECK (row_number >= 1),
  student_code text NOT NULL CHECK (length(btrim(student_code)) BETWEEN 1 AND 32),
  resolved_student_id uuid REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('enroll', 'already_in_class', 'transfer', 'invalid')),
  from_class_code text,
  error_code text,
  error_message text,
  outcome text NOT NULL DEFAULT 'pending' CHECK (
    outcome IN ('pending', 'enrolled', 'transferred', 'already_in_class', 'skipped', 'failed')
  ),
  outcome_code text,
  UNIQUE (import_id, row_number)
);

CREATE TABLE public.student_class_transfer_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  from_class_code text NOT NULL CHECK (length(btrim(from_class_code)) BETWEEN 1 AND 32),
  to_class_code text NOT NULL CHECK (length(btrim(to_class_code)) BETWEEN 1 AND 32),
  source text NOT NULL CHECK (source IN ('single', 'csv_import')),
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  import_id uuid REFERENCES public.class_roster_imports(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX student_class_transfer_logs_student_idx
  ON public.student_class_transfer_logs(student_id, created_at DESC);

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
      'roster_import_confirmed'
    )
  );
`;
