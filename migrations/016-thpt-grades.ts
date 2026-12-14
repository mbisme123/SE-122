export const version = "016-thpt-grades";

export const sql = `
CREATE TABLE public.thpt_subjects (
  code text PRIMARY KEY CHECK (
    code IN ('MATH', 'PHYSICS', 'CHEMISTRY', 'LITERATURE', 'ENGLISH', 'BIOLOGY')
  ),
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 64),
  sort_order smallint NOT NULL UNIQUE CHECK (sort_order BETWEEN 1 AND 6)
);

INSERT INTO public.thpt_subjects (code, label, sort_order) VALUES
  ('MATH', 'Toán', 1),
  ('PHYSICS', 'Lý', 2),
  ('CHEMISTRY', 'Hóa', 3),
  ('LITERATURE', 'Văn', 4),
  ('ENGLISH', 'Anh', 5),
  ('BIOLOGY', 'Sinh', 6)
ON CONFLICT (code) DO UPDATE SET
  label = EXCLUDED.label,
  sort_order = EXCLUDED.sort_order;

CREATE TABLE public.teaching_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  teacher_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  assigned_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_year, subject_code),
  UNIQUE (school_year, teacher_id)
);

CREATE INDEX teaching_assignments_teacher_idx
  ON public.teaching_assignments(teacher_id, school_year);

CREATE OR REPLACE FUNCTION public.teaching_assignments_validate()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_status text;
  v_qualification text;
  v_subject text;
BEGIN
  SELECT s.status, s.teacher_qualification, s.teacher_subject
    INTO v_status, v_qualification, v_subject
  FROM public.thpt_students s
  WHERE s.id = NEW.teacher_id;

  IF NOT FOUND
    OR v_status <> 'active'
    OR v_qualification IS NULL
    OR v_subject IS NULL
  THEN
    RAISE EXCEPTION 'teaching_assignments requires an active teacher profile with qualification and subject'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER teaching_assignments_validate_trg
  BEFORE INSERT OR UPDATE ON public.teaching_assignments
  FOR EACH ROW EXECUTE FUNCTION public.teaching_assignments_validate();

CREATE TABLE public.teaching_assignment_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES public.teaching_assignments(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  previous_teacher_id uuid REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  new_teacher_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision >= 1),
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX teaching_assignment_logs_year_created_idx
  ON public.teaching_assignment_logs(school_year, created_at DESC);

CREATE TABLE public.thpt_subject_grades (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  term smallint NOT NULL CHECK (term IN (1, 2)),
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  oral_hundredths integer CHECK (oral_hundredths IS NULL OR oral_hundredths BETWEEN 0 AND 1000),
  oral_status text NOT NULL DEFAULT 'empty' CHECK (oral_status IN ('empty', 'scored', 'voided')),
  quiz_15m_hundredths integer CHECK (quiz_15m_hundredths IS NULL OR quiz_15m_hundredths BETWEEN 0 AND 1000),
  quiz_15m_status text NOT NULL DEFAULT 'empty' CHECK (quiz_15m_status IN ('empty', 'scored', 'voided')),
  midterm_hundredths integer CHECK (midterm_hundredths IS NULL OR midterm_hundredths BETWEEN 0 AND 1000),
  midterm_status text NOT NULL DEFAULT 'empty' CHECK (midterm_status IN ('empty', 'scored', 'voided')),
  final_hundredths integer CHECK (final_hundredths IS NULL OR final_hundredths BETWEEN 0 AND 1000),
  final_status text NOT NULL DEFAULT 'empty' CHECK (final_status IN ('empty', 'scored', 'voided')),
  subject_total_thousandths integer CHECK (
    subject_total_thousandths IS NULL OR subject_total_thousandths BETWEEN 0 AND 10000
  ),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, school_year, term, subject_code),
  CHECK ((oral_status = 'scored') = (oral_hundredths IS NOT NULL)),
  CHECK ((quiz_15m_status = 'scored') = (quiz_15m_hundredths IS NOT NULL)),
  CHECK ((midterm_status = 'scored') = (midterm_hundredths IS NOT NULL)),
  CHECK ((final_status = 'scored') = (final_hundredths IS NOT NULL)),
  CHECK (
    (
      oral_status = 'scored'
      AND quiz_15m_status = 'scored'
      AND midterm_status = 'scored'
      AND final_status = 'scored'
      AND subject_total_thousandths = (
        oral_hundredths + quiz_15m_hundredths + 3 * midterm_hundredths + 5 * final_hundredths
      )
    )
    OR (
      (
        oral_status <> 'scored'
        OR quiz_15m_status <> 'scored'
        OR midterm_status <> 'scored'
        OR final_status <> 'scored'
      )
      AND subject_total_thousandths IS NULL
    )
  )
);

CREATE INDEX thpt_subject_grades_term_lookup_idx
  ON public.thpt_subject_grades(student_id, school_year, term);

CREATE TABLE public.grade_csv_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id uuid NOT NULL REFERENCES public.thpt_classes(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  term smallint NOT NULL CHECK (term IN (1, 2)),
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  assignment_id uuid NOT NULL REFERENCES public.teaching_assignments(id) ON DELETE RESTRICT,
  assignment_revision integer NOT NULL CHECK (assignment_revision >= 1),
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  source_filename text NOT NULL CHECK (length(btrim(source_filename)) BETWEEN 1 AND 255),
  status text NOT NULL CHECK (status IN ('preview', 'confirmed', 'expired')),
  can_confirm boolean NOT NULL DEFAULT false,
  receipt jsonb,
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX grade_csv_imports_creator_idx
  ON public.grade_csv_imports(created_by, created_at DESC);

CREATE TABLE public.grade_csv_import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_id uuid NOT NULL REFERENCES public.grade_csv_imports(id) ON DELETE CASCADE,
  row_number integer NOT NULL CHECK (row_number >= 2),
  student_code text NOT NULL CHECK (length(btrim(student_code)) BETWEEN 1 AND 32),
  resolved_student_id uuid REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  expected_student_revision integer,
  expected_grade_revision integer,
  action text NOT NULL CHECK (action IN ('update', 'unchanged', 'invalid')),
  incoming_scores jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code text,
  error_message text,
  UNIQUE (import_id, row_number)
);

CREATE TABLE public.thpt_grade_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grade_id uuid NOT NULL REFERENCES public.thpt_subject_grades(id) ON DELETE RESTRICT,
  student_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  term smallint NOT NULL CHECK (term IN (1, 2)),
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  revision integer NOT NULL CHECK (revision >= 1),
  action text NOT NULL CHECK (action IN ('save', 'void', 'csv_import')),
  class_id uuid NOT NULL REFERENCES public.thpt_classes(id) ON DELETE RESTRICT,
  class_code text NOT NULL CHECK (length(btrim(class_code)) BETWEEN 1 AND 32),
  teacher_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  assignment_id uuid NOT NULL REFERENCES public.teaching_assignments(id) ON DELETE RESTRICT,
  assignment_revision integer NOT NULL CHECK (assignment_revision >= 1),
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  voided_field text CHECK (
    voided_field IS NULL OR voided_field IN ('oral', 'quiz15m', 'midterm', 'final')
  ),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  before_state jsonb NOT NULL,
  after_state jsonb NOT NULL,
  import_id uuid REFERENCES public.grade_csv_imports(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, school_year, term, subject_code, revision),
  CHECK (
    (action = 'void' AND voided_field IS NOT NULL AND reason IS NOT NULL)
    OR (action <> 'void' AND voided_field IS NULL)
  )
);

CREATE INDEX thpt_grade_versions_grade_idx
  ON public.thpt_grade_versions(grade_id, revision DESC);

CREATE TABLE public.thpt_term_grade_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  term smallint NOT NULL CHECK (term IN (1, 2)),
  revision integer NOT NULL CHECK (revision >= 1),
  formula_version text NOT NULL CHECK (length(btrim(formula_version)) BETWEEN 1 AND 32),
  subjects_state jsonb NOT NULL,
  completed_subject_count smallint NOT NULL CHECK (completed_subject_count BETWEEN 0 AND 6),
  is_complete boolean NOT NULL,
  term_total_thousandths_sum integer CHECK (
    term_total_thousandths_sum IS NULL OR term_total_thousandths_sum BETWEEN 0 AND 60000
  ),
  term_total_hundredths integer CHECK (
    term_total_hundredths IS NULL OR term_total_hundredths BETWEEN 0 AND 1000
  ),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  trigger_grade_version_id uuid NOT NULL REFERENCES public.thpt_grade_versions(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, school_year, term, revision),
  CHECK (
    (
      is_complete = true
      AND completed_subject_count = 6
      AND term_total_thousandths_sum IS NOT NULL
      AND term_total_hundredths IS NOT NULL
    )
    OR (
      is_complete = false
      AND completed_subject_count < 6
      AND term_total_thousandths_sum IS NULL
      AND term_total_hundredths IS NULL
    )
  )
);

CREATE INDEX thpt_term_grade_snapshots_lookup_idx
  ON public.thpt_term_grade_snapshots(student_id, school_year, term, revision DESC);

CREATE OR REPLACE FUNCTION public.prevent_grade_history_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Grade versions and term grade snapshots are append-only'
    USING ERRCODE = '22023';
END;
$$;

CREATE TRIGGER thpt_grade_versions_immutable_trg
  BEFORE UPDATE ON public.thpt_grade_versions
  FOR EACH ROW EXECUTE FUNCTION public.prevent_grade_history_update();

CREATE TRIGGER thpt_term_grade_snapshots_immutable_trg
  BEFORE UPDATE ON public.thpt_term_grade_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.prevent_grade_history_update();

CREATE TABLE public.grade_mutation_idempotency (
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  operation text NOT NULL CHECK (operation IN ('save_grade', 'void_grade')),
  idempotency_key text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9._:-]{1,128}$'),
  class_id uuid NOT NULL REFERENCES public.thpt_classes(id) ON DELETE RESTRICT,
  term smallint NOT NULL CHECK (term IN (1, 2)),
  student_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  response_payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (actor_user_id, operation, idempotency_key)
);
`;
