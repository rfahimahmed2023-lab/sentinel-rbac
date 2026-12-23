import { Check, ChevronDown, Copy, X } from "lucide-react";
import { motion } from "motion/react";
import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import type { Severity } from "../api/types";
import { useFlat } from "../lib/motion";

export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0 space-y-1">
        <h1 className="text-title">{title}</h1>
        {children && <p className="max-w-[72ch] text-muted">{children}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

const TONES = {
  neutral: "border-line text-muted", gold: "border-gold/40 text-gold", verified: "border-verified/40 text-verified", threat: "border-threat/40 text-threat",
};
export type Tone = keyof typeof TONES;
export const Badge = ({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) => (
  <span className={`inline-flex items-center gap-1.5 rounded-control border px-1.5 align-middle py-0.5 text-caption whitespace-nowrap ${TONES[tone]}`}>{children}</span>
);

/** `live` adds a slow ping, for a status that is being watched right now. */
export const Dot = ({ tone, live = false }: { tone: Tone; live?: boolean }) => (
  <span aria-hidden className={`${live ? "ping" : ""} relative inline-block size-1.5 shrink-0 rounded-full ${{ neutral: "bg-faint", gold: "bg-gold", verified: "bg-verified", threat: "bg-threat" }[tone]}`} />
);

export const SEVERITY_TONE: Record<Severity, Tone> = { info: "neutral", warning: "gold", critical: "threat" };

/** A number that rolls to its new value. Digits keep their width, so nothing around it moves. */
export function Rolling({ value, unit = "" }: { value: number; unit?: string }) {
  const { flat } = useFlat();
  const box = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  useLayoutEffect(() => {
    const write = (n: number) => { shown.current = n; box.current!.textContent = Math.round(n).toLocaleString("en") + unit; };
    const from = shown.current;
    if (flat || from === value) { write(value); return; }
    write(from);
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, Math.max(0, now - start) / ROLL_MS);
      write(from + (value - from) * (1 - (1 - t) ** 4));
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [value, unit, flat]);
  return <span ref={box} className="tabular-nums" />;
}
const ROLL_MS = 700;

/** A row of cards that both count and filter. */
export function SummaryCards<Id extends string>({ label, cards, active, onSelect }: {
  label: string; cards: { id: Id; label: string; value: ReactNode }[]; active: Id; onSelect: (id: Id) => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-2 md:auto-cols-fr md:grid-flow-col md:grid-cols-none">
      {cards.map(({ id, label, value }) => (
        <button key={id} type="button" aria-pressed={active === id} onClick={() => onSelect(id)}
          className={`spot min-h-[60px] rounded-card border px-3 py-2 text-left transition-colors duration-150 ${active === id ? "border-gold bg-panel" : "border-line bg-panel hover:border-line-strong hover:bg-hover"} ${cards.length % 2 ? "first:col-span-2 md:first:col-span-1" : ""}`}>
          <span className={`block text-cell ${active === id ? "text-gold" : "text-muted"}`}>{label}</span>
          <span className="block text-section font-semibold tabular-nums">{typeof value === "number" ? <Rolling value={value} /> : value}</span>
        </button>
      ))}
    </div>
  );
}

/** Dashed while empty, solid once set. The native picker inside works well on every device. */
export function FilterChip({ label, value, shown, onClear, children }: {
  label: string; value: string; shown?: string | undefined; onClear: () => void; children: ReactNode;
}) {
  return (
    <div className={`control relative inline-flex max-w-full items-center rounded-control border text-cell focus-within:border-gold ${value ? "border-line-strong bg-hover" : "border-dashed border-line-strong text-muted hover:text-ink"}`}>
      <span className="flex min-w-0 items-center gap-1.5 px-2.5">
        <span className="shrink-0">{label}</span>
        {value ? <span className="truncate border-l border-line-strong pl-1.5 text-gold">{shown ?? value}</span> : <ChevronDown className="size-3.5" aria-hidden />}
      </span>
      {children}
      {value && (
        <button type="button" aria-label={`Clear ${label.toLowerCase()}`} onClick={onClear}
          className="relative z-10 flex min-w-8 items-center justify-center self-stretch text-muted hover:text-ink">
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
export const chipControl = "absolute -inset-px h-[calc(100%+2px)] w-[calc(100%+2px)] cursor-pointer appearance-none text-[16px] opacity-0";

export function CopyText({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" aria-label={copied ? "Copied" : `Copy ${label}`} title={`Copy ${label}`}
      className="-my-1 inline-flex size-8 shrink-0 items-center justify-center rounded-control text-faint hover:bg-hover hover:text-ink pointer-coarse:size-11"
      onClick={() => void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
      {copied ? <Check className="size-3.5 text-verified" /> : <Copy className="size-3.5" />}
    </button>
  );
}

export function Segments<Id extends string>({ label, value, options, onChange }: {
  label: string; value: Id; options: { id: Id; label: ReactNode }[]; onChange: (id: Id) => void;
}) {
  const pill = useId();
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-control border border-line bg-panel md:pointer-fine:p-0.5">
      {options.map((option) => (
        <button key={option.id} type="button" aria-pressed={value === option.id} onClick={() => onChange(option.id)}
          className={`relative isolate min-h-[44px] rounded-[5px] px-3 text-cell transition-colors duration-150 md:pointer-fine:min-h-[26px] md:pointer-fine:rounded-[4px] ${value === option.id ? "text-ink" : "text-muted hover:text-ink"}`}>
          {value === option.id && <motion.span layoutId={pill} transition={SLIDE} className="absolute inset-0 -z-10 rounded-[inherit] bg-active" />}
          {option.label}
        </button>
      ))}
    </div>
  );
}
/** How a marker slides from one choice to the next. */
export const SLIDE = { type: "spring", stiffness: 520, damping: 42, mass: 0.8 } as const;
