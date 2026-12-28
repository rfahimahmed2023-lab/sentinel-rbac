import { ArrowRight, IdCard, LockKeyhole, LockKeyholeOpen, MapPin, Pencil, Plus, PowerOff, ShieldX, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { useApi, useMembers } from "../api/context";
import { isRefusal, useColleagues, useJit, useRecords, useStanding, useV2Change, V2 } from "../api/v2";
import { type Colleague, type Department, type DepartmentRecord, DEPARTMENTS, type JitRequest, type Offboarded, type RecordData, TIERS, type WorkspaceTier } from "../api/types";
import { count, formatDay } from "../lib/format";
import { usePageTitle } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { cue } from "../lib/sound";
import { DEPARTMENT, type Standing, TIER } from "../lib/standing";
import { Accent, Badge, PageHeader, Segments } from "../ui/bits";
import { Button, buttonStyle, IconButton } from "../ui/button";
import { AlertDialog, Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field, Select } from "../ui/field";
import { IdentityDrawer } from "../ui/identity";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { Toast } from "../ui/toast";
import { UserAvatar } from "../ui/user-avatar";
import { Block, ChangeButton, Placement, TimeLeft, ViewOnlyNote } from "../ui/workspace";

const SILOS = ["hr", "finance", "it"] as const satisfies Department[];

/** The person's own grant for a department, if one is open right now. */
const openGrant = (requests: JitRequest[] | undefined, standing: Standing, of: Department) => requests?.find((request) =>
  request.status === "approved" && request.targetDepartment === of && request.requester.membershipId === standing.me.membershipId && Date.parse(request.expiresAt!) > Date.now());

export function DepartmentsPage() {
  usePageTitle("Department silos");
  const standing = useStanding();
  const jit = useJit();
  const [chosen, setChosen] = useState<Department | null>(null);
  const own = standing?.me.department;
  const tabs = own && !SILOS.some((silo) => silo === own) ? [...SILOS, own] : SILOS;
  // Opens at a door that is not shut.
  const at = chosen ?? (own && standing.reads(own) ? own : "hr");
  const grant = (of: Department) => standing && openGrant(jit.data, standing, of);
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Department <Accent>Silos.</Accent></>}>Each department keeps its own records. The proxy and the database both hold the wall between them.</PageHeader>
      <ViewOnlyNote />
      {!standing || !jit.isFetched ? <div className="panel"><SkeletonRows rows={4} /></div> : (
        <div className="space-y-5">
          <Segments label="Department" value={at} onChange={setChosen} options={tabs.map((id) => ({
            id, label: <span className="flex items-center gap-2">{standing.reads(id) || grant(id) ? <LockKeyholeOpen className="size-4 text-verified" aria-hidden /> : <LockKeyhole className="size-4" aria-hidden />}{DEPARTMENT[id]}<span className="sr-only">{standing.reads(id) || grant(id) ? ", open" : ", locked"}</span></span>,
          }))} />
          {standing.reads(at) || grant(at) ? <Records key={at} of={at} standing={standing} grant={standing.reads(at) ? undefined : grant(at)} onEnd={() => void jit.refetch()} /> : <Locked key={at} of={at} standing={standing} waiting={jit.data?.some(({ status, targetDepartment, requester }) => status === "pending" && targetDepartment === at && requester.membershipId === standing.me.membershipId) ?? false} />}
        </div>
      )}
      {standing?.people && <People standing={standing} />}
    </div>
  );
}

// ---------------------------------------------------------------- Records

function Records({ of, standing, grant, onEnd }: { of: Department; standing: Standing; grant: JitRequest | undefined; onEnd: () => void }) {
  const { data, error, refetch } = useRecords(of, true);
  const [editing, setEditing] = useState<DepartmentRecord | "new" | null>(null);
  const writes = standing.writes(of);
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  return (
    <Block
      title={<span className="flex flex-wrap items-center gap-3">{DEPARTMENT[of]} records{grant && <><Badge tone="gold">Read only, by temporary access</Badge><TimeLeft until={grant.expiresAt!} onEnd={onEnd} /></>}</span>}
      actions={writes && <ChangeButton look="primary" onClick={() => setEditing("new")}><Plus className="size-4" aria-hidden />Add record</ChangeButton>}>
      <div className="panel overflow-hidden">
        {!data ? <SkeletonRows rows={3} /> : data.length === 0 ? <Empty title="No records yet">{writes ? `What you add here is seen by ${DEPARTMENT[of]} and Leadership only.` : `The Department Admin of ${DEPARTMENT[of]} adds them.`}</Empty> : (
          <ul aria-label={`${DEPARTMENT[of]} records`} className="divide-y divide-line">
            {data.map((record) => (
              <li key={record.id} className="row-lazy flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-5 py-5 md:px-6">
                <div className="min-w-0 flex-1 basis-[260px] space-y-3">
                  <h3 className="font-sans text-body font-semibold [overflow-wrap:anywhere]">{record.title}</h3>
                  {Object.keys(record.data).length > 0 && (
                    <dl className="flex flex-wrap gap-x-8 gap-y-2">
                      {Object.entries(record.data).map(([key, value]) => <div key={key} className="min-w-0"><dt className="text-caption text-muted">{key.replaceAll("_", " ")}</dt><dd className="font-medium tabular-nums [overflow-wrap:anywhere]">{shown(value)}</dd></div>)}
                    </dl>
                  )}
                  <p className="text-cell text-muted">{record.createdBy ? `Added by ${record.createdBy.name}` : "Added"} on {formatDay(record.createdAt)}</p>
                </div>
                {writes && <ChangeButton look="ghost" onClick={() => setEditing(record)}><Pencil className="size-4" aria-hidden />Edit{" "}<span className="sr-only">{`${record.title}`}</span></ChangeButton>}
              </li>
            ))}
          </ul>
        )}
      </div>
      {editing && <RecordDialog of={of} record={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </Block>
  );
}
const shown = (value: RecordData[string]) => (value === null ? "None" : typeof value === "boolean" ? (value ? "Yes" : "No") : typeof value === "number" ? value.toLocaleString("en") : value);

/** Text from a field, as the plain value it looks like. */
function parsed(text: string): RecordData[string] {
  const trimmed = text.trim();
  if (/^-?\d+(\.\d+)?$/.test(trimmed) && String(Number(trimmed)) === trimmed) return Number(trimmed);
  return trimmed === "true" ? true : trimmed === "false" ? false : trimmed;
}

function RecordDialog({ of, record, onClose }: { of: Department; record: DepartmentRecord | null; onClose: () => void }) {
  const [title, setTitle] = useState(record?.title ?? "");
  const [rows, setRows] = useState(() => Object.entries(record?.data ?? { "": "" }).map(([key, value], id) => ({ id, key, value: value === null ? "" : String(value) })));
  const save = useV2Change((api, body: { title: string; data: RecordData }) => record
    ? api.call(`${V2}/departments/${of}/records/${record.id}`, { method: "PATCH", body }) : api.call(`${V2}/departments/${of}/records`, { method: "POST", body }));
  const set = (id: number, change: object) => setRows(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate({ title, data: Object.fromEntries(rows.filter(({ key }) => key.trim()).map(({ key, value }) => [key.trim(), parsed(value)])) }, { onSuccess: onClose });
  }
  return (
    <Modal title={record ? "Edit record" : `Add a record to ${DEPARTMENT[of]}`} onClose={onClose}>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-5">
          <Field label="Title" required maxLength={100} data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} />
          <fieldset className="space-y-3">
            <legend className="mb-1.5 text-cell font-medium">Details</legend>
            {rows.map(({ id, key, value }, i) => (
              <div key={id} className="flex items-center gap-2">
                <input aria-label={`Name of detail ${i + 1}`} placeholder="Name" maxLength={100} className="field min-w-0 flex-1" value={key} onChange={(e) => set(id, { key: e.target.value })} />
                <input aria-label={`Value of detail ${i + 1}`} placeholder="Value" maxLength={2000} className="field min-w-0 flex-1" value={value} onChange={(e) => set(id, { value: e.target.value })} />
                <IconButton label={`Remove detail ${i + 1}`} onClick={() => setRows(rows.filter((row) => row.id !== id))}><Trash2 className="size-4" aria-hidden /></IconButton>
              </div>
            ))}
            <Button look="ghost" onClick={() => setRows([...rows, { id: Math.max(-1, ...rows.map((row) => row.id)) + 1, key: "", value: "" }])}><Plus className="size-4" aria-hidden />Add detail</Button>
          </fieldset>
          <ErrorNote error={save.error} />
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={save.isPending}>{record ? "Save changes" : "Add record"}</Button></ModalActions>
      </form>
    </Modal>
  );
}

/**
 * A shut door. The page knows the answer, so it does not ask: a refused read is logged and opens an incident. Whoever wants to
 * see that happen can send the request on purpose.
 */
function Locked({ of, standing, waiting }: { of: Department; standing: Standing; /** The person has already asked to be let in. */ waiting: boolean }) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ refused: boolean; error: unknown } | null>(null);
  async function attempt() {
    setBusy(true);
    const error: unknown = await api.call(`${V2}/departments/${of}/records?limit=1`).then(() => null, (caught: unknown) => caught);
    if (isRefusal(error)) cue("deny");
    setAnswer({ refused: isRefusal(error), error });
    setBusy(false);
  }
  const name = DEPARTMENT[of];
  return (
    <section aria-label={`${name} is locked`} className="panel grid gap-6 p-6 sm:p-9 md:grid-cols-[auto_1fr] md:gap-9">
      <span className="flex size-16 items-center justify-center rounded-full border-2 border-gold/50 text-gold"><LockKeyhole className="size-7" aria-hidden /></span>
      <div className="space-y-5">
        <div className="space-y-2">
          <h2 className="text-section">{name} is closed to {DEPARTMENT[standing.me.department]}</h2>
          <p className="max-w-[64ch] text-muted">You are placed as <Placement department={standing.me.department} tier={standing.me.workspaceTier} />. {name} records are read by {name} itself, by Leadership, and by people whom {name} has let in for a while.</p>
        </div>
        <div className="flex flex-wrap gap-3">
          {waiting ? <Link to="/jit" className={buttonStyle("primary")}>{name} is deciding on your request<ArrowRight className="size-4" aria-hidden /></Link>
            : <Link to={`/jit?department=${of}`} className={buttonStyle("primary")}>Request temporary access<ArrowRight className="size-4" aria-hidden /></Link>}
          <Button busy={busy} onClick={() => void attempt()}>{!busy && <ShieldX className="size-4 text-threat" aria-hidden />}Knock anyway</Button>
        </div>
        <p className="max-w-[64ch] text-cell text-muted">Knocking sends the forbidden request for real. The proxy refuses it, writes it to the audit chain and opens a security incident in your name.</p>
        {answer && !answer.refused && <ErrorNote error={answer.error}>{answer.error === null ? "The server let the request through. You may have been given access a moment ago: reload the page." : undefined}</ErrorNote>}
      </div>
      {answer?.refused && (
        <Toast icon={<ShieldX className="size-6 text-threat" aria-hidden />} title="DENY: department.cross_department" onClose={() => setAnswer(null)}
          action={standing.responder && <Link to="/soc" className={buttonStyle()}>See the incident</Link>}>
          The server answered 403. The attempt is in the audit chain, and an incident is open.
        </Toast>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- People

function People({ standing }: { standing: Standing }) {
  const { data, error, refetch } = useColleagues();
  const roles = useMembers().data?.members;
  const [placing, setPlacing] = useState<Colleague | null>(null);
  const [editing, setEditing] = useState<Colleague | null>(null);
  const [leaving, setLeaving] = useState<Colleague | null>(null);
  const [gone, setGone] = useState<{ name: string; result: Offboarded } | null>(null);
  const offboard = useV2Change((api, id: string) => api.call<Offboarded>(`${V2}/ems/hr/offboard/${id}`, { method: "POST", stepUp: true }));
  const picture = (person: Colleague) => roles?.find((one) => one.userId === person.userId)?.avatarUrl ?? null;
  const isOwner = (person: Colleague) => { const member = roles?.find((one) => one.userId === person.userId); return member !== undefined && mainRole(member) === "owner"; };
  /** Leadership's names, photos and places are for Leadership alone. */
  const above = (person: Colleague) => !standing.leadership && !person.isMe && (person.workspaceTier === "leadership" || isOwner(person));
  /** Why nothing can be done here, or null. */
  const barred = (person: Colleague) => person.offboardedAt ? `Offboarded ${formatDay(person.offboardedAt)}` : person.isMe ? "This is you"
    : above(person) ? "Only Leadership can change this" : null;
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  return (
    <Block title="People and their places">
      <div className="panel overflow-hidden">
        {!data ? <SkeletonRows /> : (
          <ul aria-label="People" className="divide-y divide-line">
            {data.map((person) => {
              const why = barred(person);
              return (
                <li key={person.membershipId} className={`row-lazy flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 md:flex-nowrap md:px-6 ${person.offboardedAt ? "text-muted" : ""}`}>
                  <UserAvatar name={person.name} url={picture(person)} />
                  <div className="min-w-0 flex-1 basis-[200px]"><div className="flex items-center gap-2"><span className="truncate font-semibold">{person.name}</span>{person.status === "suspended" && !person.offboardedAt && <Badge tone="gold">Suspended</Badge>}</div><div className="truncate text-cell text-muted">{person.email}</div></div>
                  <div className="text-cell md:w-[240px]"><Placement department={person.department} tier={person.workspaceTier} /></div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full md:w-[390px] md:justify-end">
                    {!person.offboardedAt && !above(person) && <ChangeButton onClick={() => setEditing(person)}><IdCard className="size-4" aria-hidden />Identity{" "}<span className="sr-only">{`${person.name}`}</span></ChangeButton>}
                    {why ? <span className="text-cell text-muted">{why}</span> : <>
                      <ChangeButton onClick={() => setPlacing(person)}><MapPin className="size-4" aria-hidden />Place{" "}<span className="sr-only">{`${person.name}`}</span></ChangeButton>
                      <ChangeButton look="danger" onClick={() => setLeaving(person)}><PowerOff className="size-4" aria-hidden />Offboard{" "}<span className="sr-only">{`${person.name}`}</span></ChangeButton>
                    </>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {editing && <IdentityDrawer person={{ membershipId: editing.membershipId, name: editing.name, avatarUrl: picture(editing) }} onClose={() => setEditing(null)} />}
      {placing && <PlacementDrawer person={placing} standing={standing} onClose={() => setPlacing(null)} />}
      {leaving && (
        <AlertDialog title={`Offboard ${leaving.name}?`} confirm="Offboard now" onClose={() => setLeaving(null)}
          onConfirm={async () => { setGone({ name: leaving.name, result: await offboard.mutateAsync(leaving.membershipId) }); cue("lock"); }}>
          <p>Every session <strong className="font-medium text-ink">{leaving.name}</strong> has here ends with this click, on every device. Tokens that were already issued stop working, their temporary access is revoked, and they are clocked out.</p>
          <p>This cannot be undone. To bring them back, remove them from the team and invite them again.</p>
        </AlertDialog>
      )}
      {gone && (
        <Toast icon={<PowerOff className="size-6 text-threat" aria-hidden />} title={`${gone.name} is offboarded`} onClose={() => setGone(null)}>
          {`${count(gone.result.sessionsRevoked, "session")} ended, ${count(gone.result.jitGrantsRevoked, "grant")} revoked. The next request with an old token is refused.`}
        </Toast>
      )}
    </Block>
  );
}

function PlacementDrawer({ person, standing, onClose }: { person: Colleague; standing: Standing; onClose: () => void }) {
  const [department, setDepartment] = useState<Department>(person.department);
  const [workspaceTier, setTier] = useState<WorkspaceTier>(person.workspaceTier);
  const place = useV2Change((api, body: { department: Department; workspaceTier: WorkspaceTier }) => api.call(`${V2}/ems/members/${person.membershipId}/placement`, { method: "PATCH", body, stepUp: true }));
  const same = department === person.department && workspaceTier === person.workspaceTier;
  const REACH: Record<WorkspaceTier, string> = {
    member: `Reads ${DEPARTMENT[department]} records, works on its items and submits requests.`,
    admin: `Also decides the requests of ${DEPARTMENT[department]}, and expenses up to $500.`,
    dept_admin: `Also writes ${DEPARTMENT[department]} records, decides every request, and lets others in for a while.${department === "hr" ? " In HR: places and offboards people." : department === "it" ? " In IT: works on security incidents." : ""}`,
    leadership: "Reads and decides everything, in every department.",
  };
  return (
    <Modal title={`Place ${person.name}`} shape="drawer" onClose={onClose}>
      <form className="contents" onSubmit={(event) => { event.preventDefault(); place.mutate({ department, workspaceTier }, { onSuccess: onClose }); }}>
        <ModalBody className="space-y-6">
          <p className="text-muted">Now: <Placement department={person.department} tier={person.workspaceTier} />. A new place counts from their next request, without signing in again.</p>
          <Select label="Department" value={department} onChange={(e) => setDepartment(e.target.value as Department)}>{DEPARTMENTS.map((id) => <option key={id} value={id}>{DEPARTMENT[id]}</option>)}</Select>
          <fieldset className="space-y-2.5">
            <legend className="mb-1.5 text-cell font-medium">Tier</legend>
            {TIERS.filter((tier) => tier !== "leadership" || standing.leadership).map((tier) => (
              <label key={tier} className={`flex cursor-pointer items-start gap-3.5 rounded-card border p-4 transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-gold ${workspaceTier === tier ? "border-champagne bg-hover" : "border-line hover:bg-hover"}`}>
                <input type="radio" name="tier" className="mt-1 size-4 accent-[var(--color-gold)]" checked={workspaceTier === tier} onChange={() => { cue("tick"); setTier(tier); }} />
                <span><span className="block font-semibold">{TIER[tier]}</span><span className="block text-cell text-muted">{REACH[tier]}</span></span>
              </label>
            ))}
          </fieldset>
          <ErrorNote error={place.error} />
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={place.isPending} disabled={same}>Place</Button></ModalActions>
      </form>
    </Modal>
  );
}
