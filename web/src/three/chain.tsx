import { type RefObject, useLayoutEffect, useRef, useState } from "react";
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

export const BLOCK_COLOR: Record<BlockState, string> = { plain: "#C8A96A", verified: "#10B981", broken: "#EF4444", suspect: "#7F8794" };
/** The light needs this long for each block. */
export const SWEEP_STEP = 0.12;
/** The light stops at the first broken block. */
export const sweepEnd = (blocks: ChainBlock[]) => {
  const broken = blocks.findIndex((block) => block.state === "broken");
  return broken < 0 ? blocks.length : broken;
};

const hudText = (event: AuditEvent) => `Event #${event.sequence} • ${actionLabel(event.action)} • ${event.hash.slice(0, 6)}...${event.hash.slice(-4)}`;

/** A label that floats above one block. The drawing around it moves it, by transform. */
export const Hud = ({ box, event }: { box: RefObject<HTMLDivElement | null>; event: AuditEvent | null }) => (
  <div ref={box} aria-hidden data-testid="hud"
    className={`data pointer-events-none absolute top-0 left-0 z-10 rounded-control border border-line-strong bg-canvas px-3 py-2 whitespace-nowrap text-ink transition-opacity duration-150 ${event ? "opacity-100" : "opacity-0"}`}>
    {event && hudText(event)}
  </div>
);

/** Puts the label above a point, and keeps it inside the drawing. */
export function placeHud(hud: HTMLElement, x: number, y: number) {
  const room = (hud.parentElement?.clientWidth ?? 0) - hud.offsetWidth - 8;
  hud.style.transform = `translate(${Math.round(Math.max(8, Math.min(room, x - hud.offsetWidth / 2)))}px, ${Math.round(Math.max(6, y - hud.offsetHeight - 10))}px)`;
}

const HEX = "M30 3 L55 17.5 V46.5 L30 61 L5 46.5 V17.5Z";
const HEX_INSIDE = "M30 10 L49 21 V43 L30 54 L11 43 V21Z";

/** The ledger as flat hexagons. Buttons, so it also works with a keyboard. */
export function FlatChain({ blocks, checking, run, selected, onSelect }: ChainProps) {
  const hud = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [near, setNear] = useState<AuditEvent | null>(null);
  const end = sweepEnd(blocks);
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
              <span className={`relative flex h-px items-center justify-center ${gap ? "w-24" : "w-5"}`}>
                <span className="absolute inset-0 opacity-50" style={{ background: BLOCK_COLOR[state] }} />
                <span className="absolute inset-0 overflow-x-clip"><span className="packet" style={{ background: BLOCK_COLOR[state === "suspect" ? "suspect" : "plain"], animationDelay: `${i * 0.22}s` }} /></span>
                {gap > 0 && <span className="data relative rounded-control bg-[#141727] px-1.5 whitespace-nowrap text-faint"><span aria-hidden>+{gap.toLocaleString("en")}</span><span className="sr-only">{count(gap, "event")} in between</span></span>}
              </span>
            )}
            <button type="button" onClick={() => onSelect(event)} onFocus={(e) => point(event, e.currentTarget)} onBlur={() => setNear(null)}
              onMouseEnter={(e) => point(event, e.currentTarget)} onMouseLeave={() => setNear(null)}
              aria-label={`Event ${event.sequence}, ${state === "plain" ? "not checked" : state}`} data-state={state}
              className={`group relative h-16 w-[60px] transition-transform duration-150 hover:-translate-y-1 ${checking ? "opacity-70" : ""}`}>
              <svg viewBox="0 0 60 64" className="absolute inset-0" fill="none" aria-hidden>
                <path d={HEX} className="fill-canvas group-hover:fill-hover" stroke={selected === event.sequence ? "#C8A96A" : BLOCK_COLOR.plain} strokeWidth="1.2" />
                <path d={HEX_INSIDE} stroke={BLOCK_COLOR.plain} strokeWidth="0.8" opacity="0.8" />
                {/* The result lies on top and fades in as the light arrives. A new run plays it again. */}
                {state !== "plain" && (
                  <g key={run} className={state === "broken" ? "block-break" : "block-light"} style={{ animationDelay: delay(i) }}>
                    <path d={HEX} stroke={BLOCK_COLOR[state]} strokeWidth="1.4" /><path d={HEX_INSIDE} className="fill-canvas" stroke={BLOCK_COLOR[state]} strokeWidth="0.8" />
                  </g>
                )}
              </svg>
              <span className="data relative">{event.sequence}</span>
            </button>
          </li>
        ))}
      </ol>
      <Hud box={hud} event={near} />
    </div>
  );
}

export const Chain = with2dFallback(() => import("./chain-scene"), FlatChain);
