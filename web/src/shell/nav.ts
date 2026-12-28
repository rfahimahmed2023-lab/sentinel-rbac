import {
  BriefcaseBusiness, Building2, ClipboardCheck, Crown, FileClock, IdCard, KeySquare, Landmark, LayoutDashboard, type LucideIcon, Radar, ShieldCheck, UserRound, UserRoundCog, UsersRound,
  UserStar, Vault, Wrench,
} from "lucide-react";
import type { Department, Permission } from "../api/types";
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

/** One person's navigation: what the workspace is called for them, its pages, and the one they start on. */
export interface Rail { mode: string; icon: LucideIcon; pages: readonly string[]; home: string }

const SELF = ["/profile", "/security"];
const DAILY = ["/workspace", "/departments", "/jit"];
const MODE: Record<Department, { mode: string; icon: LucideIcon }> = {
  hr: { mode: "HR Silo", icon: UsersRound }, finance: { mode: "Finance Silo", icon: Landmark }, it: { mode: "IT Security", icon: ShieldCheck },
  engineering: { mode: "Engineering Silo", icon: Wrench }, executive: { mode: "Executive Silo", icon: Crown },
};

/** Someone without a company can pick or create one. */
export const NO_COMPANY: Rail = { mode: "No Company", icon: Building2, pages: ["/tenants", ...SELF], home: "/tenants" };

/**
 * The least that each person needs, by their role in the console and their place in the workspace. The first that fits counts.
 * It only tidies the navigation: a page outside of it still opens by its address for whoever the server lets in.
 */
export function railOf(permissions: ReadonlySet<Permission>, standing: Standing | undefined): Rail {
  const invites = permissions.has("members.invite");
  const { department, workspaceTier: tier } = standing?.me ?? {};
  if (standing?.leadership || permissions.has("org.manage")) return { mode: "Executive Command", icon: Crown, pages: NAV.flatMap(({ items }) => items.map(({ to }) => to)), home: "/overview" };
  if (permissions.has("audit.read") && !invites) return { mode: "Compliance Auditor", icon: ClipboardCheck, pages: ["/overview", "/audit", "/soc", ...SELF], home: "/overview" };
  if (tier === "dept_admin") return { ...MODE[department!], pages: [...DAILY, "/soc", ...(department === "hr" ? ["/team"] : []), ...SELF], home: "/workspace" };
  if (tier === "admin" || invites) return { mode: "Team Admin", icon: UserStar, pages: ["/overview", ...DAILY, "/team", ...SELF], home: "/overview" };
  return { mode: "Member Desk", icon: UserRound, pages: [...DAILY, ...SELF], home: "/workspace" };
}

/** The pages of a rail, without those the server would refuse. Before it is known who somebody is, only their own account shows. */
export const navOf = (rail: Rail | undefined, permissions: ReadonlySet<Permission> | undefined, standing: Standing | undefined) =>
  NAV.map(({ group, items }) => ({ group, items: items.filter(({ to, needs, when }) =>
    (rail?.pages ?? SELF).includes(to) && (!needs || permissions?.has(needs)) && (!when || (standing && when(standing)))) }))
    .filter(({ items }) => items.length > 0);
