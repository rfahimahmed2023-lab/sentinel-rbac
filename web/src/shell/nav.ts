import { BriefcaseBusiness, Building2, FileClock, IdCard, KeySquare, LayoutDashboard, type LucideIcon, Radar, ShieldCheck, UserRoundCog, UsersRound, Vault } from "lucide-react";
import type { Permission } from "../api/types";
import type { Standing } from "../lib/standing";

export interface NavItem { to: string; label: string; icon: LucideIcon; needs?: Permission; /** For pages that depend on the department and the tier. */ when?: (standing: Standing) => boolean }

export const NAV: { group: string; items: NavItem[] }[] = [
  { group: "Workspace", items: [
    { to: "/overview", label: "Overview", icon: LayoutDashboard },
    { to: "/workspace", label: "My Workspace", icon: BriefcaseBusiness },
    { to: "/tenants", label: "Tenants & Realms", icon: Building2 },
  ] },
  { group: "Departments", items: [
    { to: "/departments", label: "Department Silos", icon: Vault },
    { to: "/jit", label: "Just-in-Time Access", icon: KeySquare },
  ] },
  { group: "Access", items: [
    { to: "/rbac", label: "Access Control / RBAC", icon: ShieldCheck },
    { to: "/team", label: "Team & Members", icon: UsersRound, needs: "members.read" },
  ] },
  { group: "Assurance", items: [
    { to: "/audit", label: "Audit Logs & 3D Chain", icon: FileClock, needs: "audit.read" },
    { to: "/soc", label: "SOC Command Center", icon: Radar, when: (standing) => standing.responder || standing.decisions },
  ] },
  { group: "Account", items: [
    { to: "/profile", label: "Profile & Identity", icon: IdCard },
    { to: "/security", label: "Security & Sessions", icon: UserRoundCog },
  ] },
];

/** Whether a person is known to lack what a page of the navigation needs. */
export const isRefused = (pathname: string, permissions: ReadonlySet<Permission> | undefined, standing: Standing | undefined) =>
  NAV.some(({ items }) => items.some(({ to, needs, when }) => to === pathname
    && ((permissions !== undefined && needs !== undefined && !permissions.has(needs)) || (standing !== undefined && when?.(standing) === false))));

/** Leaves out pages the server would refuse. Before it is known what a person may do, only the open ones show. */
export const allowedNav = (permissions: ReadonlySet<Permission> | undefined, standing: Standing | undefined) =>
  NAV.map(({ group, items }) => ({ group, items: items.filter((item) => (!item.needs || permissions?.has(item.needs)) && (!item.when || (standing && item.when(standing)))) }))
    .filter(({ items }) => items.length > 0);
