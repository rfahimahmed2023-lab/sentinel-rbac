import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

export interface MenuItem { label: ReactNode; onSelect: () => void; danger?: boolean; current?: boolean; key?: string }

/** A button that opens a list of actions. "fit" opens to the right on a phone and to the left elsewhere. Arrow keys move, Escape closes. */
export function Menu({ label, trigger, triggerClass, items, footer, align = "right", up = false }: {
  label: string; trigger: ReactNode; triggerClass: string; items: MenuItem[]; footer?: MenuItem; align?: "left" | "right" | "fit"; up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const options = () => [...(root.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];

  useEffect(() => {
    if (!open) return;
    options()[0]?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function onKeyDown(event: KeyboardEvent) {
    if (!open) return;
    const all = options();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
    if (to !== undefined) { event.preventDefault(); all.at(to % all.length)?.focus(); }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); button.current?.focus(); }
    if (event.key === "Tab") setOpen(false);
  }

  const item = ({ label, onSelect, danger, current, key }: MenuItem, index: number) => (
    <button key={key ?? index} type="button" role="menuitem" tabIndex={-1} aria-current={current || undefined}
      onClick={() => { setOpen(false); button.current?.focus(); onSelect(); }}
      className={`control flex w-full items-center gap-2 rounded-control px-3 text-left text-cell hover:bg-hover focus-visible:bg-hover ${danger ? "text-threat" : ""}`}>
      {label}
    </button>
  );
  return (
    <div ref={root} className="relative min-w-0" onKeyDown={onKeyDown}>
      <button ref={button} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} className={triggerClass}
        onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && (
        <div role="menu" aria-label={label}
          className={`dialog-in absolute z-30 max-h-[60dvh] w-max min-w-[220px] max-w-[320px] overflow-y-auto rounded-card border border-line bg-panel p-1.5 shadow-float ${{ right: "right-0", left: "left-0", fit: "left-0 md:right-0 md:left-auto" }[align]} ${up ? "bottom-full mb-1" : "top-full mt-1"}`}>
          {items.map(item)}
          {footer && <div className="mt-1 border-t border-line pt-1">{item(footer, -1)}</div>}
        </div>
      )}
    </div>
  );
}
