/**
 * Heimdall v2: the workforce tables and the control plane's own records. Like every company table they carry
 * organization_id, lead their indexes with it, reference each other through it, and have row security.
 *
 * Functions in drizzle/0011_ecosystem_v2.sql support the policies: app.current_membership_id(),
 * app.is_people_authority() (Leadership, or the HR department's admin) and app.jit_departments(). 0012 adds
 * app.is_incident_responder() (Leadership, the IT department's admin, or an Auditor of the v1 console).
 *
 * Links to a person who may be removed are "set null" for that one column only. Drizzle cannot say so, and its own SQL
 * would clear organization_id as well, so 0011 spells it out: keep that when you generate a migration that touches them.
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn, boolean, check, foreignKey, index, integer, jsonb, pgEnum, pgPolicy, pgTable, text, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { auditEvents } from "./audit.js";
import { sessions, users } from "./identity.js";
import {
  appRole, bytea, createdAt, currentOrganizationId, currentUserId, id, timestamptz, updatedAt,
} from "./shared.js";
import { department, memberships, organizations } from "./tenancy.js";

export const workItemScope = pgEnum("work_item_scope", ["personal", "team"]);
export const workItemStatus = pgEnum("work_item_status", ["todo", "in_progress", "done", "cancelled"]);
export const approvalKind = pgEnum("approval_kind", ["timecard", "expense", "project_access"]);
/** Shared by everything one person asks for and another decides. */
export const requestStatus = pgEnum("request_status", ["pending", "approved", "rejected", "cancelled", "revoked", "expired"]);
export const policyDecision = pgEnum("policy_decision", ["ALLOW", "DENY"]);
export const policySeverity = pgEnum("policy_severity", ["info", "warning", "high", "critical"]);
export const incidentStatus = pgEnum("incident_status", ["open", "investigating", "contained", "resolved"]);

const currentMembershipId = sql`(select app.current_membership_id())`;
const currentDepartment = sql`(select app.current_department())`;
const currentTier = sql`(select app.current_workspace_tier())`;
const isLeadership = sql`${currentTier} = 'leadership'`;
const isPeopleAuthority = sql`(select app.is_people_authority())`;

const organizationId = () =>
  uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "restrict" });
const sameCompany = (t: { organizationId: AnyPgColumn }) => sql`${t.organizationId} = ${currentOrganizationId}`;

/** A day at the desk, and the signed-in session it was opened from. */
export const deskSessions = pgTable(
  "desk_sessions",
  {
    id: id(),
    organizationId: organizationId(),
    membershipId: uuid("membership_id").notNull(),
    /** Cleared when the daily clean-up deletes the old session. */
    sessionId: uuid("session_id").references(() => sessions.id, { onDelete: "set null" }),
    clockedInAt: timestamptz("clocked_in_at").notNull().defaultNow(),
    clockedOutAt: timestamptz("clocked_out_at"),
  },
  (t) => [
    unique("desk_sessions_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "desk_sessions_membership_fk",
      columns: [t.organizationId, t.membershipId], foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete("cascade"),
    uniqueIndex("desk_sessions_one_open_per_member").on(t.organizationId, t.membershipId).where(sql`${t.clockedOutAt} is null`),
    check("desk_sessions_out_after_in", sql`${t.clockedOutAt} >= ${t.clockedInAt}`),
    pgPolicy("desk_sessions_select", {
      for: "select", to: appRole,
      using: sql`${sameCompany(t)} and (${t.membershipId} = ${currentMembershipId} or ${isPeopleAuthority})`,
    }),
    pgPolicy("desk_sessions_insert", {
      for: "insert", to: appRole, withCheck: sql`${sameCompany(t)} and ${t.membershipId} = ${currentMembershipId}`,
    }),
    pgPolicy("desk_sessions_update", {
      for: "update", to: appRole,
      using: sql`${sameCompany(t)} and (${t.membershipId} = ${currentMembershipId} or ${isPeopleAuthority})`,
      withCheck: sql`${sameCompany(t)} and (${t.membershipId} = ${currentMembershipId} or ${isPeopleAuthority})`,
    }),
  ],
);

/** Team items are for the department. Personal ones are for the assignee alone. */
export const workItems = pgTable(
  "work_items",
  {
    id: id(),
    organizationId: organizationId(),
    department: department("department").notNull(),
    scope: workItemScope("scope").notNull().default("team"),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: workItemStatus("status").notNull().default("todo"),
    assigneeMembershipId: uuid("assignee_membership_id"),
    createdByMembershipId: uuid("created_by_membership_id"),
    dueAt: timestamptz("due_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => {
    const visible = sql`${sameCompany(t)} and case ${t.scope}
      when 'personal' then ${t.assigneeMembershipId} = ${currentMembershipId}
      else ${t.department} = ${currentDepartment} or ${isLeadership} end`;
    return [
      unique("work_items_org_id_key").on(t.organizationId, t.id),
      foreignKey({
        name: "work_items_assignee_fk",
        columns: [t.organizationId, t.assigneeMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
      }).onDelete("set null"),
      foreignKey({
        name: "work_items_created_by_fk",
        columns: [t.organizationId, t.createdByMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
      }).onDelete("set null"),
      index("work_items_org_department_idx").on(t.organizationId, t.department, t.status),
      index("work_items_org_assignee_idx").on(t.organizationId, t.assigneeMembershipId),
      pgPolicy("work_items_department", { for: "all", to: appRole, using: visible, withCheck: visible }),
    ];
  },
);

/** Timecards, small expenses and project access. */
export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: id(),
    organizationId: organizationId(),
    kind: approvalKind("kind").notNull(),
    /** Whose Admin decides. */
    department: department("department").notNull(),
    requesterMembershipId: uuid("requester_membership_id").notNull(),
    approverMembershipId: uuid("approver_membership_id"),
    status: requestStatus("status").notNull().default("pending"),
    amountCents: integer("amount_cents"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    decidedAt: timestamptz("decided_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => {
    const decides = sql`(${isLeadership} or (${t.department} = ${currentDepartment} and ${currentTier} in ('admin', 'dept_admin')))`;
    const mine = sql`${t.requesterMembershipId} = ${currentMembershipId}`;
    return [
      unique("approval_requests_org_id_key").on(t.organizationId, t.id),
      foreignKey({
        name: "approval_requests_requester_fk",
        columns: [t.organizationId, t.requesterMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
      }).onDelete("cascade"),
      foreignKey({
        name: "approval_requests_approver_fk",
        columns: [t.organizationId, t.approverMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
      }).onDelete("set null"),
      index("approval_requests_org_department_idx").on(t.organizationId, t.department, t.status),
      index("approval_requests_org_requester_idx").on(t.organizationId, t.requesterMembershipId),
      check("approval_requests_no_self_approval", sql`${t.requesterMembershipId} <> ${t.approverMembershipId}`),
      check("approval_requests_decided", sql`${t.status} not in ('approved', 'rejected') or ${t.decidedAt} is not null`),
      check("approval_requests_expense_amount", sql`(${t.kind} = 'expense') = (${t.amountCents} is not null) and ${t.amountCents} > 0`),
      pgPolicy("approval_requests_select", { for: "select", to: appRole, using: sql`${sameCompany(t)} and (${mine} or ${decides})` }),
      pgPolicy("approval_requests_insert", {
        for: "insert", to: appRole,
        withCheck: sql`${sameCompany(t)} and ${mine} and ${t.status} = 'pending' and ${t.approverMembershipId} is null`,
      }),
      pgPolicy("approval_requests_update", {
        for: "update", to: appRole,
        using: sql`${sameCompany(t)} and (${mine} or ${decides})`,
        // The check above lets an empty approver through, and removing a person empties it. So the app must name itself.
        withCheck: sql`${sameCompany(t)} and (${mine} or ${decides}) and (
          ${t.status} not in ('approved', 'rejected') or (${t.approverMembershipId} = ${currentMembershipId} and ${decides}))`,
      }),
    ];
  },
);

/** A department's own records. No other department sees them without Leadership or a live just-in-time grant, which only reads. */
export const departmentRecords = pgTable(
  "department_records",
  {
    id: id(),
    organizationId: organizationId(),
    department: department("department").notNull(),
    title: text("title").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdByMembershipId: uuid("created_by_membership_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => {
    const own = sql`${sameCompany(t)} and (${isLeadership} or (${t.department} = ${currentDepartment} and ${currentTier} = 'dept_admin'))`;
    return [
      unique("department_records_org_id_key").on(t.organizationId, t.id),
      foreignKey({
        name: "department_records_created_by_fk",
        columns: [t.organizationId, t.createdByMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
      }).onDelete("set null"),
      index("department_records_org_department_idx").on(t.organizationId, t.department, t.createdAt),
      pgPolicy("department_records_select", {
        for: "select", to: appRole,
        using: sql`${sameCompany(t)} and (${t.department} = ${currentDepartment} or ${isLeadership}
          or ${t.department} in (select app.jit_departments()))`,
      }),
      pgPolicy("department_records_insert", { for: "insert", to: appRole, withCheck: own }),
      pgPolicy("department_records_update", { for: "update", to: appRole, using: own, withCheck: own }),
    ];
  },
);

/** Read access to another department for at most 48 hours. It runs from decided_at, so the length has one source. */
export const jitAccessRequests = pgTable(
  "jit_access_requests",
  {
    id: id(),
    organizationId: organizationId(),
    requesterMembershipId: uuid("requester_membership_id").notNull(),
    approverMembershipId: uuid("approver_membership_id"),
    targetDepartment: department("target_department").notNull(),
    reason: text("reason").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    status: requestStatus("status").notNull().default("pending"),
    decidedAt: timestamptz("decided_at"),
    revokedAt: timestamptz("revoked_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => {
    const mine = sql`${t.requesterMembershipId} = ${currentMembershipId}`;
    const decides = sql`(${isLeadership} or (${t.targetDepartment} = ${currentDepartment} and ${currentTier} = 'dept_admin'))`;
    return [
      unique("jit_access_requests_org_id_key").on(t.organizationId, t.id),
      foreignKey({
        name: "jit_access_requests_requester_fk",
        columns: [t.organizationId, t.requesterMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
      }).onDelete("cascade"),
      foreignKey({
        name: "jit_access_requests_approver_fk",
        columns: [t.organizationId, t.approverMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
      }).onDelete("set null"),
      index("jit_access_requests_org_requester_idx").on(t.organizationId, t.requesterMembershipId, t.status),
      check("jit_access_requests_duration", sql`${t.durationMinutes} > 0 and ${t.durationMinutes} <= 2880`),
      check("jit_access_requests_no_self_approval", sql`${t.requesterMembershipId} <> ${t.approverMembershipId}`),
      check("jit_access_requests_decided", sql`${t.status} not in ('approved', 'rejected') or ${t.decidedAt} is not null`),
      check("jit_access_requests_revoked", sql`(${t.status} = 'revoked') = (${t.revokedAt} is not null)`),
      pgPolicy("jit_access_requests_select", {
        for: "select", to: appRole, using: sql`${sameCompany(t)} and (${mine} or ${decides} or ${isPeopleAuthority})`,
      }),
      pgPolicy("jit_access_requests_insert", {
        for: "insert", to: appRole,
        withCheck: sql`${sameCompany(t)} and ${mine} and ${t.status} = 'pending' and ${t.approverMembershipId} is null`,
      }),
      pgPolicy("jit_access_requests_update", {
        for: "update", to: appRole,
        using: sql`${sameCompany(t)} and (${mine} or ${decides} or ${isPeopleAuthority})`,
        withCheck: sql`${sameCompany(t)} and (${mine} or ${decides} or ${isPeopleAuthority}) and (
          ${t.status} not in ('approved', 'rejected') or (${t.approverMembershipId} = ${currentMembershipId} and ${decides}))`,
      }),
    ];
  },
);

/** Every answer of the policy decision point. Append-only, like the audit log. */
export const policyDecisions = pgTable(
  "policy_decisions",
  {
    id: id(),
    organizationId: organizationId(),
    decision: policyDecision("decision").notNull(),
    ruleId: text("rule_id").notNull(),
    severity: policySeverity("severity").notNull(),
    actorUserId: uuid("actor_user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    /** Empty for someone who no longer belongs to the company. */
    actorDepartment: department("actor_department"),
    targetDepartment: department("target_department"),
    resourcePath: text("resource_path").notNull(),
    /** From the arrival at the proxy to the decision, with the live checks in the database. */
    latencyUs: integer("latency_us").notNull(),
    reason: text("reason").notNull(),
    /** A rehearsal from the breach sandbox. Nobody was refused anything. */
    simulated: boolean("simulated").notNull().default(false),
    /** The entry in the hash chain. Every refusal has one. */
    auditEventId: uuid("audit_event_id"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("policy_decisions_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "policy_decisions_audit_event_fk",
      columns: [t.organizationId, t.auditEventId], foreignColumns: [auditEvents.organizationId, auditEvents.id],
    }).onDelete("restrict"),
    index("policy_decisions_org_time_idx").on(t.organizationId, t.createdAt),
    check("policy_decisions_latency", sql`${t.latencyUs} >= 0`),
    check("policy_decisions_denial_audited", sql`${t.decision} = 'ALLOW' or ${t.auditEventId} is not null`),
    pgPolicy("policy_decisions_select", {
      for: "select", to: appRole,
      // Whoever works on an incident also sees the decision behind it. The inner query has the incidents' own row security.
      using: sql`${sameCompany(t)} and (${isLeadership} or (${currentTier} = 'dept_admin'
        and ${currentDepartment} in (${t.actorDepartment}, ${t.targetDepartment}))
        or ${t.id} in (select i.policy_decision_id from security_incidents i))`,
    }),
    pgPolicy("policy_decisions_insert", {
      for: "insert", to: appRole, withCheck: sql`${sameCompany(t)} and ${t.actorUserId} = ${currentUserId}`,
    }),
  ],
);

/** Opened by the enforcement point itself. Leadership, the IT department's admin and Auditors work on them. */
export const securityIncidents = pgTable(
  "security_incidents",
  {
    id: id(),
    organizationId: organizationId(),
    status: incidentStatus("status").notNull().default("open"),
    severity: policySeverity("severity").notNull(),
    summary: text("summary").notNull(),
    auditEventId: uuid("audit_event_id").notNull(),
    policyDecisionId: uuid("policy_decision_id").notNull(),
    /** The audit event's SHA-256 at that moment, so the evidence can be checked against the chain. */
    evidenceHash: bytea("evidence_hash").notNull(),
    resolvedAt: timestamptz("resolved_at"),
    resolutionNote: text("resolution_note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => {
    const responders = sql`${sameCompany(t)} and (select app.is_incident_responder())`;
    return [
      unique("security_incidents_org_id_key").on(t.organizationId, t.id),
      foreignKey({
        name: "security_incidents_audit_event_fk",
        columns: [t.organizationId, t.auditEventId], foreignColumns: [auditEvents.organizationId, auditEvents.id],
      }).onDelete("restrict"),
      foreignKey({
        name: "security_incidents_policy_decision_fk",
        columns: [t.organizationId, t.policyDecisionId], foreignColumns: [policyDecisions.organizationId, policyDecisions.id],
      }).onDelete("restrict"),
      index("security_incidents_org_status_idx").on(t.organizationId, t.status, t.createdAt),
      check("security_incidents_hash_length", sql`octet_length(${t.evidenceHash}) = 32`),
      check("security_incidents_resolved", sql`(${t.status} = 'resolved') = (${t.resolvedAt} is not null)`),
      check("security_incidents_resolution_explained", sql`${t.status} <> 'resolved' or ${t.resolutionNote} is not null`),
      pgPolicy("security_incidents_select", { for: "select", to: appRole, using: responders }),
      pgPolicy("security_incidents_insert", {
        for: "insert", to: appRole, withCheck: sql`${sameCompany(t)} and ${t.status} = 'open'`,
      }),
      pgPolicy("security_incidents_update", { for: "update", to: appRole, using: responders, withCheck: responders }),
    ];
  },
);

/**
 * A rule set aside on purpose, by two different members of Leadership, and recorded twice: in the decision ledger and in
 * the audit chain. The decision point does not read these yet.
 */
export const policyExceptions = pgTable(
  "policy_exceptions",
  {
    id: id(),
    organizationId: organizationId(),
    ruleId: text("rule_id").notNull(),
    targetDepartment: department("target_department"),
    justification: text("justification").notNull(),
    requesterMembershipId: uuid("requester_membership_id").notNull(),
    approverMembershipId: uuid("approver_membership_id"),
    status: requestStatus("status").notNull().default("pending"),
    expiresAt: timestamptz("expires_at").notNull(),
    decidedAt: timestamptz("decided_at"),
    auditEventId: uuid("audit_event_id"),
    policyDecisionId: uuid("policy_decision_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("policy_exceptions_org_id_key").on(t.organizationId, t.id),
    foreignKey({
      name: "policy_exceptions_requester_fk",
      columns: [t.organizationId, t.requesterMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "policy_exceptions_approver_fk",
      columns: [t.organizationId, t.approverMembershipId], foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete("set null"),
    foreignKey({
      name: "policy_exceptions_audit_event_fk",
      columns: [t.organizationId, t.auditEventId], foreignColumns: [auditEvents.organizationId, auditEvents.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "policy_exceptions_policy_decision_fk",
      columns: [t.organizationId, t.policyDecisionId], foreignColumns: [policyDecisions.organizationId, policyDecisions.id],
    }).onDelete("restrict"),
    check("policy_exceptions_no_self_approval", sql`${t.requesterMembershipId} <> ${t.approverMembershipId}`),
    check("policy_exceptions_audited_twice", sql`${t.status} <> 'approved'
      or (${t.decidedAt} is not null and ${t.auditEventId} is not null and ${t.policyDecisionId} is not null)`),
    pgPolicy("policy_exceptions_select", { for: "select", to: appRole, using: sql`${sameCompany(t)} and ${isLeadership}` }),
    pgPolicy("policy_exceptions_insert", {
      for: "insert", to: appRole,
      withCheck: sql`${sameCompany(t)} and ${isLeadership} and ${t.requesterMembershipId} = ${currentMembershipId}
        and ${t.status} = 'pending' and ${t.approverMembershipId} is null`,
    }),
    pgPolicy("policy_exceptions_update", {
      for: "update", to: appRole,
      using: sql`${sameCompany(t)} and ${isLeadership}`,
      withCheck: sql`${sameCompany(t)} and ${isLeadership}
        and (${t.status} not in ('approved', 'rejected') or ${t.approverMembershipId} = ${currentMembershipId})`,
    }),
  ],
);
