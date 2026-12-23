import { Download } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import {
  useActiveCompany, useAnchor, useAuditEvents, useCompany, useEventsAround, useGenesis, useLatestEvents, useMembers, usePermissions,
} from "../api/context";
import type { AuditEvent, AuditFilters, Severity } from "../api/types";
import { LottieIndicator } from "../brand/lottie-indicator";
import { ACTION_NAMES, actionLabel, CATEGORIES, type Category, count, formatAgo, shortHash } from "../lib/format";
import { useMediaQuery, usePageTitle, useWide } from "../lib/hooks";
import { blockState, explain, useVerify } from "../shell/verify";
import { Chain, FlatChain } from "../three/chain";
import { chipControl, FilterChip, PageHeader, Rolling, SummaryCards } from "../ui/bits";
import { Button, buttonStyle } from "../ui/button";
import { Menu } from "../ui/menu";
import { Orb } from "../ui/orb";
import { Empty, ErrorNote, ErrorPanel, NoAccess, SkeletonRows } from "../ui/states";
import { EventInspector, EventList } from "./audit-list";

/** A day in the reader's time zone, as the moment it starts. */
const startOfDay = (day: string, plus = 0) => {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date! + plus).toISOString();
};

export function AuditPage() {
  usePageTitle("Audit logs");
  const permissions = usePermissions();
  if (permissions && !permissions.has("audit.read")) return <><PageHeader title="Audit Logs & 3D Chain" /><div className="mt-6"><NoAccess what="the audit log" /></div></>;
  return <AuditLog mayExport={permissions?.has("audit.export") ?? false} />;
}

function AuditLog({ mayExport }: { mayExport: boolean }) {
  const company = useActiveCompany();
  const [params, setParams] = useSearchParams();
  const [category, setCategory] = useState<Category>("all");
  const [action, setAction] = useState("");
  const [actorId, setActorId] = useState("");
  const [severity, setSeverity] = useState<Severity | "">("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<AuditEvent | null>(null);
  const members = useMembers().data?.members ?? [];

  const filters: AuditFilters = {
    action: action || undefined, actorId: actorId || undefined, severity: severity || undefined,
    from: from ? startOfDay(from) : undefined, to: to ? startOfDay(to, 1) : undefined,
  };
  const filtered = Object.values(filters).some(Boolean);
  const backwards = Boolean(from && to && from > to);
  const { data, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useAuditEvents(backwards ? {} : filters);
  const loaded = data?.pages.flatMap((page) => page.events) ?? [];
  const shown = loaded.filter(CATEGORIES.find(({ id }) => id === category)!.test);

  // The API filters by exact action only, so the four cards filter what is loaded and fetch on until a screenful is found.
  const pages = data?.pages.length ?? 0;
  useEffect(() => {
    if (category !== "all" && shown.length < 20 && hasNextPage && !isFetchingNextPage && pages < 6) void fetchNextPage();
  }, [category, shown.length, hasNextPage, isFetchingNextPage, pages, fetchNextPage]);

  // A link from the overview names an event.
  const wanted = Number(params.get("event"));
  const linked = wanted ? loaded.find((event) => event.sequence === wanted) : undefined;
  const inspected = open ?? linked;
  function close() {
    setOpen(null);
    if (params.has("event")) setParams({}, { replace: true });
  }
  function clear() { setAction(""); setActorId(""); setSeverity(""); setFrom(""); setTo(""); }

  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title="Audit Logs & 3D Chain" actions={mayExport && <ExportButton filters={filters} disabled={backwards} />}>
        Every event carries the hash of the one before it, so a change anywhere breaks the chain.
      </PageHeader>
      <ChainPanel selected={inspected?.sequence ?? null} onSelect={setOpen} />

      <section aria-label="Event stream" className="space-y-5">
        <SummaryCards label="Kind of event" active={category} onSelect={setCategory}
          cards={CATEGORIES.map(({ id, label, test }) => ({ id, label, value: data ? loaded.filter(test).length : "…" }))} />
        <p className="text-caption text-muted">{data ? `The cards count the ${count(loaded.length, "event")} loaded so far, newest first.` : "Loading the newest events."}</p>
        <div className="flex flex-wrap items-center gap-2.5" role="group" aria-label="Filters">
          <FilterChip label="Action" value={action} shown={actionLabel(action)} onClear={() => setAction("")}>
            <select aria-label="Action" className={chipControl} value={action} onChange={(e) => setAction(e.target.value)}>
              <option value="">Any action</option>{ACTION_NAMES.map((name) => <option key={name} value={name}>{actionLabel(name)}</option>)}
            </select>
          </FilterChip>
          <FilterChip label="Actor" value={actorId} shown={members.find((member) => member.userId === actorId)?.name} onClear={() => setActorId("")}>
            <select aria-label="Actor" className={chipControl} value={actorId} onChange={(e) => setActorId(e.target.value)}>
              <option value="">Anyone</option>{members.map((member) => <option key={member.userId} value={member.userId}>{member.name} ({member.email})</option>)}
            </select>
          </FilterChip>
          <FilterChip label="Severity" value={severity} onClear={() => setSeverity("")}>
            <select aria-label="Severity" className={chipControl} value={severity} onChange={(e) => setSeverity(e.target.value as Severity | "")}>
              <option value="">Any severity</option><option value="info">Info</option><option value="warning">Warning</option><option value="critical">Critical</option>
            </select>
          </FilterChip>
          <FilterChip label="From" value={from} onClear={() => setFrom("")}><DateInput label="From" value={from} onChange={setFrom} /></FilterChip>
          <FilterChip label="To" value={to} onClear={() => setTo("")}><DateInput label="To" value={to} onChange={setTo} /></FilterChip>
          {filtered && <Button look="ghost" onClick={clear}>Clear filters</Button>}
        </div>
        {backwards && <ErrorNote>“From” must not be after “To”.</ErrorNote>}

        {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : (
          <div className="panel overflow-hidden">
            {!data ? <SkeletonRows rows={8} /> : shown.length > 0
              ? <EventList events={shown} selected={inspected?.sequence ?? null} onOpen={setOpen} />
              : !isFetchingNextPage && <Empty title="No events match" action={(filtered || category !== "all") && <Button onClick={() => { clear(); setCategory("all"); }}>Show all events</Button>}>
                  {hasNextPage ? "Older events may match. Load more to look further back." : "Try other filters or a longer date range."}</Empty>}
            {data && (hasNextPage || isFetchingNextPage) && (
              <div className="flex flex-col items-center gap-2 border-t border-line p-3"><Button onClick={() => void fetchNextPage()} busy={isFetchingNextPage}>Load older events</Button><ErrorNote error={error} /></div>
            )}
          </div>
        )}
      </section>
      {inspected && <EventInspector event={inspected} company={company?.name ?? ""} onClose={close} />}
    </div>
  );
}

const DateInput = ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) => (
  <input type="date" aria-label={label} className={chipControl} value={value} onChange={(event) => onChange(event.target.value)}
    onClick={(event) => { try { event.currentTarget.showPicker(); } catch { /* Not every browser has it. The field still takes typing. */ } }} />
);

function ChainPanel({ selected, onSelect }: { selected: number | null; onSelect: (event: AuditEvent) => void }) {
  const wide = useWide();
  const roomy = useMediaQuery("(min-width: 1280px)");
  const { data: events, error: loadError, refetch } = useLatestEvents(10);
  const genesis = useGenesis().data;
  const { check, pending, error, run, ms, id } = useVerify();
  const result = check ? explain(check.result) : null;
  const room = roomy ? 10 : 7;
  // The ledger starts at event 1. What lies between it and the rest is drawn as one gap.
  const latest = (events ?? []).slice(0, room);
  const opening = genesis && latest.length > 0 && latest.at(-1)!.sequence > 1 ? [genesis] : [];
  const newest = latest.slice(0, room - opening.length).toReversed();
  // A break is usually older than the newest events, so the chain moves to where it is.
  const brokenAt = check && !check.result.valid ? check.result.brokenAtSequence : null;
  const hidden = brokenAt !== null && newest.length > 0 && brokenAt < newest[0]!.sequence;
  const around = useEventsAround(hidden ? brokenAt : null).data?.toReversed() ?? [];
  const shown = hidden && around.length > 0 ? windowAround(around, brokenAt, room - opening.length) : newest;
  const drawn = shown[0]?.sequence === 1 ? shown : [...opening, ...shown];
  const blocks = drawn.map((event, i) => ({ event, state: blockState(event, check?.result), gap: i === 0 ? 0 : event.sequence - drawn[i - 1]!.sequence - 1 }));
  // A deleted event has no block of its own. The one after the gap shows the break.
  const afterGap = brokenAt !== null && !blocks.some((block) => block.state === "broken") ? blocks.find(({ event }) => event.sequence > brokenAt) : undefined;
  if (afterGap && hidden === (shown !== newest)) afterGap.state = "broken";
  const Drawing = wide ? Chain : FlatChain;
  if (loadError && !events) return <ErrorPanel error={loadError} onRetry={() => void refetch()} />;
  return (
    <section aria-label="Hash chain" className="panel overflow-hidden">
      <div data-theme="dark" className="vault h-[132px] overflow-hidden rounded-t-[17px] md:h-[260px] 2xl:h-[300px]">
        {events ? <Drawing {...{ blocks, selected, onSelect }} checking={pending} run={id} /> : <div className="skeleton absolute inset-4" />}
      </div>
      <p className="text-caption border-t border-line px-6 py-3 text-muted" aria-live="off">
        {blocks.length > 0 ? caption(shown, shown !== newest, check?.result.valid ? check.result.verifiedCount : null) : "…"}
      </p>
      <div className="flex flex-col gap-5 border-t border-line p-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-4" aria-live="polite">
          {pending ? <Orb size={40} /> : result && result.tone !== "gold" && <LottieIndicator state={result.tone === "threat" ? "locked" : "verified"} size={26} />}
          <div className="min-w-0">
            <h2 className={`text-section ${result?.tone === "threat" && !pending ? "text-threat" : ""}`}>{pending ? "Checking every event" : result?.title ?? "Not checked yet"}</h2>
            <p className="max-w-[80ch] text-cell text-muted">{pending ? "The server recomputes each hash and compares the log with its anchor." : result?.detail ?? "Run a check to recompute every hash from the first event."}</p>
            {check && !pending && !check.result.valid && check.result.expectedHash && (
              <p className="data mt-1 text-muted [overflow-wrap:anywhere]">Expected {shortHash(check.result.expectedHash)}, found {check.result.actualHash ? shortHash(check.result.actualHash) : "nothing"}</p>
            )}
            <ErrorNote error={error} className="mt-1" />
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <span className="data text-muted">{ms !== null ? <Rolling key={id} value={ms} unit=" ms" /> : check ? formatAgo(check.checkedAt) : ""}</span>
          <AnchorButton />
          <Button look="primary" onClick={run} busy={pending}>Verify Live Chain</Button>
        </div>
      </div>
    </section>
  );
}

/** Up to `room` events, oldest first, with the broken one near the middle. */
function windowAround(events: AuditEvent[], sequence: number, room: number) {
  const at = events.findIndex((event) => event.sequence >= sequence);
  const start = Math.max(0, Math.min((at < 0 ? events.length : at) - Math.floor(room / 2) + 1, events.length - room));
  return events.slice(start, start + room);
}

function caption(shown: AuditEvent[], moved: boolean, checked: number | null): ReactNode {
  const last = shown.at(-1)!.sequence;
  if (moved) return `Events ${shown[0]!.sequence} to ${last}, where the chain broke. Select one to inspect it.`;
  // A check is written to the log after it has finished, so it cannot have covered itself.
  if (checked !== null && last > checked) return `Events up to ${checked.toLocaleString("en")} were checked. The gold ones came after, starting with the record of the check.`;
  return `Newest event: ${last.toLocaleString("en")}. Select a block to inspect it.`;
}

function AnchorButton() {
  const anchor = useAnchor();
  return (
    <span className="flex flex-col items-end gap-1">
      <Button onClick={() => anchor.mutate(undefined)} busy={anchor.isPending} title="Copy the newest hash to the external store now">{anchor.data ? `Anchored at ${anchor.data.sequence}` : "Anchor now"}</Button>
      <ErrorNote error={anchor.error} />
    </span>
  );
}

function ExportButton({ filters, disabled }: { filters: AuditFilters; disabled: boolean }) {
  const { api, path } = useCompany();
  const [state, setState] = useState<{ busy: boolean; error: unknown; done: string }>({ busy: false, error: null, done: "" });
  async function save(format: "json" | "csv") {
    setState({ busy: true, error: null, done: "" });
    try {
      const body = { ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), format };
      const response = await api.download(`${path}/audit-events/export`, { method: "POST", body, stepUp: true });
      const file = await response.blob(); // Fails if the download breaks off, so a cut file is never saved.
      const url = URL.createObjectURL(file);
      const link = Object.assign(document.createElement("a"), { href: url, download: `audit-log-${new Date().toISOString().slice(0, 10)}.${format}` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setState({ busy: false, error: null, done: `Exported ${count(Number(response.headers.get("X-Event-Count")), "event")}.` });
    } catch (error) {
      setState({ busy: false, error, done: "" });
    }
  }
  return (
    <div className="flex flex-col gap-1 sm:items-end">
      {state.busy || disabled ? <Button busy={state.busy} disabled>Export</Button> : (
        <Menu label="Export" triggerClass={buttonStyle()} trigger={<><Download className="size-4" aria-hidden />Export</>}
          items={[{ label: "JSON, with the chosen filters", onSelect: () => void save("json") }, { label: "CSV, with the chosen filters", onSelect: () => void save("csv") }]} />
      )}
      <ErrorNote error={state.error} />
      {state.done && <p role="status" className="text-caption text-muted">{state.done}</p>}
    </div>
  );
}
