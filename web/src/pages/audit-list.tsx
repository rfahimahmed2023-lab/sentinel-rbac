import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useMembers } from "../api/context";
import type { AuditEvent } from "../api/types";
import { actionLabel, count, formatAgo, formatStamp, formatTime, shortHash, shortId, visible } from "../lib/format";
import { useWide } from "../lib/hooks";
import { Badge, CopyText, Dot, SEVERITY_TONE, type Tone } from "../ui/bits";
import { Modal, ModalBody } from "../ui/dialog";
import { JsonView } from "../ui/json-view";

/** Names for the ids in the log. People who left are shown by id, because the log outlives them. */
export function usePeople() {
  const members = useMembers().data?.members;
  return (event: Pick<AuditEvent, "actorId" | "actorType">) => {
    if (event.actorType === "system") return "Heimdall server";
    if (!event.actorId) return "Not signed in";
    return members?.find((member) => member.userId === event.actorId)?.name ?? `User ${shortId(event.actorId)}`;
  };
}

const OUTCOME_TONE: Record<AuditEvent["outcome"], Tone> = { success: "verified", denied: "threat", failure: "threat" };
const Outcome = ({ event }: { event: AuditEvent }) => (
  <span className="inline-flex items-center gap-1.5 align-middle capitalize"><Dot tone={OUTCOME_TONE[event.outcome]} />{event.outcome}</span>
);

/** One event in a line, for short lists and phones. */
export function EventLine({ event, to, onOpen }: { event: AuditEvent; to?: string; onOpen?: () => void }) {
  const person = usePeople()(event);
  const className = "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors duration-150 hover:bg-hover";
  const content = (
    <>
      <span className="mt-1.5"><Dot tone={SEVERITY_TONE[event.severity]} /></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3"><span className="truncate font-medium">{actionLabel(event.action)}</span><span className="shrink-0 text-caption text-muted" title={formatTime(event.createdAt)}>{formatAgo(event.createdAt)}</span></span>
        <span className="flex flex-wrap items-center gap-x-3 text-cell text-muted"><span className="truncate">{person}</span><Outcome event={event} /><span className="data">#{event.sequence}</span></span>
      </span>
    </>
  );
  return to ? <Link to={to} className={className}>{content}</Link> : <button type="button" className={className} onClick={onOpen}>{content}</button>;
}

export function EventList({ events, selected, onOpen }: { events: AuditEvent[]; selected: number | null; onOpen: (event: AuditEvent) => void }) {
  const wide = useWide();
  const person = usePeople();
  if (!wide) return <ul className="divide-y divide-line" aria-label="Events">{events.map((event) => <li key={event.id}><EventLine event={event} onOpen={() => onOpen(event)} /></li>)}</ul>;
  return (
    <table className="w-full table-fixed text-left text-cell">
      <thead className="border-b border-line text-caption text-muted">
        <tr className="[&>th]:px-3 [&>th]:py-2 [&>th]:font-medium [&>th:first-child]:pl-4">
          <th className="w-[72px]">Event</th><th className="w-[168px]">Time</th><th>Action</th><th className="w-[20%]">Actor</th><th className="w-[100px]">Outcome</th>
          <th className="hidden w-[100px] lg:table-cell">Severity</th><th className="hidden w-[140px] xl:table-cell">IP address</th><th className="hidden w-[140px] xl:table-cell">Hash</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {events.map((event) => (
          <tr key={event.id} onClick={() => onOpen(event)} aria-selected={selected === event.sequence}
            className={`cursor-pointer transition-colors duration-150 hover:bg-hover pointer-coarse:h-11 [&>td]:px-3 [&>td]:py-2 [&>td:first-child]:pl-4 ${selected === event.sequence ? "bg-active" : ""}`}>
            <td className="data text-muted">{event.sequence}</td>
            <td className="data text-muted">{formatStamp(event.createdAt)}</td>
            <td><button type="button" className="block max-w-full truncate text-left font-medium" onClick={(e) => { e.stopPropagation(); onOpen(event); }}>{actionLabel(event.action)}</button></td>
            <td className="truncate text-muted">{person(event)}</td>
            <td className="text-muted"><Outcome event={event} /></td>
            <td className="hidden capitalize lg:table-cell"><Badge tone={SEVERITY_TONE[event.severity]}>{event.severity}</Badge></td>
            <td className="data hidden truncate text-muted xl:table-cell">{event.ip ?? "None"}</td>
            <td className="data hidden truncate text-faint xl:table-cell">{shortHash(event.hash)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-[104px_1fr] items-baseline gap-3 py-1.5 text-cell"><dt className="text-muted">{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd></div>
);
const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-2"><h3 className="text-label font-medium text-faint uppercase">{title}</h3>{children}</section>
);
const Id = ({ value, label }: { value: string | null; label: string }) => value
  ? <span className="flex items-center gap-1"><span className="data min-w-0 [overflow-wrap:anywhere]">{visible(value)}</span><CopyText text={value} label={label} /></span> : <span className="text-faint">None</span>;

/** Everything the chain recorded about one event. */
export function EventInspector({ event, company, onClose }: { event: AuditEvent; company: string; onClose: () => void }) {
  const person = usePeople()(event);
  const steps = [
    { label: "Actor", main: person, more: company },
    { label: "Action", main: actionLabel(event.action), more: event.action },
    { label: "Resource", main: event.targetType ? visible(event.targetType.replaceAll("_", " ")) : "None", more: event.targetId ? shortId(event.targetId) : "" },
  ];
  return (
    <Modal title={`Event ${event.sequence}`} shape="drawer" onClose={onClose}>
      <ModalBody className="space-y-6 pb-safe">
        <div className="flex flex-wrap gap-2">
          <Badge tone={SEVERITY_TONE[event.severity]}><span className="capitalize">{event.severity}</span></Badge>
          <Badge tone={OUTCOME_TONE[event.outcome]}><span className="capitalize">{event.outcome}</span></Badge>
          <Badge><span className="data">{formatStamp(event.createdAt)}</span></Badge>
        </div>
        <ol className="grid gap-2 sm:grid-cols-[1fr_16px_1fr_16px_1fr] sm:items-center">
          {steps.flatMap(({ label, main, more }, i) => [
            ...(i ? [<li key={`to-${label}`} aria-hidden className="flex justify-center text-faint"><ArrowRight className="size-4 rotate-90 sm:rotate-0" /></li>] : []),
            <li key={label} className="min-w-0 self-stretch rounded-card border border-line p-3">
              <div className="text-caption text-muted">{label}</div>
              <div className="font-medium [overflow-wrap:anywhere]">{main}</div>
              <div className="data text-muted [overflow-wrap:anywhere]">{more}</div>
            </li>,
          ])}
        </ol>
        <Section title="Origin">
          <dl>
            <Fact label="IP address"><Id value={event.ip} label="IP address" /></Fact>
            <Fact label="User agent"><span className="data">{event.userAgent ? visible(event.userAgent) : "None"}</span></Fact>
            <Fact label="Actor id"><Id value={event.actorId} label="actor id" /></Fact>
            <Fact label="Session id"><Id value={event.sessionId} label="session id" /></Fact>
            <Fact label="Request id"><Id value={event.requestId} label="request id" /></Fact>
          </dl>
        </Section>
        <Section title="Hash chain">
          <dl className="rounded-card border border-line px-3 py-1.5">
            <Fact label="prevHash"><Id value={event.previousHash} label="previous hash" /></Fact>
            <div aria-hidden className="ml-[116px] text-faint"><ArrowRight className="size-3.5 rotate-90" /></div>
            <Fact label="eventHash"><Id value={event.hash} label="event hash" /></Fact>
          </dl>
        </Section>
        <Section title={Object.keys(event.changes).length ? `Details, ${count(Object.keys(event.changes).length, "field")}` : "Details"}>
          {Object.keys(event.changes).length ? <JsonView value={event.changes} label="event details" /> : <p className="text-cell text-muted">This event carries no extra details.</p>}
        </Section>
      </ModalBody>
    </Modal>
  );
}
