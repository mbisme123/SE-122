export const version = "006b-tickets-hardening";
export const sql = `
ALTER TABLE public.advisory_tickets
  ADD COLUMN created_xid xid8 NOT NULL DEFAULT pg_current_xact_id();

ALTER TABLE public.ticket_events
  ADD COLUMN created_xid xid8 NOT NULL DEFAULT pg_current_xact_id();

CREATE UNIQUE INDEX ticket_events_ticket_action_rev_idx
  ON public.ticket_events(ticket_id, action, ticket_revision);

CREATE OR REPLACE FUNCTION public.ticket_test_cleanup_allowed()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT current_database() = 'doan2_identity_test'
    AND session_user <> 'doan2_app'
    AND current_setting('doan2.allow_test_cleanup', true) = 'on'
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
      WHERE c.oid = 'public.advisory_tickets'::regclass
        AND r.rolname = session_user
    );
$$;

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
      OR NEW.created_xid <> pg_current_xact_id()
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
    OR NEW.created_xid IS DISTINCT FROM OLD.created_xid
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

CREATE OR REPLACE FUNCTION public.advisory_ticket_sources_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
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

CREATE OR REPLACE FUNCTION public.advisory_ticket_dependencies_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket dependencies are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket dependencies are immutable';
  END IF;

  SELECT status, revision, draft_mode, created_xid INTO parent_row
  FROM public.advisory_tickets
  WHERE id = NEW.ticket_id
  FOR UPDATE;
  IF NOT FOUND
    OR parent_row.status <> 'draft'
    OR parent_row.revision <> 1
    OR parent_row.draft_mode <> 'ai_assisted'
    OR parent_row.created_xid <> pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'Ticket dependencies can only be inserted in creating transaction of AI-assisted draft';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.ticket_events_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket events are append-only';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket events are append-only';
  END IF;

  IF NEW.created_xid <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'Ticket event created_xid must match current transaction';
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

CREATE OR REPLACE FUNCTION public.ticket_event_sources_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket event sources are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket event sources are immutable';
  END IF;

  SELECT action, created_xid INTO parent_row
  FROM public.ticket_events
  WHERE id = NEW.event_id
  FOR SHARE;
  IF NOT FOUND
    OR parent_row.action NOT IN ('submitted', 'answered')
    OR parent_row.created_xid <> pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'Ticket event sources must be inserted in the creating transaction of submitted or answered event';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.advisory_tickets_event_correspondence_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  cur_status text;
  expected_action text;
BEGIN
  SELECT status INTO cur_status
  FROM public.advisory_tickets
  WHERE id = NEW.id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NEW.status = 'draft' AND NEW.revision = 1 THEN
    expected_action := 'draft_created';
  ELSIF NEW.status = 'draft' AND NEW.revision >= 2 THEN
    expected_action := 'draft_updated';
  ELSIF NEW.status = 'submitted' THEN
    expected_action := 'submitted';
  ELSIF NEW.status = 'answered' THEN
    expected_action := 'answered';
  ELSIF NEW.status = 'closed' THEN
    expected_action := 'closed';
  ELSE
    RAISE EXCEPTION 'Unknown ticket state for event correspondence';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.ticket_events e
    WHERE e.ticket_id = NEW.id
      AND e.ticket_revision = NEW.revision
      AND e.action = expected_action
  ) THEN
    RAISE EXCEPTION 'Missing matching ticket_events row for ticket % revision % action %',
      NEW.id, NEW.revision, expected_action;
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER advisory_tickets_event_correspondence_trigger
  AFTER INSERT OR UPDATE ON public.advisory_tickets
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.advisory_tickets_event_correspondence_guard();
`;
