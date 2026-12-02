export const version = "006-tickets";
export const sql = `
CREATE TABLE public.advisory_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  assigned_staff_id uuid REFERENCES public.users(id) ON DELETE RESTRICT,
  title text NOT NULL CHECK (length(btrim(title)) > 0 AND char_length(title) <= 200),
  body text NOT NULL CHECK (length(btrim(body)) > 0 AND char_length(body) <= 8000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'answered', 'closed')),
  draft_mode text NOT NULL CHECK (draft_mode IN ('manual', 'ai_assisted')),
  config_key text CHECK (config_key IS NULL OR (length(btrim(config_key)) BETWEEN 1 AND 255)),
  ai_model_id text CHECK (ai_model_id IS NULL OR (length(btrim(ai_model_id)) BETWEEN 1 AND 255)),
  ai_input_tokens integer CHECK (ai_input_tokens IS NULL OR ai_input_tokens >= 0),
  ai_output_tokens integer CHECK (ai_output_tokens IS NULL OR ai_output_tokens >= 0),
  ai_latency_ms integer CHECK (ai_latency_ms IS NULL OR ai_latency_ms >= 0),
  submitted_content_sha256 text CHECK (submitted_content_sha256 IS NULL OR submitted_content_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL CHECK (updated_at >= created_at),
  submitted_at timestamptz,
  answered_at timestamptz,
  closed_at timestamptz,
  CHECK (assigned_staff_id IS NULL OR assigned_staff_id <> owner_id),
  CHECK (
    (
      status = 'draft'
      AND assigned_staff_id IS NULL
      AND submitted_content_sha256 IS NULL
      AND submitted_at IS NULL
      AND answered_at IS NULL
      AND closed_at IS NULL
    )
    OR (
      status = 'submitted'
      AND assigned_staff_id IS NOT NULL
      AND submitted_content_sha256 IS NOT NULL
      AND submitted_at IS NOT NULL
      AND submitted_at >= created_at
      AND updated_at >= submitted_at
      AND answered_at IS NULL
      AND closed_at IS NULL
    )
    OR (
      status = 'answered'
      AND assigned_staff_id IS NOT NULL
      AND submitted_content_sha256 IS NOT NULL
      AND submitted_at IS NOT NULL
      AND submitted_at >= created_at
      AND answered_at IS NOT NULL
      AND answered_at >= submitted_at
      AND updated_at >= answered_at
      AND closed_at IS NULL
    )
    OR (
      status = 'closed'
      AND assigned_staff_id IS NOT NULL
      AND submitted_content_sha256 IS NOT NULL
      AND submitted_at IS NOT NULL
      AND submitted_at >= created_at
      AND answered_at IS NOT NULL
      AND answered_at >= submitted_at
      AND closed_at IS NOT NULL
      AND closed_at >= answered_at
      AND updated_at >= closed_at
    )
  ),
  CHECK (
    (
      draft_mode = 'manual'
      AND config_key IS NULL
      AND ai_model_id IS NULL
      AND ai_input_tokens IS NULL
      AND ai_output_tokens IS NULL
      AND ai_latency_ms IS NULL
    )
    OR (
      draft_mode = 'ai_assisted'
      AND config_key IS NOT NULL
      AND ai_model_id IS NOT NULL
      AND ai_input_tokens IS NOT NULL
      AND ai_output_tokens IS NOT NULL
      AND ai_latency_ms IS NOT NULL
    )
  )
);

CREATE INDEX advisory_tickets_owner_updated_idx
  ON public.advisory_tickets(owner_id, updated_at DESC, id DESC);
CREATE INDEX advisory_tickets_owner_status_updated_idx
  ON public.advisory_tickets(owner_id, status, updated_at DESC, id DESC);
CREATE INDEX advisory_tickets_staff_submitted_idx
  ON public.advisory_tickets(assigned_staff_id, submitted_at DESC, id DESC)
  WHERE assigned_staff_id IS NOT NULL;

CREATE TABLE public.advisory_ticket_sources (
  ticket_id uuid NOT NULL REFERENCES public.advisory_tickets(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 6),
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY (ticket_id, ordinal),
  UNIQUE (ticket_id, document_version_id)
);

CREATE INDEX advisory_ticket_sources_version_idx
  ON public.advisory_ticket_sources(document_version_id);

CREATE TABLE public.advisory_ticket_dependencies (
  ticket_id uuid NOT NULL REFERENCES public.advisory_tickets(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY (ticket_id, document_version_id)
);

CREATE INDEX advisory_ticket_dependencies_version_idx
  ON public.advisory_ticket_dependencies(document_version_id);

CREATE TABLE public.ticket_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.advisory_tickets(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('draft_created', 'draft_updated', 'submitted', 'answered', 'closed')),
  content text,
  ticket_revision integer NOT NULL CHECK (ticket_revision >= 1),
  idempotency_key text CHECK (idempotency_key IS NULL OR (length(btrim(idempotency_key)) BETWEEN 1 AND 128)),
  request_sha256 text CHECK (request_sha256 IS NULL OR request_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  CHECK (
    (
      action IN ('draft_created', 'draft_updated')
      AND content IS NULL
      AND idempotency_key IS NULL
      AND request_sha256 IS NULL
    )
    OR (
      action = 'submitted'
      AND content IS NOT NULL
      AND length(btrim(content)) > 0
      AND char_length(content) <= 16000
      AND idempotency_key IS NOT NULL
      AND request_sha256 IS NOT NULL
    )
    OR (
      action = 'answered'
      AND content IS NOT NULL
      AND length(btrim(content)) > 0
      AND char_length(content) <= 8000
      AND idempotency_key IS NOT NULL
      AND request_sha256 IS NOT NULL
    )
    OR (
      action = 'closed'
      AND content IS NULL
      AND idempotency_key IS NOT NULL
      AND request_sha256 IS NOT NULL
    )
  )
);

CREATE UNIQUE INDEX ticket_events_idempotency_idx
  ON public.ticket_events(actor_id, action, ticket_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX ticket_events_one_draft_created_idx
  ON public.ticket_events(ticket_id) WHERE action = 'draft_created';
CREATE UNIQUE INDEX ticket_events_one_submitted_idx
  ON public.ticket_events(ticket_id) WHERE action = 'submitted';
CREATE UNIQUE INDEX ticket_events_one_answered_idx
  ON public.ticket_events(ticket_id) WHERE action = 'answered';
CREATE UNIQUE INDEX ticket_events_one_closed_idx
  ON public.ticket_events(ticket_id) WHERE action = 'closed';
CREATE INDEX ticket_events_ticket_created_idx
  ON public.ticket_events(ticket_id, created_at ASC, id ASC);

CREATE TABLE public.ticket_event_sources (
  event_id uuid NOT NULL REFERENCES public.ticket_events(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 6),
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY (event_id, ordinal),
  UNIQUE (event_id, document_version_id)
);

CREATE INDEX ticket_event_sources_version_idx
  ON public.ticket_event_sources(document_version_id);

CREATE OR REPLACE FUNCTION public.advisory_tickets_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft'
      OR NEW.revision <> 1
      OR NEW.assigned_staff_id IS NOT NULL
      OR NEW.submitted_content_sha256 IS NOT NULL
      OR NEW.submitted_at IS NOT NULL
      OR NEW.answered_at IS NOT NULL
      OR NEW.closed_at IS NOT NULL
      OR NEW.updated_at <> NEW.created_at
    THEN
      RAISE EXCEPTION 'New advisory tickets must start as revision 1 draft';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = NEW.owner_id
        AND u.role = 'student'
        AND u.active = true
    ) THEN
      RAISE EXCEPTION 'Advisory ticket owner must be an active student';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.owner_id IS DISTINCT FROM OLD.owner_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.draft_mode IS DISTINCT FROM OLD.draft_mode
    OR NEW.config_key IS DISTINCT FROM OLD.config_key
    OR NEW.ai_model_id IS DISTINCT FROM OLD.ai_model_id
    OR NEW.ai_input_tokens IS DISTINCT FROM OLD.ai_input_tokens
    OR NEW.ai_output_tokens IS DISTINCT FROM OLD.ai_output_tokens
    OR NEW.ai_latency_ms IS DISTINCT FROM OLD.ai_latency_ms
  THEN
    RAISE EXCEPTION 'Immutable advisory ticket fields cannot be changed';
  END IF;

  IF NEW.updated_at < OLD.updated_at THEN
    RAISE EXCEPTION 'Advisory ticket updated_at cannot move backwards';
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Advisory ticket revision must increment by 1';
  END IF;

  IF OLD.status = 'closed' THEN
    RAISE EXCEPTION 'Closed advisory tickets cannot be modified';
  ELSIF OLD.status = 'draft' AND NEW.status = 'draft' THEN
    RETURN NEW;
  ELSIF OLD.status = 'draft' AND NEW.status = 'submitted' THEN
    IF NEW.title IS DISTINCT FROM OLD.title
      OR NEW.body IS DISTINCT FROM OLD.body
    THEN
      RAISE EXCEPTION 'Draft content cannot change during submission transition';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = NEW.assigned_staff_id
        AND u.role = 'staff'
        AND u.active = true
    ) THEN
      RAISE EXCEPTION 'Assigned staff must be an active staff user';
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'submitted' AND NEW.status = 'answered' THEN
    IF NEW.title IS DISTINCT FROM OLD.title
      OR NEW.body IS DISTINCT FROM OLD.body
      OR NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
      OR NEW.submitted_content_sha256 IS DISTINCT FROM OLD.submitted_content_sha256
      OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    THEN
      RAISE EXCEPTION 'Submitted ticket fields are immutable on answer';
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'answered' AND NEW.status = 'closed' THEN
    IF NEW.title IS DISTINCT FROM OLD.title
      OR NEW.body IS DISTINCT FROM OLD.body
      OR NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
      OR NEW.submitted_content_sha256 IS DISTINCT FROM OLD.submitted_content_sha256
      OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
      OR NEW.answered_at IS DISTINCT FROM OLD.answered_at
    THEN
      RAISE EXCEPTION 'Answered ticket fields are immutable on close';
    END IF;
    RETURN NEW;
  ELSE
    RAISE EXCEPTION 'Illegal advisory ticket status transition';
  END IF;
END;
$$;

CREATE TRIGGER advisory_tickets_guard_trigger
  BEFORE INSERT OR UPDATE ON public.advisory_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.advisory_tickets_guard();

CREATE OR REPLACE FUNCTION public.advisory_ticket_sources_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_database() = 'doan2_identity_test'
      AND current_user <> 'doan2_app'
      AND current_setting('doan2.allow_test_cleanup', true) = 'on'
    THEN
      RETURN OLD;
    END IF;
    SELECT status INTO parent_status
    FROM public.advisory_tickets
    WHERE id = OLD.ticket_id
    FOR UPDATE;
    IF parent_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'Ticket sources can only be deleted while ticket is draft';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.ticket_id IS DISTINCT FROM OLD.ticket_id THEN
      RAISE EXCEPTION 'Cannot move ticket source to another ticket';
    END IF;
  END IF;

  SELECT status INTO parent_status
  FROM public.advisory_tickets
  WHERE id = NEW.ticket_id
  FOR UPDATE;
  IF parent_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'Ticket sources can only be modified while ticket is draft';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER advisory_ticket_sources_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.advisory_ticket_sources
  FOR EACH ROW
  EXECUTE FUNCTION public.advisory_ticket_sources_guard();

CREATE OR REPLACE FUNCTION public.advisory_ticket_dependencies_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_database() = 'doan2_identity_test'
      AND current_user <> 'doan2_app'
      AND current_setting('doan2.allow_test_cleanup', true) = 'on'
    THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket dependencies are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket dependencies are immutable';
  END IF;

  SELECT status, revision, draft_mode INTO parent_row
  FROM public.advisory_tickets
  WHERE id = NEW.ticket_id
  FOR UPDATE;
  IF NOT FOUND
    OR parent_row.status <> 'draft'
    OR parent_row.revision <> 1
    OR parent_row.draft_mode <> 'ai_assisted'
  THEN
    RAISE EXCEPTION 'Ticket dependencies can only be inserted for initial AI-assisted draft';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER advisory_ticket_dependencies_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.advisory_ticket_dependencies
  FOR EACH ROW
  EXECUTE FUNCTION public.advisory_ticket_dependencies_guard();

CREATE OR REPLACE FUNCTION public.ticket_events_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_database() = 'doan2_identity_test'
      AND current_user <> 'doan2_app'
      AND current_setting('doan2.allow_test_cleanup', true) = 'on'
    THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket events are append-only';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket events are append-only';
  END IF;

  SELECT owner_id, assigned_staff_id, status, revision INTO parent_row
  FROM public.advisory_tickets
  WHERE id = NEW.ticket_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket event parent not found';
  END IF;
  IF NEW.ticket_revision <> parent_row.revision THEN
    RAISE EXCEPTION 'Ticket event revision mismatch';
  END IF;

  IF NEW.action = 'draft_created' THEN
    IF parent_row.status <> 'draft'
      OR parent_row.revision <> 1
      OR NEW.actor_id IS DISTINCT FROM parent_row.owner_id
    THEN
      RAISE EXCEPTION 'Invalid draft_created ticket event';
    END IF;
  ELSIF NEW.action = 'draft_updated' THEN
    IF parent_row.status <> 'draft'
      OR parent_row.revision < 2
      OR NEW.actor_id IS DISTINCT FROM parent_row.owner_id
    THEN
      RAISE EXCEPTION 'Invalid draft_updated ticket event';
    END IF;
  ELSIF NEW.action = 'submitted' THEN
    IF parent_row.status <> 'submitted'
      OR NEW.actor_id IS DISTINCT FROM parent_row.owner_id
    THEN
      RAISE EXCEPTION 'Invalid submitted ticket event';
    END IF;
  ELSIF NEW.action = 'answered' THEN
    IF parent_row.status <> 'answered'
      OR NEW.actor_id IS DISTINCT FROM parent_row.assigned_staff_id
    THEN
      RAISE EXCEPTION 'Invalid answered ticket event';
    END IF;
  ELSIF NEW.action = 'closed' THEN
    IF parent_row.status <> 'closed'
      OR NEW.actor_id IS DISTINCT FROM parent_row.owner_id
    THEN
      RAISE EXCEPTION 'Invalid closed ticket event';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown ticket event action';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_events_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.ticket_events
  FOR EACH ROW
  EXECUTE FUNCTION public.ticket_events_guard();

CREATE OR REPLACE FUNCTION public.ticket_event_sources_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_action text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_database() = 'doan2_identity_test'
      AND current_user <> 'doan2_app'
      AND current_setting('doan2.allow_test_cleanup', true) = 'on'
    THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket event sources are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket event sources are immutable';
  END IF;

  SELECT action INTO parent_action
  FROM public.ticket_events
  WHERE id = NEW.event_id
  FOR UPDATE;
  IF NOT FOUND OR parent_action NOT IN ('submitted', 'answered') THEN
    RAISE EXCEPTION 'Ticket event sources only allowed for submitted or answered events';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_event_sources_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.ticket_event_sources
  FOR EACH ROW
  EXECUTE FUNCTION public.ticket_event_sources_guard();
`;
