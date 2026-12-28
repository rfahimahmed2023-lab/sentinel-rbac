import { Anchor, ChevronRight, Fingerprint, Grid3x3, KeyRound, LoaderCircle, type LucideIcon, ShieldCheck } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import { useActiveCompany, useAnchor, useBiometrics, useHealth, useLatestEvents, usePermissions, useSession } from "../api/context";
import { PERMISSIONS } from "../api/types";
import { useStepUp } from "../auth/step-up";
import { count, formatAgo, formatClock, isAlert } from "../lib/format";
import { useCountdown, usePageTitle } from "../lib/hooks";
import { explain, useVerify, useVerifyOnArrival } from "../shell/verify";
import { Aperture, type ApertureState } from "../three/aperture";
import { Accent, Badge, Dot, Rolling } from "../ui/bits";
import { Button } from "../ui/button";
import { Orb } from "../ui/orb";
import { PulseButton } from "../ui/pulse-button";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { EventLine } from "./audit-list";

export function OverviewPage() {
  usePageTitle("Overview");
  const company = useActiveCompany();
  const permissions = usePermissions();
  const mayRead = permissions?.has("audit.read") ?? false;
  const { check, pending: running, error, run, ms, id } = useVerify();
  useVerifyOnArrival(mayRead);
  const [pulse, setPulse] = useState(0);
  const fire = () => setPulse((n) => n + 1);
  const anchor = useAnchorAndCheck();
  const health = useHealth().data;
  const newest = useLatestEvents(1).data?.[0];
  const result = check ? explain(check.result) : null;
  // The check starts by itself, so before the first answer it counts as running.
  const pending = running || (mayRead && !check && !error);

  const state: ApertureState = pending ? "checking" : result?.tone === "threat" ? "locked" : result?.tone === "verified" ? "verified" : "idle";
  // The headline says what is true now. It never says "Verified" about a chain that is not.
  const word = pending ? "Verifying." : result ? (result.tone === "threat" ? "Broken." : "Verified.") : "Unchecked.";
  const detail = pending ? "The server recomputes each hash and compares the log with its anchor."
    : result?.detail ?? (mayRead ? "Nothing is known about the chain until one does. Try again." : `You are signed in to ${company?.name ?? "your company"}. Your role does not include the audit log. Everything you can open is in the navigation.`);

  return (
    <div className="space-y-8 md:space-y-10">
      <BiometricSetupBanner />
      <section aria-label="Chain integrity" className="panel grid overflow-hidden lg:grid-cols-[6fr_7fr]">
        <div className="panel-gate-stage relative isolate h-[340px] sm:h-[420px] lg:h-auto lg:min-h-[480px]">
          <Aperture state={state} pulse={pulse} beam={state !== "locked"} mode="free" yaw={0.55} room={0.22} className="absolute! inset-0 bottom-14!" />
          <div className="absolute top-[calc(50%-28px)] left-1/2 z-10 size-[clamp(120px,16vw,240px)] -translate-1/2 cursor-pointer rounded-full" data-testid="gate-target" onClick={fire} aria-hidden />
          <div className="absolute bottom-5 left-1/2 z-20 -translate-x-1/2"><PulseButton onFire={fire} /></div>
        </div>
        <div className="flex flex-col justify-center gap-8 border-t border-line/70 p-6 sm:p-8 lg:border-t-0 lg:border-l xl:p-12">
          <div className="space-y-3" aria-live="polite">
            <h1 className={`text-title ${result?.tone === "threat" && !pending ? "text-threat" : ""}`}>{mayRead ? <>Chain <Accent>{word}</Accent></> : <>Welcome <Accent>Back.</Accent></>}</h1>
            {mayRead && <div className="flex min-h-8 items-center">{pending ? <span className="flex items-center gap-2.5 text-cell font-semibold"><Orb size={28} />Checking every event</span> : result ? <Badge tone={result.tone}><Dot tone={result.tone} live={state === "verified"} />{result.title}</Badge> : <Badge tone="threat">The check did not finish</Badge>}</div>}
            <p className="max-w-[56ch] font-medium text-muted">{detail}</p>
          </div>
          {mayRead && (
            <>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-6">
                <Reading label="Events in the chain">{newest ? <Rolling value={newest.sequence} /> : "…"}</Reading>
                <Reading label="Last checked">{pending ? "Right now" : check ? formatAgo(check.checkedAt) : "Not finished"}</Reading>
                <Reading label="Check took">{ms === null ? "…" : <Rolling key={id} value={ms} unit=" ms" />}</Reading>
                <Reading label="API response">{health?.ok ? <Rolling value={health.ms} unit=" ms" /> : health ? "No answer" : "…"}</Reading>
              </dl>
              <div className="flex flex-wrap gap-3">
                <Button look="primary" onClick={run} busy={pending}>Re-verify Chain</Button>
                <Button onClick={anchor.create} busy={anchor.isPending}>Create Anchor</Button>
              </div>
              <ErrorNote error={error ?? anchor.error} />
            </>
          )}
        </div>
      </section>
      <CommandStrip anchor={anchor} pending={pending} />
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
    <section aria-label="Live security" className="grid grid-cols-1 gap-4 sm:grid-cols-2 2xl:auto-cols-fr 2xl:grid-flow-col 2xl:grid-cols-none">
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
  const look = "spot group flex min-h-[92px] w-full min-w-0 items-center gap-4 rounded-card border border-line bg-panel p-5 shadow-[var(--panel-shadow)] text-left transition-colors duration-150 hover:bg-hover active:bg-active disabled:cursor-progress";
  const inside = (
    <>
      <span className={`flex size-11 shrink-0 items-center justify-center rounded-control border transition-colors duration-150 ${active ? "border-champagne/60 bg-[#14192e] text-champagne shadow-[0_6px_16px_rgb(16_22_52/0.2)]" : "border-[#242b4d] bg-[#14192e] text-[#e5b45c] shadow-[0_4px_12px_rgb(16_22_52/0.16)] group-hover:border-champagne/70 group-hover:bg-[#1c2340]"}`}>
        {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : <Icon className="size-5" aria-hidden />}
      </span>
      <span className="min-w-0 flex-1"><span className="block font-semibold">{title}</span><span className="block text-caption text-muted">{children}</span></span>
      <ChevronRight className="size-4 shrink-0 text-faint transition-transform duration-150 group-hover:translate-x-0.5" aria-hidden />
    </>
  );
  return to ? <Link to={to} className={look}>{inside}</Link> : <button type="button" className={look} onClick={onClick} disabled={busy} aria-busy={busy || undefined}>{inside}</button>;
}

const Reading = ({ label, children }: { label: string; children: ReactNode }) => (
  <div><dt className="text-caption text-muted">{label}</dt><dd className="mt-1 font-mono text-[20px] leading-tight font-semibold text-ink tabular-nums">{children}</dd></div>
);

function RecentAlerts() {
  const { data, error, refetch } = useLatestEvents(50);
  const alerts = data?.filter(isAlert).slice(0, 5);
  return (
    <section className="space-y-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between sm:gap-4">
        <h2 className="shrink-0 text-section">Needs a look</h2>
        <span className="text-caption text-muted">Warnings and refusals among the 50 newest events</span>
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


/** On the page where people start: here, or in their workspace. */
export function BiometricSetupBanner() {
  const { demo } = useSession();
  const { data } = useBiometrics();
  if (demo || !data || data.length > 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-card border border-gold/40 bg-panel px-5 py-4 shadow-[var(--panel-shadow)]">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-control border border-gold/40 text-gold">
          <Fingerprint className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="font-semibold text-ink">Save your device biometrics</p>
          <p className="text-cell text-muted">Every account (Owner, Admin, Auditor, and Member) should register Touch ID, Face ID, or Fingerprint on this device.</p>
        </div>
      </div>
      <Link to="/security" className="control inline-flex shrink-0 items-center gap-2 rounded-control border border-gold/50 bg-gold/10 px-4 text-cell font-semibold text-gold hover:bg-gold/20">
        Set up now <ChevronRight className="size-4" aria-hidden />
      </Link>
    </div>
  );
}
