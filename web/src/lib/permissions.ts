import type { Member, Permission, Role, SystemRole } from "../api/types";

/** What each permission allows, for people. `stepUp` marks the parts that also need a fresh password. */
export const PERMISSION_INFO: Record<Permission, { group: string; label: string; stepUp?: string; locked?: string }> = {
  "org.read": { group: "Company", label: "View the company" },
  "org.manage": { group: "Company", label: "Rename the company, transfer ownership", stepUp: "transferring ownership" },
  "members.read": { group: "People", label: "View members" },
  "members.invite": { group: "People", label: "Invite people, cancel invitations", stepUp: "inviting" },
  "members.update": { group: "People", label: "Suspend and reactivate members", stepUp: "every change" },
  "members.remove": { group: "People", label: "Remove members", stepUp: "every removal" },
  "roles.read": { group: "Roles", label: "View roles and what they allow" },
  "roles.assign": { group: "Roles", label: "Change a member’s role", stepUp: "every change" },
  "roles.manage": { group: "Roles", label: "Create custom roles", locked: "Policy-locked · 4 fixed roles" },
  "audit.read": { group: "Audit log", label: "Read, verify and anchor the audit log" },
  "audit.export": { group: "Audit log", label: "Export the audit log", stepUp: "every export" },
};

export const ROLE_ORDER: SystemRole[] = ["owner", "admin", "auditor", "member"];

/**
 * What the four roles allow, for the landing page, where nobody is signed in and the API cannot be asked.
 * Copied from drizzle/0002_security.sql. A test compares the two.
 */
const EVERY = Object.keys(PERMISSION_INFO) as Permission[];
export const ROLE_GRANTS: Record<SystemRole, readonly Permission[]> = {
  owner: EVERY,
  admin: EVERY.filter((permission) => permission !== "org.manage"),
  auditor: ["org.read", "members.read", "roles.read", "audit.read", "audit.export"],
  member: ["org.read", "members.read"],
};

interface Power { isOwner: boolean; permissions: ReadonlySet<Permission> }

const isOwnerRole = (role: Role) => role.systemRole === "owner";

/** Several roles together. Unknown role ids add nothing. */
export function powerOf(roleIds: string[], roles: Role[]): Power {
  const held = roles.filter((role) => roleIds.includes(role.id));
  return { isOwner: held.some(isOwnerRole), permissions: new Set(held.flatMap((role) => role.permissions)) };
}

/**
 * The backend's rule (src/orgs/access.ts), copied so the page can hide what would be refused.
 * The server decides. This only saves people from buttons that cannot work.
 */
export function outranks(actor: Power, other: Power): boolean {
  if (actor.isOwner) return true;
  if (other.isOwner) return false;
  return other.permissions.size < actor.permissions.size
    && [...other.permissions].every((permission) => actor.permissions.has(permission));
}

export const grantableRoles = (actor: Power, roles: Role[]) =>
  roles.filter((role) => outranks(actor, powerOf([role.id], roles)));

/** The most senior of the four system roles a member holds. */
export function mainRole(member: Pick<Member, "roles">): SystemRole | null {
  const names = member.roles.map((role) => role.name.toLowerCase());
  return ROLE_ORDER.find((role) => names.includes(role)) ?? null;
}
