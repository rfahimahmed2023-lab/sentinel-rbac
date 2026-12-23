import { Check, ChevronDown, KeyRound, Minus } from "lucide-react";
import { useState } from "react";
import { useActiveCompany, useOwnMembership, usePermissionsQuery, useRoles } from "../api/context";
import { type Permission, PERMISSIONS, type Role } from "../api/types";
import { RoleBadge, RoleInsignia } from "../brand/role-badge";
import { count } from "../lib/format";
import { usePageTitle, useWide } from "../lib/hooks";
import { mainRole, PERMISSION_INFO, ROLE_ORDER } from "../lib/permissions";
import { Badge, PageHeader, Segments } from "../ui/bits";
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
    <div className="space-y-6">
      <PageHeader title="Access Control / RBAC" actions={<Segments label="View" value={view} onChange={setView} options={[{ id: "visual", label: "Visual" }, { id: "json", label: "JSON policy" }]} />}>
        {mayRead === false ? "What your role allows here. Your role does not include seeing the others." : "What each role allows in this company. Anything not listed is refused."}
      </PageHeader>
      {error ? <ErrorPanel error={error} onRetry={() => { void mine.refetch(); void all.refetch(); }} />
        : !roles || !role ? <div className="panel"><SkeletonRows rows={8} /></div>
        : view === "json" ? (
          <div className="grid gap-4 md:grid-cols-[220px_1fr]">
            <RolePicker roles={roles} value={role.id} own={ownRole} onChange={setChosen} />
            <JsonView label={`policy for ${role.name}`} value={policy(company, role)} />
          </div>
        ) : wide ? <Matrix roles={roles} selected={role.id} own={ownRole} onSelect={setChosen} />
        : <div className="space-y-2">{roles.map((r) => <RoleCard key={r.id} role={r} own={r.systemRole === ownRole} />)}</div>}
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
  return stepUp ? <Badge tone="gold"><KeyRound className="size-3" aria-hidden /><span className="sr-only">Password needed for </span>{stepUp}</Badge> : null;
};

function Matrix({ roles, selected, own, onSelect }: { roles: Role[]; selected: string; own: string | null; onSelect: (id: string) => void }) {
  const shade = (role: Role) => (role.id === selected ? "bg-hover" : "");
  return (
    <div className="panel overflow-hidden">
      <table className="w-full table-fixed text-cell">
        <thead>
          <tr className="border-b border-line">
            <th className="w-[44%] px-4 text-left text-caption font-medium text-muted">Permission</th>
            {roles.map((role) => (
              <th key={role.id} scope="col" className={`p-0 ${shade(role)}`}>
                <button type="button" aria-pressed={role.id === selected} onClick={() => onSelect(role.id)} title={`Highlight ${role.name}`}
                  className={`flex h-14 w-full flex-col items-center justify-center font-medium hover:bg-hover ${role.id === selected ? "shadow-[inset_0_-2px_0_#C8A96A]" : ""}`}>
                  <RoleBadge role={role.systemRole} name={role.name} />
                  <span className="text-caption font-normal text-muted">{role.systemRole === own ? "Your role" : count(role.permissions.length, "permission")}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        {[...GROUPS].map(([group, permissions]) => (
          <tbody key={group} className="border-b border-line last:border-b-0">
            <tr><th scope="rowgroup" className="px-4 pt-3 pb-1 text-left text-label font-medium text-faint uppercase">{group}</th>{roles.map((role) => <td key={role.id} className={shade(role)} />)}</tr>
            {permissions.map((permission) => (
              <tr key={permission} className="group">
                <th scope="row" className="px-4 py-2 text-left font-normal">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{PERMISSION_INFO[permission].label}<StepUpMark permission={permission} />{PERMISSION_INFO[permission].unused && <Badge>Not built yet</Badge>}</span>
                  <span className="data text-faint">{permission}</span>
                </th>
                {roles.map((role) => (
                  <td key={role.id} className={`text-center ${shade(role)}`}>
                    {role.permissions.includes(permission) ? <><Check className="mx-auto size-4 text-ink" aria-hidden /><span className="sr-only">Allowed</span></> : <><Minus className="mx-auto size-4 text-line-strong" aria-hidden /><span className="sr-only">Refused</span></>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function RoleCard({ role, own }: { role: Role; own: boolean }) {
  return (
    <details open={own} className="panel group">
      <summary className="flex min-h-[56px] list-none items-center gap-3 px-4 [&::-webkit-details-marker]:hidden">
        {role.systemRole && <RoleInsignia role={role.systemRole} size={20} />}
        <span className="flex-1"><span className="font-medium">{role.name}</span><span className="block text-caption text-muted">{own ? "Your role, " : ""}{count(role.permissions.length, "permission")}</span></span>
        <ChevronDown className="size-4 text-faint transition-transform duration-150 group-open:rotate-180" aria-hidden />
      </summary>
      <ul className="divide-y divide-line border-t border-line">
        {PERMISSIONS.filter((permission) => role.permissions.includes(permission)).map((permission) => (
          <li key={permission} className="space-y-1.5 px-4 py-2.5"><div className="text-cell">{PERMISSION_INFO[permission].label}</div><div className="flex flex-wrap items-center gap-2"><span className="data text-faint">{permission}</span><StepUpMark permission={permission} /></div></li>
        ))}
      </ul>
    </details>
  );
}
