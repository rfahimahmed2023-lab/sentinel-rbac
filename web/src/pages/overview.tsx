import type { ReactNode } from "react";
import { Link } from "react-router";
import { useActiveCompany, useHealth, useLatestEvents, useMe, useOwnMembership, usePermissions, useSessions } from "../api/context";
import { PERMISSIONS } from "../api/types";
import { RoleBadge } from "../brand/role-badge";
import { count, formatAgo } from "../lib/format";
import { usePageTitle } from "../lib/hooks";
import { mainRole } from "../lib/permissions";
import { explain, useVerify } from "../shell/verify";
import { Aperture, type ApertureState } from "../three/aperture";
import { Dot, PageHeader, type Tone } from "../ui/bits";
import { Button, buttonStyle } from "../ui/button";
import { Empty, ErrorNote, ErrorPanel, SkeletonRows } from "../ui/states";
import { EventLine } from "./audit-list";

export function OverviewPage() {
  usePageTitle("Overview");
  const company = useActiveCompany();
  const permissions = usePermissions();
  const mayRead = permissions?.has("audit.read") ?? false;
  const { check, pending, error, run, ms } = useVerify();
  const health = useHealth().data;
  const newest = useLatestEvents(1).data?.[0];
  const result = check ? explain(check.result) : null;

  const state: ApertureState = pending ? "checking" : result?.tone === "threat" ? "locked" : result?.tone === "verified" ? "verified" : "idle";
  const headline = pending ? "Checking every event" : result?.title ?? (mayRead ? "The chain has not been checked yet" : `Welcome to ${company?.name ?? "Heimdall"}`);
  const detail = result?.detail ?? (mayRead ? "Run a check to recompute every hash and compare the log with its external anchor." : "Your role does not include the audit log. Everything you can open is in the navigation.");

  return (
    <div className="space-y-6">
      <PageHeader title="Overview" />
      <section aria-label="Chain integrity" className="panel grid overflow-hidden md:grid-cols-2">
        <Aperture state={state} className="h-[240px] sm:h-[320px] md:h-auto md:min-h-[380px]" />
        <div className="flex flex-col justify-center gap-5 border-t border-line p-5 md:border-t-0 md:border-l lg:p-8">
          <div className="space-y-2" aria-live="polite">
            <h2 className={`text-title ${result?.tone === "threat" && !pending ? "text-threat" : ""}`}>{headline}</h2>
            <p className="max-w-[56ch] text-muted">{detail}</p>
          </div>
          {mayRead && (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                <Reading label="Events in the chain">{newest ? newest.sequence.toLocaleString("en") : "…"}</Reading>
                <Reading label="Last checked">{check ? formatAgo(check.checkedAt) : check === null ? "Never" : "…"}</Reading>
                <Reading label="Check took">{ms === null ? "Not measured yet" : `${ms.toLocaleString("en")} ms`}</Reading>
                <Reading label="API response">{health?.ok ? `${health.ms} ms` : health ? "No answer" : "…"}</Reading>
              </dl>
              <div className="flex flex-wrap gap-2">
                <Button look="primary" onClick={run} busy={pending}>Verify Live Chain</Button>
                <Link to="/audit" className={buttonStyle()}>Open the audit log</Link>
              </div>
              <ErrorNote error={error} />
            </>
          )}
        </div>
      </section>
      <Pillars />
      {mayRead && <RecentAlerts />}
    </div>
  );
}

const Reading = ({ label, children }: { label: string; children: ReactNode }) => (
  <div><dt className="text-caption text-muted">{label}</dt><dd className="data text-ink">{children}</dd></div>
);

function Pillars() {
  const health = useHealth().data;
  const sessions = useSessions().data;
  const permissions = usePermissions();
  const membership = useOwnMembership();
  const user = useMe().data?.user;
  const { check } = useVerify();
  const chain = check ? explain(check.result) : null;
  return (
    <section aria-label="Status" className="panel grid divide-y divide-line md:grid-cols-3 md:divide-x md:divide-y-0">
      <Pillar name="AUTH" tone={!health ? "neutral" : health.ok ? "verified" : "threat"} status={!health ? "Checking" : health.ok ? "Operational" : "The API does not answer"}>
        {user ? <>Signed in as <span className="break-all">{user.email}</span>{sessions && ` on ${count(sessions.length, "device")}`}</> : "…"}
      </Pillar>
      <Pillar name="RBAC" tone={permissions ? "verified" : "neutral"} status={membership ? <RoleBadge role={mainRole(membership)} /> : "Loading"}>
        {permissions ? `You hold ${permissions.size} of ${PERMISSIONS.length} permissions here` : "…"}
      </Pillar>
      <Pillar name="CHAIN" tone={chain?.tone ?? "neutral"} status={chain?.title ?? (permissions && !permissions.has("audit.read") ? "Not visible to your role" : "Not checked yet")}>
        {check?.result.anchor && "anchoredAt" in check.result.anchor ? `Last seen anchor from ${formatAgo(check.result.anchor.anchoredAt)}` : "No anchor seen yet"}
      </Pillar>
    </section>
  );
}

const Pillar = ({ name, tone, status, children }: { name: string; tone: Tone; status: ReactNode; children: ReactNode }) => (
  <div className="space-y-1 p-4">
    <h2 className="text-label font-medium text-faint uppercase">{name}</h2>
    <div className="flex items-center gap-2 font-medium"><Dot tone={tone} />{status}</div>
    <p className="text-cell text-muted">{children}</p>
  </div>
);

function RecentAlerts() {
  const { data, error, refetch } = useLatestEvents(50);
  const alerts = data?.filter((event) => event.severity !== "info" || event.outcome !== "success").slice(0, 6);
  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-4">
        <h2 className="text-section">Needs a look</h2>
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
