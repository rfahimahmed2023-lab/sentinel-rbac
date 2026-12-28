/**
 * Per-company tables. Each one carries organization_id, leads its composite indexes with it,
 * and has row security. References between them include organization_id, so PostgreSQL itself
 * rejects a link between two companies.
 */
import { sql } from "drizzle-orm";
import {
  check, foreignKey, index, integer, pgEnum, pgPolicy, pgTable, primaryKey, text, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import { users } from "./identity.js";
import {
  appRole, bytea, createdAt, currentOrganizationId, currentUserId, id, timestamptz, updatedAt,
} from "./shared.js";

export const organizationStatus = pgEnum("organization_status", ["active", "suspended", "closed"]);
export const membershipStatus = pgEnum("membership_status", ["active", "suspended"]);
export const systemRole = pgEnum("system_role", ["owner", "admin", "auditor", "member"]);
export const department = pgEnum("department", ["engineering", "hr", "finance", "it", "executive"]);
/** What someone is in the workspace. Separate from their role, which decides what they may do in the v1 console. */
export const workspaceTier = pgEnum("workspace_tier", ["member", "admin", "dept_admin", "leadership"]);

export const organizations = pgTable(
  "organizations",
  {
    id: id(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    status: organizationStatus("status").notNull().default("active"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("organizations_slug_key").on(t.slug),
    check("organizations_slug_format", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    pgPolicy("organizations_select", {
      for: "select",
      to: appRole,
      // The second branch lists a user's own companies, and only while no company is selected.
      using: sql`${t.id} = ${currentOrganizationId} or (
        ${currentOrganizationId} is null
        and ${t.id} in (select m.organization_id from memberships m where m.user_id = ${currentUserId}))`,
    }),
    pgPolicy("organizations_insert", {
      for: "insert", to: appRole, withCheck: sql`${t.id} = ${currentOrganizationId}`,
    }),
    pgPolicy("organizations_update", {
      for: "update", to: appRole,
      using: sql`${t.id} = ${currentOrganizationId}`,
      withCheck: sql`${t.id} = ${currentOrganizationId}`,
    }),
  ],
);

const organizationId = () =>
  uuid("organization_id").notNull().references(() => organizations.id, { onDelete: "restrict" });

export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    organizationId: organizationId(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    status: membershipStatus("status").notNull().default("active"),
    department: department("department").notNull().default("engineering"),
    workspaceTier: workspaceTier("workspace_tier").notNull().default("member"),
    offboardedAt: timestamptz("offboarded_at"),
    /**
     * The corporate identity, set by HR and Leadership only: see app.guard_corporate_identity() in drizzle/0013. It is kept
     * here and not on the account, so that no company changes how another one sees a person. Without a name, the account's counts.
     */
    name: text("name"),
    avatarUrl: text("avatar_url"),
    /** Access tokens carry the value they were issued with. Raising it ends all of them at once. */
    tokenVersion: integer("token_version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("memberships_offboarded_is_suspended", sql`${t.offboardedAt} is null or ${t.status} = 'suspended'`),
    // As in identity.ts, with the semicolon spelled out for drizzle-kit.
    check("memberships_avatar_small_image", sql`${t.avatarUrl} ~ '^data:image/(webp|jpeg|png)\\u003Bbase64,[A-Za-z0-9+/]+={0,2}$' and octet_length(${t.avatarUrl}) <= 65536`),
    unique("memberships_org_user_key").on(t.organizationId, t.userId),
    unique("memberships_org_id_key").on(t.organizationId, t.id),
    index("memberships_user_idx").on(t.userId),
    pgPolicy("memberships_tenant", {
      for: "all", to: appRole,
      using: sql`${t.organizationId} = ${currentOrganizationId}`,
      withCheck: sql`${t.organizationId} = ${currentOrganizationId}`,
    }),
    pgPolicy("memberships_own", {
      for: "select", to: appRole,
      using: sql`${currentOrganizationId} is null and ${t.userId} = ${currentUserId}`,
    }),
  ],
);

/** The fixed permission list. Seeded by migration and mirrored in src/db/permissions.ts. */
export const permissions = pgTable("permissions", {
  key: text("key").primaryKey(),
  description: text("description").notNull(),
});

/** What each system role starts with. Copied into every new company by a trigger. */
export const systemRolePermissions = pgTable(
  "system_role_permissions",
  {
    systemRole: systemRole("system_role").notNull(),
    permissionKey: text("permission_key").notNull().references(() => permissions.key),
  },
  (t) => [primaryKey({ columns: [t.systemRole, t.permissionKey] })],
);

/** system_role is set on the four built-in roles, which the app can read but not change. */
export const roles = pgTable(
  "roles",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    systemRole: systemRole("system_role"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("roles_org_id_key").on(t.organizationId, t.id),
    uniqueIndex("roles_org_name_key").on(t.organizationId, sql`lower(${t.name})`),
    uniqueIndex("roles_org_system_role_key").on(t.organizationId, t.systemRole).where(sql`${t.systemRole} is not null`),
    pgPolicy("roles_select", {
      for: "select", to: appRole, using: sql`${t.organizationId} = ${currentOrganizationId}`,
    }),
    pgPolicy("roles_insert_custom", {
      for: "insert", to: appRole,
      withCheck: sql`${t.organizationId} = ${currentOrganizationId} and ${t.systemRole} is null`,
    }),
    pgPolicy("roles_update_custom", {
      for: "update", to: appRole,
      using: sql`${t.organizationId} = ${currentOrganizationId} and ${t.systemRole} is null`,
      withCheck: sql`${t.organizationId} = ${currentOrganizationId} and ${t.systemRole} is null`,
    }),
    pgPolicy("roles_delete_custom", {
      for: "delete", to: appRole,
      using: sql`${t.organizationId} = ${currentOrganizationId} and ${t.systemRole} is null`,
    }),
  ],
);

const isCustomRole = sql`exists (
  select 1 from roles r
  where r.organization_id = role_permissions.organization_id
    and r.id = role_permissions.role_id
    and r.system_role is null)`;

export const rolePermissions = pgTable(
  "role_permissions",
  {
    organizationId: organizationId(),
    roleId: uuid("role_id").notNull(),
    permissionKey: text("permission_key").notNull().references(() => permissions.key),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.roleId, t.permissionKey] }),
    foreignKey({
      name: "role_permissions_role_fk",
      columns: [t.organizationId, t.roleId],
      foreignColumns: [roles.organizationId, roles.id],
    }).onDelete("cascade"),
    pgPolicy("role_permissions_select", {
      for: "select", to: appRole, using: sql`${t.organizationId} = ${currentOrganizationId}`,
    }),
    pgPolicy("role_permissions_insert_custom", {
      for: "insert", to: appRole,
      withCheck: sql`${t.organizationId} = ${currentOrganizationId} and ${isCustomRole}`,
    }),
    pgPolicy("role_permissions_delete_custom", {
      for: "delete", to: appRole,
      using: sql`${t.organizationId} = ${currentOrganizationId} and ${isCustomRole}`,
    }),
  ],
);

export const membershipRoles = pgTable(
  "membership_roles",
  {
    organizationId: organizationId(),
    membershipId: uuid("membership_id").notNull(),
    roleId: uuid("role_id").notNull(),
    grantedBy: uuid("granted_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.membershipId, t.roleId] }),
    foreignKey({
      name: "membership_roles_membership_fk",
      columns: [t.organizationId, t.membershipId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "membership_roles_role_fk",
      columns: [t.organizationId, t.roleId],
      foreignColumns: [roles.organizationId, roles.id],
    }).onDelete("restrict"),
    index("membership_roles_org_role_idx").on(t.organizationId, t.roleId),
    pgPolicy("membership_roles_tenant", {
      for: "all", to: appRole,
      using: sql`${t.organizationId} = ${currentOrganizationId}`,
      withCheck: sql`${t.organizationId} = ${currentOrganizationId}`,
    }),
  ],
);

export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    organizationId: organizationId(),
    email: text("email").notNull(),
    roleId: uuid("role_id").notNull(),
    tokenHash: bytea("token_hash").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    expiresAt: timestamptz("expires_at").notNull(),
    acceptedAt: timestamptz("accepted_at"),
    cancelledAt: timestamptz("cancelled_at"),
  },
  (t) => [
    foreignKey({
      name: "invitations_role_fk",
      columns: [t.organizationId, t.roleId],
      foreignColumns: [roles.organizationId, roles.id],
    }).onDelete("restrict"),
    unique("invitations_token_hash_key").on(t.tokenHash),
    uniqueIndex("invitations_one_open_per_email").on(t.organizationId, t.email)
      .where(sql`${t.acceptedAt} is null and ${t.cancelledAt} is null`),
    index("invitations_org_role_idx").on(t.organizationId, t.roleId),
    check("invitations_email_normalized", sql`${t.email} = lower(btrim(${t.email}))`),
    check("invitations_hash_length", sql`octet_length(${t.tokenHash}) = 32`),
    check("invitations_accepted_or_cancelled", sql`${t.acceptedAt} is null or ${t.cancelledAt} is null`),
    pgPolicy("invitations_tenant", {
      for: "all", to: appRole,
      using: sql`${t.organizationId} = ${currentOrganizationId}`,
      withCheck: sql`${t.organizationId} = ${currentOrganizationId}`,
    }),
  ],
);
