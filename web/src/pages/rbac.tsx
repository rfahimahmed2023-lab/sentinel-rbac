import { Check, ChevronDown, KeyRound, Minus } from "lucide-react";
import { motion } from "motion/react";
import { type PointerEvent, useId, useState } from "react";
import { useActiveCompany, useOwnMembership, usePermissionsQuery, useRoles } from "../api/context";
import { type Permission, PERMISSIONS, type Role } from "../api/types";
import { RoleBadge, RoleInsignia } from "../brand/role-badge";
import { count } from "../lib/format";
import { usePageTitle, useWide } from "../lib/hooks";
import { mainRole, PERMISSION_INFO, ROLE_ORDER } from "../lib/permissions";
import { Badge, PageHeader, Segments, SLIDE } from "../ui/bits";
import { JsonView } from "../ui/json-view";
import { ErrorPanel, SkeletonRows } from "../ui/states";

const GROUPS = Map.groupBy(PERMISSIONS, (permission) => PERMISSION_INFO[permission].group);
const rank = (role: Role) => (role.systemRole ? ROLE_ORDER.indexOf(role.systemRole) : ROLE_ORDER.length);

/** Reading roles needs a permission. Without it, people still see what their own role allows. */
export function RbacPage() {
  usePageTitle("Access control");
  const wide = useWide();
  const company = useActiveCompany();
  const own = useOwnMembership();
  const mine = usePermissionsQuery();
  const all = useRoles();
  const [view, setView] = useState<"visual" | "json">("visual");
  const [chosen, setChosen] = useState<string | null>(null);

  const mayRead = mine.data?.has("roles.read");
  const ownRole = own ? mainRole(own) : null;
  const roles: Role[] | undefined = mayRead ? all.data?.toSorted((a, b) => rank(a) - rank(b)) : mine.data && [{
    id: "own", name: own?.roles.map((role) => role.name).join(", ") || "Your role", description: null, systemRole: ownRole, permissions: [...mine.data],
  }];
  const role = roles?.find((r) => r.id === chosen) ?? roles?.find((r) => r.systemRole === ownRole) ?? roles?.[0];
  const error = mine.error ?? all.error;

  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title="Access Control / RBAC" actions={<Segments label="View" value={view} onChange={setView} options={[{ id: "visual", label: "Visual" }, { id: "json", label: "JSON policy" }]} />}>
        {mayRead === false ? "What your role allows here. Your role does not include seeing the others." : "What each role allows in this company. Anything not listed is refused."}
      </PageHeader>
      {error ? <ErrorPanel error={error} onRetry={() => { void mine.refetch(); void all.refetch(); }} />
        : !roles || !role ? <div className="panel"><SkeletonRows rows={8} /></div>
        : view === "json" ? (
          <div className="grid gap-6 md:grid-cols-[240px_1fr]">
            <RolePicker roles={roles} value={role.id} own={ownRole} onChange={setChosen} />
            <JsonView label={`policy for ${role.name}`} value={policy(company, role)} />
          </div>
        ) : wide ? <div className="space-y-5"><Footprint role={role} /><Matrix roles={roles} selected={role.id} own={ownRole} onSelect={setChosen} /></div>
        : <div className="space-y-4">{roles.map((r) => <RoleCard key={r.id} role={r} own={r.systemRole === ownRole} />)}</div>}
      {roles?.some((r) => r.permissions.some((permission) => PERMISSION_INFO[permission].stepUp)) && <p className="flex items-center gap-2 text-caption text-muted"><KeyRound className="size-3.5 text-gold" aria-hidden />Also needs a password check from the last 5 minutes.</p>}
    </div>
  );
}

function policy(company: { id: string; name: string; slug: string } | undefined, role: Role) {
  const describe = (permission: Permission) => ({
    permission, allows: PERMISSION_INFO[permission].label, ...(PERMISSION_INFO[permission].stepUp && { passwordCheckFor: PERMISSION_INFO[permission].stepUp }),
  });
  return {
    tenant: company && { id: company.id, name: company.name, slug: company.slug },
    role: role.systemRole ?? role.name,
    default: "deny",
    allow: PERMISSIONS.filter((permission) => role.permissions.includes(permission)).map(describe),
    deny: PERMISSIONS.filter((permission) => !role.permissions.includes(permission)),
  };
}

const RolePicker = ({ roles, value, own, onChange }: { roles: Role[]; value: string; own: string | null; onChange: (id: string) => void }) => (
  <div role="group" aria-label="Role" className="flex flex-wrap gap-2 md:flex-col">
    {roles.map((role) => (
      <button key={role.id} type="button" aria-pressed={role.id === value} onClick={() => onChange(role.id)}
        className={`control flex items-center justify-between gap-3 rounded-control border px-3 ${role.id === value ? "border-gold bg-panel" : "border-line hover:border-line-strong hover:bg-hover"}`}>
        <RoleBadge role={role.systemRole} name={role.name} />{role.systemRole === own && <span className="text-caption text-muted">You</span>}
      </button>
    ))}
  </div>
);

const StepUpMark = ({ permission }: { permission: Permission }) => {
  const { stepUp } = PERMISSION_INFO[permission];
  return stepUp ? <Badge tone="gold"><KeyRound className="size-3.5" aria-hidden /><span className="sr-only">Password needed for </span>{stepUp}</Badge> : null;
};

/** Who holds what, in one line. */
function Footprint({ role }: { role: Role }) {
  const stepUps = role.permissions.filter((permission) => PERMISSION_INFO[permission].stepUp).length;
  return (
    <p role="status" className="inline-flex max-w-full items-center gap-2.5 rounded-[20px] border border-gold/40 bg-panel px-4 py-2 text-cell">
      {role.systemRole && <span className="text-gold"><RoleInsignia role={role.systemRole} size={16} /></span>}
      <span>{role.name} holds {role.permissions.length} of {PERMISSIONS.length} permissions — {stepUps === 0 ? "none require" : stepUps === 1 ? "1 requires" : `${stepUps} require`} Step-Up</span>
    </p>
  );
}

function Matrix({ roles, selected, own, onSelect }: { roles: Role[]; selected: string; own: string | null; onSelect: (id: string) => void }) {
  const bar = useId();
  const [over, setOver] = useState<{ row?: string | undefined; column?: string | undefined }>({});
  // One listener for the whole table. Touch has no hover, so a tap does not leave a cross behind.
  const follow = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const target = event.target as Element;
    const next = { row: target.closest<HTMLElement>("[data-row]")?.dataset.row, column: target.closest<HTMLElement>("[data-column]")?.dataset.column };
    if (next.row !== over.row || next.column !== over.column) setOver(next);
  };
  const shade = (role: Role, permission?: string) => {
    const row = permission !== undefined && permission === over.row;
    const column = role.id === over.column;
    return row && column ? "bg-active" : row || column ? "bg-hover" : role.id === selected ? "bg-gold/6" : "";
  };
  return (
    <div className="panel overflow-hidden">
      <table className="w-full table-fixed text-cell" onPointerOver={follow} onPointerLeave={() => setOver({})}>
        <thead>
          <tr className="border-b border-line">
            <th className="w-[44%] px-6 text-left text-caption font-medium text-muted">Permission</th>
            {roles.map((role) => (
              <th key={role.id} scope="col" data-column={role.id} className={`relative p-0 transition-colors duration-100 ${shade(role)}`}>
                {role.id === selected && <motion.span layoutId={bar} transition={SLIDE} className="absolute inset-x-0 top-0 h-0.5 bg-gold" />}
                <button type="button" aria-pressed={role.id === selected} onClick={() => onSelect(role.id)} title={`Focus on ${role.name}`} className="flex h-[72px] w-full flex-col items-center justify-center font-medium">
                  <RoleBadge role={role.systemRole} name={role.name} />
                  <span className="text-caption font-normal text-muted">{role.systemRole === own ? "Your role" : count(role.permissions.length, "permission")}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        {[...GROUPS].map(([group, permissions]) => (
          <tbody key={group} className="border-b border-line last:border-b-0">
            <tr><th scope="rowgroup" className="px-6 pt-6 pb-2 text-left text-caption font-semibold text-faint">{group}</th>{roles.map((role) => <td key={role.id} data-column={role.id} className={`transition-colors duration-100 ${shade(role)}`} />)}</tr>
            {permissions.map((permission) => {
              const { label, locked } = PERMISSION_INFO[permission];
              return (
                <tr key={permission} data-row={permission}>
                  <th scope="row" className={`h-14 px-6 py-1.5 text-left font-normal transition-colors duration-100 ${permission === over.row ? "bg-hover" : ""}`}>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{label}<StepUpMark permission={permission} />{locked && <Badge>{locked}</Badge>}</span>
                    <span className="data text-faint">{permission}</span>
                  </th>
                  {roles.map((role) => {
                    const lit = role.id === selected || role.id === over.column || permission === over.row;
                    return (
                      <td key={role.id} data-column={role.id} data-cross={permission === over.row && role.id === over.column ? "" : undefined} className={`text-center transition-colors duration-100 ${shade(role, permission)}`}>
                        {role.permissions.includes(permission) ? <><Check className={`mx-auto size-[18px] transition-colors duration-100 ${role.id === selected ? "text-gold" : lit ? "text-ink" : "text-faint"}`} aria-hidden /><span className="sr-only">Allowed</span></>
                          : <><Minus className={`mx-auto size-[18px] ${lit ? "text-faint" : "text-line-strong"}`} aria-hidden /><span className="sr-only">Refused</span></>}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function RoleCard({ role, own }: { role: Role; own: boolean }) {
  return (
    <details open={own} className="panel group">
      <summary className="flex min-h-[72px] list-none items-center gap-4 px-5 [&::-webkit-details-marker]:hidden">
        {role.systemRole && <RoleInsignia role={role.systemRole} size={20} />}
        <span className="flex-1"><span className="font-medium">{role.name}</span><span className="block text-caption text-muted">{own ? "Your role, " : ""}{count(role.permissions.length, "permission")}</span></span>
        <ChevronDown className="size-4 text-faint transition-transform duration-150 group-open:rotate-180" aria-hidden />
      </summary>
      <ul className="divide-y divide-line border-t border-line">
        {PERMISSIONS.filter((permission) => role.permissions.includes(permission)).map((permission) => (
          <li key={permission} className="space-y-1.5 px-5 py-3.5"><div className="text-cell">{PERMISSION_INFO[permission].label}</div><div className="flex flex-wrap items-center gap-2"><span className="data text-faint">{permission}</span><StepUpMark permission={permission} />{PERMISSION_INFO[permission].locked && <Badge>{PERMISSION_INFO[permission].locked}</Badge>}</div></li>
        ))}
      </ul>
    </details>
  );
}
