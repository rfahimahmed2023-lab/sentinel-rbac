-- Heimdall v2, pass 1B: expired grants, incident notes, Auditors in the SOC, and department records written by admins only.
-- 'expired' cannot be used in the transaction that adds it, so nothing below names it outside a plpgsql body.

ALTER TYPE "public"."request_status" ADD VALUE 'expired';
--> statement-breakpoint
ALTER TABLE "security_incidents" ADD COLUMN "resolution_note" text;
--> statement-breakpoint
ALTER TABLE "security_incidents" ADD CONSTRAINT "security_incidents_resolution_explained" CHECK ("security_incidents"."status" <> 'resolved' or "security_incidents"."resolution_note" is not null);
--> statement-breakpoint

---------------------------------------------------------------- Who works on incidents
-- Leadership, the IT department's admin, or an Auditor of the v1 console. Row security and the enforcement point both ask
-- these functions.
CREATE FUNCTION app.is_auditor() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT EXISTS (
  SELECT 1 FROM public.membership_roles mr
  JOIN public.roles r ON r.organization_id = mr.organization_id AND r.id = mr.role_id
  WHERE mr.organization_id = app.current_organization_id() AND mr.membership_id = app.current_membership_id()
    AND r.system_role = 'auditor') $$;
--> statement-breakpoint
CREATE FUNCTION app.is_incident_responder() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT coalesce(app.current_workspace_tier() = 'leadership'
  OR (app.current_workspace_tier() = 'dept_admin' AND app.current_department() = 'it'), false) OR app.is_auditor() $$;
--> statement-breakpoint

---------------------------------------------------------------- Policies
ALTER POLICY "department_records_insert" ON "department_records" TO sentinel_app WITH CHECK ("department_records"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership' or ("department_records"."department" = (select app.current_department()) and (select app.current_workspace_tier()) = 'dept_admin')));
--> statement-breakpoint
ALTER POLICY "department_records_update" ON "department_records" TO sentinel_app USING ("department_records"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership' or ("department_records"."department" = (select app.current_department()) and (select app.current_workspace_tier()) = 'dept_admin'))) WITH CHECK ("department_records"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership' or ("department_records"."department" = (select app.current_department()) and (select app.current_workspace_tier()) = 'dept_admin')));
--> statement-breakpoint
ALTER POLICY "policy_decisions_select" ON "policy_decisions" TO sentinel_app USING ("policy_decisions"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership' or ((select app.current_workspace_tier()) = 'dept_admin'
        and (select app.current_department()) in ("policy_decisions"."actor_department", "policy_decisions"."target_department"))
        or "policy_decisions"."id" in (select i.policy_decision_id from security_incidents i)));
--> statement-breakpoint
ALTER POLICY "security_incidents_select" ON "security_incidents" TO sentinel_app USING ("security_incidents"."organization_id" = (select app.current_organization_id()) and (select app.is_incident_responder()));
--> statement-breakpoint
ALTER POLICY "security_incidents_update" ON "security_incidents" TO sentinel_app USING ("security_incidents"."organization_id" = (select app.current_organization_id()) and (select app.is_incident_responder())) WITH CHECK ("security_incidents"."organization_id" = (select app.current_organization_id()) and (select app.is_incident_responder()));
--> statement-breakpoint
GRANT UPDATE (resolution_note) ON security_incidents TO sentinel_app;
--> statement-breakpoint

---------------------------------------------------------------- Grants that ran out
-- For the scheduled job, which has no company. A grant already stops at its minute without this: app.jit_departments()
-- looks at the clock. This only writes down that it did. Returns how many; call it until that is 0.
CREATE FUNCTION app.expire_jit_grants() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  g record;
  n integer := 0;
BEGIN
  -- Company by company in id order, as every other writer to several chains does, so two of them cannot deadlock.
  FOR g IN
    SELECT id, organization_id, requester_membership_id, target_department, duration_minutes FROM public.jit_access_requests
    WHERE status = 'approved' AND decided_at + make_interval(mins => duration_minutes) <= now()
    ORDER BY organization_id, id LIMIT 500 FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.jit_access_requests SET status = 'expired', updated_at = now() WHERE id = g.id;
    INSERT INTO public.audit_events (organization_id, actor_type, action, outcome, target_type, target_id, changes)
      VALUES (g.organization_id, 'system', 'jit.expired', 'success', 'jit_access_request', g.id::text, jsonb_build_object(
        'requester', g.requester_membership_id, 'target_department', g.target_department, 'duration_minutes', g.duration_minutes));
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
--> statement-breakpoint

---------------------------------------------------------------- Security posture
-- Counts for the whole company. SECURITY DEFINER because a responder may see the numbers, but not the desk sessions and
-- decisions behind them. The newest link of the chain is recomputed here; the whole chain is the verifier's work.
CREATE FUNCTION app.soc_posture() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_org    uuid := app.current_organization_id();
  v_head   public.audit_chain_heads;
  v_newest public.audit_events;
BEGIN
  IF NOT app.is_incident_responder() THEN
    RAISE EXCEPTION 'only incident responders may see the posture' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO v_head FROM public.audit_chain_heads WHERE chain_id = v_org;
  SELECT * INTO v_newest FROM public.audit_events WHERE organization_id = v_org ORDER BY sequence DESC LIMIT 1;
  RETURN jsonb_build_object(
    'activeDeskSessions', (SELECT count(*) FROM public.desk_sessions WHERE organization_id = v_org AND clocked_out_at IS NULL),
    'activeJitGrants', (SELECT count(*) FROM public.jit_access_requests WHERE organization_id = v_org AND status = 'approved'
      AND approver_membership_id IS NOT NULL AND decided_at <= now() AND now() < decided_at + make_interval(mins => duration_minutes)),
    'incidents', (SELECT jsonb_build_object(
        'open', count(*) FILTER (WHERE status = 'open'), 'investigating', count(*) FILTER (WHERE status = 'investigating'),
        'contained', count(*) FILTER (WHERE status = 'contained'), 'resolved', count(*) FILTER (WHERE status = 'resolved'))
      FROM public.security_incidents WHERE organization_id = v_org),
    'decisions24h', (SELECT jsonb_build_object(
        'allow', count(*) FILTER (WHERE decision = 'ALLOW'), 'deny', count(*) FILTER (WHERE decision = 'DENY'),
        'p50LatencyUs', round(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_us)),
        'p95LatencyUs', round(percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_us)))
      FROM public.policy_decisions WHERE organization_id = v_org AND NOT simulated AND created_at > now() - interval '24 hours'),
    'chain', jsonb_build_object(
      'sequence', coalesce(v_head.sequence, 0), 'headHash', encode(v_head.hash, 'hex'),
      'headVerified', coalesce(v_head.sequence = v_newest.sequence AND v_head.hash = v_newest.hash
        AND v_newest.hash = app.audit_event_hash(v_newest), false),
      'lastFullCheck', (SELECT jsonb_build_object('valid', action = 'audit.chain_verified', 'checkedAt', created_at)
        FROM public.audit_events WHERE organization_id = v_org AND action IN ('audit.chain_verified', 'audit.chain_broken')
        ORDER BY created_at DESC LIMIT 1)));
END $$;
--> statement-breakpoint

-- Whether an incident's evidence still is what it was: the event in the chain has the hash that was copied then, and its
-- content still gives that hash.
CREATE FUNCTION app.evidence_intact(p_event_id uuid, p_hash bytea) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM public.audit_events e WHERE e.id = p_event_id
  AND e.organization_id = app.current_organization_id() AND e.hash = p_hash AND app.audit_event_hash(e) = p_hash) $$;
--> statement-breakpoint

---------------------------------------------------------------- The public sandbox
-- Builds two linked audit events in memory, changes one, and hashes it with the function that guards the real chain. It
-- reads and writes no table: STABLE makes PostgreSQL refuse a write.
CREATE FUNCTION app.demonstrate_tampering() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  original  public.audit_events;
  forged    public.audit_events;
  following public.audit_events;
BEGIN
  original.sequence      := 41;
  original.id            := '01900000-0000-7000-8000-000000000041';
  original.organization_id := '01900000-0000-7000-8000-000000000001';
  original.created_at    := '2026-01-15 09:30:00+00';
  original.actor_type    := 'user';
  original.actor_user_id := '01900000-0000-7000-8000-000000000002';
  original.action        := 'members.roles_changed';
  original.outcome       := 'success';
  original.severity      := 'warning';
  original.target_type   := 'membership';
  original.target_id     := '01900000-0000-7000-8000-000000000003';
  original.changes       := '{"roles": {"from": "Member", "to": "Admin"}}';
  original.previous_hash := sha256('event 40');
  original.hash          := app.audit_event_hash(original);

  following := original;
  following.sequence      := 42;
  following.previous_hash := original.hash;

  -- Someone hides that a member was made an Admin, and leaves the stored hash as it was.
  forged := original;
  forged.changes := jsonb_set(original.changes, '{roles,to}', '"Member"');

  RETURN jsonb_build_object(
    'sequence', original.sequence, 'action', original.action, 'tamperedField', 'changes.roles.to',
    'originalValue', original.changes #>> '{roles,to}', 'tamperedValue', forged.changes #>> '{roles,to}',
    'expectedHash', encode(forged.hash, 'hex'), 'actualHash', encode(app.audit_event_hash(forged), 'hex'),
    'nextEventPreviousHash', encode(following.previous_hash, 'hex'));
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.is_auditor(), app.is_incident_responder(), app.expire_jit_grants(), app.soc_posture(),
  app.evidence_intact(uuid, bytea), app.demonstrate_tampering() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.is_auditor(), app.is_incident_responder(), app.expire_jit_grants(), app.soc_posture(),
  app.evidence_intact(uuid, bytea), app.demonstrate_tampering() TO sentinel_app;
