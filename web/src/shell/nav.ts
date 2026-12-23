import { Building2, FileClock, IdCard, LayoutDashboard, type LucideIcon, ShieldCheck, UserRoundCog, UsersRound } from "lucide-react";
import type { Permission } from "../api/types";

export interface NavItem { to: string; label: string; icon: LucideIcon; needs?: Permission }

export const NAV: { group: string; items: NavItem[] }[] = [
  { group: "Workspace", items: [
    { to: "/overview", label: "Overview", icon: LayoutDashboard },
    { to: "/tenants", label: "Tenants & Realms", icon: Building2 },
  ] },
  { group: "Access", items: [
    { to: "/rbac", label: "Access Control / RBAC", icon: ShieldCheck },
    { to: "/team", label: "Team & Members", icon: UsersRound, needs: "members.read" },
  ] },
  { group: "Assurance", items: [
    { to: "/audit", label: "Audit Logs & 3D Chain", icon: FileClock, needs: "audit.read" },
  ] },
  { group: "Account", items: [
    { to: "/profile", label: "Profile & Identity", icon: IdCard },
    { to: "/security", label: "Security & Sessions", icon: UserRoundCog },
  ] },
];

/** Whether a role is known to lack what a page of the navigation needs. */
export const isRefused = (pathname: string, permissions: ReadonlySet<Permission> | undefined) =>
  permissions !== undefined && NAV.some(({ items }) => items.some(({ to, needs }) => to === pathname && needs !== undefined && !permissions.has(needs)));

/** Leaves out pages the server would refuse. Before the permissions arrive, only the open ones show. */
export const allowedNav = (permissions: ReadonlySet<Permission> | undefined) =>
  NAV.map(({ group, items }) => ({ group, items: items.filter((item) => !item.needs || permissions?.has(item.needs)) }))
    .filter(({ items }) => items.length > 0);
