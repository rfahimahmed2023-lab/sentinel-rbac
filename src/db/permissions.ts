/** Mirrors the permissions table. A test fails if the two drift apart. */
export const PERMISSIONS = [
  "org.read",
  "org.manage",
  "members.read",
  "members.invite",
  "members.update",
  "members.remove",
  "roles.read",
  "roles.manage",
  "roles.assign",
  "audit.read",
  "audit.export",
] as const;

export type Permission = (typeof PERMISSIONS)[number];
