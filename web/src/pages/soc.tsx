import { ArrowRight, Check, ChevronRight, Link2, Plus, ShieldBan, ShieldCheck, ShieldX } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { usePermissions } from "../api/context";
import { useColleagues, useDecisions, useExceptions, useIncidents, usePosture, useStanding, useV2Change, V2 } from "../api/v2";
import { type Department, DEPARTMENTS, type Incident, type IncidentStatus, type PolicyDecision, type PolicyException, type PolicySeverity, type Posture } from "../api/types";
import { SEVERITY } from "../components/breach-sandbox";
import { formatAgo, formatDay, formatMicros, formatTime, shortHash, shortId, visible } from "../lib/format";
import { usePageTitle } from "../lib/hooks";
import { cue } from "../lib/sound";
import { DEPARTMENT, type Standing } from "../lib/standing";
import { Accent, Badge, chipControl, CopyText, Dot, FilterChip, PageHeader, Rolling, Segments, SummaryCards } from "../ui/bits";
import { Button } from "../ui/button";
import { Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Field, Select, TextArea } from "../ui/field";
import { Empty, ErrorNote, ErrorPanel, NoAccess, SkeletonRows } from "../ui/states";
import { Block, ChangeButton, ViewOnlyNote } from "../ui/workspace";

type Tab = "incidents" | "stream" | "exceptions";
const TABS: Record<Tab, string> = { incidents: "Incidents", stream: "Live decisions", exceptions: "Policy exceptions" };

export function SocPage() {
  usePageTitle("SOC command center");
  const standing = useStanding();
  const [chosen, setTab] = useState<Tab | null>(null);
  const tabs = standing ? [...(standing.responder ? ["incidents" as const] : []), ...(standing.decisions ? ["stream" as const] : []), ...(standing.leadership ? ["exceptions" as const] : [])] : [];
  const tab = chosen ?? tabs[0];
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Command <Accent>Center.</Accent></>}>
        {standing && !standing.responder ? `What the proxy decides about ${DEPARTMENT[standing.me.department]}, as it happens.` : "What the proxy lets through and what it stops, and the incidents that come of it."}
      </PageHeader>
      <ViewOnlyNote />
      {standing && tabs.length === 0 && <NoAccess what="the command center" />}
      {standing?.responder && <PostureStrip />}
      {!standing ? <div className="panel"><SkeletonRows rows={4} /></div> : tab && (
        <div className="space-y-5">
          {tabs.length > 1 && <Segments label="Part of the command center" value={tab} onChange={setTab} options={tabs.map((id) => ({ id, label: TABS[id] }))} />}
          {tab === "incidents" ? <Incidents standing={standing} /> : tab === "stream" ? <Stream standing={standing} /> : <Exceptions standing={standing} />}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Posture

const Cell = ({ label, children, more, className = "" }: { label: string; children: ReactNode; more?: ReactNode; className?: string }) => (
  <div className={`min-w-0 space-y-1 bg-panel px-5 py-5 md:px-6 ${className}`}>
    <dt className="text-cell font-medium text-muted">{label}</dt>
    <dd className="text-section font-semibold tabular-nums">{children}</dd>
    {more && <dd className="text-cell text-muted">{more}</dd>}
  </div>
);

/** Five numbers in one panel. The hairlines between them are the ground showing through. */
function PostureStrip() {
  const { data, error, refetch } = usePosture(true);
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  if (!data) return <div className="skeleton h-[132px] rounded-card!" />;
  const { decisions24h: { allow, deny, p50LatencyUs, p95LatencyUs }, chain } = data;
  return (
    <section aria-label="Security posture" className="panel overflow-hidden">
      <dl className="grid grid-cols-2 gap-px bg-line xl:grid-cols-[1.5fr_1.2fr_1fr_1fr_1.5fr]">
        <Cell label="Decisions in 24 hours" className="max-xl:col-span-2" more={<Share allow={allow} deny={deny} />}>
          <Rolling value={allow} /> <span className="text-cell font-medium text-muted">allowed,</span> <span className={deny > 0 ? "text-threat" : ""}><Rolling value={deny} /></span> <span className="text-cell font-medium text-muted">denied</span>
        </Cell>
        <Cell label="Time to decide" className="max-xl:col-span-2" more={p95LatencyUs !== null && <>95 of 100 within {formatMicros(p95LatencyUs)}</>}>{p50LatencyUs === null ? "None yet" : formatMicros(p50LatencyUs)}</Cell>
        <Cell label="At their desks"><Rolling value={data.activeDeskSessions} /></Cell>
        <Cell label="Open grants"><Rolling value={data.activeJitGrants} /></Cell>
        <ChainCell chain={chain} />
      </dl>
    </section>
  );
}

const Share = ({ allow, deny }: { allow: number; deny: number }) => (
  <span className="mt-1.5 flex h-2 overflow-hidden rounded-full bg-active" role="img" aria-label={`${allow} allowed, ${deny} denied`}>
    <span className="bg-verified" style={{ flexGrow: allow }} /><span className="bg-threat" style={{ flexGrow: deny }} />
  </span>
);

const ChainCell = ({ chain }: { chain: Posture["chain"] }) => (
  <Cell label="Newest link of the chain" className="max-xl:col-span-2"
    more={chain.lastFullCheck ? `Whole chain ${chain.lastFullCheck.valid ? "verified" : "found broken"} ${formatAgo(chain.lastFullCheck.checkedAt)}` : "The whole chain has not been checked yet"}>
    <span className={`flex items-center gap-2 ${chain.headVerified ? "text-verified" : "text-threat"}`}>{chain.headVerified ? <ShieldCheck className="size-5" aria-hidden /> : <ShieldX className="size-5" aria-hidden />}#{chain.sequence.toLocaleString("en")} {chain.headVerified ? "fits" : "does not fit"}</span>
  </Cell>
);

// ---------------------------------------------------------------- Incidents

const STEPS: IncidentStatus[] = ["open", "investigating", "contained", "resolved"];
const NEXT: Record<Exclude<IncidentStatus, "resolved">, { to: Exclude<IncidentStatus, "open">; verb: string }> = {
  open: { to: "investigating", verb: "Investigate" }, investigating: { to: "contained", verb: "Mark contained" }, contained: { to: "resolved", verb: "Resolve" },
};
const statusName = (status: IncidentStatus) => status[0]!.toUpperCase() + status.slice(1);

function Incidents({ standing }: { standing: Standing }) {
  const { data, error, refetch } = useIncidents(true);
  const counts = usePosture(true).data?.incidents;
  const [status, setStatus] = useState<IncidentStatus>("open");
  const [severity, setSeverity] = useState<PolicySeverity | "">("");
  const [opened, setOpened] = useState<string | null>(null);
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  const shown = data?.filter((incident) => incident.status === status && (!severity || incident.severity === severity));
  const incident = data?.find(({ id }) => id === opened);
  return (
    <div className="space-y-5">
      <SummaryCards label="Status" active={status} onSelect={setStatus} cards={STEPS.map((id) => ({ id, label: statusName(id), value: counts?.[id] ?? "…" }))} />
      <Block title={`${statusName(status)} incidents`} actions={
        <FilterChip label="Severity" value={severity} shown={severity && severity[0]!.toUpperCase() + severity.slice(1)} onClear={() => setSeverity("")}>
          <select aria-label="Severity" className={chipControl} value={severity} onChange={(e) => setSeverity(e.target.value as PolicySeverity | "")}><option value="">Any severity</option><option value="high">High</option><option value="critical">Critical</option></select>
        </FilterChip>}>
        <div className="panel overflow-hidden">
          {!shown ? <SkeletonRows rows={4} /> : shown.length === 0
            ? <Empty title={status === "open" ? "Nothing is waiting for you" : `No incident is ${status}`}>{status === "open" ? "The proxy opens an incident by itself when it stops something serious." : "Incidents move from open to resolved, one step at a time."}</Empty>
            : <ul aria-label="Incidents" className="divide-y divide-line">{shown.map((one) => <IncidentRow key={one.id} incident={one} standing={standing} onOpen={() => setOpened(one.id)} />)}</ul>}
        </div>
      </Block>
      {incident && <IncidentDrawer incident={incident} standing={standing} onClose={() => setOpened(null)} />}
    </div>
  );
}

/** For someone's own incident. The server would refuse, and open another one for the attempt. */
const OwnIncident = () => <span title="Someone else has to work on an incident that you caused"><Badge><ShieldBan className="size-3.5" aria-hidden />Blocked: own incident</Badge></span>;
const Evidence = ({ intact }: { intact: boolean }) => intact ? <Badge tone="verified"><Check className="size-3.5" aria-hidden />Evidence intact</Badge> : <Badge tone="threat">Evidence was changed</Badge>;
const between = ({ actorDepartment: from, targetDepartment: to }: Pick<PolicyDecision, "actorDepartment" | "targetDepartment">) =>
  [from && DEPARTMENT[from], to && to !== from && `to ${DEPARTMENT[to]}`].filter(Boolean).join(" ");

/** What happened, by the rule that stopped it. The engine's own sentence is for the ledger. */
function titleOf({ policyDecision: { ruleId, targetDepartment: to }, summary }: Incident): string {
  const place = to ? `${DEPARTMENT[to]} records` : "another department";
  const titles: Record<string, string> = {
    "department.cross_department": `Reached for ${place} without access`, "records.grant_is_read_only": `Tried to change ${place} with read-only access`,
    "approval.self_approval": "Tried to decide their own request", "placement.self_promotion": "Tried to change their own placement",
    "placement.leadership_only": "Tried to bring someone into Leadership", "session.offboarded_replay": "Used a session after being offboarded",
    "session.stale_token_version": "Used a revoked session", "soc.own_incident": "Tried to work on their own incident",
  };
  return (Object.hasOwn(titles, ruleId) && titles[ruleId]) || visible(summary);
}

function IncidentRow({ incident, standing, onOpen }: { incident: Incident; standing: Standing; onOpen: () => void }) {
  const { policyDecision: decision } = incident;
  return (
    <li className="row-lazy flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 hover:bg-hover md:flex-nowrap md:px-6">
      <div className="w-[92px] shrink-0"><Badge tone={SEVERITY[incident.severity]}><span className="capitalize">{incident.severity}</span></Badge></div>
      <div className="min-w-0 flex-1 basis-[260px] space-y-1">
        <button type="button" onClick={onOpen} className="min-h-11 text-left font-semibold [overflow-wrap:anywhere] hover:underline hover:decoration-line-strong hover:underline-offset-4 md:min-h-0">{titleOf(incident)}</button>
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-cell text-muted"><span>{decision.actorName}</span><span className="data">{visible(decision.ruleId)}</span><time dateTime={incident.createdAt} title={formatTime(incident.createdAt)}>{formatAgo(incident.createdAt)}</time></p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full">
        {!incident.evidenceIntact && <Evidence intact={false} />}
        {standing.caused(incident) && incident.status !== "resolved" ? <OwnIncident /> : <Button className="max-md:flex-1" onClick={onOpen}>{incident.status === "resolved" ? "See what happened" : NEXT[incident.status].verb}<ChevronRight className="size-4" aria-hidden /><span className="sr-only">{`: ${titleOf(incident)}`}</span></Button>}
      </div>
    </li>
  );
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-[128px_1fr] items-baseline gap-4 py-2 text-cell"><dt className="text-muted">{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd></div>
);

function IncidentDrawer({ incident, standing, onClose }: { incident: Incident; standing: Standing; onClose: () => void }) {
  const mayRead = usePermissions()?.has("audit.read");
  const [resolutionNote, setNote] = useState(incident.resolutionNote ?? "");
  const triage = useV2Change((api, body: { status: IncidentStatus; resolutionNote?: string }) => api.call(`${V2}/soc/incidents/${incident.id}`, { method: "PATCH", body }));
  const { auditEvent: event, policyDecision: decision, status } = incident;
  const at = STEPS.indexOf(status);
  const next = status === "resolved" ? null : NEXT[status];
  const own = standing.caused(incident);
  const note = resolutionNote.trim();
  function submit(submitted: FormEvent) {
    submitted.preventDefault();
    if (next) triage.mutate({ status: next.to, ...(note.length >= 10 && { resolutionNote: note }) }, { onSuccess: () => cue(next.to === "resolved" ? "verify" : "tick") });
  }
  return (
    <Modal title="Incident" shape="drawer" onClose={onClose}>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-8">
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2"><Badge tone={SEVERITY[incident.severity]}><span className="capitalize">{incident.severity}</span></Badge><Evidence intact={incident.evidenceIntact} /></div>
            <h3 className="text-section">{titleOf(incident)}</h3>
          </div>
          <ol aria-label="Progress" className="grid grid-cols-4 gap-2">
            {STEPS.map((step, i) => <li key={step} aria-current={i === at ? "step" : undefined} className={`border-t-2 pt-2 text-caption ${i <= at ? "border-gold font-semibold text-ink" : "border-line text-muted"}`}>{statusName(step)}</li>)}
          </ol>
          <section className="space-y-2">
            <h4 className="font-sans text-body font-semibold">What the proxy stopped</h4>
            <dl className="divide-y divide-line">
              <Fact label="Who">{decision.actorName}{between(decision) && `, ${between(decision)}`}</Fact>
              <Fact label="Where"><span className="data">{visible(decision.resourcePath)}</span></Fact>
              <Fact label="Rule"><span className="data">{visible(decision.ruleId)}</span></Fact>
              <Fact label="When">{formatTime(incident.createdAt)}, decided in {formatMicros(decision.latencyUs)}</Fact>
              {incident.resolutionNote && <Fact label="Note"><span className="whitespace-pre-line">{visible(incident.resolutionNote)}</span></Fact>}
            </dl>
          </section>
          <section className="space-y-2">
            <h4 className="font-sans text-body font-semibold">Proof in the audit chain</h4>
            <p className="text-cell text-muted">{incident.evidenceIntact ? "The event still gives the hash that was copied when this incident opened." : "The event no longer gives the hash that was copied when this incident opened. Somebody changed it. Check the whole chain."}</p>
            <dl className="divide-y divide-line">
              <Fact label="Event">{mayRead ? <Link to={`/audit?event=${event.sequence}`} className="inline-flex min-h-11 items-center gap-1.5 font-semibold underline decoration-line-strong underline-offset-4 hover:decoration-gold md:min-h-0"><Link2 className="size-4" aria-hidden />#{event.sequence}</Link> : `#${event.sequence}`}</Fact>
              <Fact label="Hash"><Hash value={event.hash} /></Fact>
              <Fact label="Previous hash"><Hash value={event.previousHash} /></Fact>
              <Fact label="Copied hash"><Hash value={incident.evidenceHash} /></Fact>
            </dl>
          </section>
          {next && !own && (next.to === "resolved" || note) && (
            <TextArea label="How was it resolved?" required minLength={10} maxLength={2000} value={resolutionNote} onChange={(e) => setNote(e.target.value)} hint="At least 10 characters. It stays with the incident and in the audit log." />
          )}
          <ErrorNote error={triage.error} />
        </ModalBody>
        {next && <ModalActions>{own ? <div className="flex w-full flex-wrap items-center justify-between gap-3"><OwnIncident /><span className="text-cell text-muted">Someone else has to work on it.</span></div>
          : <><Button onClick={onClose}>Close</Button><ChangeButton type="submit" look="primary" busy={triage.isPending}>{next.verb}</ChangeButton></>}</ModalActions>}
      </form>
    </Modal>
  );
}
const Hash = ({ value }: { value: string }) => <span className="flex items-center gap-1"><span className="data min-w-0 [overflow-wrap:anywhere]" title={value}>{shortHash(value)}</span><CopyText text={value} label="hash" /></span>;

// ---------------------------------------------------------------- The stream

function Stream({ standing }: { standing: Standing }) {
  const { data, error, refetch } = useDecisions(true);
  const people = useColleagues().data;
  const [only, setOnly] = useState<"all" | "DENY">("all");
  // A refusal that arrives while someone watches is heard. The ones that were there before are not.
  const newest = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    const before = newest.current;
    const fresh = before === null ? [] : data.slice(0, Math.max(0, data.findIndex(({ id }) => id === before)));
    if (fresh.some(({ decision, simulated }) => decision === "DENY" && !simulated)) cue("deny");
    newest.current = data[0]?.id ?? "";
  }, [data]);
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  const shown = data?.filter(({ decision }) => only === "all" || decision === only);
  return (
    <Block title={<span className="flex items-center gap-3">Live decisions<Dot tone="verified" live /></span>}
      actions={<Segments label="Decisions" value={only} onChange={setOnly} options={[{ id: "all", label: "All" }, { id: "DENY", label: "Denied only" }]} />}>
      <p className="text-cell text-muted">{standing.leadership ? "The 50 newest answers of the proxy" : `The 50 newest answers that concern ${DEPARTMENT[standing.me.department]}`}, looked up every 5 seconds while this page is open.</p>
      <div className="panel overflow-hidden">
        {!shown ? <SkeletonRows /> : shown.length === 0 ? <Empty title={only === "DENY" ? "Nothing was refused" : "No decisions yet"}>Each request to the workspace shows up here within seconds.</Empty> : (
          <ul aria-label="Decisions" className="divide-y divide-line">
            {shown.map((one) => (
              <li key={one.id} className="row-lazy grid grid-cols-[84px_1fr_auto] items-start gap-x-4 gap-y-1 px-5 py-3.5 md:grid-cols-[84px_minmax(0,1.4fr)_minmax(0,1fr)_90px_110px] md:items-center md:px-6">
                <span className={`font-semibold ${one.decision === "DENY" ? "text-threat" : "text-verified"}`}>{one.decision}</span>
                <span className="min-w-0"><span className="data block truncate text-ink" title={visible(one.resourcePath)}>{visible(one.resourcePath).replace(/^\/api\/v2/, "")}</span><span className="flex flex-wrap items-center gap-x-2.5 text-cell text-muted">{visible(one.ruleId)}{one.simulated && <Badge>Rehearsal</Badge>}</span></span>
                <span className="min-w-0 text-cell max-md:col-start-2 max-md:row-start-2"><span className="block truncate font-medium">{people?.find(({ userId }) => userId === one.actorUserId)?.name ?? `User ${shortId(one.actorUserId)}`}</span><span className="block truncate text-muted">{between(one)}</span></span>
                <span className="data text-muted max-md:col-start-3 max-md:row-start-1 md:text-right">{formatMicros(one.latencyUs)}</span>
                <time className="text-cell text-muted max-md:hidden md:text-right" dateTime={one.createdAt} title={formatTime(one.createdAt)}>{formatAgo(one.createdAt)}</time>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Block>
  );
}

// ---------------------------------------------------------------- Policy exceptions

function Exceptions({ standing }: { standing: Standing }) {
  const { data, error, refetch } = useExceptions(true);
  const [asking, setAsking] = useState(false);
  if (error && !data) return <ErrorPanel error={error} onRetry={() => void refetch()} />;
  return (
    <Block title="Policy exceptions" actions={<ChangeButton look="primary" onClick={() => setAsking(true)}><Plus className="size-4" aria-hidden />Ask for an exception</ChangeButton>}>
      <p className="max-w-[80ch] text-cell text-muted">One member of Leadership asks, and another approves with their password. Both the decision ledger and the audit chain keep a record. The proxy itself does not act on exceptions yet.</p>
      <div className="panel overflow-hidden">
        {!data ? <SkeletonRows rows={2} /> : data.length === 0 ? <Empty title="No exceptions">Every rule applies to everyone.</Empty>
          : <ul aria-label="Policy exceptions" className="divide-y divide-line">{data.map((one) => <ExceptionRow key={one.id} exception={one} standing={standing} />)}</ul>}
      </div>
      {asking && <ExceptionDialog onClose={() => setAsking(false)} />}
    </Block>
  );
}

function ExceptionRow({ exception, standing }: { exception: PolicyException; standing: Standing }) {
  const approve = useV2Change((api) => api.call(`${V2}/ems/policy-exceptions/${exception.id}/approve`, { method: "POST", stepUp: true }));
  const own = exception.requester.membershipId === standing.me.membershipId;
  const over = Date.parse(exception.expiresAt) < Date.now();
  return (
    <li className="row-lazy flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 md:flex-nowrap md:px-6">
      <div className="min-w-0 flex-1 basis-[280px] space-y-1">
        <h3 className="flex flex-wrap items-center gap-2.5 font-sans text-body font-semibold"><span className="data">{visible(exception.ruleId)}</span>{exception.targetDepartment && <Badge>{DEPARTMENT[exception.targetDepartment]}</Badge>}</h3>
        <p className="max-w-[80ch] text-cell text-muted [overflow-wrap:anywhere]">{exception.justification}</p>
        <p className="text-cell text-muted">Asked by {own ? "you" : exception.requester.name}, {over ? "ran out" : "until"} {formatDay(exception.expiresAt)}</p>
        <ErrorNote error={approve.error} />
      </div>
      <div className="shrink-0 max-md:w-full">
        {exception.status === "approved" ? <span className="flex flex-wrap items-center gap-2.5 text-cell text-muted"><Badge tone="verified">Signed twice</Badge>{exception.approver && `by ${exception.approver.name}`}</span>
          : over ? <Badge>Ran out unsigned</Badge> : own ? <Badge tone="gold">Needs a second signature</Badge>
          : <ChangeButton look="primary" className="max-md:w-full" busy={approve.isPending} onClick={() => approve.mutate(undefined, { onSuccess: () => cue("verify") })}>Approve as second leader<ArrowRight className="size-4" aria-hidden /></ChangeButton>}
      </div>
    </li>
  );
}

/** The rules of the decision point that a company might want to set aside. */
const RULES = ["department.cross_department", "records.requires_dept_admin", "approval.over_admin_limit", "jit.requires_target_admin"];

function ExceptionDialog({ onClose }: { onClose: () => void }) {
  const [ruleId, setRule] = useState(RULES[0]!);
  const [target, setTarget] = useState<Department | "">("");
  const [justification, setJustification] = useState("");
  const [until, setUntil] = useState("");
  const ask = useV2Change((api, body: object) => api.call(`${V2}/ems/policy-exceptions`, { method: "POST", body }));
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  function submit(event: FormEvent) {
    event.preventDefault();
    ask.mutate({ ruleId, targetDepartment: target || null, justification, expiresAt: new Date(`${until}T23:59:59`).toISOString() }, { onSuccess: onClose });
  }
  return (
    <Modal title="Ask for an exception" onClose={onClose}>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-4">
          <Select label="Rule" value={ruleId} onChange={(e) => setRule(e.target.value)}>{RULES.map((rule) => <option key={rule}>{rule}</option>)}</Select>
          <Select label="Department" value={target} onChange={(e) => setTarget(e.target.value as Department | "")}><option value="">Every department</option>{DEPARTMENTS.map((id) => <option key={id} value={id}>{DEPARTMENT[id]}</option>)}</Select>
          <Field label="Until" type="date" required min={today} value={until} onChange={(e) => setUntil(e.target.value)} />
          <TextArea label="Why is it needed?" required minLength={10} maxLength={2000} value={justification} onChange={(e) => setJustification(e.target.value)} hint="The second member of Leadership reads this before signing." />
          <ErrorNote error={ask.error} />
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={ask.isPending}>Ask for the exception</Button></ModalActions>
      </form>
    </Modal>
  );
}
