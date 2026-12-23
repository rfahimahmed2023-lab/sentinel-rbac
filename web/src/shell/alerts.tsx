import { Bell, Box } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useApi, useLatestEvents, useMe, usePermissions, useSession } from "../api/context";
import type { AuditEvent } from "../api/types";
import { alertText } from "../lib/alerts";
import { formatAgo, formatTime, isAlert } from "../lib/format";
import { usePeople, usePictures } from "../pages/audit-list";
import { Badge, SEVERITY_TONE } from "../ui/bits";
import { Button } from "../ui/button";
import { Modal, ModalBody } from "../ui/dialog";
import { Empty, ErrorPanel, SkeletonRows } from "../ui/states";
import { UserAvatar } from "../ui/user-avatar";

/** The newest events that are searched for alerts. The API takes no larger page, and has no filter for refusals. */
const WINDOW = 100;
const EVERY_MS = 15_000;
const RECENT_MS = 24 * 60 * 60_000;

/** The newest alert that each person has seen, by person and company. It lasts until the page is reloaded. */
const seenBy = new Map<string, number>();

/** Watches the log while the page is open and the session is fresh. */
function useAlerts() {
  const api = useApi();
  const query = useLatestEvents(WINDOW);
  const { refetch, isError } = query;
  useEffect(() => {
    // A refusal is logged, so a watch that is refused must stop. One that renews the session would keep an unattended page signed in.
    if (isError) return;
    const timer = setInterval(() => { if (!document.hidden && api.isFresh()) void refetch(); }, EVERY_MS);
    return () => clearInterval(timer);
  }, [api, refetch, isError]);
  return { ...query, alerts: query.data?.filter(isAlert) };
}

/** Shown to every role that may read the audit log. */
export function AlertBell() {
  const { organizationId } = useSession();
  const me = useMe().data?.user.id;
  const who = `${organizationId}:${me}`;
  return usePermissions()?.has("audit.read") && me ? <Watch key={who} who={who} /> : null;
}

function Watch({ who }: { who: string }) {
  const { alerts, error, refetch } = useAlerts();
  const [seen, setSeen] = useState(() => seenBy.get(who) ?? 0);
  /** What was already seen when the feed opened, so that it can point out the rest. */
  const [open, setOpen] = useState<number | null>(null);
  const fresh = alerts?.filter((event) => event.sequence > seen && Date.now() - Date.parse(event.createdAt) < RECENT_MS).length ?? 0;
  const newest = alerts?.[0]?.sequence ?? 0;
  useEffect(() => {
    if (open === null || newest <= seen) return;
    seenBy.set(who, newest);
    setSeen(newest);
  }, [open, newest, seen, who]);
  return (
    <>
      <button type="button" onClick={() => { setOpen(seen); void refetch(); }} title="Security alerts" aria-haspopup="dialog"
        aria-label={fresh > 0 ? `Security alerts, ${fresh} new` : "Security alerts"}
        className="control control-square relative flex shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-hover hover:text-ink">
        <Bell className="size-[18px]" aria-hidden />
        {fresh > 0 && <span key={fresh} data-testid="alert-count" className="alert-badge absolute top-0 right-0 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#b0181c] px-1 text-caption leading-none font-bold text-white tabular-nums ring-2 ring-canvas">{fresh > 99 ? "99+" : fresh}</span>}
      </button>
      {open !== null && <Feed alerts={alerts} seen={open} error={error} onRetry={() => void refetch()} onClose={() => setOpen(null)} />}
    </>
  );
}

function Feed({ alerts, seen, error, onRetry, onClose }: { alerts: AuditEvent[] | undefined; seen: number; error: unknown; onRetry: () => void; onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { organizationId } = useSession();
  const person = usePeople();
  const picture = usePictures();
  function inspect(sequence: number) {
    onClose();
    // The alert can be newer than what the audit page has loaded.
    for (const list of ["audit", "audit-latest"]) void queryClient.invalidateQueries({ queryKey: [organizationId, list] });
    void navigate(`/audit?event=${sequence}`);
  }
  return (
    <Modal title="Security Alerts" shape="drawer" onClose={onClose}>
      <ModalBody className="p-0!">
        <p className="border-b border-line px-6 py-4 text-cell text-muted">Refusals, failed sign-ins, warnings and tampering among the {WINDOW} newest events. The feed updates by itself.</p>
        {error && !alerts ? <div className="p-6"><ErrorPanel error={error} onRetry={onRetry} /></div>
          : !alerts ? <SkeletonRows rows={5} />
          : alerts.length === 0 ? <Empty title="All quiet">Nothing has been refused and nobody has failed to sign in.</Empty> : (
            <ul className="divide-y divide-line" aria-label="Alerts">
              {alerts.map((event) => {
                // A failed sign-in has no actor. It is about the account that someone tried.
                const about = event.actorId === null && event.targetType === "user" ? { actorId: event.targetId, actorType: "user" as const } : event;
                const name = person(about);
                return (
                  <li key={event.id} className="flex items-start gap-4 px-6 py-5">
                    <UserAvatar name={name} url={picture(about)} size={40} />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold [overflow-wrap:anywhere]">{alertText(event, name)}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-cell text-muted">
                        {event.sequence > seen && <Badge tone="threat">New</Badge>}
                        <Badge tone={event.outcome === "success" ? SEVERITY_TONE[event.severity] : "threat"}><span className="capitalize">{event.outcome === "success" ? event.severity : event.outcome}</span></Badge>
                        <time dateTime={event.createdAt} title={formatTime(event.createdAt)}>{formatAgo(event.createdAt)}</time>
                        <span className="data">#{event.sequence}</span>
                      </div>
                      <Button className="mt-3" onClick={() => inspect(event.sequence)}><Box className="size-4 text-gold" aria-hidden />Inspect in 3D Chain<span className="sr-only">, event {event.sequence}</span></Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
      </ModalBody>
    </Modal>
  );
}
