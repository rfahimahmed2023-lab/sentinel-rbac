-- Heimdall v2, pass 1A. Generated from src/db/schema/ecosystem.ts, then completed by hand:
--   the functions the policies call, the grants, the promotion of Owners and the append-only triggers;
--   ON DELETE SET NULL names its one column, because clearing organization_id too would always fail.

CREATE TYPE "public"."department" AS ENUM('engineering', 'hr', 'finance', 'it', 'executive');
--> statement-breakpoint
CREATE TYPE "public"."workspace_tier" AS ENUM('member', 'admin', 'dept_admin', 'leadership');
--> statement-breakpoint
CREATE TYPE "public"."approval_kind" AS ENUM('timecard', 'expense', 'project_access');
--> statement-breakpoint
CREATE TYPE "public"."incident_status" AS ENUM('open', 'investigating', 'contained', 'resolved');
--> statement-breakpoint
CREATE TYPE "public"."policy_decision" AS ENUM('ALLOW', 'DENY');
--> statement-breakpoint
CREATE TYPE "public"."policy_severity" AS ENUM('info', 'warning', 'high', 'critical');
--> statement-breakpoint
CREATE TYPE "public"."request_status" AS ENUM('pending', 'approved', 'rejected', 'cancelled', 'revoked');
--> statement-breakpoint
CREATE TYPE "public"."work_item_scope" AS ENUM('personal', 'team');
--> statement-breakpoint
CREATE TYPE "public"."work_item_status" AS ENUM('todo', 'in_progress', 'done', 'cancelled');
--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"kind" "approval_kind" NOT NULL,
	"department" "department" NOT NULL,
	"requester_membership_id" uuid NOT NULL,
	"approver_membership_id" uuid,
	"status" "request_status" DEFAULT 'pending' NOT NULL,
	"amount_cents" integer,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_requests_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "approval_requests_no_self_approval" CHECK ("approval_requests"."requester_membership_id" <> "approval_requests"."approver_membership_id"),
	CONSTRAINT "approval_requests_decided" CHECK ("approval_requests"."status" not in ('approved', 'rejected') or "approval_requests"."decided_at" is not null),
	CONSTRAINT "approval_requests_expense_amount" CHECK (("approval_requests"."kind" = 'expense') = ("approval_requests"."amount_cents" is not null) and "approval_requests"."amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "approval_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "department_records" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"department" "department" NOT NULL,
	"title" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "department_records_org_id_key" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "department_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "desk_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"session_id" uuid,
	"clocked_in_at" timestamp with time zone DEFAULT now() NOT NULL,
	"clocked_out_at" timestamp with time zone,
	CONSTRAINT "desk_sessions_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "desk_sessions_out_after_in" CHECK ("desk_sessions"."clocked_out_at" >= "desk_sessions"."clocked_in_at")
);
--> statement-breakpoint
ALTER TABLE "desk_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "jit_access_requests" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"requester_membership_id" uuid NOT NULL,
	"approver_membership_id" uuid,
	"target_department" "department" NOT NULL,
	"reason" text NOT NULL,
	"duration_minutes" integer NOT NULL,
	"status" "request_status" DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jit_access_requests_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "jit_access_requests_duration" CHECK ("jit_access_requests"."duration_minutes" > 0 and "jit_access_requests"."duration_minutes" <= 2880),
	CONSTRAINT "jit_access_requests_no_self_approval" CHECK ("jit_access_requests"."requester_membership_id" <> "jit_access_requests"."approver_membership_id"),
	CONSTRAINT "jit_access_requests_decided" CHECK ("jit_access_requests"."status" not in ('approved', 'rejected') or "jit_access_requests"."decided_at" is not null),
	CONSTRAINT "jit_access_requests_revoked" CHECK (("jit_access_requests"."status" = 'revoked') = ("jit_access_requests"."revoked_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "jit_access_requests" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "policy_decisions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"decision" "policy_decision" NOT NULL,
	"rule_id" text NOT NULL,
	"severity" "policy_severity" NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"actor_department" "department",
	"target_department" "department",
	"resource_path" text NOT NULL,
	"latency_us" integer NOT NULL,
	"reason" text NOT NULL,
	"simulated" boolean DEFAULT false NOT NULL,
	"audit_event_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policy_decisions_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "policy_decisions_latency" CHECK ("policy_decisions"."latency_us" >= 0),
	CONSTRAINT "policy_decisions_denial_audited" CHECK ("policy_decisions"."decision" = 'ALLOW' or "policy_decisions"."audit_event_id" is not null)
);
--> statement-breakpoint
ALTER TABLE "policy_decisions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "policy_exceptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"rule_id" text NOT NULL,
	"target_department" "department",
	"justification" text NOT NULL,
	"requester_membership_id" uuid NOT NULL,
	"approver_membership_id" uuid,
	"status" "request_status" DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"audit_event_id" uuid,
	"policy_decision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "policy_exceptions_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "policy_exceptions_no_self_approval" CHECK ("policy_exceptions"."requester_membership_id" <> "policy_exceptions"."approver_membership_id"),
	CONSTRAINT "policy_exceptions_audited_twice" CHECK ("policy_exceptions"."status" <> 'approved'
      or ("policy_exceptions"."decided_at" is not null and "policy_exceptions"."audit_event_id" is not null and "policy_exceptions"."policy_decision_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "policy_exceptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "security_incidents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"status" "incident_status" DEFAULT 'open' NOT NULL,
	"severity" "policy_severity" NOT NULL,
	"summary" text NOT NULL,
	"audit_event_id" uuid NOT NULL,
	"policy_decision_id" uuid NOT NULL,
	"evidence_hash" "bytea" NOT NULL,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "security_incidents_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "security_incidents_hash_length" CHECK (octet_length("security_incidents"."evidence_hash") = 32),
	CONSTRAINT "security_incidents_resolved" CHECK (("security_incidents"."status" = 'resolved') = ("security_incidents"."resolved_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "security_incidents" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TABLE "work_items" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"organization_id" uuid NOT NULL,
	"department" "department" NOT NULL,
	"scope" "work_item_scope" DEFAULT 'team' NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" "work_item_status" DEFAULT 'todo' NOT NULL,
	"assignee_membership_id" uuid,
	"created_by_membership_id" uuid,
	"due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_items_org_id_key" UNIQUE("organization_id","id")
);
--> statement-breakpoint
ALTER TABLE "work_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "department" "department" DEFAULT 'engineering' NOT NULL;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "workspace_tier" "workspace_tier" DEFAULT 'member' NOT NULL;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "offboarded_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "token_version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
CREATE INDEX "approval_requests_org_department_idx" ON "approval_requests" USING btree ("organization_id","department","status");
--> statement-breakpoint
CREATE INDEX "approval_requests_org_requester_idx" ON "approval_requests" USING btree ("organization_id","requester_membership_id");
--> statement-breakpoint
CREATE INDEX "department_records_org_department_idx" ON "department_records" USING btree ("organization_id","department","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "desk_sessions_one_open_per_member" ON "desk_sessions" USING btree ("organization_id","membership_id") WHERE "desk_sessions"."clocked_out_at" is null;
--> statement-breakpoint
CREATE INDEX "jit_access_requests_org_requester_idx" ON "jit_access_requests" USING btree ("organization_id","requester_membership_id","status");
--> statement-breakpoint
CREATE INDEX "policy_decisions_org_time_idx" ON "policy_decisions" USING btree ("organization_id","created_at");
--> statement-breakpoint
CREATE INDEX "security_incidents_org_status_idx" ON "security_incidents" USING btree ("organization_id","status","created_at");
--> statement-breakpoint
CREATE INDEX "work_items_org_department_idx" ON "work_items" USING btree ("organization_id","department","status");
--> statement-breakpoint
CREATE INDEX "work_items_org_assignee_idx" ON "work_items" USING btree ("organization_id","assignee_membership_id");
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_org_id_key" UNIQUE("organization_id","id");
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_offboarded_is_suspended" CHECK ("memberships"."offboarded_at" is null or "memberships"."status" = 'suspended');
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requester_fk" FOREIGN KEY ("organization_id","requester_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_approver_fk" FOREIGN KEY ("organization_id","approver_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE set null ("approver_membership_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "department_records" ADD CONSTRAINT "department_records_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "department_records" ADD CONSTRAINT "department_records_created_by_fk" FOREIGN KEY ("organization_id","created_by_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE set null ("created_by_membership_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "desk_sessions" ADD CONSTRAINT "desk_sessions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "desk_sessions" ADD CONSTRAINT "desk_sessions_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "desk_sessions" ADD CONSTRAINT "desk_sessions_membership_fk" FOREIGN KEY ("organization_id","membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "jit_access_requests" ADD CONSTRAINT "jit_access_requests_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "jit_access_requests" ADD CONSTRAINT "jit_access_requests_requester_fk" FOREIGN KEY ("organization_id","requester_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "jit_access_requests" ADD CONSTRAINT "jit_access_requests_approver_fk" FOREIGN KEY ("organization_id","approver_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE set null ("approver_membership_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_decisions" ADD CONSTRAINT "policy_decisions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_decisions" ADD CONSTRAINT "policy_decisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_decisions" ADD CONSTRAINT "policy_decisions_audit_event_fk" FOREIGN KEY ("organization_id","audit_event_id") REFERENCES "public"."audit_events"("organization_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_exceptions" ADD CONSTRAINT "policy_exceptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_exceptions" ADD CONSTRAINT "policy_exceptions_requester_fk" FOREIGN KEY ("organization_id","requester_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_exceptions" ADD CONSTRAINT "policy_exceptions_approver_fk" FOREIGN KEY ("organization_id","approver_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE set null ("approver_membership_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_exceptions" ADD CONSTRAINT "policy_exceptions_audit_event_fk" FOREIGN KEY ("organization_id","audit_event_id") REFERENCES "public"."audit_events"("organization_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "policy_exceptions" ADD CONSTRAINT "policy_exceptions_policy_decision_fk" FOREIGN KEY ("organization_id","policy_decision_id") REFERENCES "public"."policy_decisions"("organization_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_incidents" ADD CONSTRAINT "security_incidents_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_incidents" ADD CONSTRAINT "security_incidents_audit_event_fk" FOREIGN KEY ("organization_id","audit_event_id") REFERENCES "public"."audit_events"("organization_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "security_incidents" ADD CONSTRAINT "security_incidents_policy_decision_fk" FOREIGN KEY ("organization_id","policy_decision_id") REFERENCES "public"."policy_decisions"("organization_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_assignee_fk" FOREIGN KEY ("organization_id","assignee_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE set null ("assignee_membership_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_items" ADD CONSTRAINT "work_items_created_by_fk" FOREIGN KEY ("organization_id","created_by_membership_id") REFERENCES "public"."memberships"("organization_id","id") ON DELETE set null ("created_by_membership_id") ON UPDATE no action;
--> statement-breakpoint

---------------------------------------------------------------- Who is asking
-- Set for one transaction by the enforcement point, from the live membership and never from the token.
-- Empty when unset, so that a query without them matches nothing instead of failing on a cast.
CREATE FUNCTION app.current_department() RETURNS public.department
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT nullif(current_setting('app.department', true), '')::public.department $$;
--> statement-breakpoint
CREATE FUNCTION app.current_workspace_tier() RETURNS public.workspace_tier
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT nullif(current_setting('app.workspace_tier', true), '')::public.workspace_tier $$;
--> statement-breakpoint
-- Leadership, or the HR department's admin: whoever may offboard people.
CREATE FUNCTION app.is_people_authority() RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE
AS $$ SELECT coalesce(app.current_workspace_tier() = 'leadership'
  OR (app.current_workspace_tier() = 'dept_admin' AND app.current_department() = 'hr'), false) $$;
--> statement-breakpoint
CREATE FUNCTION app.current_membership_id() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT id FROM public.memberships
  WHERE organization_id = app.current_organization_id() AND user_id = app.current_user_id() $$;
--> statement-breakpoint
-- The departments a just-in-time grant opens right now. Row security and the enforcement point both ask this one
-- function, so they cannot disagree. A grant whose approver was removed since opens nothing.
CREATE FUNCTION app.jit_departments() RETURNS SETOF public.department
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT target_department FROM public.jit_access_requests
  WHERE organization_id = app.current_organization_id() AND requester_membership_id = app.current_membership_id()
    AND status = 'approved' AND approver_membership_id IS NOT NULL
    AND decided_at <= now() AND now() < decided_at + make_interval(mins => duration_minutes) $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.current_department(), app.current_workspace_tier(), app.is_people_authority(),
  app.current_membership_id(), app.jit_departments() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.current_department(), app.current_workspace_tier(), app.is_people_authority(),
  app.current_membership_id(), app.jit_departments() TO sentinel_app;
--> statement-breakpoint

---------------------------------------------------------------- Policies
CREATE POLICY "approval_requests_select" ON "approval_requests" AS PERMISSIVE FOR SELECT TO "sentinel_app" USING ("approval_requests"."organization_id" = (select app.current_organization_id()) and ("approval_requests"."requester_membership_id" = (select app.current_membership_id()) or ((select app.current_workspace_tier()) = 'leadership' or ("approval_requests"."department" = (select app.current_department()) and (select app.current_workspace_tier()) in ('admin', 'dept_admin')))));
--> statement-breakpoint
CREATE POLICY "approval_requests_insert" ON "approval_requests" AS PERMISSIVE FOR INSERT TO "sentinel_app" WITH CHECK ("approval_requests"."organization_id" = (select app.current_organization_id()) and "approval_requests"."requester_membership_id" = (select app.current_membership_id()) and "approval_requests"."status" = 'pending' and "approval_requests"."approver_membership_id" is null);
--> statement-breakpoint
CREATE POLICY "approval_requests_update" ON "approval_requests" AS PERMISSIVE FOR UPDATE TO "sentinel_app" USING ("approval_requests"."organization_id" = (select app.current_organization_id()) and ("approval_requests"."requester_membership_id" = (select app.current_membership_id()) or ((select app.current_workspace_tier()) = 'leadership' or ("approval_requests"."department" = (select app.current_department()) and (select app.current_workspace_tier()) in ('admin', 'dept_admin'))))) WITH CHECK ("approval_requests"."organization_id" = (select app.current_organization_id()) and ("approval_requests"."requester_membership_id" = (select app.current_membership_id()) or ((select app.current_workspace_tier()) = 'leadership' or ("approval_requests"."department" = (select app.current_department()) and (select app.current_workspace_tier()) in ('admin', 'dept_admin')))) and (
          "approval_requests"."status" not in ('approved', 'rejected') or ("approval_requests"."approver_membership_id" = (select app.current_membership_id()) and ((select app.current_workspace_tier()) = 'leadership' or ("approval_requests"."department" = (select app.current_department()) and (select app.current_workspace_tier()) in ('admin', 'dept_admin'))))));
--> statement-breakpoint
CREATE POLICY "department_records_select" ON "department_records" AS PERMISSIVE FOR SELECT TO "sentinel_app" USING ("department_records"."organization_id" = (select app.current_organization_id()) and ("department_records"."department" = (select app.current_department()) or (select app.current_workspace_tier()) = 'leadership'
          or "department_records"."department" in (select app.jit_departments())));
--> statement-breakpoint
CREATE POLICY "department_records_insert" ON "department_records" AS PERMISSIVE FOR INSERT TO "sentinel_app" WITH CHECK ("department_records"."organization_id" = (select app.current_organization_id()) and ("department_records"."department" = (select app.current_department()) or (select app.current_workspace_tier()) = 'leadership'));
--> statement-breakpoint
CREATE POLICY "department_records_update" ON "department_records" AS PERMISSIVE FOR UPDATE TO "sentinel_app" USING ("department_records"."organization_id" = (select app.current_organization_id()) and ("department_records"."department" = (select app.current_department()) or (select app.current_workspace_tier()) = 'leadership')) WITH CHECK ("department_records"."organization_id" = (select app.current_organization_id()) and ("department_records"."department" = (select app.current_department()) or (select app.current_workspace_tier()) = 'leadership'));
--> statement-breakpoint
CREATE POLICY "desk_sessions_select" ON "desk_sessions" AS PERMISSIVE FOR SELECT TO "sentinel_app" USING ("desk_sessions"."organization_id" = (select app.current_organization_id()) and ("desk_sessions"."membership_id" = (select app.current_membership_id()) or (select app.is_people_authority())));
--> statement-breakpoint
CREATE POLICY "desk_sessions_insert" ON "desk_sessions" AS PERMISSIVE FOR INSERT TO "sentinel_app" WITH CHECK ("desk_sessions"."organization_id" = (select app.current_organization_id()) and "desk_sessions"."membership_id" = (select app.current_membership_id()));
--> statement-breakpoint
CREATE POLICY "desk_sessions_update" ON "desk_sessions" AS PERMISSIVE FOR UPDATE TO "sentinel_app" USING ("desk_sessions"."organization_id" = (select app.current_organization_id()) and ("desk_sessions"."membership_id" = (select app.current_membership_id()) or (select app.is_people_authority()))) WITH CHECK ("desk_sessions"."organization_id" = (select app.current_organization_id()) and ("desk_sessions"."membership_id" = (select app.current_membership_id()) or (select app.is_people_authority())));
--> statement-breakpoint
CREATE POLICY "jit_access_requests_select" ON "jit_access_requests" AS PERMISSIVE FOR SELECT TO "sentinel_app" USING ("jit_access_requests"."organization_id" = (select app.current_organization_id()) and ("jit_access_requests"."requester_membership_id" = (select app.current_membership_id()) or ((select app.current_workspace_tier()) = 'leadership' or ("jit_access_requests"."target_department" = (select app.current_department()) and (select app.current_workspace_tier()) = 'dept_admin')) or (select app.is_people_authority())));
--> statement-breakpoint
CREATE POLICY "jit_access_requests_insert" ON "jit_access_requests" AS PERMISSIVE FOR INSERT TO "sentinel_app" WITH CHECK ("jit_access_requests"."organization_id" = (select app.current_organization_id()) and "jit_access_requests"."requester_membership_id" = (select app.current_membership_id()) and "jit_access_requests"."status" = 'pending' and "jit_access_requests"."approver_membership_id" is null);
--> statement-breakpoint
CREATE POLICY "jit_access_requests_update" ON "jit_access_requests" AS PERMISSIVE FOR UPDATE TO "sentinel_app" USING ("jit_access_requests"."organization_id" = (select app.current_organization_id()) and ("jit_access_requests"."requester_membership_id" = (select app.current_membership_id()) or ((select app.current_workspace_tier()) = 'leadership' or ("jit_access_requests"."target_department" = (select app.current_department()) and (select app.current_workspace_tier()) = 'dept_admin')) or (select app.is_people_authority()))) WITH CHECK ("jit_access_requests"."organization_id" = (select app.current_organization_id()) and ("jit_access_requests"."requester_membership_id" = (select app.current_membership_id()) or ((select app.current_workspace_tier()) = 'leadership' or ("jit_access_requests"."target_department" = (select app.current_department()) and (select app.current_workspace_tier()) = 'dept_admin')) or (select app.is_people_authority())) and (
          "jit_access_requests"."status" not in ('approved', 'rejected') or ("jit_access_requests"."approver_membership_id" = (select app.current_membership_id()) and ((select app.current_workspace_tier()) = 'leadership' or ("jit_access_requests"."target_department" = (select app.current_department()) and (select app.current_workspace_tier()) = 'dept_admin')))));
--> statement-breakpoint
CREATE POLICY "policy_decisions_select" ON "policy_decisions" AS PERMISSIVE FOR SELECT TO "sentinel_app" USING ("policy_decisions"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership' or ((select app.current_workspace_tier()) = 'dept_admin'
        and (select app.current_department()) in ("policy_decisions"."actor_department", "policy_decisions"."target_department"))));
--> statement-breakpoint
CREATE POLICY "policy_decisions_insert" ON "policy_decisions" AS PERMISSIVE FOR INSERT TO "sentinel_app" WITH CHECK ("policy_decisions"."organization_id" = (select app.current_organization_id()) and "policy_decisions"."actor_user_id" = (select app.current_user_id()));
--> statement-breakpoint
CREATE POLICY "policy_exceptions_select" ON "policy_exceptions" AS PERMISSIVE FOR SELECT TO "sentinel_app" USING ("policy_exceptions"."organization_id" = (select app.current_organization_id()) and (select app.current_workspace_tier()) = 'leadership');
--> statement-breakpoint
CREATE POLICY "policy_exceptions_insert" ON "policy_exceptions" AS PERMISSIVE FOR INSERT TO "sentinel_app" WITH CHECK ("policy_exceptions"."organization_id" = (select app.current_organization_id()) and (select app.current_workspace_tier()) = 'leadership' and "policy_exceptions"."requester_membership_id" = (select app.current_membership_id())
        and "policy_exceptions"."status" = 'pending' and "policy_exceptions"."approver_membership_id" is null);
--> statement-breakpoint
CREATE POLICY "policy_exceptions_update" ON "policy_exceptions" AS PERMISSIVE FOR UPDATE TO "sentinel_app" USING ("policy_exceptions"."organization_id" = (select app.current_organization_id()) and (select app.current_workspace_tier()) = 'leadership') WITH CHECK ("policy_exceptions"."organization_id" = (select app.current_organization_id()) and (select app.current_workspace_tier()) = 'leadership'
        and ("policy_exceptions"."status" not in ('approved', 'rejected') or "policy_exceptions"."approver_membership_id" = (select app.current_membership_id())));
--> statement-breakpoint
CREATE POLICY "security_incidents_select" ON "security_incidents" AS PERMISSIVE FOR SELECT TO "sentinel_app" USING ("security_incidents"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership'
      or ((select app.current_department()) = 'it' and (select app.current_workspace_tier()) in ('admin', 'dept_admin'))));
--> statement-breakpoint
CREATE POLICY "security_incidents_insert" ON "security_incidents" AS PERMISSIVE FOR INSERT TO "sentinel_app" WITH CHECK ("security_incidents"."organization_id" = (select app.current_organization_id()) and "security_incidents"."status" = 'open');
--> statement-breakpoint
CREATE POLICY "security_incidents_update" ON "security_incidents" AS PERMISSIVE FOR UPDATE TO "sentinel_app" USING ("security_incidents"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership'
      or ((select app.current_department()) = 'it' and (select app.current_workspace_tier()) in ('admin', 'dept_admin')))) WITH CHECK ("security_incidents"."organization_id" = (select app.current_organization_id()) and ((select app.current_workspace_tier()) = 'leadership'
      or ((select app.current_department()) = 'it' and (select app.current_workspace_tier()) in ('admin', 'dept_admin'))));
--> statement-breakpoint
CREATE POLICY "work_items_department" ON "work_items" AS PERMISSIVE FOR ALL TO "sentinel_app" USING ("work_items"."organization_id" = (select app.current_organization_id()) and case "work_items"."scope"
      when 'personal' then "work_items"."assignee_membership_id" = (select app.current_membership_id())
      else "work_items"."department" = (select app.current_department()) or (select app.current_workspace_tier()) = 'leadership' end) WITH CHECK ("work_items"."organization_id" = (select app.current_organization_id()) and case "work_items"."scope"
      when 'personal' then "work_items"."assignee_membership_id" = (select app.current_membership_id())
      else "work_items"."department" = (select app.current_department()) or (select app.current_workspace_tier()) = 'leadership' end);
--> statement-breakpoint

---------------------------------------------------------------- Grants
-- Nothing here can be deleted by the app. The ledger can only grow, and an incident's evidence never changes.
GRANT SELECT, INSERT, UPDATE ON
  desk_sessions, work_items, approval_requests, department_records, jit_access_requests, policy_exceptions TO sentinel_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON policy_decisions, security_incidents TO sentinel_app;
--> statement-breakpoint
GRANT UPDATE (status, resolved_at, updated_at) ON security_incidents TO sentinel_app;
--> statement-breakpoint

---------------------------------------------------------------- Owners are Leadership
-- A trigger, because sign-up, invitations, role changes and transfers all make Owners. Someone who already is in
-- Leadership keeps their department. Losing the Owner role takes nothing back here: only handing over the company does,
-- see transferOwnership() in src/orgs/service.ts.
CREATE FUNCTION app.promote_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  UPDATE public.memberships m SET department = 'executive', workspace_tier = 'leadership', updated_at = now()
    FROM public.roles r
    WHERE r.organization_id = NEW.organization_id AND r.id = NEW.role_id AND r.system_role = 'owner'
      AND m.organization_id = NEW.organization_id AND m.id = NEW.membership_id AND m.workspace_tier <> 'leadership';
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.promote_owner() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER membership_roles_promote_owner
  AFTER INSERT OR UPDATE ON membership_roles FOR EACH ROW EXECUTE FUNCTION app.promote_owner();
--> statement-breakpoint
-- The Owners there already are.
UPDATE memberships m SET department = 'executive', workspace_tier = 'leadership', updated_at = now()
  FROM membership_roles mr JOIN roles r ON r.organization_id = mr.organization_id AND r.id = mr.role_id
  WHERE r.system_role = 'owner' AND m.organization_id = mr.organization_id AND m.id = mr.membership_id;
--> statement-breakpoint

---------------------------------------------------------------- The decision ledger is append-only
CREATE FUNCTION app.reject_ledger_change() RETURNS trigger
LANGUAGE plpgsql
AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.reject_ledger_change() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER policy_decisions_append_only
  BEFORE UPDATE OR DELETE ON policy_decisions FOR EACH ROW EXECUTE FUNCTION app.reject_ledger_change();
--> statement-breakpoint
CREATE TRIGGER policy_decisions_no_truncate
  BEFORE TRUNCATE ON policy_decisions FOR EACH STATEMENT EXECUTE FUNCTION app.reject_ledger_change();
