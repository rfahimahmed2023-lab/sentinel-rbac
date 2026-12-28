import { CalendarClock, Clock3, FolderKey, type LucideIcon, Pencil, Plus, ReceiptText, UserRound } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { useSession } from "../api/context";
import { useColleagues, useDesk, useApprovals, useStanding, useV2Change, useWork, V2 } from "../api/v2";
import type { Approval, Department, NewApproval, NewWorkItem, WorkItem, WorkItemChange, WorkStatus } from "../api/types";
import { formatAgo, formatDay, formatMoney, formatSpan, formatTime } from "../lib/format";
import { useElapsed, usePageTitle } from "../lib/hooks";
import { ADMIN_LIMIT_CENTS, DEPARTMENT, type Standing } from "../lib/standing";
import { useRail } from "../shell/use-rail";
import { Accent, Badge, Dot, PageHeader, Segments, SummaryCards } from "../ui/bits";
import { Button } from "../ui/button";
import { Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field, Select, TextArea } from "../ui/field";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { BiometricSetupBanner } from "./overview";
import { Block, ChangeButton, ViewOnlyNote } from "../ui/workspace";

type Tab = "work" | "approvals";

export function WorkspacePage() {
  usePageTitle("My workspace");
  const standing = useStanding();
  const home = useRail().rail?.home;
  const [tab, setTab] = useState<Tab>("work");
  const waiting = useApprovals().data?.filter((request) => request.status === "pending" && standing?.decides(request) === "yes").length ?? 0;
  const tabs = (
    <Segments label="Part of the workspace" value={tab} onChange={setTab}
      options={[{ id: "work", label: "Work items" }, { id: "approvals", label: waiting > 0 ? `Approvals (${waiting})` : "Approvals" }]} />
  );
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>My <Accent>Workspace.</Accent></>} actions={<DeskPill />}>
        {standing ? `Your work in ${DEPARTMENT[standing.me.department]}, and the requests that need a second pair of eyes.` : "Your work, and the requests that need a second pair of eyes."}
      </PageHeader>
      <ViewOnlyNote />
      {home === "/workspace" && <BiometricSetupBanner />}
      {tab === "work" ? <Work standing={standing} tabs={tabs} /> : <Approvals standing={standing} tabs={tabs} />}
    </div>
  );
}

// ---------------------------------------------------------------- The desk

/** On the clock or not, in one pill. */
function DeskPill() {
  const { data } = useDesk();
  const move = useV2Change((api, to: "in" | "out") => api.call(`${V2}/ems/desk/clock-${to}`, { method: "POST" }));
  const since = data?.current?.clockedInAt ?? null;
  const elapsed = useElapsed(since);
  if (!data) return <div className="skeleton h-[52px] w-56 rounded-full!" />;
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      <div role="group" aria-label="Your desk" className="liquid-glass flex items-center gap-3 rounded-full py-1 pr-1 pl-5">
        <Dot tone={since ? "verified" : "neutral"} live={since !== null} />
        {since
          ? <span className="text-cell font-medium" title={`Clocked in ${formatTime(since)}`}><span className="max-sm:sr-only">At your desk for </span><span role="timer" className="data text-ink">{formatSpan(elapsed)}</span></span>
          : <span className="text-cell font-medium text-muted">Not clocked in</span>}
        <ChangeButton look={since ? "secondary" : "primary"} className="rounded-full!" busy={move.isPending} onClick={() => move.mutate(since ? "out" : "in")}>
          {!move.isPending && <Clock3 className="size-4" aria-hidden />}{since ? "Clock out" : "Clock in"}
        </ChangeButton>
      </div>
      <ErrorNote error={move.error} />
    </div>
  );
}

// ---------------------------------------------------------------- Work items

export const WORK_STATUS: Record<WorkStatus, string> = { todo: "To do", in_progress: "In progress", done: "Done", cancelled: "Cancelled" };
type WorkFilter = "all" | Exclude<WorkStatus, "cancelled">;

/** The tabs of the page, and what can be started here. */
const Bar = ({ tabs, children }: { tabs: ReactNode; children: ReactNode }) => <div className="flex flex-wrap items-center justify-between gap-3">{tabs}{children}</div>;

function Work({ standing, tabs }: { standing: Standing | undefined; tabs: ReactNode }) {
  const { data, error, refetch } = useWork();
  const [filter, setFilter] = useState<WorkFilter>("all");
  const [editing, setEditing] = useState<WorkItem | "new" | null>(null);
  const total = (status: WorkFilter) => data ? data.filter((item) => status === "all" || item.status === status).length : "…";
  const shown = data?.filter((item) => filter === "all" || item.status === filter);
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  return (
    <div className="space-y-5">
      <Bar tabs={tabs}><ChangeButton look="primary" disabled={!standing} onClick={() => setEditing("new")}><Plus className="size-4" aria-hidden />New work item</ChangeButton></Bar>
      <SummaryCards label="Status" active={filter} onSelect={setFilter} cards={[
        { id: "all", label: "All work", value: total("all") }, { id: "todo", label: "To do", value: total("todo") },
        { id: "in_progress", label: "In progress", value: total("in_progress") }, { id: "done", label: "Done", value: total("done") },
      ]} />
        <h2 className="sr-only">{filter === "all" ? "All work" : WORK_STATUS[filter]}</h2>
        <div className="panel overflow-hidden">
          {!shown ? <SkeletonRows rows={4} /> : shown.length === 0
            ? <Empty title={filter === "all" ? "No work items yet" : `Nothing is ${WORK_STATUS[filter].toLowerCase()}`}>{filter === "all" ? "Add the first one for your team, or a personal one that only you can see." : "Choose another status above."}</Empty>
            : <ul aria-label="Work items" className="divide-y divide-line">{shown.map((item) => <WorkRow key={item.id} item={item} onEdit={() => setEditing(item)} />)}</ul>}
        </div>
      {editing && standing && <WorkDialog item={editing === "new" ? null : editing} standing={standing} onClose={() => setEditing(null)} />}
    </div>
  );
}

const useWorkChange = () => useV2Change((api, { id, ...body }: WorkItemChange & { id: string }) => api.call(`${V2}/ems/work-items/${id}`, { method: "PATCH", body }));

function WorkRow({ item, onEdit }: { item: WorkItem; onEdit: () => void }) {
  const change = useWorkChange();
  const over = item.status === "done" || item.status === "cancelled";
  const late = !over && item.dueAt !== null && Date.parse(item.dueAt) < Date.now();
  return (
    <li className="row-lazy flex flex-wrap items-start gap-x-6 gap-y-3 px-5 py-4 md:flex-nowrap md:items-center md:px-6">
      <div className="min-w-0 flex-1 basis-[260px] space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className={`font-sans text-body font-semibold [overflow-wrap:anywhere] ${over ? "text-muted line-through decoration-line-strong" : ""}`}>{item.title}</h3>
          {item.scope === "personal" ? <Badge tone="gold">Only you</Badge> : <Badge>{DEPARTMENT[item.department]}</Badge>}
        </div>
        {item.description && <p className="line-clamp-2 max-w-[80ch] text-cell whitespace-pre-line text-muted">{item.description}</p>}
        <p className="flex flex-wrap gap-x-5 gap-y-1 text-cell text-muted">
          {item.scope === "team" && <span className="flex items-center gap-1.5"><UserRound className="size-4" aria-hidden />{item.assignee?.name ?? "Nobody yet"}</span>}
          {item.dueAt && <span className={`flex items-center gap-1.5 ${late ? "text-threat" : ""}`}><CalendarClock className="size-4" aria-hidden />{late ? "Was due" : "Due"} {formatDay(item.dueAt)}</span>}
        </p>
        <ErrorNote error={change.error} />
      </div>
      <div className="flex shrink-0 items-center gap-2 max-md:w-full">
        <StatusSelect item={item} busy={change.isPending} onChange={(status) => change.mutate({ id: item.id, status })} />
        <ChangeButton look="ghost" onClick={onEdit}><Pencil className="size-4" aria-hidden />Edit{" "}<span className="sr-only">{`${item.title}`}</span></ChangeButton>
      </div>
    </li>
  );
}

function StatusSelect({ item, busy, onChange }: { item: WorkItem; busy: boolean; onChange: (status: WorkStatus) => void }) {
  const { demo: locked } = useSession();
  return (
    <Select label={`Status of ${item.title}`} hideLabel className="w-[160px] max-md:flex-1" value={item.status} disabled={busy || locked} onChange={(event) => onChange(event.target.value as WorkStatus)}>
      {(Object.keys(WORK_STATUS) as WorkStatus[]).map((status) => <option key={status} value={status}>{WORK_STATUS[status]}</option>)}
    </Select>
  );
}

/** The date field speaks of days, and the API of moments: the end of that day, where the person is. */
const endOfDay = (day: string) => new Date(`${day}T23:59:59`).toISOString();
const dayOf = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function WorkDialog({ item, standing, onClose }: { item: WorkItem | null; standing: Standing; onClose: () => void }) {
  const [scope, setScope] = useState<WorkItem["scope"]>(item?.scope ?? "team");
  const [title, setTitle] = useState(item?.title ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [due, setDue] = useState(item?.dueAt ? dayOf(item.dueAt) : "");
  const [department, setDepartment] = useState<Department>(item?.department ?? standing.me.department);
  const [assignee, setAssignee] = useState(item?.assignee?.membershipId ?? "");
  const team = useColleagues().data?.filter((person) => person.department === department && person.status === "active") ?? [];
  const create = useV2Change((api, body: NewWorkItem) => api.call(`${V2}/ems/work-items`, { method: "POST", body }));
  const change = useWorkChange();
  const { isPending, error } = item ? change : create;
  function submit(event: FormEvent) {
    event.preventDefault();
    const text = description.trim();
    if (item) {
      change.mutate({ id: item.id, title, description: text, dueAt: due ? endOfDay(due) : null, ...(scope === "team" && { assigneeMembershipId: assignee || null }) }, { onSuccess: onClose });
    } else {
      create.mutate({
        scope, title, ...(text && { description: text }), ...(due && { dueAt: endOfDay(due) }),
        ...(scope === "team" && { ...(department !== standing.me.department && { department }), ...(assignee && { assigneeMembershipId: assignee }) }),
      }, { onSuccess: onClose });
    }
  }
  return (
    <Modal title={item ? "Edit work item" : "New work item"} onClose={onClose}>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-4">
          {!item && <Segments label="Who sees it" value={scope} onChange={setScope} options={[{ id: "team", label: "For the team" }, { id: "personal", label: "Only for me" }]} />}
          <Field label="Title" required maxLength={100} data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} />
          <TextArea label="Description" maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
          {!item && scope === "team" && standing.leadership && (
            <Select label="Department" value={department} onChange={(e) => { setDepartment(e.target.value as Department); setAssignee(""); }}>{Object.entries(DEPARTMENT).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</Select>
          )}
          {scope === "team" && (
            <Select label="Assigned to" value={assignee} onChange={(e) => setAssignee(e.target.value)}>
              <option value="">Nobody yet</option>{team.map(({ membershipId, name }) => <option key={membershipId} value={membershipId}>{name}</option>)}
            </Select>
          )}
          <Field label="Due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          <ErrorNote error={error} />
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={isPending}>{item ? "Save changes" : "Add work item"}</Button></ModalActions>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- Approvals

const KIND: Record<Approval["kind"], { label: string; icon: LucideIcon }> = {
  timecard: { label: "Timecard", icon: Clock3 }, expense: { label: "Expense", icon: ReceiptText }, project_access: { label: "Project access", icon: FolderKey },
};
const headline = (request: Approval) =>
  request.kind === "timecard" ? `${request.details.hours} hours` : request.kind === "expense" ? formatMoney(request.amountCents) : request.details.project;
const particulars = (request: Approval) =>
  request.kind === "timecard" ? `${formatDay(`${request.details.periodStart}T12:00:00`)} to ${formatDay(`${request.details.periodEnd}T12:00:00`)}${request.details.note ? `. ${request.details.note}` : ""}`
    : request.kind === "expense" ? request.details.purpose : request.details.reason;

function Approvals({ standing, tabs }: { standing: Standing | undefined; tabs: ReactNode }) {
  const { data, error, refetch } = useApprovals();
  const [show, setShow] = useState<"pending" | "decided">("pending");
  const [asking, setAsking] = useState(false);
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  const shown = data?.filter((request) => (request.status === "pending") === (show === "pending"));
  return (
    <div className="space-y-5">
      <Bar tabs={tabs}><ChangeButton look="primary" onClick={() => setAsking(true)}><Plus className="size-4" aria-hidden />New request</ChangeButton></Bar>
      <Block title={standing?.decidesApprovals ? "Requests" : "Your requests"} actions={<Segments label="Requests" value={show} onChange={setShow} options={[{ id: "pending", label: "Waiting" }, { id: "decided", label: "Decided" }]} />}>
      <div className="panel overflow-hidden">
        {!shown || !standing ? <SkeletonRows rows={4} /> : shown.length === 0
          ? <Empty title={show === "pending" ? "Nothing is waiting" : "Nothing has been decided yet"}>{show === "pending" ? "Timecards, expenses and project access show up here until an Admin decides." : "Decisions stay here, with the name of the person who made them."}</Empty>
          : <ul aria-label="Requests" className="divide-y divide-line">{shown.map((request) => <ApprovalRow key={request.id} request={request} may={standing.decides(request)} />)}</ul>}
      </div>
      </Block>
      {asking && <ApprovalDialog onClose={() => setAsking(false)} />}
    </div>
  );
}

function ApprovalRow({ request, may }: { request: Approval; may: ReturnType<Standing["decides"]> }) {
  const decide = useV2Change((api, decision: "approve" | "reject") => api.call(`${V2}/ems/approvals/${request.id}/decide`, { method: "POST", body: { decision } }));
  const { label, icon: Icon } = KIND[request.kind];
  const who = may === "own" ? "You" : request.requester.name;
  return (
    <li className="row-lazy flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 md:flex-nowrap md:px-6">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-control border border-line bg-hover text-gold max-sm:hidden"><Icon className="size-5" aria-hidden /></span>
      <div className="min-w-0 flex-1 basis-[240px] space-y-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1"><h3 className="font-sans text-body font-semibold [overflow-wrap:anywhere]">{label}: {headline(request)}</h3>{request.kind === "expense" && <Limit cents={request.amountCents} />}</div>
        <p className="max-w-[80ch] text-cell text-muted [overflow-wrap:anywhere]">{particulars(request)}</p>
        <p className="text-cell text-muted">{who}, {DEPARTMENT[request.department]}, <time dateTime={request.createdAt} title={formatTime(request.createdAt)}>{formatAgo(request.createdAt)}</time></p>
        <ErrorNote error={decide.error} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full">
        {request.status !== "pending" ? <span className="text-cell text-muted"><Badge tone={request.status === "approved" ? "verified" : "threat"}><span className="capitalize">{request.status}</span></Badge>{request.approver && <span className="ml-2.5">by {request.approver.name}</span>}</span>
          : may === "own" ? <Badge>Your own request: someone else decides</Badge>
          : may === "limit" ? <Badge tone="gold">Needs the Department Admin</Badge>
          : may === "yes" ? <>
            <ChangeButton look="danger" className="max-md:flex-1" disabled={decide.isPending} onClick={() => decide.mutate("reject")}>Reject{" "}<span className="sr-only">{`${label.toLowerCase()} of ${who}`}</span></ChangeButton>
            <ChangeButton look="primary" className="max-md:flex-1" busy={decide.isPending} onClick={() => decide.mutate("approve")}>Approve{" "}<span className="sr-only">{`${label.toLowerCase()} of ${who}`}</span></ChangeButton>
          </> : <Badge tone="gold">Waiting</Badge>}
      </div>
    </li>
  );
}

/** On which side of the Admin limit an expense lies. */
const Limit = ({ cents }: { cents: number }) => cents > ADMIN_LIMIT_CENTS
  ? <Badge tone="gold">Above the {formatMoney(ADMIN_LIMIT_CENTS)} Admin limit</Badge> : <Badge>Within the {formatMoney(ADMIN_LIMIT_CENTS)} Admin limit</Badge>;

function ApprovalDialog({ onClose }: { onClose: () => void }) {
  const [kind, setKind] = useState<Approval["kind"]>("expense");
  const [form, setForm] = useState({ amount: "", purpose: "", start: "", end: "", hours: "", note: "", project: "", reason: "" });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [key]: event.target.value });
  const submit = useV2Change((api, body: NewApproval) => api.call(`${V2}/ems/approvals`, { method: "POST", body }));
  const cents = Math.round(Number(form.amount) * 100);
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    submit.mutate(kind === "expense" ? { kind, amountCents: cents, details: { purpose: form.purpose } }
      : kind === "timecard" ? { kind, details: { periodStart: form.start, periodEnd: form.end, hours: Number(form.hours), ...(form.note.trim() && { note: form.note }) } }
      : { kind, details: { project: form.project, reason: form.reason } }, { onSuccess: onClose });
  }
  return (
    <Modal title="New request" onClose={onClose}>
      <form onSubmit={onSubmit} className="contents">
        <ModalBody className="space-y-4">
          <Segments label="Kind of request" value={kind} onChange={setKind} options={[{ id: "expense", label: "Expense" }, { id: "timecard", label: "Timecard" }, { id: "project_access", label: "Project" }]} />
          {kind === "expense" && <>
            <Field label="Amount in US dollars" type="number" inputMode="decimal" min={0.01} max={1_000_000} step={0.01} required value={form.amount} onChange={set("amount")}
              hint={cents > 0 ? <Limit cents={cents} /> : `Up to ${formatMoney(ADMIN_LIMIT_CENTS)}, an Admin can approve it.`} />
            <TextArea label="What was it for?" required maxLength={2000} value={form.purpose} onChange={set("purpose")} />
          </>}
          {kind === "timecard" && <>
            <div className="grid gap-4 sm:grid-cols-2"><Field label="From" type="date" required value={form.start} onChange={set("start")} /><Field label="To" type="date" required min={form.start} value={form.end} onChange={set("end")} /></div>
            <Field label="Hours" type="number" inputMode="decimal" min={0} max={168} step={0.25} required value={form.hours} onChange={set("hours")} />
            <TextArea label="Note, if there is something to explain" maxLength={2000} value={form.note} onChange={set("note")} />
          </>}
          {kind === "project_access" && <>
            <Field label="Project" required maxLength={100} value={form.project} onChange={set("project")} />
            <TextArea label="Why do you need it?" required maxLength={2000} value={form.reason} onChange={set("reason")} />
          </>}
          <ErrorNote error={submit.error} />
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={submit.isPending}>Send request</Button></ModalActions>
      </form>
    </Modal>
  );
}
