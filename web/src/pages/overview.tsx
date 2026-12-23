import { Anchor, ChevronRight, Grid3x3, KeyRound, LoaderCircle, type LucideIcon, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { useActiveCompany, useAnchor, useHealth, useLatestEvents, useMe, useOwnMembership, usePermissions, useSession, useSessions } from "../api/context";
import { PERMISSIONS } from "../api/types";
import { useStepUp } from "../auth/step-up";
import { RoleBadge } from "../brand/role-badge";
import { count, formatAgo, formatClock } from "../lib/format";
import { useCountdown, usePageTitle } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { explain, useVerify, useVerifyOnArrival } from "../shell/verify";
import { Aperture, type ApertureState } from "../three/aperture";
import { Dot, PageHeader, Rolling, type Tone } from "../ui/bits";
import { Button } from "../ui/button";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { EventLine } from "./audit-list";

export function OverviewPage() {
  usePageTitle("Overview");
  const company = useActiveCompany();
  const permissions = usePermissions();
  const mayRead = permissions?.has("audit.read") ?? false;
  const { check, pending: running, error, run, ms, id } = useVerify();
  useVerifyOnArrival(mayRead);
  const anchor = useAnchorAndCheck();
  const health = useHealth().data;
  const newest = useLatestEvents(1).data?.[0];
  const result = check ? explain(check.result) : null;
  // The check starts by itself, so before the first answer it counts as running.
  const pending = running || (mayRead && !check && !error);

  const state: ApertureState = pending ? "checking" : result?.tone === "threat" ? "locked" : result?.tone === "verified" ? "verified" : "idle";
  const headline = pending ? "Checking every event" : result?.title ?? (mayRead ? "The check did not finish" : `Welcome to ${company?.name ?? "Heimdall"}`);
  const detail = pending ? "The server recomputes each hash and compares the log with its anchor."
    : result?.detail ?? (mayRead ? "Nothing is known about the chain until one does. Try again." : "Your role does not include the audit log. Everything you can open is in the navigation.");

  return (
    <div className="space-y-6">
      <PageHeader title="Overview" />
      <section aria-label="Chain integrity" className="panel grid overflow-hidden md:grid-cols-2">
        <Aperture state={state} className="h-[240px] sm:h-[320px] md:h-auto md:min-h-[380px]" />
        <div className="flex flex-col justify-center gap-5 border-t border-line p-5 md:border-t-0 md:border-l lg:p-8">
          <div className="space-y-2" aria-live="polite">
            <h2 className={`flex items-center gap-2.5 text-title ${result?.tone === "threat" && !pending ? "text-threat" : ""}`}>{headline}{state === "verified" && <Dot tone="verified" live />}</h2>
            <p className="max-w-[56ch] text-muted">{detail}</p>
          </div>
          {mayRead && (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                <Reading label="Events in the chain">{newest ? <Rolling value={newest.sequence} /> : "…"}</Reading>
                <Reading label="Last checked">{pending ? "Right now" : check ? formatAgo(check.checkedAt) : "Not finished"}</Reading>
                <Reading label="Check took">{ms === null ? "…" : <Rolling key={id} value={ms} unit=" ms" />}</Reading>
                <Reading label="API response">{health?.ok ? <Rolling value={health.ms} unit=" ms" /> : health ? "No answer" : "…"}</Reading>
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button look="primary" onClick={run} busy={pending}>Re-verify Chain</Button>
                <Button onClick={anchor.create} busy={anchor.isPending}>Create Anchor</Button>
              </div>
              <ErrorNote error={error ?? anchor.error} />
            </>
          )}
        </div>
      </section>
      <CommandStrip anchor={anchor} pending={pending} />
      <Pillars pending={pending} />
      {mayRead && <RecentAlerts />}
    </div>
  );
}

/** An anchor, and then a check if the page still says that there is none. */
function useAnchorAndCheck() {
  const anchor = useAnchor();
  const { check, run } = useVerify();
  const covered = check?.result.anchor.status === "matched";
  return { ...anchor, create: () => anchor.mutate(undefined, { onSuccess: () => { if (!covered) run(); } }) };
}

/** Four things to try. A card appears only if the role allows what it does, because a refusal is logged. */
function CommandStrip({ anchor, pending }: { anchor: ReturnType<typeof useAnchorAndCheck>; pending: boolean }) {
  const permissions = usePermissions();
  const { check, run } = useVerify();
  const confirm = useStepUp();
  const { steppedUpUntil } = useSession();
  const left = useCountdown(steppedUpUntil);
  if (!permissions) return null;
  const mayRead = permissions.has("audit.read");
  return (
    <section aria-label="Live security" className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-2 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none">
      {mayRead && (
        <ActionCard icon={ShieldCheck} title="Verify Live Chain" busy={pending} onClick={run}>
          {pending ? "Checking every event" : check?.result.valid ? `${count(check.result.verifiedCount, "event")} recomputed` : check ? "The chain is broken" : "Recompute every hash"}
        </ActionCard>
      )}
      {mayRead && (
        <ActionCard icon={Anchor} title="Anchor Chain Head" busy={anchor.isPending} onClick={anchor.create}>
          {anchor.data ? `Anchored at event ${anchor.data.sequence.toLocaleString("en")}` : "Copy the newest hash outside the database"}
        </ActionCard>
      )}
      <ActionCard icon={Grid3x3} title="Inspect RBAC Policy" to="/rbac">{`You hold ${permissions.size} of ${PERMISSIONS.length} permissions`}</ActionCard>
      <ActionCard icon={KeyRound} title="Test Step-Up Auth" active={left > 0} onClick={() => { confirm().catch(() => undefined); }}>
        {left > 0 ? <>Unlocked for <span className="data text-gold">{formatClock(left)}</span></> : "Confirm your password for 5 minutes"}
      </ActionCard>
    </section>
  );
}

function ActionCard({ icon: Icon, title, busy = false, active = false, to, onClick, children }: {
  icon: LucideIcon; title: string; busy?: boolean; active?: boolean; to?: string; onClick?: () => void; children: ReactNode;
}) {
  const look = "spot group flex min-h-[76px] w-full min-w-0 items-center gap-3 rounded-card border border-line bg-panel p-3.5 text-left transition-[transform,background-color] duration-150 hover:bg-hover active:scale-[0.985] disabled:cursor-progress";
  const inside = (
    <>
      <span className={`flex size-9 shrink-0 items-center justify-center rounded-control border transition-colors duration-150 ${active ? "border-gold/40 text-gold" : "border-line text-muted group-hover:border-line-strong group-hover:text-ink"}`}>
        {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Icon className="size-4" aria-hidden />}
      </span>
      <span className="min-w-0 flex-1"><span className="block font-medium">{title}</span><span className="block text-caption text-muted">{children}</span></span>
      <ChevronRight className="size-4 shrink-0 text-faint transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
    </>
  );
  return to ? <Link to={to} className={look}>{inside}</Link> : <button type="button" className={look} onClick={onClick} disabled={busy} aria-busy={busy || undefined}>{inside}</button>;
}

const Reading = ({ label, children }: { label: string; children: ReactNode }) => (
  <div><dt className="text-caption text-muted">{label}</dt><dd className="data text-ink">{children}</dd></div>
);

function Pillars({ pending }: { pending: boolean }) {
  const health = useHealth().data;
  const sessions = useSessions().data;
  const permissions = usePermissions();
  const membership = useOwnMembership();
  const user = useMe().data?.user;
  const { check } = useVerify();
  const chain = check ? explain(check.result) : null;
  return (
    <section aria-label="Status" className="panel grid divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0">
      <Pillar name="AUTH" live={health?.ok ?? false} tone={!health ? "neutral" : health.ok ? "verified" : "threat"} status={!health ? "Checking" : health.ok ? "Operational" : "The API does not answer"}>
        {user ? <>Signed in as <span className="break-all">{user.email}</span>{sessions && ` on ${count(sessions.length, "device")}`}</> : "…"}
      </Pillar>
      <Pillar name="RBAC" tone={permissions ? "verified" : "neutral"} status={membership ? <RoleBadge role={mainRole(membership)} /> : "Loading"}>
        {permissions ? `You hold ${permissions.size} of ${PERMISSIONS.length} permissions here` : "…"}
      </Pillar>
      <Pillar name="CHAIN" live={chain?.tone === "verified" && !pending} tone={pending ? "neutral" : chain?.tone ?? "neutral"} status={permissions && !permissions.has("audit.read") ? "Not visible to your role" : pending ? "Checking" : chain?.title ?? "The check did not finish"}>
        {check?.result.anchor && "anchoredAt" in check.result.anchor ? `Last seen anchor from ${formatAgo(check.result.anchor.anchoredAt)}` : "No anchor seen yet"}
      </Pillar>
    </section>
  );
}

const Pillar = ({ name, tone, live = false, status, children }: { name: string; tone: Tone; live?: boolean; status: ReactNode; children: ReactNode }) => (
  <div className="space-y-1 p-4">
    <h2 className="text-label font-medium text-faint uppercase">{name}</h2>
    <div className="flex items-center gap-2 font-medium"><Dot tone={tone} live={live} />{status}</div>
    <p className="text-cell text-muted">{children}</p>
  </div>
);

function RecentAlerts() {
  const { data, error, refetch } = useLatestEvents(50);
  const alerts = data?.filter((event) => event.severity !== "info" || event.outcome !== "success").slice(0, 6);
  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-4">
        <h2 className="shrink-0 text-section">Needs a look</h2>
        <span className="text-right text-caption text-muted">Warnings and refusals among the 50 newest events</span>
      </div>
      {error ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : (
        <div className="panel overflow-hidden">
          {!alerts ? <SkeletonRows rows={4} /> : alerts.length === 0
            ? <Empty title="Nothing unusual">Refused requests, failed sign-ins and role changes show up here.</Empty>
            : <ul className="divide-y divide-line">{alerts.map((event) => <li key={event.id}><EventLine event={event} to={`/audit?event=${event.sequence}`} /></li>)}</ul>}
        </div>
      )}
    </section>
  );
}
