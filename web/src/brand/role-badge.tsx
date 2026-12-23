import type { ReactNode } from "react";
import type { SystemRole } from "../api/types";
import { artImage } from "./art";

/** One shape, more sides and more filled in as the role gains power. */
const INSIGNIA: Record<SystemRole, ReactNode> = {
  owner: <><path d="M8 1.2 14.2 4.6v6.8L8 14.8 1.8 11.4V4.6Z" /><path d="M8 4.6 11 6.3v3.4L8 11.4 5 9.7V6.3Z" fill="currentColor" /></>,
  admin: <><path d="M8 1.6 14.4 6.2 12 13.8H4L1.6 6.2Z" /><circle cx="8" cy="8.4" r="2" fill="currentColor" /></>,
  auditor: <><path d="M8 1.6 14.4 8 8 14.4 1.6 8Z" /><path d="M5 8h6" /></>,
  member: <circle cx="8" cy="8" r="5.6" />,
};
const COLOR: Record<SystemRole, string> = { owner: "text-gold", admin: "text-ink", auditor: "text-ink", member: "text-muted" };

export function RoleInsignia({ role, size = 16 }: { role: SystemRole; size?: number }) {
  const custom = artImage(`role-${role}`);
  return custom ? <img src={custom} width={size} height={size} alt="" /> : (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden className={`shrink-0 ${COLOR[role]}`}>
      {INSIGNIA[role]}
    </svg>
  );
}

/** Replace the shapes with src/brand/art/role-owner.svg and so on. */
export function RoleBadge({ role, name }: { role: SystemRole | null; name?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 align-middle text-cell whitespace-nowrap">
      {role && <RoleInsignia role={role} />}
      {name ?? (role ? role[0]!.toUpperCase() + role.slice(1) : "No role")}
    </span>
  );
}
