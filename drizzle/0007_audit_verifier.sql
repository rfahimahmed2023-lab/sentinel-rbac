-- Replaces the verifier with one that names the exact event that is wrong or missing, and the
-- hashes that prove it. Like before it takes no organization: it checks the selected company's
-- chain, or the no-company chain when none is selected.
DROP FUNCTION app.verify_audit_chain();
--> statement-breakpoint
CREATE FUNCTION app.verify_audit_chain(
  OUT verified_count bigint, OUT head_hash bytea,
  OUT broken_at bigint, OUT reason text, OUT expected_hash bytea, OUT actual_hash bytea
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_org  uuid := app.current_organization_id();
  v_head public.audit_chain_heads;
  v_hash bytea;
  e      public.audit_events;
BEGIN
  verified_count := 0;
  head_hash := decode(repeat('00', 32), 'hex');  -- What the first event must link to.

  -- Built as text so that each case can use the index. IS NOT DISTINCT FROM cannot, and would read
  -- every company's events.
  FOR e IN EXECUTE 'SELECT * FROM public.audit_events WHERE '
    || CASE WHEN v_org IS NULL THEN 'organization_id IS NULL' ELSE 'organization_id = $1' END
    || ' ORDER BY sequence' USING v_org
  LOOP
    IF e.sequence > verified_count + 1 THEN
      broken_at := verified_count + 1;
      reason := 'event_missing';
      -- The event after the gap still names the hash of the one before it.
      IF e.sequence = broken_at + 1 THEN expected_hash := e.previous_hash; END IF;
      RETURN;
    ELSIF e.sequence <= verified_count THEN
      broken_at := e.sequence; reason := 'unexpected_event'; actual_hash := e.hash;
      RETURN;
    END IF;

    v_hash := app.audit_event_hash(e);
    IF e.hash <> v_hash THEN
      broken_at := e.sequence; reason := 'content_changed'; expected_hash := e.hash; actual_hash := v_hash;
      RETURN;
    ELSIF e.previous_hash <> head_hash THEN
      -- This event is intact but names another hash for the one before it, so that one was
      -- rewritten and given a fresh hash. The first event has none before it, so it is itself wrong.
      reason := 'content_changed';
      IF verified_count = 0 THEN
        broken_at := 1; expected_hash := head_hash; actual_hash := e.previous_hash;
      ELSE
        broken_at := verified_count; expected_hash := e.previous_hash; actual_hash := head_hash;
      END IF;
      RETURN;
    END IF;
    verified_count := e.sequence;
    head_hash := e.hash;
  END LOOP;

  -- The recorded head reveals changes at the end of the chain, which no later event can.
  SELECT * INTO v_head FROM public.audit_chain_heads
    WHERE chain_id = coalesce(v_org, '00000000-0000-0000-0000-000000000000');
  v_head.sequence := coalesce(v_head.sequence, 0);
  IF v_head.sequence > verified_count THEN
    broken_at := verified_count + 1;
    reason := 'event_missing';
    IF v_head.sequence = broken_at THEN expected_hash := v_head.hash; END IF;
  ELSIF v_head.sequence < verified_count THEN
    broken_at := v_head.sequence + 1;
    reason := 'unexpected_event';
  ELSIF v_head.hash <> head_hash THEN
    broken_at := verified_count; reason := 'content_changed'; expected_hash := v_head.hash; actual_hash := head_hash;
  END IF;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.verify_audit_chain() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.verify_audit_chain() TO sentinel_app;
