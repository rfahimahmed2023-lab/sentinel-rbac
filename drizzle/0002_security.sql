-- Everything Drizzle cannot express: grants, triggers, the audit chain and seed data.

---------------------------------------------------------------- Grants
-- The app gets only what it needs. It never gets TRUNCATE, and never owns a table.
GRANT USAGE ON SCHEMA public TO sentinel_app;
--> statement-breakpoint
GRANT SELECT ON permissions, system_role_permissions TO sentinel_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON users, sessions, refresh_tokens, user_tokens, organizations, invitations TO sentinel_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON memberships, roles TO sentinel_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON role_permissions, membership_roles TO sentinel_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON login_attempts, audit_events TO sentinel_app;
--> statement-breakpoint

---------------------------------------------------------------- Permission list
INSERT INTO permissions (key, description) VALUES
  ('org.read',       'See company details'),
  ('org.manage',     'Change company settings'),
  ('members.read',   'List members'),
  ('members.invite', 'Send and cancel invites'),
  ('members.update', 'Suspend and reactivate members'),
  ('members.remove', 'Remove a member'),
  ('roles.read',     'See roles and their permissions'),
  ('roles.manage',   'Create, edit and delete custom roles'),
  ('roles.assign',   'Change a member''s roles'),
  ('audit.read',     'View the audit log'),
  ('audit.export',   'Export the audit log');
--> statement-breakpoint
INSERT INTO system_role_permissions (system_role, permission_key)
  SELECT 'owner'::system_role, key FROM permissions
  UNION ALL
  SELECT 'admin', key FROM permissions WHERE key <> 'org.manage'
  UNION ALL
  SELECT 'auditor', key FROM permissions
    WHERE key IN ('org.read', 'members.read', 'roles.read', 'audit.read', 'audit.export')
  UNION ALL
  SELECT 'member', key FROM permissions WHERE key IN ('org.read', 'members.read');
--> statement-breakpoint

---------------------------------------------------------------- System roles for each new company
-- SECURITY DEFINER because the app is not allowed to write system roles itself.
CREATE FUNCTION app.seed_system_roles() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  INSERT INTO public.roles (organization_id, name, system_role)
    SELECT NEW.id, initcap(r::text), r
    FROM unnest(enum_range(NULL::public.system_role)) AS r;

  INSERT INTO public.role_permissions (organization_id, role_id, permission_key)
    SELECT r.organization_id, r.id, p.permission_key
    FROM public.roles r
    JOIN public.system_role_permissions p ON p.system_role = r.system_role
    WHERE r.organization_id = NEW.id;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER organizations_seed_system_roles
  AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION app.seed_system_roles();
--> statement-breakpoint

---------------------------------------------------------------- Invite links
-- An invite link arrives before the company is known. This reveals only which company it is for;
-- the app then selects that company and reads the invitation under normal row security.
CREATE FUNCTION app.invitation_organization_id(p_token_hash bytea) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT organization_id FROM public.invitations WHERE token_hash = p_token_hash $$;
--> statement-breakpoint

---------------------------------------------------------------- Audit hash chain
-- hash = SHA-256 of the previous hash plus every recorded field, as a JSON array. The array keeps
-- field boundaries and NULLs unambiguous. If the columns change, add a 'v2' branch and keep 'v1',
-- or existing events will stop verifying.
CREATE FUNCTION app.audit_event_hash(e public.audit_events) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT sha256(convert_to(jsonb_build_array(
    'v1',
    encode(e.previous_hash, 'hex'),
    e.sequence::text,
    e.id::text,
    e.organization_id::text,
    to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    e.actor_type::text,
    e.actor_user_id::text,
    e.session_id::text,
    e.action,
    e.outcome::text,
    e.target_type,
    e.target_id,
    e.changes,
    e.ip::text,
    e.user_agent,
    e.request_id
  )::text, 'UTF8'))
$$;
--> statement-breakpoint
CREATE FUNCTION app.link_audit_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_chain_id uuid := coalesce(NEW.organization_id, '00000000-0000-0000-0000-000000000000');
  v_head     public.audit_chain_heads;
BEGIN
  INSERT INTO public.audit_chain_heads (chain_id, sequence, hash)
    VALUES (v_chain_id, 0, decode(repeat('00', 32), 'hex'))
    ON CONFLICT (chain_id) DO NOTHING;

  -- Held until commit, so events in one company are written strictly one after another.
  SELECT * INTO STRICT v_head FROM public.audit_chain_heads WHERE chain_id = v_chain_id FOR UPDATE;

  NEW.sequence      := v_head.sequence + 1;
  NEW.created_at    := clock_timestamp();
  NEW.previous_hash := v_head.hash;
  NEW.hash          := app.audit_event_hash(NEW);

  UPDATE public.audit_chain_heads SET sequence = NEW.sequence, hash = NEW.hash WHERE chain_id = v_chain_id;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER audit_events_link
  BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION app.link_audit_event();
--> statement-breakpoint
CREATE FUNCTION app.reject_audit_change() RETURNS trigger
LANGUAGE plpgsql
AS $$ BEGIN RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = 'insufficient_privilege'; END $$;
--> statement-breakpoint
-- The app already lacks these privileges. The triggers stop the owner role doing it by accident.
CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION app.reject_audit_change();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION app.reject_audit_change();
--> statement-breakpoint
-- Verifies the selected company's chain, or the no-company chain when none is selected. There is
-- deliberately no organization parameter, so one company can never ask about another.
CREATE FUNCTION app.verify_audit_chain(
  OUT valid boolean, OUT events_checked bigint, OUT first_bad_sequence bigint, OUT problem text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_org       uuid  := app.current_organization_id();
  v_genesis   bytea := decode(repeat('00', 32), 'hex');
  v_last_hash bytea;
  v_head      public.audit_chain_heads;
BEGIN
  SELECT count(*), (array_agg(e.hash ORDER BY e.sequence DESC))[1]
    INTO events_checked, v_last_hash
    FROM public.audit_events e WHERE e.organization_id IS NOT DISTINCT FROM v_org;

  SELECT c.sequence, c.problem INTO first_bad_sequence, problem
  FROM (
    SELECT e.sequence,
      CASE
        WHEN e.sequence <> row_number() OVER w THEN 'an event before this one is missing'
        WHEN e.previous_hash <> coalesce(lag(e.hash) OVER w, v_genesis) THEN 'does not link to the event before it'
        WHEN e.hash <> app.audit_event_hash(e) THEN 'content was changed'
      END AS problem
    FROM public.audit_events e
    WHERE e.organization_id IS NOT DISTINCT FROM v_org
    WINDOW w AS (ORDER BY e.sequence)
  ) c
  WHERE c.problem IS NOT NULL ORDER BY c.sequence LIMIT 1;

  IF problem IS NULL THEN
    SELECT * INTO v_head FROM public.audit_chain_heads
      WHERE chain_id = coalesce(v_org, '00000000-0000-0000-0000-000000000000');
    IF coalesce(v_head.sequence, 0) <> events_checked
       OR coalesce(v_head.hash, v_genesis) <> coalesce(v_last_hash, v_genesis) THEN
      first_bad_sequence := events_checked + 1;
      problem := 'the newest events do not match the recorded chain head';
    END IF;
  END IF;
  valid := problem IS NULL;
END $$;
--> statement-breakpoint

---------------------------------------------------------------- Function access
-- PostgreSQL lets everyone execute new functions by default. Close that, then open only these.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app.current_organization_id(), app.current_user_id(),
  app.invitation_organization_id(bytea), app.verify_audit_chain()
  TO sentinel_app;
