import { ArrowRight, KeySquare, Plus, Undo2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useJit, useStanding, useV2Change, V2 } from "../api/v2";
import { type Department, DEPARTMENTS, type JitRequest } from "../api/types";
import { formatAgo, formatMinutes, formatTime } from "../lib/format";
import { usePageTitle } from "../lib/hooks";
import { cue } from "../lib/sound";
import { DEPARTMENT, type Standing } from "../lib/standing";
import { Accent, Badge, PageHeader, Segments, type Tone } from "../ui/bits";
import { Button, buttonStyle } from "../ui/button";
import { Modal, ModalActions, ModalBody } from "../ui/dialog";
import { Select, TextArea } from "../ui/field";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { ChangeButton, TimeLeft, ViewOnlyNote } from "../ui/workspace";

type Tab = "pending" | "approved" | "over";
const tabOf = ({ status }: JitRequest): Tab => (status === "pending" || status === "approved" ? status : "over");
const isDepartment = (text: string | null): text is Department => DEPARTMENTS.some((one) => one === text);

export function JitPage() {
  usePageTitle("Just-in-time access");
  const standing = useStanding();
  const { data, error, refetch } = useJit();
  const [params, setParams] = useSearchParams();
  const wanted = params.get("department");
  const [asking, setAsking] = useState(isDepartment(wanted));
  const [chosen, setTab] = useState<Tab | null>(null);
  const total = (tab: Tab) => data?.filter((request) => tabOf(request) === tab).length ?? 0;
  // Opens where something is going on.
  const tab = chosen ?? (total("pending") === 0 && total("approved") > 0 ? "approved" : "pending");
  const shown = data?.filter((request) => tabOf(request) === tab);
  const close = () => { setAsking(false); if (wanted) setParams({}, { replace: true }); };
  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={<>Just-in-Time <Accent>Access.</Accent></>} actions={standing && !standing.leadership && <ChangeButton look="primary" onClick={() => setAsking(true)}><Plus className="size-4" aria-hidden />Request access</ChangeButton>}>
        {standing?.leadership ? "Leadership reads every department already. Here you decide who else may, and for how long." : "Read another department’s records for a while. That department decides, and the access ends by itself."}
      </PageHeader>
      <ViewOnlyNote />
      {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : (
        <div className="space-y-5">
          <Segments label="Requests" value={tab} onChange={setTab} options={[
            { id: "pending", label: `Waiting (${total("pending")})` }, { id: "approved", label: `Open now (${total("approved")})` }, { id: "over", label: "Closed" }]} />
          <div className="panel overflow-hidden">
            {!shown || !standing ? <SkeletonRows rows={3} /> : shown.length === 0
              ? <Empty title={{ pending: "Nobody is waiting", approved: "No access is open", over: "Nothing has been closed yet" }[tab]}>{{ pending: "A request stays here until the department has decided.", approved: "Approved access shows up here, with the time that is left.", over: "Refused, revoked and expired access ends up here." }[tab]}</Empty>
              : <ul aria-label="Access requests" className="divide-y divide-line">{shown.map((request) => <Row key={request.id} request={request} standing={standing} onEnd={() => void refetch()} />)}</ul>}
          </div>
        </div>
      )}
      {asking && standing && !standing.leadership && <RequestDialog standing={standing} preset={isDepartment(wanted) && wanted !== standing.me.department ? wanted : null} onClose={close} />}
    </div>
  );
}

const ENDED: Record<"rejected" | "revoked" | "expired", { tone: Tone; label: string }> = {
  rejected: { tone: "threat", label: "Refused" }, revoked: { tone: "gold", label: "Revoked" }, expired: { tone: "neutral", label: "Ran out" },
};

function Row({ request, standing, onEnd }: { request: JitRequest; standing: Standing; onEnd: () => void }) {
  const mine = request.requester.membershipId === standing.me.membershipId;
  const decide = useV2Change((api, decision: "approve" | "reject") => api.call(`${V2}/jit/requests/${request.id}/decide`, { method: "POST", body: { decision } }));
  const revoke = useV2Change((api) => api.call(`${V2}/jit/requests/${request.id}/revoke`, { method: "POST" }));
  const who = mine ? "You" : request.requester.name;
  const { status } = request;
  return (
    <li className="row-lazy flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-4 md:flex-nowrap md:px-6">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-control border border-line bg-hover text-gold max-sm:hidden"><KeySquare className="size-5" aria-hidden /></span>
      <div className="min-w-0 flex-1 basis-[260px] space-y-1">
        <h3 className="font-sans text-body font-semibold">{who} to {DEPARTMENT[request.targetDepartment]}, {formatMinutes(request.durationMinutes)}</h3>
        <p className="max-w-[80ch] text-cell text-muted [overflow-wrap:anywhere]">{request.reason}</p>
        <p className="text-cell text-muted">Asked <time dateTime={request.createdAt} title={formatTime(request.createdAt)}>{formatAgo(request.createdAt)}</time>{request.approver && `, ${status === "rejected" ? "refused" : "approved"} by ${request.approver.name}`}</p>
        <ErrorNote error={decide.error ?? revoke.error} />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 max-md:w-full">
        {status === "pending" ? (standing.decidesJit(request) ? <>
          <ChangeButton look="danger" className="max-md:flex-1" disabled={decide.isPending} onClick={() => decide.mutate("reject")}>Refuse{" "}<span className="sr-only">{`${who}`}</span></ChangeButton>
          <ChangeButton look="primary" className="max-md:flex-1" busy={decide.isPending} onClick={() => decide.mutate("approve", { onSuccess: () => cue("verify") })}>Approve {formatMinutes(request.durationMinutes)}{" "}<span className="sr-only">{`for ${who}`}</span></ChangeButton>
        </> : <Badge tone="gold">{DEPARTMENT[request.targetDepartment]} decides</Badge>)
          : status === "approved" ? <>
            <TimeLeft until={request.expiresAt!} onEnd={onEnd} />
            {mine && <Link to="/departments" className={buttonStyle("secondary")}>Open the records<ArrowRight className="size-4" aria-hidden /></Link>}
            {standing.revokesJit(request) && <ChangeButton look="danger" busy={revoke.isPending} onClick={() => revoke.mutate(undefined)}>{!revoke.isPending && <Undo2 className="size-4" aria-hidden />}Revoke{" "}<span className="sr-only">{`access of ${who}`}</span></ChangeButton>}
          </> : <Badge tone={ENDED[status].tone}>{ENDED[status].label}</Badge>}
      </div>
    </li>
  );
}

const SHORTEST = 15;
const LONGEST = 2880;
const PRESETS = [15, 60, 240, 480, 1440, 2880];

function RequestDialog({ standing, preset, onClose }: { standing: Standing; preset: Department | null; onClose: () => void }) {
  const others = DEPARTMENTS.filter((id) => id !== standing.me.department);
  const [targetDepartment, setTarget] = useState<Department>(preset ?? others.find((id) => id === "finance") ?? others[0]!);
  const [durationMinutes, setDuration] = useState(60);
  const [reason, setReason] = useState("");
  const request = useV2Change((api, body: { targetDepartment: Department; durationMinutes: number; reason: string }) => api.call(`${V2}/jit/requests`, { method: "POST", body }));
  const submit = (event: FormEvent) => { event.preventDefault(); request.mutate({ targetDepartment, durationMinutes, reason }, { onSuccess: onClose }); };
  return (
    <Modal title="Request access" onClose={onClose}>
      <form onSubmit={submit} className="contents">
        <ModalBody className="space-y-5">
          <p className="text-cell text-muted">You will be able to read the records, and not to change them. {DEPARTMENT[targetDepartment]} can end it at any time.</p>
          <Select label="Department" value={targetDepartment} onChange={(e) => setTarget(e.target.value as Department)}>{others.map((id) => <option key={id} value={id}>{DEPARTMENT[id]}</option>)}</Select>
          <div className="space-y-2.5">
            <label className="flex items-baseline justify-between gap-4 text-cell font-medium" htmlFor="jit-length">For how long?<output className="font-display text-[22px] font-bold" htmlFor="jit-length">{formatMinutes(durationMinutes)}</output></label>
            <input id="jit-length" type="range" min={SHORTEST} max={LONGEST} step={15} value={durationMinutes} aria-valuetext={formatMinutes(durationMinutes)} onChange={(e) => setDuration(Number(e.target.value))} className="h-11 w-full accent-[var(--color-gold)]" />
            <div role="group" aria-label="Common lengths" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {PRESETS.map((minutes) => <Button key={minutes} aria-pressed={minutes === durationMinutes} className={`px-1! ${minutes === durationMinutes ? "border-champagne! text-gold!" : ""}`} onClick={() => { cue("tick"); setDuration(minutes); }}>{minutes < 60 ? `${minutes} min` : `${minutes / 60} h`}</Button>)}
            </div>
          </div>
          <TextArea label="Why do you need it?" required minLength={10} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} hint="At least 10 characters. The department reads this, and it goes into the audit log." />
          <ErrorNote error={request.error} />
        </ModalBody>
        <ModalActions><Button onClick={onClose}>Cancel</Button><Button type="submit" look="primary" busy={request.isPending}>Request access</Button></ModalActions>
      </form>
    </Modal>
  );
}
