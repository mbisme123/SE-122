export const version = "004-academic-thpt";
export const sql = `
CREATE OR REPLACE FUNCTION public.thpt_school_year_valid(y text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT y IS NOT NULL
    AND y ~ '^\\d{4}-\\d{4}$'
    AND substring(y, 6, 4)::integer = substring(y, 1, 4)::integer + 1;
$$;

CREATE OR REPLACE FUNCTION public.thpt_grades_valid(g smallint[])
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT g IS NOT NULL
    AND array_ndims(g) = 1
    AND cardinality(g) BETWEEN 1 AND 2
    AND array_position(g, NULL) IS NULL
    AND (g <@ ARRAY[10, 11]::smallint[])
    AND (cardinality(g) = 1 OR g[1] <> g[2]);
$$;

CREATE OR REPLACE FUNCTION public.thpt_corpus_sources_valid(s text[])
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT s IS NOT NULL
    AND array_ndims(s) = 1
    AND cardinality(s) >= 1
    AND array_position(s, NULL) IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM unnest(s) AS elem
      WHERE length(btrim(elem)) = 0
    )
    AND (SELECT count(DISTINCT elem) FROM unnest(s) AS elem) = cardinality(s);
$$;

CREATE TABLE public.thpt_students (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_code text NOT NULL UNIQUE CHECK (
    length(student_code) BETWEEN 1 AND 32
    AND student_code = btrim(student_code)
  ),
  full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 200),
  grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12)),
  class_name text NOT NULL CHECK (length(btrim(class_name)) BETWEEN 1 AND 32),
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  status text NOT NULL CHECK (status IN ('active', 'archived')),
  user_id uuid UNIQUE REFERENCES public.users(id) ON DELETE RESTRICT,
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.thpt_academic_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  school_year text NOT NULL CHECK (public.thpt_school_year_valid(school_year)),
  grade_level smallint NOT NULL CHECK (grade_level IN (10, 11, 12)),
  version integer NOT NULL CHECK (version >= 1),
  as_of timestamptz NOT NULL,
  phase text NOT NULL CHECK (phase IN ('end_of_year', 'after_reassessment_and_summer')),
  learning_rating text CHECK (learning_rating IS NULL OR learning_rating IN ('tot', 'kha', 'dat', 'chua_dat')),
  conduct_rating text CHECK (conduct_rating IS NULL OR conduct_rating IN ('tot', 'kha', 'dat', 'chua_dat')),
  absences integer CHECK (absences IS NULL OR (absences >= 0 AND absences <= 365)),
  snapshot_complete boolean NOT NULL DEFAULT false,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (student_id, school_year, version)
);

CREATE INDEX thpt_academic_snapshots_lookup_idx
  ON public.thpt_academic_snapshots(student_id, school_year, as_of DESC, version DESC);

CREATE TABLE public.thpt_rule_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_code text NOT NULL CHECK (length(btrim(rule_set_code)) BETWEEN 1 AND 64),
  version integer NOT NULL CHECK (version >= 1),
  applicable_grades smallint[] NOT NULL CHECK (public.thpt_grades_valid(applicable_grades)),
  effective_from timestamptz NOT NULL,
  effective_to timestamptz,
  max_absences integer NOT NULL CHECK (max_absences > 0),
  min_learning_rating text NOT NULL CHECK (min_learning_rating = 'dat'),
  min_conduct_rating text NOT NULL CHECK (min_conduct_rating = 'dat'),
  requires_staff_review boolean NOT NULL DEFAULT false,
  corpus_source_ids text[] NOT NULL CHECK (public.thpt_corpus_sources_valid(corpus_source_ids)),
  verified_by text NOT NULL CHECK (length(btrim(verified_by)) BETWEEN 1 AND 120),
  verified_at timestamptz NOT NULL,
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rule_set_code, version),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);

CREATE INDEX thpt_rule_versions_effective_idx
  ON public.thpt_rule_versions(effective_from, effective_to);
`;
