export const version = "008-ticket-replies-hardening";
export const preflightSql = `
LOCK TABLE public.advisory_tickets, public.ticket_events, public.action_confirmations,
  public.action_confirmation_sources, public.ticket_event_sources IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.advisory_tickets
    WHERE (status = 'draft' AND revision > 2147483644)
       OR (status = 'submitted' AND revision > 2147483645)
       OR (status = 'answered' AND revision > 2147483646)
  ) THEN
    RAISE EXCEPTION 'Legacy advisory_tickets revision exceeds T11 headroom';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.action_confirmation_sources
    GROUP BY confirmation_id
    HAVING COUNT(*) <> MAX(ordinal)
  ) OR EXISTS (
    SELECT 1
    FROM public.ticket_event_sources
    GROUP BY event_id
    HAVING COUNT(*) <> MAX(ordinal)
  ) THEN
    RAISE EXCEPTION 'Legacy ticket event or action confirmation source ordinals are not contiguous';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.advisory_tickets t
    LEFT JOIN public.ticket_events e
      ON e.ticket_id = t.id
     AND e.action = 'answered'
     AND e.actor_id = t.assigned_staff_id
     AND e.ticket_revision = CASE
       WHEN t.status = 'closed' THEN t.revision - 1
       ELSE t.revision
     END
    LEFT JOIN public.action_confirmations c
      ON c.ticket_id = t.id
     AND c.action = 'publish_reply'
     AND c.actor_id = t.assigned_staff_id
     AND c.expected_revision = e.ticket_revision - 1
     AND c.consumed_at IS NOT NULL
     AND c.revoked_at IS NULL
     AND c.consumed_xid = e.created_xid
     AND c.content = e.content
    WHERE t.status IN ('answered', 'closed')
      AND (
        e.id IS NULL
        OR c.id IS NULL
        OR (
          SELECT COALESCE(
            array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
            ARRAY[]::text[]
          )
          FROM public.action_confirmation_sources s
          WHERE s.confirmation_id = c.id
        ) IS DISTINCT FROM (
          SELECT COALESCE(
            array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
            ARRAY[]::text[]
          )
          FROM public.ticket_event_sources s
          WHERE s.event_id = e.id
        )
      )
  ) THEN
    RAISE EXCEPTION 'Legacy answered or closed advisory_tickets violate T11 correspondence invariants';
  END IF;
END;
$$;
`;

export const sql = `${preflightSql}
CREATE TABLE public.ticket_reply_draft_dependencies (
  ticket_id uuid NOT NULL REFERENCES public.advisory_tickets(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  session_binding_hash text NOT NULL CHECK (session_binding_hash ~ '^[0-9a-f]{64}$'),
  expected_revision integer NOT NULL CHECK (expected_revision >= 1 AND expected_revision <= 2147483645),
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (ticket_id, actor_id, session_binding_hash, expected_revision, document_version_id)
);

CREATE INDEX ticket_reply_draft_dependencies_version_idx
  ON public.ticket_reply_draft_dependencies(document_version_id);
CREATE INDEX ticket_reply_draft_dependencies_session_idx
  ON public.ticket_reply_draft_dependencies(session_binding_hash);
CREATE INDEX ticket_reply_draft_dependencies_created_idx
  ON public.ticket_reply_draft_dependencies(created_at);

CREATE TABLE public.action_confirmation_dependencies (
  confirmation_id uuid NOT NULL REFERENCES public.action_confirmations(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY (confirmation_id, document_version_id)
);

CREATE INDEX action_confirmation_dependencies_version_idx
  ON public.action_confirmation_dependencies(document_version_id);

CREATE TABLE public.ticket_event_dependencies (
  event_id uuid NOT NULL REFERENCES public.ticket_events(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY (event_id, document_version_id)
);

CREATE INDEX ticket_event_dependencies_version_idx
  ON public.ticket_event_dependencies(document_version_id);

CREATE UNIQUE INDEX action_confirmations_one_consumed_per_ticket_action_idx
  ON public.action_confirmations(ticket_id, action)
  WHERE consumed_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ticket_reply_draft_dependencies_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed()
      OR public.action_confirmation_maintenance_allowed()
      OR (
        pg_trigger_depth() > 0
        AND current_user <> 'doan2_app'
        AND EXISTS (
          SELECT 1
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
          WHERE c.oid = 'public.ticket_reply_draft_dependencies'::regclass
            AND r.rolname = current_user
        )
      )
    THEN
      RETURN OLD;
    END IF;

    IF current_user = 'doan2_app' AND EXISTS (
      SELECT 1
      FROM public.auth_sessions s
      JOIN public.users u ON u.id = s.user_id
      JOIN public.advisory_tickets t ON t.id = OLD.ticket_id
      WHERE s.token_hash = OLD.session_binding_hash
        AND s.user_id = OLD.actor_id
        AND s.status = 'authenticated'
        AND u.role = 'staff'
        AND u.active = true
        AND t.assigned_staff_id = OLD.actor_id
    ) THEN
      RETURN OLD;
    END IF;

    RAISE EXCEPTION 'Ticket reply draft dependencies cannot be deleted';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket reply draft dependencies are immutable';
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
      AND u.role = 'staff'
      AND u.active = true
  ) THEN
    RAISE EXCEPTION 'Ticket reply draft dependencies require an active authenticated staff session';
  END IF;

  SELECT status, assigned_staff_id, revision INTO parent_row
  FROM public.advisory_tickets
  WHERE id = NEW.ticket_id
  FOR SHARE;
  IF NOT FOUND
    OR parent_row.status <> 'submitted'
    OR parent_row.assigned_staff_id IS DISTINCT FROM NEW.actor_id
    OR parent_row.revision IS DISTINCT FROM NEW.expected_revision
  THEN
    RAISE EXCEPTION 'Ticket reply draft dependencies require an assigned submitted ticket at expected_revision';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.document_versions v
    WHERE v.id = NEW.document_version_id
      AND v.status = 'published'
      AND v.access_level = 'public'
      AND (v.effective_from IS NULL OR v.effective_from <= NEW.created_at)
      AND (v.effective_to IS NULL OR NEW.created_at < v.effective_to)
  ) THEN
    RAISE EXCEPTION 'Ticket reply draft dependencies must reference an effective published public document version';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_reply_draft_dependencies_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.ticket_reply_draft_dependencies
  FOR EACH ROW
  EXECUTE FUNCTION public.ticket_reply_draft_dependencies_guard();

CREATE OR REPLACE FUNCTION public.action_confirmation_dependencies_guard()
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
          AND ac.expires_at <= clock_timestamp()
        FOR UPDATE
      )
    THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Action confirmation dependencies are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Action confirmation dependencies are immutable';
  END IF;

  SELECT action, created_xid, consumed_at, revoked_at, created_at INTO parent_row
  FROM public.action_confirmations
  WHERE id = NEW.confirmation_id
  FOR SHARE;
  IF NOT FOUND
    OR parent_row.action <> 'publish_reply'
    OR parent_row.consumed_at IS NOT NULL
    OR parent_row.revoked_at IS NOT NULL
    OR parent_row.created_xid <> pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'Action confirmation dependencies must be inserted in the creating transaction of an open publish_reply confirmation';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.document_versions v
    WHERE v.id = NEW.document_version_id
      AND v.status = 'published'
      AND v.access_level = 'public'
      AND (v.effective_from IS NULL OR v.effective_from <= parent_row.created_at)
      AND (v.effective_to IS NULL OR parent_row.created_at < v.effective_to)
  ) THEN
    RAISE EXCEPTION 'Action confirmation dependencies must reference an effective published public document version';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER action_confirmation_dependencies_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.action_confirmation_dependencies
  FOR EACH ROW
  EXECUTE FUNCTION public.action_confirmation_dependencies_guard();

CREATE OR REPLACE FUNCTION public.ticket_event_dependencies_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket event dependencies are immutable';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket event dependencies are immutable';
  END IF;

  SELECT action, created_xid, created_at INTO parent_row
  FROM public.ticket_events
  WHERE id = NEW.event_id
  FOR SHARE;
  IF NOT FOUND
    OR parent_row.action <> 'answered'
    OR parent_row.created_xid <> pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'Ticket event dependencies must be inserted in the creating transaction of an answered event';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.document_versions v
    WHERE v.id = NEW.document_version_id
      AND v.status = 'published'
      AND v.access_level = 'public'
      AND (v.effective_from IS NULL OR v.effective_from <= parent_row.created_at)
      AND (v.effective_to IS NULL OR parent_row.created_at < v.effective_to)
  ) THEN
    RAISE EXCEPTION 'Ticket event dependencies must reference an effective published public document version';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_event_dependencies_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.ticket_event_dependencies
  FOR EACH ROW
  EXECUTE FUNCTION public.ticket_event_dependencies_guard();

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
    IF NEW.revision > 2147483644 THEN
      RAISE EXCEPTION 'Draft revision exceeds headroom';
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'draft' AND NEW.status = 'submitted' THEN
    IF NEW.revision > 2147483645 THEN
      RAISE EXCEPTION 'Submitted revision exceeds headroom';
    END IF;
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
    IF NEW.revision > 2147483646 THEN
      RAISE EXCEPTION 'Answered revision exceeds headroom';
    END IF;
    IF NEW.title IS DISTINCT FROM OLD.title
      OR NEW.body IS DISTINCT FROM OLD.body
      OR NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
      OR NEW.submitted_content_sha256 IS DISTINCT FROM OLD.submitted_content_sha256
      OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    THEN
      RAISE EXCEPTION 'Submitted ticket fields are immutable on answer';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = NEW.assigned_staff_id
        AND u.role = 'staff'
        AND u.active = true
    ) THEN
      RAISE EXCEPTION 'Assigned staff must remain an active staff user on answer';
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'answered' AND NEW.status = 'closed' THEN
    IF NEW.revision > 2147483647 THEN
      RAISE EXCEPTION 'Closed revision exceeds headroom';
    END IF;
    IF NEW.title IS DISTINCT FROM OLD.title
      OR NEW.body IS DISTINCT FROM OLD.body
      OR NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
      OR NEW.submitted_content_sha256 IS DISTINCT FROM OLD.submitted_content_sha256
      OR NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
      OR NEW.answered_at IS DISTINCT FROM OLD.answered_at
    THEN
      RAISE EXCEPTION 'Answered ticket fields are immutable on close';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = NEW.owner_id
        AND u.role = 'student'
        AND u.active = true
    ) THEN
      RAISE EXCEPTION 'Ticket owner must remain an active student user on close';
    END IF;
    RETURN NEW;
  ELSE
    RAISE EXCEPTION 'Illegal advisory ticket status transition';
  END IF;
END;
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
      AND OLD.expires_at <= clock_timestamp()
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
        OR NEW.expected_revision > 2147483644
        OR NEW.content IS DISTINCT FROM (parent_row.title || E'\\n\\n' || parent_row.body)
      THEN
        RAISE EXCEPTION 'Invalid submit_ticket confirmation parent state';
      END IF;
    ELSIF NEW.action = 'publish_reply' THEN
      IF parent_row.status <> 'submitted'
        OR parent_row.assigned_staff_id IS DISTINCT FROM NEW.actor_id
        OR parent_row.revision IS DISTINCT FROM NEW.expected_revision
        OR NEW.expected_revision > 2147483645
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
    IF NOT EXISTS (
      SELECT 1
      FROM public.auth_sessions s
      JOIN public.users u ON u.id = s.user_id
      WHERE s.token_hash = NEW.session_binding_hash
        AND s.user_id = NEW.actor_id
        AND s.status = 'authenticated'
        AND s.created_at <= NEW.consumed_at
        AND s.expires_at > NEW.consumed_at
        AND s.last_seen_at > NEW.consumed_at - interval '30 minutes'
        AND u.active = true
        AND (
          (NEW.action = 'submit_ticket' AND u.role = 'student')
          OR (NEW.action = 'publish_reply' AND u.role = 'staff')
        )
    ) THEN
      RAISE EXCEPTION 'Consuming action confirmation requires an active authenticated session and matching user role';
    END IF;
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
          AND ac.expires_at <= clock_timestamp()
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

  SELECT created_xid, consumed_at, revoked_at, created_at INTO parent_row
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

  IF NOT EXISTS (
    SELECT 1
    FROM public.document_versions v
    WHERE v.id = NEW.document_version_id
      AND v.status = 'published'
      AND v.access_level = 'public'
      AND (v.effective_from IS NULL OR v.effective_from <= parent_row.created_at)
      AND (v.effective_to IS NULL OR parent_row.created_at < v.effective_to)
  ) THEN
    RAISE EXCEPTION 'Action confirmation sources must reference an effective published public document version';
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

  SELECT action, created_xid, created_at INTO parent_row
  FROM public.ticket_events
  WHERE id = NEW.event_id
  FOR SHARE;
  IF NOT FOUND
    OR parent_row.action NOT IN ('submitted', 'answered')
    OR parent_row.created_xid <> pg_current_xact_id()
  THEN
    RAISE EXCEPTION 'Ticket event sources must be inserted in the creating transaction of submitted or answered event';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.document_versions v
    WHERE v.id = NEW.document_version_id
      AND v.status = 'published'
      AND v.access_level = 'public'
      AND (v.effective_from IS NULL OR v.effective_from <= parent_row.created_at)
      AND (v.effective_to IS NULL OR parent_row.created_at < v.effective_to)
  ) THEN
    RAISE EXCEPTION 'Ticket event sources must reference an effective published public document version';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.auth_sessions_revoke_confirmations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
BEGIN
  IF OLD.token_hash IS NOT NULL THEN
    UPDATE public.action_confirmations
    SET revoked_at = GREATEST(created_at, clock_timestamp())
    WHERE session_binding_hash = OLD.token_hash
      AND consumed_at IS NULL
      AND revoked_at IS NULL;

    DELETE FROM public.ticket_reply_draft_dependencies
    WHERE session_binding_hash = OLD.token_hash;
  END IF;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.action_confirmations_consume_correspondence_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  ev_id uuid;
  conf_srcs text[];
  ev_srcs text[];
  conf_src_count integer;
  conf_src_max integer;
  ev_src_count integer;
  ev_src_max integer;
  conf_deps text[];
  ev_deps text[];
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
    SELECT e.id INTO ev_id
    FROM public.advisory_tickets t
    JOIN public.ticket_events e
      ON e.ticket_id = t.id
     AND e.action = 'answered'
     AND e.actor_id = NEW.actor_id
     AND e.ticket_revision = NEW.expected_revision + 1
     AND e.created_xid = NEW.consumed_xid
     AND e.content = NEW.content
    WHERE t.id = NEW.ticket_id
      AND t.assigned_staff_id = NEW.actor_id
      AND t.status IN ('answered', 'closed')
      AND t.revision >= NEW.expected_revision + 1;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Consumed publish_reply confirmation requires matching answered transition and event in the same transaction';
    END IF;

    SELECT COUNT(*)::integer,
           COALESCE(MAX(s.ordinal), 0)::integer,
           COALESCE(
             array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
             ARRAY[]::text[]
           )
      INTO conf_src_count, conf_src_max, conf_srcs
    FROM public.action_confirmation_sources s
    WHERE s.confirmation_id = NEW.id;

    SELECT COUNT(*)::integer,
           COALESCE(MAX(s.ordinal), 0)::integer,
           COALESCE(
             array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
             ARRAY[]::text[]
           )
      INTO ev_src_count, ev_src_max, ev_srcs
    FROM public.ticket_event_sources s
    WHERE s.event_id = ev_id;

    IF conf_src_count <> conf_src_max
      OR ev_src_count <> ev_src_max
      OR conf_srcs IS DISTINCT FROM ev_srcs
    THEN
      RAISE EXCEPTION 'Consumed publish_reply confirmation sources must be contiguous 1..N and match answered event sources';
    END IF;

    SELECT COALESCE(
      array_agg(d.document_version_id::text ORDER BY d.document_version_id ASC),
      ARRAY[]::text[]
    ) INTO conf_deps
    FROM public.action_confirmation_dependencies d
    WHERE d.confirmation_id = NEW.id;

    SELECT COALESCE(
      array_agg(d.document_version_id::text ORDER BY d.document_version_id ASC),
      ARRAY[]::text[]
    ) INTO ev_deps
    FROM public.ticket_event_dependencies d
    WHERE d.event_id = ev_id;

    IF conf_deps IS DISTINCT FROM ev_deps THEN
      RAISE EXCEPTION 'Consumed publish_reply confirmation dependencies must match answered event dependencies';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM (
        SELECT s.document_version_id FROM public.ticket_event_sources s WHERE s.event_id = ev_id
        UNION
        SELECT d.document_version_id FROM public.ticket_event_dependencies d WHERE d.event_id = ev_id
      ) refs
      JOIN public.document_versions v ON v.id = refs.document_version_id
      WHERE NOT (
        v.status = 'published'
        AND v.access_level = 'public'
        AND (v.effective_from IS NULL OR v.effective_from <= NEW.consumed_at)
        AND (v.effective_to IS NULL OR NEW.consumed_at < v.effective_to)
      )
    ) THEN
      RAISE EXCEPTION 'Consumed publish_reply sources and dependencies must remain published, public, and effective at consumed_at';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown consumed action confirmation type';
  END IF;

  RETURN NULL;
END;
$$;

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
  conf_src_count integer;
  conf_src_max integer;
  ev_src_count integer;
  ev_src_max integer;
  conf_deps text[];
  ev_deps text[];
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
  ELSIF NEW.status = 'answered' THEN
    SELECT c.id, c.content INTO conf_row
    FROM public.action_confirmations c
    WHERE c.ticket_id = NEW.id
      AND c.actor_id = NEW.assigned_staff_id
      AND c.action = 'publish_reply'
      AND c.expected_revision = NEW.revision - 1
      AND c.consumed_at IS NOT NULL
      AND c.revoked_at IS NULL
      AND c.consumed_xid = ev_row.created_xid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Answered ticket % revision % requires consumed publish_reply action_confirmations in the same transaction',
        NEW.id, NEW.revision;
    END IF;

    IF ev_row.content IS DISTINCT FROM conf_row.content THEN
      RAISE EXCEPTION 'Answered ticket % content does not match confirmed preview content', NEW.id;
    END IF;

    SELECT COUNT(*)::integer,
           COALESCE(MAX(s.ordinal), 0)::integer,
           COALESCE(
             array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
             ARRAY[]::text[]
           )
      INTO conf_src_count, conf_src_max, conf_srcs
    FROM public.action_confirmation_sources s
    WHERE s.confirmation_id = conf_row.id;

    SELECT COUNT(*)::integer,
           COALESCE(MAX(s.ordinal), 0)::integer,
           COALESCE(
             array_agg(s.ordinal::text || ':' || s.document_version_id::text ORDER BY s.ordinal ASC),
             ARRAY[]::text[]
           )
      INTO ev_src_count, ev_src_max, ev_srcs
    FROM public.ticket_event_sources s
    WHERE s.event_id = ev_row.id;

    IF conf_src_count <> conf_src_max
      OR ev_src_count <> ev_src_max
      OR conf_srcs IS DISTINCT FROM ev_srcs
    THEN
      RAISE EXCEPTION 'Answered ticket % sources do not match confirmed preview or answered event sources', NEW.id;
    END IF;

    SELECT COALESCE(
      array_agg(d.document_version_id::text ORDER BY d.document_version_id ASC),
      ARRAY[]::text[]
    ) INTO conf_deps
    FROM public.action_confirmation_dependencies d
    WHERE d.confirmation_id = conf_row.id;

    SELECT COALESCE(
      array_agg(d.document_version_id::text ORDER BY d.document_version_id ASC),
      ARRAY[]::text[]
    ) INTO ev_deps
    FROM public.ticket_event_dependencies d
    WHERE d.event_id = ev_row.id;

    IF conf_deps IS DISTINCT FROM ev_deps THEN
      RAISE EXCEPTION 'Answered ticket % dependencies do not match confirmed preview or answered event dependencies', NEW.id;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;
`;
