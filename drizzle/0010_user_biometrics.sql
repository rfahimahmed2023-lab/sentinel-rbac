CREATE TABLE IF NOT EXISTS "user_biometrics" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "credential_id" text NOT NULL UNIQUE,
  "public_key" text NOT NULL,
  "sign_count" integer DEFAULT 0 NOT NULL,
  "device_name" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_biometrics_user_idx" ON "user_biometrics" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "user_recovery_codes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "code_hash" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_recovery_codes_user_idx" ON "user_recovery_codes" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "biometric_challenges" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "session_id" uuid REFERENCES "sessions"("id") ON DELETE CASCADE,
  "organization_id" uuid REFERENCES "organizations"("id") ON DELETE SET NULL,
  "purpose" text NOT NULL CHECK ("purpose" IN ('enroll', 'verify', 'login')),
  "challenge" text NOT NULL,
  "rp_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "biometric_challenges_user_idx" ON "biometric_challenges" ("user_id");
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sentinel_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "user_biometrics" TO sentinel_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "user_recovery_codes" TO sentinel_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "biometric_challenges" TO sentinel_app;
  END IF;
END $$;
