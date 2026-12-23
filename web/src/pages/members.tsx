import { EllipsisVertical, Fingerprint, KeyRound, LockKeyhole, Plus, Search } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { useApi, useCompanyChange, useInvitations, useMe, useMembers, useOwnMembership, usePermissions, useRoles, useSession } from "../api/context";
import { type BiometricChallenge, biometricLabel, runPlatformBiometricAssertion } from "../lib/biometric";
import type { Invitation, Member, Role } from "../api/types";
import { RoleBadge } from "../brand/role-badge";
import { count, formatDay } from "../lib/format";
import { useDebounced, usePageTitle, useWide } from "../lib/hooks";
import { grantableRoles, mainRole, outranks, powerOf } from "../lib/permissions";
import { Accent, Badge, chipControl, Dot, FilterChip, PageHeader, SummaryCards } from "../ui/bits";
import { Button } from "../ui/button";
import { AlertDialog, Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field, Select } from "../ui/field";
import { Menu, type MenuItem } from "../ui/menu";
import { Empty, ErrorNote, ErrorPanel, NoAccess, SkeletonRows } from "../ui/states";
import { UserAvatar } from "../ui/user-avatar";

type RoleFilter = "all" | "owner" | "admin" | "auditor" | "member";
type Task = { kind: "role" | "suspend" | "reactivate" | "remove" | "owner" | "resetBiometrics"; member: Member };

export function MembersPage() {
  usePageTitle("Team & members");
  const permissions = usePermissions();
  const [filter, setFilter] = useState<RoleFilter>("all");
  const [status, setStatus] = useState<"" | Member["status"]>("");
  const [text, setText] = useState("");
  const search = useDebounced(text.trim());
  const [inviting, setInviting] = useState(false);
  const [task, setTask] = useState<Task | null>(null);
  const everyone = useMembers().data;
  const { data, error, refetch } = useMembers(search);
  const actionsFor = useMemberActions(setTask);

  if (permissions && !permissions.has("members.read")) return <><PageHeader title={<>Team &amp; <Accent>Members.</Accent></>} /><div className="mt-6"><NoAccess what="the member list" /></div></>;
  const shown = data?.members.filter((member) => (filter === "all" || member.roles.some((role) => role.name.toLowerCase() === filter)) && (!status || member.status === status));
  const total = (role: RoleFilter) => {
    if (!everyone) return "…";
    const n = role === "all" ? everyone.members.length : everyone.members.filter((member) => member.roles.some((r) => r.name.toLowerCase() === role)).length;
    return everyone.more ? `${n}+` : n;
  };
  const reset = () => { setFilter("all"); setStatus(""); setText(""); };

  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Team &amp; <Accent>Members.</Accent></>} actions={permissions?.has("members.invite") && <Button look="primary" onClick={() => setInviting(true)}><Plus className="size-4" aria-hidden />Invite person</Button>}>
        People join by invitation only. Suspending or removing someone signs them out of this company at once.
      </PageHeader>
      <SummaryCards label="Role" active={filter} onSelect={setFilter} cards={[
        { id: "all", label: "All", value: total("all") }, { id: "owner", label: "Owners", value: total("owner") }, { id: "admin", label: "Admins", value: total("admin") },
        { id: "auditor", label: "Auditors", value: total("auditor") }, { id: "member", label: "Members", value: total("member") },
      ]} />
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-[320px]">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-faint" aria-hidden />
          <input type="search" aria-label="Search by name or email" placeholder="Search by name or email" maxLength={100} className="field pl-11!" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <FilterChip label="Status" value={status} onClear={() => setStatus("")}>
          <select aria-label="Status" className={chipControl} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}><option value="">Any status</option><option value="active">Active</option><option value="suspended">Suspended</option></select>
        </FilterChip>
      </div>
      {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : (
        // No overflow-hidden here, or it would cut off the menus.
        <div className="panel">
          {!shown ? <SkeletonRows /> : shown.length === 0 ? <Empty title="Nobody matches" action={<Button onClick={reset}>Show everyone</Button>} /> : <MemberList members={shown} actionsFor={actionsFor} />}
        </div>
      )}
      <OpenInvitations />
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
      {task && <TaskDialog task={task} onClose={() => setTask(null)} />}
    </div>
  );
}

/** Only what the server would accept: the right permission, and someone who ranks below. */
function useMemberActions(start: (task: Task) => void) {
  const permissions = usePermissions();
  const roles = useRoles().data;
  const own = useOwnMembership();
  return (member: Member): MenuItem[] => {
    if (!permissions || !roles || !own || member.id === own.id) return [];
    const actor = powerOf(own.roles.map((role) => role.id), roles);
    if (!outranks(actor, powerOf(member.roles.map((role) => role.id), roles))) return [];
    const active = member.status === "active";
    return [
      ...(permissions.has("roles.assign") ? [{ label: "Change role", onSelect: () => start({ kind: "role", member }) }] : []),
      ...(actor.isOwner && active ? [{ label: "Transfer ownership", onSelect: () => start({ kind: "owner", member }) }] : []),
      ...(actor.isOwner && permissions.has("members.update") ? [{ label: "Reset biometrics", danger: true, onSelect: () => start({ kind: "resetBiometrics", member }) }] : []),
      ...(permissions.has("members.update") ? [active ? { label: "Suspend", danger: true, onSelect: () => start({ kind: "suspend", member }) } : { label: "Reactivate", onSelect: () => start({ kind: "reactivate", member }) }] : []),
      ...(permissions.has("members.remove") ? [{ label: "Remove", danger: true, onSelect: () => start({ kind: "remove", member }) }] : []),
    ] satisfies MenuItem[];
  };
}

const Status = ({ status }: { status: Member["status"] }) => <span className="inline-flex items-center gap-1.5 align-middle capitalize"><Dot tone={status === "active" ? "verified" : "threat"} />{status}</span>;
const Roles = ({ member }: { member: Member }) => member.roles.length > 1 ? <>{member.roles.map((role) => role.name).join(", ")}</> : <RoleBadge role={mainRole(member)} {...(member.roles[0] && { name: member.roles[0].name })} />;

function MemberList({ members, actionsFor }: { members: Member[]; actionsFor: (member: Member) => MenuItem[] }) {
  const wide = useWide();
  const me = useMe().data?.user.id;
  const menu = (member: Member): ReactNode => {
    const items = actionsFor(member);
    return items.length > 0 && <Menu label={`Actions for ${member.name}`} items={items} triggerClass="control control-square flex items-center justify-center rounded-control text-muted hover:bg-active hover:text-ink" trigger={<EllipsisVertical className="size-4" />} />;
  };
  const you = (member: Member) => member.userId === me && <Badge>You</Badge>;
  if (!wide) {
    return (
      <ul aria-label="Members" className="divide-y divide-line">
        {members.map((member) => (
          <li key={member.id} className="flex items-start gap-3 py-4 pr-2 pl-5">
            <UserAvatar name={member.name} url={member.avatarUrl} size={40} />
            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex items-center gap-2"><span className="truncate font-semibold">{member.name}</span>{you(member)}</div>
              <div className="truncate text-cell text-muted">{member.email}</div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-cell"><Roles member={member} /><Status status={member.status} /></div>
              <div className="text-caption text-faint">Joined {formatDay(member.joinedAt)}</div>
            </div>
            {menu(member)}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <table className="w-full table-fixed text-left text-cell">
      <thead className="border-b border-line text-caption text-muted"><tr className="[&>th]:px-6 [&>th]:py-3.5 [&>th]:font-semibold"><th>Person</th><th className="w-[18%]">Role</th><th className="w-[16%]">Status</th><th className="hidden w-[16%] lg:table-cell">Joined</th><th className="w-[76px]"><span className="sr-only">Actions</span></th></tr></thead>
      <tbody className="divide-y divide-line">
        {members.map((member) => (
          <tr key={member.id} className="h-[64px] hover:bg-hover [&>td]:px-6 [&>td]:py-1">
            <td><div className="flex items-center gap-3.5"><UserAvatar name={member.name} url={member.avatarUrl} /><div className="min-w-0"><div className="flex items-center gap-2"><span className="truncate font-semibold">{member.name}</span>{you(member)}</div><div className="truncate text-caption text-muted">{member.email}</div></div></div></td>
            <td><Roles member={member} /></td><td><Status status={member.status} /></td>
            <td className="hidden text-muted lg:table-cell">{formatDay(member.joinedAt)}</td><td className="px-4!">{menu(member)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function useGrantable(): Role[] {
  const roles = useRoles().data ?? [];
  const own = useOwnMembership();
  return own ? grantableRoles(powerOf(own.roles.map((role) => role.id), roles), roles) : [];
}

const RoleSelect = ({ roles, value, onChange }: { roles: Role[]; value: string; onChange: (id: string) => void }) => (
  <Select label="Role" required value={value} onChange={(e) => onChange(e.target.value)}>
    <option value="" disabled>Choose a role</option>{roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
  </Select>
);

function InviteDialog({ onClose }: { onClose: () => void }) {
  const roles = useGrantable();
  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState("");
  const invite = useCompanyChange((api, path, body: { email: string; roleId: string }) => api.call(`${path}/invitations`, { method: "POST", body, stepUp: true }));
  const submit = (event: FormEvent) => { event.preventDefault(); invite.mutate({ email, roleId }); };
  if (invite.isSuccess) {
    return (
      <Modal title="Invitation sent" onClose={onClose}>
        <ModalBody><p className="text-muted">We emailed a link to <span className="break-all text-ink">{email}</span>. It works once, for 7 days.</p></ModalBody>
        <ModalActions><Button onClick={() => { setEmail(""); invite.reset(); }}>Invite another person</Button><Button look="primary" onClick={onClose}>Done</Button></ModalActions>
      </Modal>
    );
  }
  return (
    <Modal title="Invite person" onClose={onClose}>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-4">
          <Field label="Email" type="email" inputMode="email" autoComplete="off" required maxLength={254} data-autofocus value={email} onChange={(e) => setEmail(e.target.value)} />
          <RoleSelect roles={roles} value={roleId} onChange={setRoleId} />
          <ErrorNote error={invite.error} />
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={invite.isPending}>Send invitation</Button></ModalActions>
      </form>
    </Modal>
  );
}

function TaskDialog({ task, onClose }: { task: Task; onClose: () => void }) {
  if (task.kind === "resetBiometrics") return <OwnerBiometricActionDialog kind="resetBiometrics" member={task.member} onClose={onClose} />;
  if (task.kind === "owner") return <OwnerBiometricActionDialog kind="owner" member={task.member} onClose={onClose} />;
  return <StandardTaskDialog task={{ kind: task.kind, member: task.member }} onClose={onClose} />;
}

function OwnerBiometricActionDialog({ kind, member, onClose }: { kind: "resetBiometrics" | "owner"; member: Member; onClose: () => void }) {
  const api = useApi();
  const { organizationId } = useSession();
  const [password, setPassword] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");
  const [stage, setStage] = useState<"idle" | "password" | "biometric" | "resetting">("idle");
  const [error, setError] = useState<unknown>(null);
  const label = biometricLabel();
  const busy = stage !== "idle";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password || !organizationId || (useRecovery && recoveryCode.trim().length < 8)) return;
    setError(null);
    try {
      setStage("password");
      await api.confirmPassword(password);
      setStage("biometric");
      let biometricToken: string;
      if (useRecovery) {
        const res = await api.call<{ biometricToken: string }>("/v1/auth/biometric/recover", {
          method: "POST", stepUp: true, body: { code: recoveryCode.trim() },
        });
        biometricToken = res.biometricToken;
      } else {
        const challenge = await api.call<BiometricChallenge>("/v1/auth/biometric/challenge", { method: "POST", stepUp: true });
        const proof = await runPlatformBiometricAssertion(challenge);
        const res = await api.call<{ biometricToken: string }>("/v1/auth/biometric/verify", {
          method: "POST", stepUp: true, body: { challengeId: challenge.challengeId, ...proof },
        });
        biometricToken = res.biometricToken;
      }
      setStage("resetting");
      if (kind === "owner") {
        await api.call(`/v1/orgs/${organizationId}/transfer-ownership`, {
          method: "POST", stepUp: true, biometricToken, body: { membershipId: member.id },
        });
      } else {
        await api.call(`/v1/orgs/${organizationId}/members/${member.id}/reset-biometrics`, {
          method: "POST", stepUp: true, biometricToken,
        });
      }
      onClose();
    } catch (caught) {
      setError(caught);
      setStage("idle");
    }
  }

  return (
    <Modal title={kind === "owner" ? "Transfer ownership" : "Reset member biometrics"} onClose={onClose} alert>
      <form className="contents" onSubmit={(e) => void submit(e)}>
        <ModalBody className="space-y-4">
          <p className="text-cell text-muted">
            {kind === "owner" ? (
              <><strong className="font-medium text-ink">{member.name}</strong> becomes Owner and you become an Admin. You cannot undo this yourself — both your Owner password and biometrics are required.</>
            ) : (
              <>Clears every saved biometric key for <strong className="font-medium text-ink">{member.name}</strong> and signs them out of this company so they can re-enroll a new device (for lost phones or injured fingers).</>
            )}
          </p>
          <Field label="Owner password (Step 1 of 2)" icon={LockKeyhole} type="password" autoComplete="current-password" required maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
          {useRecovery && (
            <Field label="Owner recovery code (Step 2 of 2)" icon={KeyRound} placeholder="XXXX-XXXX-XXXX" required maxLength={32} value={recoveryCode} onChange={(e) => setRecoveryCode(e.target.value)} />
          )}
          <button type="button" className="text-left text-caption font-medium text-gold underline-offset-2 hover:underline" onClick={() => { setUseRecovery((v) => !v); setError(null); }}>
            {useRecovery ? `Use ${label} instead` : `Use an Owner recovery code instead of ${label}`}
          </button>
          <ErrorNote error={error} />
        </ModalBody>
        <ModalActions>
          <Button onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" look="danger" busy={busy} disabled={!password || (useRecovery && recoveryCode.trim().length < 8)}>
            {!busy && (useRecovery ? <KeyRound className="size-4" aria-hidden /> : <Fingerprint className="size-4" aria-hidden />)}
            {stage === "idle" ? (kind === "owner" ? "Verify & Transfer Ownership" : "Verify & Reset Biometrics") : "Authorizing…"}
          </Button>
        </ModalActions>
      </form>
    </Modal>
  );
}

function StandardTaskDialog({ task: { kind, member }, onClose }: { task: { kind: Exclude<Task["kind"], "resetBiometrics" | "owner">; member: Member }; onClose: () => void }) {
  const roles = useGrantable();
  const [roleId, setRoleId] = useState(member.roles[0]?.id ?? "");
  const at = `/members/${member.id}`;
  const change = useCompanyChange((api, path, [method, to, body]: ["PUT" | "PATCH" | "DELETE" | "POST", string, unknown?]) => api.call(path + to, { method, stepUp: true, ...(body !== undefined && { body }) }));
  const name = <strong className="font-medium text-ink">{member.name}</strong>;
  const text = {
    role: { title: "Change role", confirm: "Change role", danger: false, run: ["PUT", `${at}/roles`, { roleIds: [roleId] }] as const, body: <>
      <p>{name} keeps their account. The new role applies from their next request, and open invitations they sent are cancelled.</p><div className="text-ink"><RoleSelect roles={roles} value={roleId} onChange={setRoleId} /></div></> },
    suspend: { title: "Suspend member", confirm: "Suspend", danger: true, run: ["PATCH", at, { status: "suspended" }] as const, body: <p>{name} is signed out of this company on every device at once and cannot come back until you reactivate them. Open invitations they sent are cancelled.</p> },
    reactivate: { title: "Reactivate member", confirm: "Reactivate", danger: false, run: ["PATCH", at, { status: "active" }] as const, body: <p>{name} can open this company again, with the role they had before.</p> },
    remove: { title: "Remove member", confirm: "Remove", danger: true, run: ["DELETE", at] as const, body: <p>{name} is signed out of this company at once and loses access. To return, they need a new invitation. Their past events stay in the audit log.</p> },

  }[kind];
  return <AlertDialog title={text.title} confirm={text.confirm} danger={text.danger} onClose={onClose} onConfirm={() => change.mutateAsync([...text.run])}>{text.body}</AlertDialog>;
}

function OpenInvitations() {
  const { data } = useInvitations();
  const roles = useRoles().data;
  const grantable = useGrantable();
  const [cancelling, setCancelling] = useState<Invitation | null>(null);
  const cancel = useCompanyChange((api, path, id: string) => api.call(`${path}/invitations/${id}`, { method: "DELETE" }));
  if (!data?.length) return null;
  return (
    <section className="space-y-5">
      <h2 className="text-section">{count(data.length, "open invitation")}</h2>
      <ul className="panel divide-y divide-line">
        {data.map((invitation) => {
          const role = roles?.find(({ id }) => id === invitation.roleId);
          const expired = new Date(invitation.expiresAt) < new Date();
          return (
            <li key={invitation.id} className="flex items-center gap-4 px-6 py-2.5">
              <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-4">
                <div className="truncate sm:flex-1">{invitation.email}</div>
                <div className="sm:w-[120px]"><RoleBadge role={role?.systemRole ?? null} name={role?.name ?? "…"} /></div>
                <div className={`text-cell sm:w-[180px] ${expired ? "text-threat" : "text-muted"}`}>{expired ? "Expired" : "Expires"} {formatDay(invitation.expiresAt)}</div>
              </div>
              {grantable.some(({ id }) => id === invitation.roleId) && <Button look="ghost" onClick={() => setCancelling(invitation)}>Cancel<span className="sr-only"> invitation for {invitation.email}</span></Button>}
            </li>
          );
        })}
      </ul>
      {cancelling && <AlertDialog title="Cancel invitation" confirm="Cancel invitation" onClose={() => setCancelling(null)} onConfirm={() => cancel.mutateAsync(cancelling.id)}><p>The link sent to <span className="break-all text-ink">{cancelling.email}</span> stops working.</p></AlertDialog>}
    </section>
  );
}
