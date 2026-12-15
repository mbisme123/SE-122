export const version = "018-timetables";

export const sql = `
CREATE TABLE public.timetable_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  term smallint NOT NULL CHECK (term IN (1, 2)),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  status text NOT NULL CHECK (status IN ('draft', 'published', 'archived')),
  active_days smallint[] NOT NULL CHECK (
    cardinality(active_days) BETWEEN 1 AND 6
    AND active_days <@ ARRAY[2, 3, 4, 5, 6, 7]::smallint[]
  ),
  stale_assignments boolean NOT NULL DEFAULT false,
  is_building boolean NOT NULL DEFAULT false,
  source_version_id uuid REFERENCES public.timetable_versions(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  published_at timestamptz,
  archived_by uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  CHECK (
    (status = 'draft' AND published_by IS NULL AND published_at IS NULL AND archived_by IS NULL AND archived_at IS NULL)
    OR (status = 'published' AND published_by IS NOT NULL AND published_at IS NOT NULL AND archived_by IS NULL AND archived_at IS NULL)
    OR (status = 'archived' AND published_by IS NOT NULL AND published_at IS NOT NULL AND archived_by IS NOT NULL AND archived_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX timetable_versions_one_draft_uidx
  ON public.timetable_versions(school_year, term)
  WHERE status = 'draft';

CREATE UNIQUE INDEX timetable_versions_one_published_uidx
  ON public.timetable_versions(school_year, term)
  WHERE status = 'published';

CREATE INDEX timetable_versions_lookup_idx
  ON public.timetable_versions(school_year, term, status, revision DESC);

CREATE TABLE public.timetable_periods (
  version_id uuid NOT NULL REFERENCES public.timetable_versions(id) ON DELETE CASCADE,
  shift text NOT NULL CHECK (shift IN ('AM', 'PM')),
  period smallint NOT NULL CHECK (
    (shift = 'AM' AND period BETWEEN 1 AND 5)
    OR (shift = 'PM' AND period BETWEEN 1 AND 4)
  ),
  start_minutes integer NOT NULL CHECK (start_minutes >= 0 AND start_minutes <= 1395),
  PRIMARY KEY (version_id, shift, period)
);

CREATE TABLE public.timetable_grade_slots (
  version_id uuid NOT NULL REFERENCES public.timetable_versions(id) ON DELETE CASCADE,
  grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12)),
  day smallint NOT NULL CHECK (day BETWEEN 2 AND 7),
  shift text NOT NULL CHECK (shift IN ('AM', 'PM')),
  period smallint NOT NULL CHECK (
    (shift = 'AM' AND period BETWEEN 1 AND 5)
    OR (shift = 'PM' AND period BETWEEN 1 AND 4)
  ),
  PRIMARY KEY (version_id, grade_level, day, shift, period),
  FOREIGN KEY (version_id, shift, period)
    REFERENCES public.timetable_periods(version_id, shift, period)
    ON DELETE CASCADE
);

CREATE TABLE public.timetable_quotas (
  version_id uuid NOT NULL REFERENCES public.timetable_versions(id) ON DELETE CASCADE,
  grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12)),
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  weekly_periods integer NOT NULL CHECK (weekly_periods >= 0 AND weekly_periods <= 54),
  PRIMARY KEY (version_id, grade_level, subject_code)
);

CREATE TABLE public.timetable_lessons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES public.timetable_versions(id) ON DELETE CASCADE,
  class_id uuid NOT NULL REFERENCES public.thpt_classes(id) ON DELETE RESTRICT,
  grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12)),
  day smallint NOT NULL CHECK (day BETWEEN 2 AND 7),
  shift text NOT NULL CHECK (shift IN ('AM', 'PM')),
  period smallint NOT NULL CHECK (
    (shift = 'AM' AND period BETWEEN 1 AND 5)
    OR (shift = 'PM' AND period BETWEEN 1 AND 4)
  ),
  subject_code text NOT NULL REFERENCES public.thpt_subjects(code) ON DELETE RESTRICT,
  assignment_id uuid NOT NULL REFERENCES public.teaching_assignments(id) ON DELETE RESTRICT,
  assignment_revision integer NOT NULL CHECK (assignment_revision >= 1),
  teacher_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  locked boolean NOT NULL DEFAULT false,
  FOREIGN KEY (version_id, grade_level, day, shift, period)
    REFERENCES public.timetable_grade_slots(version_id, grade_level, day, shift, period)
    ON DELETE RESTRICT,
  UNIQUE (version_id, class_id, day, shift, period),
  UNIQUE (version_id, teacher_id, day, shift, period)
);

CREATE INDEX timetable_lessons_version_teacher_idx
  ON public.timetable_lessons(version_id, teacher_id);

CREATE TABLE public.timetable_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id uuid NOT NULL REFERENCES public.timetable_versions(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  term smallint NOT NULL CHECK (term IN (1, 2)),
  actor_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (
    action IN (
      'draft_created',
      'draft_saved',
      'draft_generated',
      'draft_cloned',
      'draft_marked_stale',
      'published',
      'archived',
      'assignment_synced'
    )
  ),
  previous_revision integer CHECK (previous_revision IS NULL OR previous_revision >= 0),
  new_revision integer NOT NULL CHECK (new_revision >= 1),
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX timetable_events_version_idx
  ON public.timetable_events(version_id, created_at DESC);

CREATE INDEX timetable_events_year_term_idx
  ON public.timetable_events(school_year, term, created_at DESC);

CREATE OR REPLACE FUNCTION public.timetable_versions_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_building = true AND NEW.status <> 'published' THEN
      RAISE EXCEPTION 'Only newly inserted published versions may use is_building'
        USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'archived' THEN
    RAISE EXCEPTION 'Archived timetable versions are immutable'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.school_year IS DISTINCT FROM OLD.school_year OR NEW.term IS DISTINCT FROM OLD.term THEN
    RAISE EXCEPTION 'Cannot change school_year or term on a timetable version'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.is_building = true AND OLD.is_building = false THEN
    RAISE EXCEPTION 'Cannot transition is_building from false to true'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.status = 'published' THEN
    IF OLD.is_building = true AND NEW.is_building = false AND NEW.status = 'published' THEN
      RETURN NEW;
    END IF;
    IF OLD.is_building = false AND NEW.is_building = false AND NEW.status = 'archived' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Published timetable versions cannot be edited directly'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'published') THEN
    RAISE EXCEPTION 'Draft timetable version can only remain draft or transition to published'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER timetable_versions_guard_trg
  BEFORE INSERT OR UPDATE ON public.timetable_versions
  FOR EACH ROW EXECUTE FUNCTION public.timetable_versions_guard();

CREATE OR REPLACE FUNCTION public.timetable_versions_finish_build()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_building boolean;
BEGIN
  SELECT is_building INTO v_building
  FROM public.timetable_versions
  WHERE id = NEW.id;

  IF v_building IS TRUE THEN
    RAISE EXCEPTION 'Timetable version cannot remain in is_building=true at commit'
      USING ERRCODE = '22023';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER timetable_versions_finish_build_trg
  AFTER INSERT OR UPDATE ON public.timetable_versions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.is_building = true)
  EXECUTE FUNCTION public.timetable_versions_finish_build();

CREATE OR REPLACE FUNCTION public.timetable_child_draft_only()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_version_id uuid;
  v_status text;
  v_is_building boolean;
BEGIN
  v_version_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;

  SELECT status, is_building
    INTO v_status, v_is_building
  FROM public.timetable_versions
  WHERE id = v_version_id;

  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Timetable version not found'
      USING ERRCODE = '23503';
  END IF;

  IF v_status = 'draft' OR (v_status = 'published' AND v_is_building = true) THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  RAISE EXCEPTION 'Cannot modify child rows of a % timetable version', v_status
    USING ERRCODE = '22023';
END;
$$;

CREATE TRIGGER timetable_periods_draft_only_trg
  BEFORE INSERT OR UPDATE OR DELETE ON public.timetable_periods
  FOR EACH ROW EXECUTE FUNCTION public.timetable_child_draft_only();

CREATE TRIGGER timetable_grade_slots_draft_only_trg
  BEFORE INSERT OR UPDATE OR DELETE ON public.timetable_grade_slots
  FOR EACH ROW EXECUTE FUNCTION public.timetable_child_draft_only();

CREATE TRIGGER timetable_quotas_draft_only_trg
  BEFORE INSERT OR UPDATE OR DELETE ON public.timetable_quotas
  FOR EACH ROW EXECUTE FUNCTION public.timetable_child_draft_only();

CREATE TRIGGER timetable_lessons_draft_only_trg
  BEFORE INSERT OR UPDATE OR DELETE ON public.timetable_lessons
  FOR EACH ROW EXECUTE FUNCTION public.timetable_child_draft_only();

CREATE OR REPLACE FUNCTION public.timetable_lessons_validate()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  v_school_year text;
  v_class_year text;
  v_class_grade smallint;
  v_class_managed boolean;
  v_class_pool boolean;
  v_class_active boolean;
  v_asg_year text;
  v_asg_class uuid;
  v_asg_subject text;
  v_asg_teacher uuid;
  v_asg_legacy boolean;
BEGIN
  SELECT school_year INTO v_school_year
  FROM public.timetable_versions
  WHERE id = NEW.version_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Timetable version not found'
      USING ERRCODE = '23503';
  END IF;

  SELECT c.school_year, c.grade_level, c.roster_managed, c.is_unassigned_pool, c.active
    INTO v_class_year, v_class_grade, v_class_managed, v_class_pool, v_class_active
  FROM public.thpt_classes c
  WHERE c.id = NEW.class_id;

  IF NOT FOUND
    OR v_class_year <> v_school_year
    OR v_class_grade <> NEW.grade_level
    OR NOT v_class_managed
    OR v_class_pool
    OR NOT v_class_active
  THEN
    RAISE EXCEPTION 'Timetable lesson class must be an active managed class matching school_year and grade_level'
      USING ERRCODE = '22023';
  END IF;

  SELECT ta.school_year, ta.class_id, ta.subject_code, ta.teacher_id, ta.is_legacy
    INTO v_asg_year, v_asg_class, v_asg_subject, v_asg_teacher, v_asg_legacy
  FROM public.teaching_assignments ta
  WHERE ta.id = NEW.assignment_id;

  IF NOT FOUND
    OR v_asg_legacy = true
    OR v_asg_year <> v_school_year
    OR v_asg_class <> NEW.class_id
    OR v_asg_subject <> NEW.subject_code
    OR v_asg_teacher <> NEW.teacher_id
  THEN
    RAISE EXCEPTION 'Timetable lesson assignment must be an active per-class assignment matching class, subject, and teacher'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER timetable_lessons_validate_trg
  BEFORE INSERT OR UPDATE ON public.timetable_lessons
  FOR EACH ROW EXECUTE FUNCTION public.timetable_lessons_validate();

CREATE OR REPLACE FUNCTION public.timetable_events_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'timetable_events is append-only'
    USING ERRCODE = '22023';
END;
$$;

CREATE TRIGGER timetable_events_immutable_trg
  BEFORE UPDATE ON public.timetable_events
  FOR EACH ROW EXECUTE FUNCTION public.timetable_events_immutable();
`;
