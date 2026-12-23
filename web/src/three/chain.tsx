import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import type { AuditEvent } from "../api/types";
import { actionLabel, count } from "../lib/format";
import { with2dFallback } from "./lazy";

export type BlockState = "plain" | "verified" | "broken" | "suspect";
export interface ChainBlock {
  event: AuditEvent;
  state: BlockState;
  /** Events between the block before and this one that are not drawn. */
  gap: number;
}
export interface ChainProps {
  /** Oldest first, so the ledger reads from left to right. */
  blocks: ChainBlock[];
  checking: boolean;
  /** Names the check to play. Each new value sends the light down the ledger again. Null shows the result without a sweep. */
  run: string | null;
  selected: number | null;
  onSelect: (event: AuditEvent) => void;
}

export const BLOCK_COLOR: Record<BlockState, string> = { plain: "#C89B4B", verified: "#10B981", broken: "#EF4444", suspect: "#7F8794" };
/** The light needs this many seconds for each core. */
export const SWEEP_STEP = 0.16;
/** The light stops at the first broken block. */
export const sweepEnd = (blocks: ChainBlock[]) => {
  const broken = blocks.findIndex((block) => block.state === "broken");
  return broken < 0 ? blocks.length : broken;
};

const hudText = (event: AuditEvent) => `Event #${event.sequence} • ${actionLabel(event.action)} • ${event.hash.slice(0, 6)}...${event.hash.slice(-4)}`;

/** A label that floats above one block. The drawing around it moves it, by transform. */
export const Hud = ({ box, event }: { box: RefObject<HTMLDivElement | null>; event: AuditEvent | null }) => (
  <div ref={box} aria-hidden data-testid="hud"
    className={`data pointer-events-none absolute top-0 left-0 z-10 rounded-control border border-line-strong bg-panel px-3 py-2 whitespace-nowrap text-ink transition-opacity duration-150 ${event ? "opacity-100" : "opacity-0"}`}>
    {event && hudText(event)}
  </div>
);

/** Puts the label above a point, and keeps it inside the drawing. */
export function placeHud(hud: HTMLElement, x: number, y: number) {
  const room = (hud.parentElement?.clientWidth ?? 0) - hud.offsetWidth - 8;
  hud.style.transform = `translate(${Math.round(Math.max(8, Math.min(room, x - hud.offsetWidth / 2)))}px, ${Math.round(Math.max(6, y - hud.offsetHeight - 10))}px)`;
}

export const coreName = (event: AuditEvent, state: BlockState) => `Event #${event.sequence} ${event.hash.slice(0, 8)}, ${state === "plain" ? "not checked" : state}`;
const STATE_INK: Record<BlockState, string> = { plain: "text-ink", verified: "text-verified", broken: "text-threat", suspect: "text-muted" };
/** What stands beneath each core. */
export const CoreLabel = ({ event, state }: { event: AuditEvent; state: BlockState }) => (
  <span className="data block leading-tight whitespace-nowrap"><span className={`block font-semibold ${STATE_INK[state]}`}>#{event.sequence}</span>{" "}<span className="block font-medium text-muted">{event.hash.slice(0, 8)}</span></span>
);

/** One vault core as a drawing: glass, two rings and a gold heart. In a broken one the rings are knocked off their axes. */
function FlatCore({ state }: { state: BlockState }) {
  const id = useId();
  const broken = state === "broken";
  const color = BLOCK_COLOR[state];
  return (
    <svg viewBox="-34 -34 68 68" className="absolute inset-0 size-full overflow-visible" fill="none" aria-hidden>
      <defs>
        <radialGradient id={`${id}glass`} cx="0.35" cy="0.3" r="0.8"><stop stopColor="#fff" stopOpacity="0.75" /><stop offset="0.55" stopColor={state === "plain" ? "#BFD3F2" : color} stopOpacity="0.2" /><stop offset="1" stopColor={state === "plain" ? "#8FA8CF" : color} stopOpacity="0.5" /></radialGradient>
        <radialGradient id={`${id}heart`} cx="0.35" cy="0.3" r="0.8"><stop stopColor={broken ? "#FFE0DC" : state === "suspect" ? "#E5E8EE" : "#FFF3D6"} /><stop offset="0.5" stopColor={state === "verified" ? BLOCK_COLOR.plain : color} /><stop offset="1" stopColor={state === "plain" || state === "verified" ? "#7A5518" : color} /></radialGradient>
        <linearGradient id={`${id}steel`} x2="1" y2="1"><stop stopColor="#E4E7ED" /><stop offset="0.5" stopColor="#7C8494" /><stop offset="1" stopColor="#C5CAD4" /></linearGradient>
        <linearGradient id={`${id}gold`} x2="1" y2="1"><stop stopColor="#F2D59B" /><stop offset="0.5" stopColor="#A8782C" /><stop offset="1" stopColor="#E5B45C" /></linearGradient>
      </defs>
      <ellipse rx="31" ry={broken ? 9 : 13} transform={`rotate(${broken ? 48 : -24})`} stroke={broken ? color : `url(#${id}gold)`} strokeWidth="3" />
      {broken
        ? <path d="M-3 -21A21 21 0 0 1 18 -11L2 -2ZM21 -5A21 21 0 0 1 14 17L5 3ZM8 21A21 21 0 0 1 -14 16L-1 5ZM-19 11A21 21 0 0 1 -11 -19L-5 -1Z" fill={`url(#${id}glass)`} stroke={color} strokeWidth="1" />
        : <circle r="20" fill={`url(#${id}glass)`} stroke={state === "plain" ? "#9FB2D2" : color} strokeWidth="0.8" />}
      <circle r="9.5" fill={`url(#${id}heart)`} />
      <ellipse rx="25" ry={broken ? 7 : 10} transform={`rotate(${broken ? -74 : 38})`} stroke={`url(#${id}steel)`} strokeWidth="2.6" />
    </svg>
  );
}

/** Cyan at the oldest, champagne at the newest, and grey after a break. */
const thread = (i: number, all: number, state: BlockState) => (state === "suspect" ? BLOCK_COLOR.suspect : `color-mix(in srgb, #C89B4B ${Math.round((i / Math.max(1, all - 1)) * 100)}%, #16B8CC)`);

/** The same cores as drawings, for phones, reduced motion and browsers without 3D. */
export function FlatChain({ blocks, checking, run, selected, onSelect }: ChainProps) {
  const hud = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [near, setNear] = useState<AuditEvent | null>(null);
  const end = sweepEnd(blocks);
  const focused = blocks.some(({ event }) => event.sequence === selected);
  // On a phone the row is wider than the screen, so a break is brought into view.
  useLayoutEffect(() => {
    const row = list.current!;
    const broken = row.children[end] as HTMLElement | undefined;
    row.scrollLeft = broken ? broken.offsetLeft + broken.offsetWidth - row.clientWidth / 2 - 30 : 0;
  }, [end, blocks.length, run]);
  // Blocks after a break lose their light when the sweep stops there.
  const delay = (i: number) => (run ? `${Math.min(i, end) * SWEEP_STEP}s` : "0s");

  function point(event: AuditEvent, target: HTMLElement) {
    setNear(event);
    const [a, b] = [target.getBoundingClientRect(), box.current!.getBoundingClientRect()];
    // After the text has changed, so that its width is known.
    requestAnimationFrame(() => { if (hud.current) placeHud(hud.current, a.left - b.left + a.width / 2, a.top - b.top); });
  }
  return (
    <div ref={box} className="absolute inset-0" data-live>
      <ol ref={list} className="absolute inset-0 flex items-center justify-center-safe overflow-x-auto overscroll-x-contain px-4" aria-label="Ledger, oldest first" onScroll={() => setNear(null)}>
        {blocks.map(({ event, state, gap }, i) => (
          <li key={event.id} className="flex shrink-0 items-center">
            {i > 0 && (
              <span className={`relative mb-11 flex h-0.5 items-center justify-center ${gap ? "w-24" : "w-6"}`}>
                <span className="absolute inset-0" style={{ background: thread(i, blocks.length, state) }} />
                <span className="absolute inset-0 overflow-x-clip"><span className="packet" style={{ background: "#fff", animationDelay: `${i * 0.22}s` }} /></span>
                {gap > 0 && <span className="data relative rounded-full border border-line bg-panel px-2 whitespace-nowrap text-muted"><span aria-hidden>+{gap.toLocaleString("en")}</span><span className="sr-only">{count(gap, "event")} in between</span></span>}
              </span>
            )}
            <button type="button" onClick={() => onSelect(event)} onFocus={(e) => point(event, e.currentTarget)} onBlur={() => setNear(null)}
              onMouseEnter={(e) => point(event, e.currentTarget)} onMouseLeave={() => setNear(null)}
              aria-label={coreName(event, state)} data-state={state}
              className={`flex w-[78px] flex-col items-center gap-2 rounded-control transition-[opacity,transform] duration-200 hover:-translate-y-0.5 ${checking ? "opacity-70" : focused && selected !== event.sequence ? "opacity-55" : ""}`}>
              <span className={`relative block size-[62px] transition-transform duration-300 ${selected === event.sequence ? "scale-115" : ""}`}>
                <span className={`absolute inset-0 ${state === "plain" ? "" : "block-out"}`} style={{ animationDelay: delay(i) }}><FlatCore state="plain" /></span>
                {/* The result lies on top and fades in as the light arrives. A new run plays it again. */}
                {state !== "plain" && <span key={run} className={`absolute inset-0 ${state === "broken" ? "block-break" : "block-light"}`} style={{ animationDelay: delay(i) }}><FlatCore state={state} /></span>}
              </span>
              <CoreLabel event={event} state={state} />
            </button>
          </li>
        ))}
      </ol>
      <Hud box={hud} event={near} />
    </div>
  );
}

export const Chain = with2dFallback(() => import("./chain-scene"), FlatChain);
