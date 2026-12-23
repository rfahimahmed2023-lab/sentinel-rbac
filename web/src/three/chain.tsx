import type { AuditEvent } from "../api/types";
import { with2dFallback } from "./lazy";

export type BlockState = "plain" | "verified" | "broken" | "suspect";
export interface ChainBlock { event: AuditEvent; state: BlockState }
export interface ChainProps {
  /** Oldest first, so the chain reads from left to right. */
  blocks: ChainBlock[];
  checking: boolean;
  selected: number | null;
  onSelect: (event: AuditEvent) => void;
  onHover: (event: AuditEvent | null) => void;
}

export const BLOCK_COLOR: Record<BlockState, string> = { plain: "#C8A96A", verified: "#10B981", broken: "#EF4444", suspect: "#7F8794" };

/** Plain links in a row. Buttons, so the chain also works with a keyboard. */
export function FlatChain({ blocks, checking, selected, onSelect, onHover }: ChainProps) {
  return (
    <ol className="absolute inset-0 flex items-center justify-center-safe overflow-x-auto overscroll-x-contain px-4" aria-label="Newest events, oldest first">
      {blocks.map(({ event, state }, i) => (
        <li key={event.id} className="flex shrink-0 items-center">
          {i > 0 && <span className="h-px w-3" style={{ background: BLOCK_COLOR[state === "plain" ? "suspect" : state] }} />}
          <button type="button" onClick={() => onSelect(event)} onFocus={() => onHover(event)} onMouseEnter={() => onHover(event)} onMouseLeave={() => onHover(null)}
            aria-label={`Event ${event.sequence}, ${state === "plain" ? "not checked" : state}`} data-state={state}
            className={`data flex h-14 min-w-14 flex-col items-center justify-center gap-1.5 rounded-card border bg-canvas px-2 hover:bg-hover ${selected === event.sequence ? "border-gold" : "border-line-strong"} ${checking ? "opacity-60" : ""}`}>
            <span className="size-2.5 rounded-[2px]" style={{ background: BLOCK_COLOR[state] }} />{event.sequence}
          </button>
        </li>
      ))}
    </ol>
  );
}

export const Chain = with2dFallback(() => import("./chain-scene"), FlatChain);
