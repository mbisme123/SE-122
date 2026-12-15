export const version = "017-class-teaching-assignments";

export const sql = `
ALTER TABLE public.teaching_assignments
  ADD COLUMN class_id uuid REFERENCES public.thpt_classes(id) ON DELETE RESTRICT,
  ADD COLUMN is_legacy boolean NOT NULL DEFAULT false,
  ADD COLUMN migrated_from_assignment_id uuid REFERENCES public.teaching_assignments(id) ON DELETE RESTRICT;

ALTER TABLE public.teaching_assignment_logs
  ADD COLUMN class_id uuid REFERENCES public.thpt_classes(id) ON DELETE RESTRICT;

UPDATE public.teaching_assignments
   SET is_legacy = true
 WHERE class_id IS NULL;

ALTER TABLE public.teaching_assignments
  DROP CONSTRAINT IF EXISTS teaching_assignments_school_year_subject_code_key,
  DROP CONSTRAINT IF EXISTS teaching_assignments_school_year_teacher_id_key;

ALTER TABLE public.teaching_assignments
  ADD CONSTRAINT teaching_assignments_legacy_class_check CHECK (
    (is_legacy = true AND class_id IS NULL)
    OR (is_legacy = false AND class_id IS NOT NULL)
  );

CREATE UNIQUE INDEX teaching_assignments_active_year_class_subject_uidx
  ON public.teaching_assignments(school_year, class_id, subject_code)
  WHERE is_legacy = false;

CREATE INDEX teaching_assignments_active_teacher_year_idx
  ON public.teaching_assignments(teacher_id, school_year)
  WHERE is_legacy = false;

CREATE INDEX teaching_assignments_active_class_year_idx
  ON public.teaching_assignments(class_id, school_year)
  WHERE is_legacy = false;

INSERT INTO public.teaching_assignments (
  school_year,
  class_id,
  subject_code,
  teacher_id,
  revision,
  assigned_by,
  assigned_at,
  is_legacy,
  migrated_from_assignment_id
)
SELECT
  old_ta.school_year,
  c.id,
  old_ta.subject_code,
  old_ta.teacher_id,
  1,
  old_ta.assigned_by,
  old_ta.assigned_at,
  false,
  old_ta.id
FROM public.teaching_assignments old_ta
JOIN public.thpt_students t
  ON t.id = old_ta.teacher_id
 AND t.status = 'active'
 AND t.teacher_qualification IS NOT NULL
 AND t.teacher_subject IS NOT NULL
JOIN public.thpt_classes c
  ON c.school_year = old_ta.school_year
 AND c.roster_managed = true
 AND c.is_unassigned_pool = false
 AND c.active = true
 AND c.class_code IN ('10A1', '10A2', '11A1', '11A2', '12A1', '12A2')
WHERE old_ta.is_legacy = true
  AND NOT EXISTS (
    SELECT 1
    FROM public.teaching_assignments cur
    WHERE cur.school_year = old_ta.school_year
      AND cur.class_id = c.id
      AND cur.subject_code = old_ta.subject_code
      AND cur.is_legacy = false
  );

UPDATE public.grade_csv_imports
   SET status = 'expired'
 WHERE status = 'preview'
   AND assignment_id IN (
     SELECT id FROM public.teaching_assignments WHERE is_legacy = true
   );

CREATE OR REPLACE FUNCTION public.teaching_assignments_validate()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_status text;
  v_qualification text;
  v_subject text;
  v_class_year text;
  v_class_managed boolean;
  v_class_pool boolean;
  v_class_active boolean;
  v_other_subject text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.is_legacy = true THEN
      RAISE EXCEPTION 'Legacy teaching assignments are read-only'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.is_legacy <> OLD.is_legacy THEN
      RAISE EXCEPTION 'Cannot change is_legacy flag on teaching_assignments'
        USING ERRCODE = '22023';
    END IF;
    IF NEW.class_id IS DISTINCT FROM OLD.class_id OR NEW.school_year IS DISTINCT FROM OLD.school_year THEN
      RAISE EXCEPTION 'Cannot move an existing teaching assignment to another class or school year'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NEW.is_legacy = true THEN
    RAISE EXCEPTION 'New legacy teaching assignments cannot be created'
      USING ERRCODE = '22023';
  END IF;

  SELECT c.school_year, c.roster_managed, c.is_unassigned_pool, c.active
    INTO v_class_year, v_class_managed, v_class_pool, v_class_active
  FROM public.thpt_classes c
  WHERE c.id = NEW.class_id;

  IF NOT FOUND
    OR v_class_year <> NEW.school_year
    OR NOT v_class_managed
    OR v_class_pool
    OR NOT v_class_active
  THEN
    RAISE EXCEPTION 'teaching_assignments requires an active roster_managed class matching school_year'
      USING ERRCODE = '22023';
  END IF;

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

  SELECT ta.subject_code
    INTO v_other_subject
  FROM public.teaching_assignments ta
  WHERE ta.school_year = NEW.school_year
    AND ta.teacher_id = NEW.teacher_id
    AND ta.subject_code <> NEW.subject_code
    AND ta.is_legacy = false
    AND ta.id <> NEW.id
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Teacher is already assigned to another subject (%) in school_year %', v_other_subject, NEW.school_year
      USING ERRCODE = '23505';
  END IF;

  RETURN NEW;
END;
$$;
`;
