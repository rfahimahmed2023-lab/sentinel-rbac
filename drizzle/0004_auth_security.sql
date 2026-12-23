-- Severity joins the hash only when it is not 'info'. Events written before this migration are all
-- 'info', so their hashes still verify, and raising or lowering a severity later is detected.
CREATE OR REPLACE FUNCTION app.audit_event_hash(e public.audit_events) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT sha256(convert_to((jsonb_build_array(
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
  ) || CASE WHEN e.severity = 'info' THEN '[]'::jsonb ELSE jsonb_build_array(e.severity::text) END)::text, 'UTF8'))
$$;
--> statement-breakpoint
-- An attempt is stored as failed before the password is checked, then marked with its real result.
GRANT UPDATE (succeeded, failure_reason) ON login_attempts TO sentinel_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON rate_limits TO sentinel_app;
