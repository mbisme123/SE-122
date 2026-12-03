import { preflightSql } from "./008-ticket-replies-hardening.ts";

export const version = "008b-ticket-replies-audit-fixes";
export const sql = `${preflightSql}
ALTER TABLE public.action_confirmations
  ADD COLUMN IF NOT EXISTS composer_generation integer CHECK (composer_generation IS NULL OR composer_generation >= 1);
-- The API accepts the full JavaScript safe integer range.
ALTER TABLE public.action_confirmations
  ALTER COLUMN composer_generation TYPE bigint,
  ADD CHECK (composer_generation <= 9007199254740991);

CREATE TABLE public.ticket_reply_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES public.advisory_tickets(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  session_binding_hash text NOT NULL CHECK (session_binding_hash ~ '^[0-9a-f]{64}$'),
  expected_revision integer NOT NULL CHECK (expected_revision >= 1 AND expected_revision <= 2147483645),
  created_at timestamptz NOT NULL,
  created_xid xid8 NOT NULL DEFAULT pg_current_xact_id()
);

CREATE INDEX ticket_reply_drafts_ticket_idx ON public.ticket_reply_drafts(ticket_id);
CREATE INDEX ticket_reply_drafts_actor_idx ON public.ticket_reply_drafts(actor_id);
CREATE INDEX ticket_reply_drafts_session_idx ON public.ticket_reply_drafts(session_binding_hash);

CREATE TABLE public.ticket_reply_draft_provenance (
  draft_id uuid NOT NULL REFERENCES public.ticket_reply_drafts(id) ON DELETE RESTRICT,
  document_version_id uuid NOT NULL REFERENCES public.document_versions(id) ON DELETE RESTRICT,
  PRIMARY KEY (draft_id, document_version_id)
);

CREATE INDEX ticket_reply_draft_provenance_version_idx
  ON public.ticket_reply_draft_provenance(document_version_id);

CREATE OR REPLACE FUNCTION public.ticket_reply_draft_is_orphaned(
  draft_ticket_id uuid, draft_actor_id uuid, draft_session_hash text,
  draft_revision integer, check_at timestamptz
) RETURNS boolean LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM public.auth_sessions s
    JOIN public.users u ON u.id = s.user_id
    WHERE s.token_hash = draft_session_hash
      AND s.user_id = draft_actor_id
      AND s.status = 'authenticated'
      AND s.created_at <= check_at
      AND s.expires_at > check_at
      AND s.last_seen_at > check_at - interval '30 minutes'
      AND u.role = 'staff'
      AND u.active = true
  ) OR NOT EXISTS (
    SELECT 1
    FROM public.advisory_tickets t
    WHERE t.id = draft_ticket_id
      AND t.status = 'submitted'
      AND t.assigned_staff_id = draft_actor_id
      AND t.revision = draft_revision
  );
$$;

CREATE OR REPLACE FUNCTION public.ticket_reply_drafts_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
  check_at timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Logout and publish invoke this guard from their protected cleanup triggers.
    IF public.ticket_test_cleanup_allowed() OR (
      (public.action_confirmation_maintenance_allowed() OR pg_trigger_depth() > 1)
      AND public.ticket_reply_draft_is_orphaned(
        OLD.ticket_id, OLD.actor_id, OLD.session_binding_hash, OLD.expected_revision, clock_timestamp()
      )
    ) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket reply drafts cannot be deleted';
  ELSIF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket reply drafts are immutable';
  END IF;

  IF NEW.created_xid IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Ticket reply drafts must be inserted in their creating transaction';
  END IF;

  PERFORM s.token_hash
  FROM public.auth_sessions s
  WHERE s.token_hash = NEW.session_binding_hash
    AND s.user_id = NEW.actor_id
    AND s.status = 'authenticated'
    AND s.created_at <= NEW.created_at
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket reply drafts require an active authenticated staff session';
  END IF;

  PERFORM t.id
  FROM public.advisory_tickets t
  WHERE t.id = NEW.ticket_id
    AND t.status = 'submitted'
    AND t.assigned_staff_id = NEW.actor_id
    AND t.revision = NEW.expected_revision
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket reply drafts require an assigned submitted ticket at expected_revision';
  END IF;

  PERFORM u.id
  FROM public.users u
  WHERE u.id = NEW.actor_id
    AND u.role = 'staff'
    AND u.active = true
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket reply drafts require an active authenticated staff session';
  END IF;

  check_at := CASE WHEN session_user = 'doan2_app'
    THEN GREATEST(NEW.created_at, clock_timestamp())
    ELSE NEW.created_at
  END;
  IF NEW.created_at IS NULL OR public.ticket_reply_draft_is_orphaned(
    NEW.ticket_id, NEW.actor_id, NEW.session_binding_hash, NEW.expected_revision, check_at
  ) THEN
    RAISE EXCEPTION 'Ticket reply drafts require an active authenticated staff session';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_reply_drafts_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.ticket_reply_drafts
  FOR EACH ROW EXECUTE FUNCTION public.ticket_reply_drafts_guard();

CREATE OR REPLACE FUNCTION public.ticket_reply_draft_provenance_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row public.ticket_reply_drafts%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Ticket reply draft provenance is immutable';
  END IF;

  SELECT * INTO parent_row
  FROM public.ticket_reply_drafts
  WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.draft_id ELSE NEW.draft_id END
  FOR SHARE;

  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() OR (
      (public.action_confirmation_maintenance_allowed() OR pg_trigger_depth() > 1)
      AND public.ticket_reply_draft_is_orphaned(
        parent_row.ticket_id, parent_row.actor_id, parent_row.session_binding_hash,
        parent_row.expected_revision, clock_timestamp()
      )
    ) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Ticket reply draft provenance is immutable';
  END IF;

  IF NOT FOUND OR parent_row.created_xid IS DISTINCT FROM pg_current_xact_id() THEN
    RAISE EXCEPTION 'Ticket reply draft provenance must be inserted in the creating transaction of its draft';
  END IF;

  PERFORM v.id
  FROM public.document_versions v
  WHERE v.id = NEW.document_version_id
    AND v.status = 'published'
    AND v.access_level = 'public'
    AND (v.effective_from IS NULL OR v.effective_from <= parent_row.created_at)
    AND (v.effective_to IS NULL OR parent_row.created_at < v.effective_to)
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ticket reply draft provenance must reference an effective published public document version';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER ticket_reply_draft_provenance_guard_trigger
  BEFORE INSERT OR UPDATE OR DELETE ON public.ticket_reply_draft_provenance
  FOR EACH ROW EXECUTE FUNCTION public.ticket_reply_draft_provenance_guard();

CREATE OR REPLACE FUNCTION public.auth_sessions_revoke_confirmations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
BEGIN
  IF OLD.token_hash IS NOT NULL THEN
    PERFORM id
    FROM public.action_confirmations
    WHERE session_binding_hash = OLD.token_hash
      AND consumed_at IS NULL AND revoked_at IS NULL
    ORDER BY id ASC FOR UPDATE;

    UPDATE public.action_confirmations
    SET revoked_at = GREATEST(created_at, clock_timestamp())
    WHERE session_binding_hash = OLD.token_hash
      AND consumed_at IS NULL AND revoked_at IS NULL;

    PERFORM id FROM public.ticket_reply_drafts
    WHERE session_binding_hash = OLD.token_hash
    ORDER BY id ASC FOR UPDATE;
    DELETE FROM public.ticket_reply_draft_provenance p
    USING public.ticket_reply_drafts d
    WHERE p.draft_id = d.id AND d.session_binding_hash = OLD.token_hash;
    DELETE FROM public.ticket_reply_drafts WHERE session_binding_hash = OLD.token_hash;
    DELETE FROM public.ticket_reply_draft_dependencies WHERE session_binding_hash = OLD.token_hash;
  END IF;
  RETURN OLD;
END;
$$;

REVOKE ALL ON FUNCTION public.auth_sessions_revoke_confirmations() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.advisory_tickets_cleanup_reply_drafts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_catalog AS $$
BEGIN
  PERFORM id FROM public.ticket_reply_drafts
  WHERE ticket_id = NEW.id ORDER BY id ASC FOR UPDATE;
  DELETE FROM public.ticket_reply_draft_provenance p
  USING public.ticket_reply_drafts d
  WHERE p.draft_id = d.id AND d.ticket_id = NEW.id;
  DELETE FROM public.ticket_reply_drafts WHERE ticket_id = NEW.id;
  DELETE FROM public.ticket_reply_draft_dependencies WHERE ticket_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER advisory_tickets_cleanup_reply_drafts_trigger
  AFTER UPDATE OF status ON public.advisory_tickets
  FOR EACH ROW
  WHEN (OLD.status = 'submitted' AND NEW.status = 'answered')
  EXECUTE FUNCTION public.advisory_tickets_cleanup_reply_drafts();

REVOKE ALL ON FUNCTION public.advisory_tickets_cleanup_reply_drafts() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.action_confirmations_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
  check_at timestamptz;
  wall_now timestamptz;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() THEN
      RETURN OLD;
    END IF;
    IF public.action_confirmation_maintenance_allowed()
      AND OLD.consumed_at IS NULL
      AND OLD.expires_at < clock_timestamp()
      AND OLD.created_at < clock_timestamp() - interval '5 minutes'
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
    OR NOT (NEW.composer_generation IS NOT DISTINCT FROM OLD.composer_generation)
  THEN
    RAISE EXCEPTION 'Immutable action confirmation fields cannot be changed';
  END IF;

  IF OLD.consumed_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Action confirmation state is terminal';
  END IF;

  IF NEW.consumed_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    IF OLD.created_xid = pg_current_xact_id() AND public.ticket_test_cleanup_allowed() IS NOT TRUE THEN
      RAISE EXCEPTION 'Action confirmations must be consumed in a later transaction';
    END IF;

    check_at := NEW.consumed_at;
    IF session_user = 'doan2_app' THEN
      wall_now := clock_timestamp();
      IF wall_now >= OLD.expires_at THEN
        RAISE EXCEPTION 'Action confirmation has expired';
      END IF;
      check_at := GREATEST(NEW.consumed_at, wall_now);
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.auth_sessions s
      JOIN public.users u ON u.id = s.user_id
      WHERE s.token_hash = NEW.session_binding_hash
        AND s.user_id = NEW.actor_id
        AND s.status = 'authenticated'
        AND s.created_at <= check_at
        AND s.expires_at > check_at
        AND s.last_seen_at > check_at - interval '30 minutes'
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
          AND ac.expires_at < clock_timestamp()
          AND ac.created_at < clock_timestamp() - interval '5 minutes'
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
          AND ac.expires_at < clock_timestamp()
          AND ac.created_at < clock_timestamp() - interval '5 minutes'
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

CREATE OR REPLACE FUNCTION public.ticket_reply_draft_dependencies_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
DECLARE
  parent_row record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.ticket_test_cleanup_allowed() OR (
      (public.action_confirmation_maintenance_allowed() OR pg_trigger_depth() > 1)
      AND public.ticket_reply_draft_is_orphaned(
        OLD.ticket_id, OLD.actor_id, OLD.session_binding_hash, OLD.expected_revision, clock_timestamp()
      )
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
`;
