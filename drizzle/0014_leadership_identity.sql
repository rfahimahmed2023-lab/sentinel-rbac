-- The names and photos of Leadership are for Leadership alone. HR's Department Admin governs everyone else's.
CREATE OR REPLACE FUNCTION app.guard_corporate_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT app.is_people_authority() OR (OLD.workspace_tier = 'leadership' AND app.current_workspace_tier() <> 'leadership') THEN
    RAISE EXCEPTION 'only HR and Leadership may change a corporate identity, and only Leadership its own' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
