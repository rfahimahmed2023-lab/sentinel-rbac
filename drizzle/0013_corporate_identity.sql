ALTER TABLE "memberships" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "avatar_url" text;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_avatar_small_image" CHECK ("memberships"."avatar_url" ~ '^data:image/(webp|jpeg|png)\u003Bbase64,[A-Za-z0-9+/]+={0,2}$' and octet_length("memberships"."avatar_url") <= 65536);--> statement-breakpoint
-- Everyone keeps the photo they have, in each of their companies. The column on users stays as it is, but nothing reads it now.
UPDATE memberships m SET avatar_url = u.avatar_url FROM users u WHERE u.id = m.user_id AND u.avatar_url IS NOT NULL;
--> statement-breakpoint
-- HR's Department Admin and Leadership govern names and photos. The enforcement point decides that first. This holds even if a
-- later handler forgets to ask it.
CREATE FUNCTION app.guard_corporate_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT app.is_people_authority() THEN
    RAISE EXCEPTION 'only HR and Leadership may change a corporate identity' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.guard_corporate_identity() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER memberships_guard_identity
  BEFORE UPDATE OF name, avatar_url ON memberships FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.avatar_url IS DISTINCT FROM NEW.avatar_url)
  EXECUTE FUNCTION app.guard_corporate_identity();
