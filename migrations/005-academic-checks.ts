export const version = "005-academic-checks";
export const sql = `
CREATE OR REPLACE FUNCTION public.thpt_conditions_valid(c jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT c IS NOT NULL
    AND jsonb_typeof(c) = 'array'
    AND jsonb_array_length(c) = 3
    AND jsonb_typeof(c->0) = 'object'
    AND jsonb_typeof(c->1) = 'object'
    AND jsonb_typeof(c->2) = 'object'
    AND (c->0) ?& ARRAY['code', 'title', 'status', 'observedValue', 'requiredValue', 'sourceIds']
    AND (c->1) ?& ARRAY['code', 'title', 'status', 'observedValue', 'requiredValue', 'sourceIds']
    AND (c->2) ?& ARRAY['code', 'title', 'status', 'observedValue', 'requiredValue', 'sourceIds']
    AND (c->0)->>'code' = 'THPT-LEARNING'
    AND (c->1)->>'code' = 'THPT-CONDUCT'
    AND (c->2)->>'code' = 'THPT-ABSENCES'
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(c) AS elem
      WHERE jsonb_typeof(elem->'title') <> 'string'
        OR length(btrim(elem->>'title')) = 0
        OR jsonb_typeof(elem->'status') <> 'string'
        OR (elem->>'status') NOT IN ('met', 'not_met', 'insufficient_data')
        OR jsonb_typeof(elem->'sourceIds') <> 'array'
        OR EXISTS (
          SELECT 1 FROM jsonb_array_elements(elem->'sourceIds') AS src
          WHERE jsonb_typeof(src) <> 'string'
            OR length(btrim(src #>> '{}')) = 0
        )
    )
    AND (
      jsonb_typeof((c->0)->'observedValue') = 'null'
      OR (
        jsonb_typeof((c->0)->'observedValue') = 'string'
        AND ((c->0)->>'observedValue') IN ('tot', 'kha', 'dat', 'chua_dat')
      )
    )
    AND (
      jsonb_typeof((c->0)->'requiredValue') = 'null'
      OR (
        jsonb_typeof((c->0)->'requiredValue') = 'string'
        AND ((c->0)->>'requiredValue') = 'dat'
      )
    )
    AND (
      jsonb_typeof((c->1)->'observedValue') = 'null'
      OR (
        jsonb_typeof((c->1)->'observedValue') = 'string'
        AND ((c->1)->>'observedValue') IN ('tot', 'kha', 'dat', 'chua_dat')
      )
    )
    AND (
      jsonb_typeof((c->1)->'requiredValue') = 'null'
      OR (
        jsonb_typeof((c->1)->'requiredValue') = 'string'
        AND ((c->1)->>'requiredValue') = 'dat'
      )
    )
    AND (
      jsonb_typeof((c->2)->'observedValue') = 'null'
      OR CASE
        WHEN jsonb_typeof((c->2)->'observedValue') = 'number'
          AND ((c->2)->>'observedValue') ~ '^\\d{1,3}$'
        THEN ((c->2)->>'observedValue')::integer BETWEEN 0 AND 365
        ELSE false
      END
    )
    AND (
      jsonb_typeof((c->2)->'requiredValue') = 'null'
      OR CASE
        WHEN jsonb_typeof((c->2)->'requiredValue') = 'number'
          AND ((c->2)->>'requiredValue') ~ '^\\d{1,10}$'
        THEN ((c->2)->>'requiredValue')::bigint BETWEEN 1 AND 2147483647
        ELSE false
      END
    );
$$;

CREATE TABLE public.thpt_academic_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  student_id uuid REFERENCES public.thpt_students(id) ON DELETE RESTRICT,
  profile_version_id uuid REFERENCES public.thpt_academic_snapshots(id) ON DELETE RESTRICT,
  profile_version integer CHECK (profile_version IS NULL OR profile_version >= 1),
  profile_as_of timestamptz,
  profile_checksum text CHECK (profile_checksum IS NULL OR profile_checksum ~ '^[0-9a-f]{64}$'),
  rule_version_id uuid REFERENCES public.thpt_rule_versions(id) ON DELETE RESTRICT,
  rule_set_code text CHECK (rule_set_code IS NULL OR (length(btrim(rule_set_code)) BETWEEN 1 AND 64)),
  rule_version integer CHECK (rule_version IS NULL OR rule_version >= 1),
  rule_checksum text CHECK (rule_checksum IS NULL OR rule_checksum ~ '^[0-9a-f]{64}$'),
  school_year text CHECK (school_year IS NULL OR public.thpt_school_year_valid(school_year)),
  config_key text NOT NULL CHECK (length(btrim(config_key)) BETWEEN 1 AND 255),
  reference_at timestamptz NOT NULL,
  checked_at timestamptz NOT NULL,
  overall_status text NOT NULL CHECK (overall_status IN ('met', 'not_met', 'insufficient_data')),
  requires_staff_review boolean NOT NULL,
  reason text NOT NULL CHECK (
    reason IN (
      'conditions_met',
      'condition_not_met',
      'missing_input',
      'snapshot_incomplete',
      'student_archived',
      'out_of_scope',
      'no_snapshot',
      'no_rule',
      'ambiguous_rule',
      'staff_review_required',
      'no_profile'
    )
  ),
  conditions jsonb NOT NULL CHECK (public.thpt_conditions_valid(conditions)),
  corpus_source_ids text[] NOT NULL,
  explanation text NOT NULL CHECK (length(btrim(explanation)) > 0 AND char_length(explanation) <= 4000),
  explanation_mode text NOT NULL CHECK (explanation_mode IN ('ai', 'template_fallback')),
  explanation_model_id text CHECK (explanation_model_id IS NULL OR (length(btrim(explanation_model_id)) BETWEEN 1 AND 255)),
  input_tokens integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  latency_ms integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  ai_warning text CHECK (
    ai_warning IS NULL OR ai_warning IN (
      'AI_EXPLANATION_UNAVAILABLE',
      'AI_EXPLANATION_BLOCKED',
      'AI_EXPLANATION_INCONSISTENT'
    )
  ),
  CHECK (
    (student_id IS NULL AND school_year IS NULL AND reason = 'no_profile')
    OR
    (student_id IS NOT NULL AND school_year IS NOT NULL AND reason <> 'no_profile')
  ),
  CHECK (
    (
      profile_version_id IS NULL
      AND profile_version IS NULL
      AND profile_as_of IS NULL
      AND profile_checksum IS NULL
      AND reason IN ('no_profile', 'student_archived', 'out_of_scope', 'no_snapshot')
    )
    OR
    (
      student_id IS NOT NULL
      AND profile_version_id IS NOT NULL
      AND profile_version IS NOT NULL
      AND profile_as_of IS NOT NULL
      AND profile_checksum IS NOT NULL
      AND reason NOT IN ('no_profile', 'no_snapshot')
    )
  ),
  CHECK (
    (
      rule_version_id IS NULL
      AND rule_set_code IS NULL
      AND rule_version IS NULL
      AND rule_checksum IS NULL
      AND reason IN ('no_profile', 'student_archived', 'out_of_scope', 'no_snapshot', 'ambiguous_rule', 'no_rule')
    )
    OR
    (
      student_id IS NOT NULL
      AND rule_version_id IS NOT NULL
      AND rule_set_code IS NOT NULL
      AND rule_version IS NOT NULL
      AND rule_checksum IS NOT NULL
      AND reason NOT IN ('no_profile', 'out_of_scope', 'ambiguous_rule', 'no_rule')
    )
  ),
  CHECK (
    (overall_status = 'met' AND requires_staff_review = false AND reason = 'conditions_met')
    OR
    (overall_status = 'not_met' AND requires_staff_review = false AND reason = 'condition_not_met')
    OR
    (overall_status = 'insufficient_data' AND requires_staff_review = true AND reason = 'staff_review_required')
    OR
    (
      overall_status = 'insufficient_data'
      AND requires_staff_review = false
      AND reason IN (
        'no_profile',
        'student_archived',
        'out_of_scope',
        'no_snapshot',
        'ambiguous_rule',
        'no_rule',
        'snapshot_incomplete',
        'missing_input'
      )
    )
  ),
  CHECK (
    (reason IN ('no_profile', 'ambiguous_rule', 'no_rule') AND corpus_source_ids = '{}'::text[])
    OR
    (reason NOT IN ('no_profile', 'ambiguous_rule', 'no_rule') AND public.thpt_corpus_sources_valid(corpus_source_ids))
  ),
  CHECK (
    (
      explanation_mode = 'ai'
      AND explanation_model_id IS NOT NULL
      AND input_tokens IS NOT NULL
      AND output_tokens IS NOT NULL
      AND latency_ms IS NOT NULL
      AND ai_warning IS NULL
    )
    OR
    (
      explanation_mode = 'template_fallback'
      AND explanation_model_id IS NULL
      AND input_tokens IS NULL
      AND output_tokens IS NULL
    )
  )
);

CREATE INDEX thpt_academic_checks_user_checked_idx
  ON public.thpt_academic_checks(user_id, checked_at DESC, id DESC);
CREATE INDEX thpt_academic_checks_student_idx
  ON public.thpt_academic_checks(student_id);
CREATE INDEX thpt_academic_checks_profile_version_idx
  ON public.thpt_academic_checks(profile_version_id);
CREATE INDEX thpt_academic_checks_rule_version_idx
  ON public.thpt_academic_checks(rule_version_id);

CREATE OR REPLACE FUNCTION public.thpt_academic_checks_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.student_id IS DISTINCT FROM OLD.student_id
      OR NEW.profile_version_id IS DISTINCT FROM OLD.profile_version_id
      OR NEW.profile_version IS DISTINCT FROM OLD.profile_version
      OR NEW.profile_as_of IS DISTINCT FROM OLD.profile_as_of
      OR NEW.profile_checksum IS DISTINCT FROM OLD.profile_checksum
      OR NEW.rule_version_id IS DISTINCT FROM OLD.rule_version_id
      OR NEW.rule_set_code IS DISTINCT FROM OLD.rule_set_code
      OR NEW.rule_version IS DISTINCT FROM OLD.rule_version
      OR NEW.rule_checksum IS DISTINCT FROM OLD.rule_checksum
      OR NEW.school_year IS DISTINCT FROM OLD.school_year
      OR NEW.config_key IS DISTINCT FROM OLD.config_key
      OR NEW.reference_at IS DISTINCT FROM OLD.reference_at
      OR NEW.checked_at IS DISTINCT FROM OLD.checked_at
      OR NEW.overall_status IS DISTINCT FROM OLD.overall_status
      OR NEW.requires_staff_review IS DISTINCT FROM OLD.requires_staff_review
      OR NEW.reason IS DISTINCT FROM OLD.reason
      OR NEW.conditions IS DISTINCT FROM OLD.conditions
      OR NEW.corpus_source_ids IS DISTINCT FROM OLD.corpus_source_ids
    THEN
      RAISE EXCEPTION 'Deterministic academic check fields are immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.student_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.thpt_students s
      WHERE s.id = NEW.student_id
        AND s.user_id = NEW.user_id
    ) THEN
      RAISE EXCEPTION 'Academic check student_id does not belong to user_id';
    END IF;
  END IF;

  IF NEW.profile_version_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.thpt_academic_snapshots p
      WHERE p.id = NEW.profile_version_id
        AND p.student_id = NEW.student_id
        AND p.school_year = NEW.school_year
        AND p.version = NEW.profile_version
        AND p.as_of = NEW.profile_as_of
        AND p.checksum = NEW.profile_checksum
    ) THEN
      RAISE EXCEPTION 'Academic check profile_version_id metadata mismatch';
    END IF;
  END IF;

  IF NEW.rule_version_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.thpt_rule_versions r
      WHERE r.id = NEW.rule_version_id
        AND r.rule_set_code = NEW.rule_set_code
        AND r.version = NEW.rule_version
        AND r.checksum = NEW.rule_checksum
    ) THEN
      RAISE EXCEPTION 'Academic check rule_version_id metadata mismatch';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER thpt_academic_checks_guard_trigger
  BEFORE INSERT OR UPDATE ON public.thpt_academic_checks
  FOR EACH ROW
  EXECUTE FUNCTION public.thpt_academic_checks_guard();

CREATE TABLE public.thpt_academic_check_citations (
  check_id uuid NOT NULL REFERENCES public.thpt_academic_checks(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  chunk_id uuid NOT NULL REFERENCES public.chunks(id) ON DELETE RESTRICT,
  PRIMARY KEY (check_id, ordinal),
  UNIQUE (check_id, chunk_id)
);

CREATE INDEX thpt_academic_check_citations_chunk_idx
  ON public.thpt_academic_check_citations(chunk_id);
`;
