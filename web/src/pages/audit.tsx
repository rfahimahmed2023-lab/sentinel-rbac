import { ChevronDown, Download, FlaskConical, RotateCcw, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  useActiveCompany, useAnchor, useAuditEvents, useCompany, useEventsAround, useGenesis, useLatestEvents, useMembers, usePermissions,
} from "../api/context";
import type { AuditEvent, AuditFilters, Severity, Verification } from "../api/types";
import { LottieIndicator } from "../brand/lottie-indicator";
import { ACTION_NAMES, actionLabel, CATEGORIES, type Category, count, formatAgo, isAlert, isError, shortHash } from "../lib/format";
import { useMediaQuery, usePageTitle, useWide } from "../lib/hooks";
import { useFlat } from "../lib/motion";
import { cue } from "../lib/sound";
import { briefly, simulateTamper, type TamperReport } from "../lib/tamper";
import { blockState, explain, useVerify } from "../shell/verify";
import { Chain, type ChainBlock, FlatChain, SWEEP_STEP } from "../three/chain";
import { Accent, chipControl, FilterChip, PageHeader, Rolling, Segments } from "../ui/bits";
import { Button } from "../ui/button";
import { Orb } from "../ui/orb";
import { Empty, ErrorNote, ErrorPanel, NoAccess, SkeletonRows } from "../ui/states";
import { EventInspector, EventList } from "./audit-list";

/** A day in the reader's time zone, as the moment it starts. */
const startOfDay = (day: string, plus = 0) => {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date! + plus).toISOString();
};

const TITLE = <>Audit <Accent>Chain.</Accent></>;
const ID = /^[0-9a-f-]{36}$/i;

export function AuditPage() {
  usePageTitle("Audit logs");
  const permissions = usePermissions();
  if (permissions && !permissions.has("audit.read")) return <><PageHeader title={TITLE} /><div className="mt-6"><NoAccess what="the audit log" /></div></>;
  return <AuditLog mayExport={permissions?.has("audit.export") ?? false} />;
}

function AuditLog({ mayExport }: { mayExport: boolean }) {
  const company = useActiveCompany();
  const [params, setParams] = useSearchParams();
  const [category, setCategory] = useState<Category>("all");
  const [action, setAction] = useState("");
  const [severity, setSeverity] = useState<Severity | "">("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<AuditEvent | null>(null);
  const [forged, setForged] = useState<(TamperReport & { run: string; shown: boolean }) | null>(null);
  const members = useMembers().data?.members ?? [];
  const check = useVerify().check;
  const chain = useRef<HTMLDivElement>(null);
  // The person is part of the address, so the search bar can link to one person's trail.
  const actor = params.get("actor") ?? "";
  const actorId = ID.test(actor) ? actor : "";
  const setActorId = (id: string) => setParams((now) => { if (id) now.set("actor", id); else now.delete("actor"); return now; }, { replace: true });

  const filters: AuditFilters = {
    action: action || undefined, actorId: actorId || undefined, severity: severity || undefined,
    from: from ? startOfDay(from) : undefined, to: to ? startOfDay(to, 1) : undefined,
  };
  const filtered = Object.values(filters).some(Boolean);
  const backwards = Boolean(from && to && from > to);
  const { data, error, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useAuditEvents(backwards ? {} : filters);
  const loaded = data?.pages.flatMap((page) => page.events) ?? [];
  const shown = loaded.filter(CATEGORIES.find(({ id }) => id === category)!.test);

  // The API filters by exact action only, so the tabs filter what is loaded and fetch on until a screenful is found.
  const pages = data?.pages.length ?? 0;
  useEffect(() => {
    if (category !== "all" && shown.length < 20 && hasNextPage && !isFetchingNextPage && pages < 6) void fetchNextPage();
  }, [category, shown.length, hasNextPage, isFetchingNextPage, pages, fetchNextPage]);

  // A link from the overview or the search names an event, which can be older than the loaded page.
  const named = Number(params.get("event"));
  const wanted = Number.isSafeInteger(named) && named > 0 ? named : null;
  const listed = loaded.find((event) => event.sequence === wanted);
  const around = useEventsAround(data && wanted && !listed ? wanted : null).data;
  const linked = wanted ? listed ?? around?.find((event) => event.sequence === wanted) : undefined;
  const inspected = open ?? linked;
  const found = linked?.sequence;
  // An alert can name an event while the page is open and scrolled down to the list.
  useEffect(() => {
    if (found === undefined) return;
    setOpen(null);
    chain.current?.scrollIntoView?.({ block: "center" });
  }, [found]);
  function close() {
    setOpen(null);
    if (params.has("event")) setParams((now) => { now.delete("event"); return now; }, { replace: true });
  }
  /** Shows the row's core above, moved forward, beside the proof. */
  function openRow(event: AuditEvent) {
    chain.current?.scrollIntoView?.({ block: "center" });
    setOpen(event);
  }
  function clear() { setAction(""); setActorId(""); setSeverity(""); setFrom(""); setTo(""); }
  const alerts = loaded.filter(isAlert).length;
  const active = Object.values(filters).filter(Boolean).length;

  return (
    <div className="space-y-8 md:space-y-10">
      <PageHeader title={TITLE}>{data ? summary(check?.result, loaded.filter(isError).length, loaded.length, hasNextPage) : "Loading the newest events."}</PageHeader>
      <div ref={chain} className="scroll-mt-24"><ChainPanel selected={inspected?.sequence ?? null} onSelect={setOpen} forged={forged} setForged={setForged} /></div>

      <section aria-label="Event stream" className="space-y-5">
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <Segments label="Kind of event" value={category} onChange={setCategory}
            options={CATEGORIES.map(({ id, label }) => ({ id, label: id === "alerts" && data ? `${label} (${alerts})` : label }))} />
          <div className="flex flex-wrap items-center gap-2.5">
            <Filters active={active} onClear={clear} more={mayExport && !backwards && <ExportButton filters={filters} format="json" />}>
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
            </Filters>
            {mayExport && <ExportButton filters={filters} format="csv" disabled={backwards} />}
          </div>
        </div>
        {backwards && <ErrorNote>“From” must not be after “To”.</ErrorNote>}

        {error && !data ? <ErrorPanel error={error} onRetry={() => void refetch()} /> : (
          <div className="panel overflow-hidden">
            {!data ? <SkeletonRows rows={8} /> : shown.length > 0
              ? <EventList events={shown} selected={inspected?.sequence ?? null} onOpen={openRow} check={check?.result} />
              : !isFetchingNextPage && <Empty title="No events match" action={(filtered || category !== "all") && <Button onClick={() => { clear(); setCategory("all"); }}>Show all events</Button>}>
                  {hasNextPage ? "Older events may match. Load more to look further back." : "Try other filters or a longer date range."}</Empty>}
            {data && (hasNextPage || isFetchingNextPage) && (
              <div className="flex flex-col items-center gap-2 border-t border-line p-3"><Button onClick={() => void fetchNextPage()} busy={isFetchingNextPage}>Load older events</Button><ErrorNote error={error} /></div>
            )}
          </div>
        )}
      </section>
      {inspected && <EventInspector event={inspected} company={company?.name ?? ""} onClose={close} tamper={forged?.shown ? forged : null} verification={check?.result} />}
    </div>
  );
}

/** The line under the title. It counts only what a check has really covered, and says where the errors were counted. */
function summary(result: Verification | undefined, errors: number, loaded: number, more: boolean): string {
  const checked = !result ? "Not verified yet" : result.valid ? `${result.verifiedCount.toLocaleString("en")} verified events` : result.brokenAtSequence ? `Chain broken at #${result.brokenAtSequence}` : "Chain not proven";
  return `${checked} · ${count(errors, "error")} detected${more ? ` in the newest ${loaded}` : ""}`;
}

/** The filters that are not needed every day. */
function Filters({ active, onClear, more, children }: { active: number; onClear: () => void; more: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // The password question of an export opens on top and belongs to this panel.
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node) && !(event.target as Element).closest?.("dialog")) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return (
    <div ref={box} onKeyDown={(event) => { if (open && event.key === "Escape") { event.stopPropagation(); setOpen(false); button.current?.focus(); } }}>
      <Button ref={button} aria-expanded={open} aria-controls="more-filters" onClick={() => setOpen(!open)}>
        <SlidersHorizontal className="size-4" aria-hidden />More filters{active > 0 && ` (${active})`}<ChevronDown className={`size-4 transition-transform duration-150 ${open ? "rotate-180" : ""}`} aria-hidden />
      </Button>
      {open && (
        <div id="more-filters" role="group" aria-label="Filters" className="dialog-in absolute inset-x-0 top-full z-30 mt-2 space-y-4 rounded-card border border-line bg-panel p-5 shadow-float sm:left-auto sm:w-[440px]">
          <div className="flex flex-wrap gap-2.5">{children}</div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
            {more || <span />}
            <Button look="ghost" onClick={onClear} disabled={active === 0}>Clear filters</Button>
          </div>
        </div>
      )}
    </div>
  );
}

const DateInput = ({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) => (
  <input type="date" aria-label={label} className={chipControl} value={value} onChange={(event) => onChange(event.target.value)}
    onClick={(event) => { try { event.currentTarget.showPicker(); } catch { /* Not every browser has it. The field still takes typing. */ } }} />
);

type ForgedRun = TamperReport & { run: string; shown: boolean };

function ChainPanel({ selected, onSelect, forged, setForged }: { selected: number | null; onSelect: (event: AuditEvent) => void; forged: ForgedRun | null; setForged: (next: ForgedRun | null) => void }) {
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
  // It also moves to an event that was opened from the list.
  const older = (sequence: number | null) => sequence !== null && newest.length > 0 && sequence < newest[0]!.sequence;
  const centre = older(selected) && selected !== genesis?.sequence ? selected : older(brokenAt) ? brokenAt : null;
  const around = useEventsAround(centre).data?.toReversed() ?? [];
  const shown = centre !== null && around.length > 0 ? windowAround(around, centre, room - opening.length) : newest;
  const drawn = shown[0]?.sequence === 1 ? shown : [...opening, ...shown];
  const blocks: ChainBlock[] = drawn.map((event, i) => ({ event, state: blockState(event, check?.result), gap: i === 0 ? 0 : event.sequence - drawn[i - 1]!.sequence - 1 }));
  // A deleted event has no block of its own. The one after the gap shows the break.
  const afterGap = brokenAt !== null && !blocks.some((block) => block.state === "broken") ? blocks.find(({ event }) => event.sequence > brokenAt) : undefined;
  if (afterGap && (centre === null || centre === brokenAt) && older(brokenAt) === (shown !== newest)) afterGap.state = "broken";

  // The simulation colours the drawing only. The result of the last real check stays as it is.
  const { flat } = useFlat();
  const [failed, setFailed] = useState<unknown>(null);
  const simulating = forged !== null && blocks.some(({ event }) => event.sequence === forged.caughtAt);
  if (simulating) for (const block of blocks) block.state = block.event.sequence < forged.caughtAt ? "verified" : block.event.sequence === forged.caughtAt ? "broken" : "suspect";
  useEffect(() => {
    if (!forged || forged.shown) return;
    const wave = flat ? 0 : (blocks.findIndex(({ event }) => event.sequence === forged.caughtAt) + 1) * SWEEP_STEP * 1000 + 150;
    const timer = setTimeout(() => { setForged({ ...forged, shown: true }); cue("deny"); }, wave);
    return () => clearTimeout(timer);
  }, [forged, flat]); // eslint-disable-line -- the drawing does not change while the wave runs
  async function forge() {
    setFailed(null);
    const events = blocks.map(({ event }) => event);
    const target = events.find((event) => event.sequence === selected) ?? events[Math.floor(events.length * 0.55)]!;
    try {
      const report = await simulateTamper(events, target.sequence);
      setForged({ ...report, run: `simulation-${Date.now()}`, shown: false });
    } catch (error) { setFailed(error); }
  }
  const Drawing = wide ? Chain : FlatChain;
  if (loadError && !events) return <ErrorPanel error={loadError} onRetry={() => void refetch()} />;
  return (
    <section aria-label="Hash chain" className="panel overflow-hidden">
      <div className="studio relative h-[176px] overflow-hidden rounded-t-[17px] md:h-[300px] 2xl:h-[360px]">
        {events ? <Drawing {...{ blocks, selected, onSelect }} checking={pending} run={simulating ? forged.run : id} /> : <div className="skeleton absolute inset-4" />}
      </div>
      <p className="text-caption border-t border-line px-6 py-3 text-muted" aria-live="off">
        {blocks.length > 0 ? simulating ? "Simulation on a copy in this browser. The log on the server was not touched." : caption(shown, shown !== newest, centre === brokenAt, check?.result.valid ? check.result.verifiedCount : null) : "…"}
      </p>
      <div className="flex flex-col gap-5 border-t border-line p-6 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-4" aria-live="polite">
          {pending ? <Orb size={40} /> : simulating ? forged.shown && <LottieIndicator state="locked" size={26} /> : result && result.tone !== "gold" && <LottieIndicator state={result.tone === "threat" ? "locked" : "verified"} size={26} />}
          <div className="min-w-0">
            {simulating && !pending ? (
              <>
                <h2 className={`text-section ${forged.shown ? "text-threat" : ""}`}>{forged.shown ? <>Tamper detected: Hash mismatch caught at #{forged.caughtAt} in {briefly(forged.ms)}</> : "Simulating a forged event"}</h2>
                <p className="max-w-[80ch] text-cell text-muted">In this browser simulation, Event #{forged.caughtAt}’s <strong className="font-semibold text-ink">{forged.field}</strong> was secretly changed from <strong className="font-semibold text-ink capitalize">{forged.originalValue}</strong> to <strong className="font-semibold text-threat capitalize">{forged.forgedValue}</strong>, breaking its SHA-256 fingerprint. Select Event #{forged.caughtAt} to inspect what changed. {result ? `The real chain: ${result.title.toLowerCase()}.` : "The real chain has not been checked yet."}</p>
              </>
            ) : (
              <>
                <h2 className={`text-section ${result?.tone === "threat" && !pending ? "text-threat" : ""}`}>{pending ? "Checking every event" : result?.title ?? "Not checked yet"}</h2>
                <p className="max-w-[80ch] text-cell text-muted">{pending ? "The server recomputes each hash and compares the log with its anchor." : result?.detail ?? "Run a check to recompute every hash from the first event."}</p>
                {check && !pending && !check.result.valid && check.result.expectedHash && (
                  <p className="data mt-1 text-muted [overflow-wrap:anywhere]">Expected {shortHash(check.result.expectedHash)}, found {check.result.actualHash ? shortHash(check.result.actualHash) : "nothing"}</p>
                )}
              </>
            )}
            <ErrorNote error={error ?? failed} className="mt-1" />
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <span className="data text-muted">{simulating ? "" : ms !== null ? <Rolling key={id} value={ms} unit=" ms" /> : check ? formatAgo(check.checkedAt) : ""}</span>
          <AnchorButton />
          {simulating
            ? <Button onClick={() => { setForged(null); cue("verify"); }}><RotateCcw className="size-4" aria-hidden />Restore Intact Chain</Button>
            // A real break is never painted over by a pretend one.
            : <Button onClick={() => void forge()} disabled={pending || brokenAt !== null || blocks.length < 2}><FlaskConical className="size-4" aria-hidden />Simulate Tamper</Button>}
          <Button look="primary" onClick={() => { setForged(null); run(); }} busy={pending}>Verify Chain</Button>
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

function caption(shown: AuditEvent[], moved: boolean, broke: boolean, checked: number | null): ReactNode {
  const last = shown.at(-1)!.sequence;
  if (moved) return `Events ${shown[0]!.sequence} to ${last}${broke ? ", where the chain broke" : ""}. Select one to inspect it.`;
  // A check is written to the log after it has finished, so it cannot have covered itself.
  if (checked !== null && last > checked) return `Events up to ${checked.toLocaleString("en")} were checked. The gold ones came after, starting with the record of the check.`;
  return `Newest event: ${last.toLocaleString("en")}. Select a core to inspect it.`;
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

function ExportButton({ filters, format, disabled = false }: { filters: AuditFilters; format: "json" | "csv"; disabled?: boolean }) {
  const { api, path } = useCompany();
  const [state, setState] = useState<{ busy: boolean; error: unknown; done: string }>({ busy: false, error: null, done: "" });
  async function save() {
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
      <Button look={format === "csv" ? "primary" : "secondary"} busy={state.busy} disabled={disabled} onClick={() => void save()}><Download className="size-4" aria-hidden />Export {format.toUpperCase()}</Button>
      <ErrorNote error={state.error} />
      {state.done && <p role="status" className="text-caption text-muted">{state.done}</p>}
    </div>
  );
}
