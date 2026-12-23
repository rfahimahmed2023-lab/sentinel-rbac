---------------------------------------------------------------- External anchor
-- The head of the selected chain, and the hash of one event in it, read in one snapshot.
-- Like the verifier it takes no organization, so one company cannot ask about another.
CREATE FUNCTION app.audit_chain_point(
  p_sequence bigint, OUT head_sequence bigint, OUT head_hash bytea, OUT event_hash bytea
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(h.sequence, 0), coalesce(h.hash, decode(repeat('00', 32), 'hex')),
    CASE WHEN c.org IS NULL
      THEN (SELECT e.hash FROM public.audit_events e WHERE e.organization_id IS NULL AND e.sequence = p_sequence)
      ELSE (SELECT e.hash FROM public.audit_events e WHERE e.organization_id = c.org AND e.sequence = p_sequence)
    END
  FROM (SELECT app.current_organization_id() AS org) c
  LEFT JOIN public.audit_chain_heads h ON h.chain_id = coalesce(c.org, '00000000-0000-0000-0000-000000000000')
$$;
--> statement-breakpoint
-- Lets the anchor job find every chain. Returns ids only, no hashes and no content.
CREATE FUNCTION app.audit_chain_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT chain_id FROM public.audit_chain_heads ORDER BY chain_id $$;
--> statement-breakpoint

---------------------------------------------------------------- Clean-up
-- The app may not delete these rows itself. The retention times are fixed here, so a compromised
-- app cannot use this to wipe recent sign-in history. Returns how many rows it removed; call it
-- until every count is 0. Audit events are never touched.
CREATE FUNCTION app.clean_up(
  OUT login_attempts bigint, OUT sessions bigint, OUT user_tokens bigint, OUT rate_limits bigint
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  DELETE FROM public.login_attempts WHERE id IN (
    SELECT id FROM public.login_attempts WHERE created_at < now() - interval '30 days' LIMIT 5000);
  GET DIAGNOSTICS login_attempts = ROW_COUNT;

  -- Their refresh tokens go with them.
  DELETE FROM public.sessions WHERE id IN (
    SELECT id FROM public.sessions WHERE least(revoked_at, expires_at) < now() - interval '30 days' LIMIT 5000);
  GET DIAGNOSTICS sessions = ROW_COUNT;

  DELETE FROM public.user_tokens WHERE id IN (
    SELECT id FROM public.user_tokens WHERE least(used_at, expires_at) < now() - interval '7 days' LIMIT 5000);
  GET DIAGNOSTICS user_tokens = ROW_COUNT;

  DELETE FROM public.rate_limits WHERE key IN (
    SELECT key FROM public.rate_limits WHERE resets_at < now() - interval '1 hour' LIMIT 5000);
  GET DIAGNOSTICS rate_limits = ROW_COUNT;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.audit_chain_point(bigint), app.audit_chain_ids(), app.clean_up() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.audit_chain_point(bigint), app.audit_chain_ids(), app.clean_up() TO sentinel_app;
