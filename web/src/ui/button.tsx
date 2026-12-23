import { LoaderCircle } from "lucide-react";
import type { ComponentProps } from "react";

const LOOKS = {
  primary: "cta",
  secondary: "border-line bg-panel text-ink hover:border-line-strong hover:bg-hover active:bg-active",
  /** On top of a drawing — adapts cleanly to both light and dark themes via Liquid Glass. */
  glass: "liquid-glass text-ink hover:border-gold/60 hover:brightness-105 active:brightness-95",
  ghost: "border-transparent text-muted hover:bg-hover hover:text-ink active:bg-active",
  danger: "border-threat/50 bg-panel text-threat hover:border-threat hover:bg-threat/10",
};

export const buttonStyle = (look: keyof typeof LOOKS = "secondary", extra = "") =>
  `control inline-flex shrink-0 items-center justify-center gap-2 rounded-control border px-4 text-cell font-semibold whitespace-nowrap transition-[background-color,border-color,color,filter,transform] duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${LOOKS[look]} ${extra}`;

interface ButtonProps extends ComponentProps<"button"> { look?: keyof typeof LOOKS; busy?: boolean }

export function Button({ look, busy = false, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button type="button" className={buttonStyle(look, className)} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

/** Always needs a label, because it shows only a picture. */
export function IconButton({ label, className = "", ...rest }: ComponentProps<"button"> & { label: string }) {
  return (
    <button type="button" aria-label={label} title={label}
      className={`control control-square inline-flex shrink-0 items-center justify-center rounded-control text-muted transition-colors duration-150 hover:bg-hover hover:text-ink disabled:opacity-40 ${className}`} {...rest} />
  );
}
