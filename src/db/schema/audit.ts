/**
 * Append-only security log. A trigger fills sequence, created_at, previous_hash and hash on
 * every insert and overrides anything the caller sends. See link_audit_event() in
 * drizzle/0002_security.sql and audit_event_hash() in drizzle/0004_auth_security.sql.
 */
import { sql } from "drizzle-orm";
import {
  bigint, check, index, inet, jsonb, pgEnum, pgPolicy, pgTable, text, unique, uuid,
} from "drizzle-orm/pg-core";
import { appRole, bytea, currentOrganizationId, currentUserId, id, timestamptz } from "./shared.js";

export const auditActorType = pgEnum("audit_actor_type", ["user", "system", "anonymous"]);
export const auditOutcome = pgEnum("audit_outcome", ["success", "denied", "failure"]);
export const auditSeverity = pgEnum("audit_severity", ["info", "warning", "critical"]);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    /** No foreign keys here: history must survive the things it describes. NULL = no company known. */
    organizationId: uuid("organization_id"),
    actorType: auditActorType("actor_type").notNull(),
    actorUserId: uuid("actor_user_id"),
    sessionId: uuid("session_id"),
    action: text("action").notNull(),
    outcome: auditOutcome("outcome").notNull(),
    severity: auditSeverity("severity").notNull().default("info"),
    targetType: text("target_type"),
    targetId: text("target_id"),
    changes: jsonb("changes").$type<Record<string, unknown>>().notNull().default({}),
    ip: inet("ip"),
    userAgent: text("user_agent"),
    requestId: text("request_id"),
    // Set by the trigger. The defaults below only make the columns optional in TypeScript.
    sequence: bigint("sequence", { mode: "number" }).notNull().$defaultFn(() => 0),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    previousHash: bytea("previous_hash").notNull().$defaultFn(() => Buffer.alloc(0)),
    hash: bytea("hash").notNull().$defaultFn(() => Buffer.alloc(0)),
  },
  (t) => [
    unique("audit_events_org_sequence_key").on(t.organizationId, t.sequence).nullsNotDistinct(),
    // For the control plane's records, which point at the event that proves them.
    unique("audit_events_org_id_key").on(t.organizationId, t.id),
    index("audit_events_org_time_idx").on(t.organizationId, t.createdAt, t.id),
    index("audit_events_org_actor_time_idx").on(t.organizationId, t.actorUserId, t.createdAt),
    index("audit_events_org_action_time_idx").on(t.organizationId, t.action, t.createdAt),
    index("audit_events_org_severity_time_idx").on(t.organizationId, t.severity, t.createdAt),
    check("audit_events_action_format", sql`${t.action} ~ '^[a-z_]+([.][a-z_]+)+$'`),
    check("audit_events_actor_matches_type", sql`(${t.actorType} = 'user') = (${t.actorUserId} is not null)`),
    pgPolicy("audit_events_select", {
      for: "select", to: appRole, using: sql`${t.organizationId} = ${currentOrganizationId}`,
    }),
    pgPolicy("audit_events_insert", {
      for: "insert", to: appRole,
      // The app can only write to the selected company, and can only name the signed-in user as actor.
      withCheck: sql`${t.organizationId} is not distinct from ${currentOrganizationId}
        and (${t.actorType} <> 'user' or ${t.actorUserId} = ${currentUserId})`,
    }),
  ],
);

/**
 * The latest link of each chain, updated by the trigger. Its row lock puts writers in order, and
 * comparing it with the log reveals deleted recent events. The app has no access to it.
 */
export const auditChainHeads = pgTable("audit_chain_heads", {
  /** The organization id, or the nil UUID for events that belong to no company. */
  chainId: uuid("chain_id").primaryKey(),
  sequence: bigint("sequence", { mode: "number" }).notNull(),
  hash: bytea("hash").notNull(),
}).enableRLS();
