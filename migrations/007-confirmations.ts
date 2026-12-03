export const version = "007-confirmations";
export const sql = `
CREATE TABLE public.action_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  session_binding_hash text NOT NULL CHECK (session_binding_hash ~ '^[0-9a-f]{64}$'),
  ticket_id uuid NOT NULL REFERENCES public.advisory_tickets(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('submit_ticket', 'publish_reply')),
  expected_revision integer NOT NULL CHECK (expected_revision >= 1 AND expected_revision < 2147483647),
  content text NOT NULL CHECK (length(btrim(content)) > 0 AND char_length(content) <= 16000),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  token_sha256 text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + interval '5 minutes'),
  consumed_at timestamptz CHECK (consumed_at IS NULL OR (consumed_at >= created_at AND consumed_at < expires_at)),
  consumed_xid xid8,
  revoked_at timestamptz CHECK (revoked_at IS NULL OR revoked_at >= created_at),
  created_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  CHECK ((consumed_at IS NULL AND consumed_xid IS NULL) OR (consumed_at IS NOT NULL AND consumed_xid IS NOT NULL)),
  CHECK (NOT (consumed_at IS NOT NULL AND revoked_at IS NOT NULL)),
  CHECK (
    (action = 'submit_ticket' AND char_length(content) <= 16000)
    OR (action = 'publish_reply' AND char_length(content) <= 8000)
  )
);

CREATE INDEX action_confirmations_session_open_idx
  ON public.action_confirmations(session_binding_hash)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX action_confirmations_ticket_open_idx
  ON public.action_confirmations(ticket_id, action)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX action_confirmations_expires_open_idx
  ON public.action_confirmations(expires_at)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;
CREATE INDEX action_confirmations_actor_ticket_created_idx
  ON public.action_confirmations(actor_id, ticket_id, action, created_at DESC);

CREATE TABLE public.action_confirmation_sources (
  confirmation_id uuid NOT NULL REFERENCES public.action_confirmations(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 6),
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY (confirmation_id, ordinal),
  UNIQUE (confirmation_id, document_version_id)
);

CREATE INDEX action_confirmation_sources_version_idx
  ON public.action_confirmation_sources(document_version_id);

CREATE OR REPLACE FUNCTION public.action_confirmation_maintenance_allowed()
RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT session_user <> 'doan2_app'
    AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
      WHERE c.oid = 'public.action_confirmations'::regclass
        AND r.rolname = session_user
    );
$$;

CREATE OR REPLACE FUNCTION public.action_confirmations_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    IF public.action_confirmation_maintenance_allowed()
      AND OLD.consumed_at IS NULL
      AND (OLD.revoked_at IS NOT NULL OR OLD.expires_at <= clock_timestamp())
    THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Action confirmations cannot be deleted';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.consumed_at IS NOT NULL
      OR NEW.consumed_xid IS NOT NULL
      OR NEW.revoked_at IS NOT NULL
      OR NEW.created_xid <> pg_current_xact_id()
    THEN
      RAISE EXCEPTION 'New action confirmations must start unconsumed, unrevoked, and in the creating transaction';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.auth_sessions s
      JOIN public.users u ON u.id = s.user_id
      WHERE s.token_hash = NEW.session_binding_hash
        AND s.user_id = NEW.actor_id
        AND s.status = 'authenticated'
        AND s.created_at <= NEW.created_at
        AND s.expires_at > NEW.created_at
        AND s.last_seen_at > NEW.created_at - interval '30 minutes'
        AND u.active = true
        AND (
          (NEW.action = 'submit_ticket' AND u.role = 'student')
          OR (NEW.action = 'publish_reply' AND u.role = 'staff')
        )
    ) THEN
      RAISE EXCEPTION 'Action confirmation requires an active authenticated session and matching user role';
    END IF;

    SELECT owner_id, assigned_staff_id, status, revision, title, body
      INTO parent_row
    FROM public.advisory_tickets
    WHERE id = NEW.ticket_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Action confirmation parent ticket not found';
    END IF;

    IF NEW.action = 'submit_ticket' THEN
      IF parent_row.status <> 'draft'
        OR parent_row.owner_id IS DISTINCT FROM NEW.actor_id
        OR parent_row.revision IS DISTINCT FROM NEW.expected_revision
        OR NEW.content IS DISTINCT FROM (parent_row.title || E'\\n\\n' || parent_row.body)
      THEN
        RAISE EXCEPTION 'Invalid submit_ticket confirmation parent state';
      END IF;
    ELSIF NEW.action = 'publish_reply' THEN
      IF parent_row.status <> 'submitted'
        OR parent_row.assigned_staff_id IS DISTINCT FROM NEW.actor_id
        OR parent_row.revision IS DISTINCT FROM NEW.expected_revision
      THEN
        RAISE EXCEPTION 'Invalid publish_reply confirmation parent state';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unknown action confirmation type';
    END IF;

    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
    OR NEW.session_binding_hash IS DISTINCT FROM OLD.session_binding_hash
    OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id
    OR NEW.action IS DISTINCT FROM OLD.action
    OR NEW.expected_revision IS DISTINCT FROM OLD.expected_revision
    OR NEW.content IS DISTINCT FROM OLD.content
    OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
    OR NEW.token_sha256 IS DISTINCT FROM OLD.token_sha256
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
    OR NEW.created_xid IS DISTINCT FROM OLD.created_xid
  THEN
    RAISE EXCEPTION 'Immutable action confirmation fields cannot be changed';
  END IF;

  IF OLD.consumed_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Action confirmation state is terminal';
  END IF;

  IF NEW.consumed_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    NEW.consumed_xid := pg_current_xact_id();
    RETURN NEW;
  ELSIF NEW.revoked_at IS NOT NULL AND NEW.consumed_at IS NULL THEN
    IF NEW.consumed_xid IS NOT NULL THEN
      RAISE EXCEPTION 'Revoked action confirmation cannot carry consumed_xid';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid action confirmation state transition';
END;
$$;

CREATE TRIGGER action_confirmations_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.action_confirmations
  FOR EACH ROW
  EXECUTE FUNCTION public.action_confirmations_guard();

CREATE OR REPLACE FUNCTION public.action_confirmation_sources_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    IF public.action_confirmation_maintenance_allowed()
      AND EXISTS (
        SELECT 1
        FROM public.action_confirmations ac
        WHERE ac.id = OLD.confirmation_id
          AND ac.consumed_at IS NULL
          AND (ac.revoked_at IS NOT NULL OR ac.expires_at <= clock_timestamp())
        FOR UPDATE
      )
    THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Action confirmation sources are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Action confirmation sources are immutable';
  END IF;

  SELECT created_xid, consumed_at, revoked_at INTO parent_row
  FROM public.action_confirmations
  WHERE id = NEW.confirmation_id
  FOR SHARE;
  IF NOT FOUND
    OR parent_row.consumed_at IS NOT NULL
    OR parent_row.revoked_at IS NOT NULL
    OR parent_row.created_xid <> pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'Action confirmation sources must be inserted in the creating transaction';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER action_confirmation_sources_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.action_confirmation_sources
  FOR EACH ROW
  EXECUTE FUNCTION public.action_confirmation_sources_guard();

CREATE OR REPLACE FUNCTION public.auth_sessions_revoke_confirmations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
BEGIN
  IF OLD.token_hash IS NOT NULL THEN
    UPDATE public.action_confirmations
    SET revoked_at = GREATEST(created_at, clock_timestamp())
    WHERE session_binding_hash = OLD.token_hash
      AND consumed_at IS NULL
      AND revoked_at IS NULL;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER auth_sessions_revoke_confirmations_trigger
  AFTER DELETE ON public.auth_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.auth_sessions_revoke_confirmations();

CREATE OR REPLACE FUNCTION public.action_confirmations_consume_correspondence_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF NEW.consumed_at IS NULL OR NEW.consumed_xid IS NULL THEN
    RETURN NULL;
  END IF;

  IF NEW.action = 'submit_ticket' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.advisory_tickets t
      JOIN public.ticket_events e
        ON e.ticket_id = t.id
       AND e.action = 'submitted'
       AND e.actor_id = NEW.actor_id
       AND e.ticket_revision = NEW.expected_revision + 1
       AND e.created_xid = NEW.consumed_xid
       AND e.content = NEW.content
      WHERE t.id = NEW.ticket_id
        AND t.owner_id = NEW.actor_id
        AND t.status IN ('submitted', 'answered', 'closed')
        AND t.revision >= NEW.expected_revision + 1
        AND t.submitted_content_sha256 = NEW.content_sha256
    ) THEN
      RAISE EXCEPTION 'Consumed submit_ticket confirmation requires matching submitted transition and event in the same transaction';
    END IF;
  ELSIF NEW.action = 'publish_reply' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.ticket_events e
      WHERE e.ticket_id = NEW.ticket_id
        AND e.action = 'answered'
        AND e.actor_id = NEW.actor_id
        AND e.ticket_revision = NEW.expected_revision + 1
        AND e.created_xid = NEW.consumed_xid
        AND e.content = NEW.content
    ) THEN
      RAISE EXCEPTION 'Consumed publish_reply confirmation requires matching answered event in the same transaction';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown consumed action confirmation type';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER action_confirmations_consume_correspondence_trigger
  AFTER UPDATE ON public.action_confirmations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL)
  EXECUTE FUNCTION public.action_confirmations_consume_correspondence_guard();

CREATE OR REPLACE FUNCTION public.advisory_tickets_event_correspondence_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  cur_status text;
  expected_action text;
  ev_row record;
  conf_row record;
  ticket_srcs text[];
  conf_srcs text[];
  ev_srcs text[];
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

  SELECT e.id, e.content, e.created_xid INTO ev_row
  FROM public.ticket_events e
  WHERE e.ticket_id = NEW.id
    AND e.ticket_revision = NEW.revision
    AND e.action = expected_action;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Missing matching ticket_events row for ticket % revision % action %',
      NEW.id, NEW.revision, expected_action;
  END IF;

  IF NEW.status = 'submitted' THEN
    SELECT c.id, c.content INTO conf_row
    FROM public.action_confirmations c
    WHERE c.ticket_id = NEW.id
      AND c.actor_id = NEW.owner_id
      AND c.action = 'submit_ticket'
      AND c.expected_revision = NEW.revision - 1
      AND c.content_sha256 = NEW.submitted_content_sha256
      AND c.consumed_at IS NOT NULL
      AND c.revoked_at IS NULL
      AND c.consumed_xid = ev_row.created_xid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Submitted ticket % revision % requires consumed action_confirmations in the same transaction',
        NEW.id, NEW.revision;
    END IF;

    IF ev_row.content IS DISTINCT FROM conf_row.content
      OR conf_row.content IS DISTINCT FROM (NEW.title || E'\\n\\n' || NEW.body)
    THEN
      RAISE EXCEPTION 'Submitted ticket % content does not match confirmed preview content', NEW.id;
    END IF;

    SELECT COALESCE(
      array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
      ARRAY[]::text[]
    ) INTO ticket_srcs
    FROM public.advisory_ticket_sources s
    WHERE s.ticket_id = NEW.id;

    SELECT COALESCE(
      array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
      ARRAY[]::text[]
    ) INTO conf_srcs
    FROM public.action_confirmation_sources s
    WHERE s.confirmation_id = conf_row.id;

    SELECT COALESCE(
      array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
      ARRAY[]::text[]
    ) INTO ev_srcs
    FROM public.ticket_event_sources s
    WHERE s.event_id = ev_row.id;

    IF ticket_srcs IS DISTINCT FROM conf_srcs OR conf_srcs IS DISTINCT FROM ev_srcs THEN
      RAISE EXCEPTION 'Submitted ticket % sources do not match confirmed preview or submitted event sources', NEW.id;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;
`;
