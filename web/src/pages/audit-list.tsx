import { AlertTriangle, ArrowRight, Check, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useMembers, useSession } from "../api/context";
import type { AuditEvent, Verification } from "../api/types";
import { alertText, eventActionTitle } from "../lib/alerts";
import { count, formatAgo, formatStamp, formatTime, shortHash, shortId, visible } from "../lib/format";
import type { TamperReport } from "../lib/tamper";
import { useWide } from "../lib/hooks";
import { blockState } from "../shell/verify";
import type { BlockState } from "../three/chain";
import { Badge, CopyText, Dot, SEVERITY_TONE, type Tone } from "../ui/bits";
import { Modal, ModalBody } from "../ui/dialog";
import { JsonView } from "../ui/json-view";
import { UserAvatar } from "../ui/user-avatar";

/** Names for the ids in the log. People who left are shown by id, because the log outlives them. */
export function usePeople() {
  const members = useMembers().data?.members;
  return (event: Pick<AuditEvent, "actorId" | "actorType">) => {
    if (event.actorType === "system") return "Heimdall server";
    if (!event.actorId) return "Not signed in";
    return members?.find((member) => member.userId === event.actorId)?.name ?? `User ${shortId(event.actorId)}`;
  };
}

/** The picture beside the name. The server and visitors have none. */
export function usePictures() {
  const members = useMembers().data?.members;
  return (event: Pick<AuditEvent, "actorId">) => members?.find((member) => member.userId === event.actorId)?.avatarUrl;
}

const PROOF: Record<BlockState, { tone: Tone; label: ReactNode }> = {
  verified: { tone: "verified", label: <>Verified<Check className="size-3.5" aria-hidden /></> },
  plain: { tone: "neutral", label: "Not checked" }, broken: { tone: "threat", label: "Broken" }, suspect: { tone: "neutral", label: "In doubt" },
};
/** Says "Verified" only for events that the last check has really covered. */
export const Proof = ({ state }: { state: BlockState }) => (
  <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-caption font-semibold ${{ verified: "bg-verified/10 text-verified", threat: "bg-threat/10 text-threat", neutral: "bg-active text-muted", gold: "" }[PROOF[state].tone]}`}>{PROOF[state].label}</span>
);

const OUTCOME_TONE: Record<AuditEvent["outcome"], Tone> = { success: "verified", denied: "threat", failure: "threat" };
const Outcome = ({ event }: { event: AuditEvent }) => (
  <span className="inline-flex items-center gap-1.5 align-middle capitalize"><Dot tone={OUTCOME_TONE[event.outcome]} />{event.outcome}</span>
);

/** One event in a line, for short lists and phones. */
export function EventLine({ event, to, onOpen }: { event: AuditEvent; to?: string; onOpen?: () => void }) {
  const person = usePeople()(event);
  const picture = usePictures()(event);
  const className = "row-lazy flex w-full items-start gap-4 px-6 py-4 text-left transition-colors duration-150 hover:bg-hover";
  const content = (
    <>
      <UserAvatar name={person} url={picture} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3"><span className="flex min-w-0 items-center gap-2 font-semibold">{event.severity !== "info" && <><Dot tone={SEVERITY_TONE[event.severity]} /><span className="sr-only">Severity {event.severity}: </span></>}<span className="truncate">{eventActionTitle(event)}</span></span><span className="shrink-0 text-caption text-muted" title={formatTime(event.createdAt)}>{formatAgo(event.createdAt)}</span></span>
        <span className="flex flex-wrap items-center gap-x-3 text-cell text-muted"><span className="truncate">{person}</span><Outcome event={event} /><span className="data">#{event.sequence}</span></span>
      </span>
    </>
  );
  return to ? <Link to={to} className={className}>{content}</Link> : <button type="button" className={className} onClick={onOpen}>{content}</button>;
}

export function EventList({ events, selected, onOpen, check }: { events: AuditEvent[]; selected: number | null; onOpen: (event: AuditEvent) => void; check: Verification | undefined }) {
  const wide = useWide();
  const person = usePeople();
  const picture = usePictures();
  if (!wide) return <ul className="divide-y divide-line" aria-label="Events">{events.map((event) => <li key={event.id}><EventLine event={event} onOpen={() => onOpen(event)} /></li>)}</ul>;
  return (
    <table className="w-full table-fixed text-left text-cell">
      <thead className="border-b border-line text-caption text-muted">
        <tr className="[&>th]:px-3 [&>th]:py-3.5 [&>th]:font-semibold [&>th:first-child]:pl-6 [&>th:last-child]:pr-6">
          <th>Event</th><th className="w-[26%]">Actor</th><th className="w-[190px]">Timestamp</th><th className="w-[136px] lg:w-[232px]">Status</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {events.map((event) => (
          <tr key={event.id} onClick={() => onOpen(event)} aria-selected={selected === event.sequence}
            className={`h-[60px] cursor-pointer transition-colors duration-150 hover:bg-hover [&>td]:px-3 [&>td:first-child]:pl-6 [&>td:last-child]:pr-6 ${selected === event.sequence ? "bg-active" : ""}`}>
            <td>
              <span className="flex items-center gap-2.5">
                <button type="button" className="min-h-11 min-w-0 truncate text-left font-semibold" onClick={(e) => { e.stopPropagation(); onOpen(event); }}>{eventActionTitle(event)}</button>
                {event.outcome !== "success"
                  ? <Badge tone={OUTCOME_TONE[event.outcome]}><span className="capitalize">{event.outcome}</span></Badge>
                  : event.severity !== "info" && <span title={`Severity: ${event.severity}`}><Dot tone={SEVERITY_TONE[event.severity]} /><span className="sr-only">Severity {event.severity}</span></span>}
              </span>
            </td>
            <td><span className="flex items-center gap-3"><UserAvatar name={person(event)} url={picture(event)} size={32} /><span className="truncate font-semibold">{person(event)}</span></span></td>
            <td className="data font-medium whitespace-nowrap text-muted">{formatStamp(event.createdAt)}</td>
            <td><span className="flex items-center gap-3"><Proof state={blockState(event, check)} /><span className="data hidden truncate text-muted lg:inline">{event.hash.slice(0, 8)}</span></span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-[112px_1fr] items-baseline gap-4 py-2 text-cell"><dt className="text-muted">{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd></div>
);
const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-3"><h3 className="text-[20px]">{title}</h3>{children}</section>
);
const Id = ({ value, label }: { value: string | null; label: string }) => value
  ? <span className="flex items-center gap-1"><span className="data min-w-0 [overflow-wrap:anywhere]">{visible(value)}</span><CopyText text={value} label={label} /></span> : <span className="text-faint">None</span>;

const REAL_REASON: Record<string, string> = {
  content_changed: "Someone edited this event’s saved details directly in the database after it was recorded, so its SHA-256 fingerprint no longer matches.",
  link_broken: "This event’s link to the previous event was altered, breaking the chain of custody.",
  event_missing: "An event right before this one was deleted from the log, leaving a gap in the sequence.",
  anchor_mismatch: "The database history no longer matches the signed external anchor stored outside the database.",
};

/** Everything the chain recorded about one event, including plain-English tamper diagnosis if broken. */
export function EventInspector({ event, company, onClose, tamper = null, verification }: { event: AuditEvent; company: string; onClose: () => void; tamper?: TamperReport | null; verification?: Verification | undefined }) {
  const people = usePeople();
  const person = people(event);
  const { demo } = useSession();
  const isSimulatedBreak = tamper?.caughtAt === event.sequence;
  const isSimulatedDownstream = tamper !== null && event.sequence > tamper.caughtAt;
  const realBreak = verification && !verification.valid && verification.brokenAtSequence === event.sequence ? verification : null;
  const steps = [
    { label: "Actor", main: person, more: company },
    { label: "Action", main: eventActionTitle(event), more: event.action },
    { label: "Resource", main: event.targetType === "user" && event.targetId ? people({ actorId: event.targetId, actorType: "user" }) : event.targetType ? visible(event.targetType.replaceAll("_", " ")) : "None", more: event.targetId ? shortId(event.targetId) : "" },
  ];
  return (
    <Modal title={`Event ${event.sequence}`} shape="proof" onClose={onClose}>
      <ModalBody className="space-y-9 pb-safe">
        <div className="flex flex-wrap gap-2">
          {isSimulatedBreak && <Badge tone="threat">Tampered (Simulation)</Badge>}
          {realBreak && <Badge tone="threat">Tampering Detected</Badge>}
          {isSimulatedDownstream && <Badge tone="gold">In doubt (after #{tamper!.caughtAt})</Badge>}
          <Badge tone={SEVERITY_TONE[event.severity]}><span className="capitalize">{event.severity}</span></Badge>
          <Badge tone={OUTCOME_TONE[event.outcome]}><span className="capitalize">{event.outcome}</span></Badge>
          <Badge><span className="data">{formatStamp(event.createdAt)}</span></Badge>
        </div>
        {isSimulatedBreak && tamper && (
          <div role="alert" className="space-y-4 rounded-card border border-threat/40 bg-threat/10 p-4 text-cell">
            <div className="flex items-start gap-3">
              <ShieldAlert className="mt-0.5 size-5 shrink-0 text-threat" aria-hidden />
              <div className="space-y-1">
                <p className="font-semibold text-threat">What was tampered with in Event #{event.sequence}</p>
                <p className="text-ink">
                  In this simulation, someone secretly changed this event’s <strong className="font-semibold">{tamper.field}</strong> from{" "}
                  <strong className="font-semibold capitalize">{tamper.originalValue}</strong> to{" "}
                  <strong className="font-semibold text-threat capitalize">{tamper.forgedValue}</strong> after it was logged.{" "}
                  Because Heimdall seals every event with a SHA-256 digital fingerprint, changing even one word produced a completely different hash and exposed the edit immediately.
                </p>
                <p className="text-caption text-muted">Safe browser simulation only — the real record on the server was not modified.</p>
              </div>
            </div>
            <div className="grid gap-2 rounded-control border border-threat/25 bg-panel/80 p-3 text-caption sm:grid-cols-2">
              <div><span className="block text-muted">Original {tamper.field} (authentic)</span><span className="font-semibold text-verified capitalize">{tamper.originalValue}</span></div>
              <div><span className="block text-muted">Forged {tamper.field} (tampered)</span><span className="font-semibold text-threat capitalize">{tamper.forgedValue}</span></div>
              <div><span className="block text-muted">Expected SHA-256 fingerprint</span><span className="data text-verified">{shortHash(tamper.expectedHash)}</span></div>
              <div><span className="block text-muted">Tampered SHA-256 fingerprint</span><span className="data text-threat">{shortHash(tamper.actualHash)}</span></div>
            </div>
          </div>
        )}
        {isSimulatedDownstream && tamper && (
          <div role="status" className="flex items-start gap-3 rounded-card border border-gold/40 bg-gold/10 p-4 text-cell">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-gold" aria-hidden />
            <p className="text-ink">
              Event #{event.sequence} itself was not edited, but it is marked <strong className="font-semibold">In doubt</strong> because it chains directly after tampered <strong className="font-semibold">Event #{tamper.caughtAt}</strong>. Once an earlier record is altered, every later link in the chain can no longer be trusted.
            </p>
          </div>
        )}
        {realBreak && (
          <div role="alert" className="space-y-3 rounded-card border border-threat/40 bg-threat/10 p-4 text-cell">
            <div className="flex items-start gap-3">
              <ShieldAlert className="mt-0.5 size-5 shrink-0 text-threat" aria-hidden />
              <div className="space-y-1">
                <p className="font-semibold text-threat">Why Event #{event.sequence} failed verification</p>
                <p className="text-ink">{(realBreak.reason && REAL_REASON[realBreak.reason]) ?? "The cryptographic fingerprint of this event no longer matches what was originally recorded."}</p>
              </div>
            </div>
            {realBreak.expectedHash && (
              <div className="grid gap-2 rounded-control border border-threat/25 bg-panel/80 p-3 text-caption sm:grid-cols-2">
                <div><span className="block text-muted">Expected SHA-256 fingerprint</span><span className="data text-verified">{shortHash(realBreak.expectedHash)}</span></div>
                <div><span className="block text-muted">Found in database</span><span className="data text-threat">{realBreak.actualHash ? shortHash(realBreak.actualHash) : "Missing"}</span></div>
              </div>
            )}
          </div>
        )}
        <div className={`rounded-card border px-4 py-3.5 text-cell font-semibold ${event.outcome === "success" ? "border-line bg-active/50 text-ink" : "border-threat/30 bg-threat/10 text-ink"}`}>
          {alertText(event, person)}
        </div>
        <ol className="grid gap-2 sm:grid-cols-[1fr_16px_1fr_16px_1fr] sm:items-center">
          {steps.flatMap(({ label, main, more }, i) => [
            ...(i ? [<li key={`to-${label}`} aria-hidden className="flex justify-center text-faint"><ArrowRight className="size-4 rotate-90 sm:rotate-0" /></li>] : []),
            <li key={label} className="min-w-0 self-stretch rounded-card border border-line p-4">
              <div className="text-caption text-muted">{label}</div>
              <div className="font-medium [overflow-wrap:anywhere]">{main}</div>
              <div className="data text-muted [overflow-wrap:anywhere]">{more}</div>
            </li>,
          ])}
        </ol>
        <Section title="Origin">
          <dl>
            <Fact label="IP address">{demo && !event.ip ? <span className="text-faint">Masked in the demo</span> : <Id value={event.ip} label="IP address" />}</Fact>
            <Fact label="User agent"><span className="data">{event.userAgent ? visible(event.userAgent) : "None"}</span></Fact>
            <Fact label="Actor id"><Id value={event.actorId} label="actor id" /></Fact>
            <Fact label="Session id"><Id value={event.sessionId} label="session id" /></Fact>
            <Fact label="Request id"><Id value={event.requestId} label="request id" /></Fact>
          </dl>
        </Section>
        <Section title="Hash chain">
          <dl className="rounded-card border border-line px-5 py-3">
            <Fact label="prevHash"><Id value={event.previousHash} label="previous hash" /></Fact>
            <div aria-hidden className="ml-[128px] text-faint"><ArrowRight className="size-4 rotate-90" /></div>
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
