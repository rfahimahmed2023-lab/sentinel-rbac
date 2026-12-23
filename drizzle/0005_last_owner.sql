-- The service refuses to remove a company's last Owner. This is the backstop for bugs, races and
-- manual SQL. It runs at commit, so a transaction may swap Owners in any order.
CREATE FUNCTION app.require_active_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- The lock makes two transactions that each remove a different Owner take turns.
  PERFORM 1 FROM public.organizations
    WHERE id = OLD.organization_id AND status <> 'closed' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.membership_roles mr
    JOIN public.roles r ON r.organization_id = mr.organization_id AND r.id = mr.role_id
    JOIN public.memberships m ON m.organization_id = mr.organization_id AND m.id = mr.membership_id
    WHERE mr.organization_id = OLD.organization_id AND r.system_role = 'owner' AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'organization % would have no active owner', OLD.organization_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.require_active_owner() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER membership_roles_keep_owner
  AFTER UPDATE OR DELETE ON membership_roles DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION app.require_active_owner();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER memberships_keep_owner
  AFTER UPDATE OF status ON memberships DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (OLD.status = 'active' AND NEW.status <> 'active')
  EXECUTE FUNCTION app.require_active_owner();
