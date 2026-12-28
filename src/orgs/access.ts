import { type SQL, sql } from "drizzle-orm";
import type { Transaction } from "../db/client.js";
import type { Permission } from "../db/permissions.js";
import { memberships, users } from "../db/schema/index.js";

/** What a company calls someone. For queries that have both tables. */
export const corporateName = sql<string>`coalesce(${memberships.name}, ${users.name})`;

/** What a member, or a set of roles, can do. */
export interface Power {
  isOwner: boolean;
  permissions: ReadonlySet<Permission>;
}

export interface Member extends Power {
  membershipId: string;
  userId: string;
  /** The membership, the user and the company are all active. */
  active: boolean;
  status: "active" | "suspended";
  offboarded: boolean;
  roleNames: string[];
}

/**
 * The one rule behind every privilege guard. Owners outrank everyone, other Owners included.
 * Anyone else must hold everything the other side holds and at least one permission more, so
 * equals cannot act on each other and nobody but an Owner outranks themselves.
 */
export function outranks(actor: Power, other: Power): boolean {
  if (actor.isOwner) return true;
  if (other.isOwner) return false;
  return other.permissions.size < actor.permissions.size
    && [...other.permissions].every((permission) => actor.permissions.has(permission));
}

/** Finds a member of the company in the current context. Row security hides everyone else. */
export async function findMember(
  tx: Transaction, by: { userId: string } | { membershipId: string },
): Promise<Member | undefined> {
  const condition: SQL = "userId" in by ? sql`m.user_id = ${by.userId}` : sql`m.id = ${by.membershipId}`;
  const { rows } = await tx.execute<{
    membership_id: string; user_id: string; status: Member["status"]; offboarded: boolean; active: boolean;
    is_owner: boolean; permissions: Permission[]; role_names: string[];
  }>(sql`
    select m.id as membership_id, m.user_id, m.status, m.offboarded_at is not null as offboarded,
      m.status = 'active' and u.status = 'active' and o.status = 'active' as active,
      coalesce(bool_or(r.system_role = 'owner'), false) as is_owner,
      array_remove(array_agg(distinct rp.permission_key), null) as permissions,
      array_remove(array_agg(distinct r.name), null) as role_names
    from memberships m
    join users u on u.id = m.user_id
    join organizations o on o.id = m.organization_id
    left join membership_roles mr on mr.organization_id = m.organization_id and mr.membership_id = m.id
    left join roles r on r.organization_id = mr.organization_id and r.id = mr.role_id
    left join role_permissions rp on rp.organization_id = r.organization_id and rp.role_id = r.id
    where m.organization_id = app.current_organization_id() and ${condition}
    group by m.id, u.id, o.id`);
  const row = rows[0];
  return row && {
    membershipId: row.membership_id, userId: row.user_id, status: row.status, offboarded: row.offboarded, active: row.active,
    isOwner: row.is_owner, permissions: new Set(row.permissions), roleNames: row.role_names,
  };
}
